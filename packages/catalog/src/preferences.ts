/**
 * `@jlc/catalog` preference parsing, 3-tier arbitration scoring, and proposal engine (WP2a).
 *
 * Design contract:
 * - Tier 1 (per-part explicit hard constraints): `preferredLcscId` / `catalogId` /
 *   `preferredPackage` / `specs.package` / `origin` / `requiredFeatures` / `specs` values.
 * - Tier 2 (global concrete hard constraints): `preferredPassivePackage` (passives only),
 *   `allowedPassivePackages`, `origin`, `avoidPackages` — a per-part explicit constraint
 *   always wins over a global one (recorded as a tradeoff).
 * - Tier 3 (abstract soft-goal weighting): `easy_solder`, `high_integration`, `low_cost`,
 *   `jlc_basic_first`, `compact`, `domestic_first` weighted scoring.
 * - RF policy: when `ble`/`wifi` is involved and `allowBareRfChip !== true`, pre-certified
 *   onboard-antenna modules score high while bare RF chips are penalized with an explicit
 *   antenna-clearance / G005 guardrail warning.
 */
import {
  sha256CanonicalJson,
  type BomPreferences,
  type BomRequirement,
  type HardwareSpec,
  type BomSelectionGoal,
} from '@jlc/ir';
import { existsSync } from 'node:fs';
import { loadGoldenCatalog, type GoldenCatalog, type GoldenPartEntry } from './catalog.js';
import type { LiveLibraryClient } from './resolver.js';
import type { RawDeviceItem } from '@jlc/bridge';
import {
  ParametricPartsDb,
  resolveDefaultParametricDbPath,
  type ParametricPartRecord,
  type ParametricSearchQuery,
} from './parametric-db.js';
import {
  parseCapacitanceFarads,
  parseCurrentAmps,
  parseDeviceDescriptionSpecs,
  parseInductanceHenrys,
  parsePinCount,
  parsePitchMm,
  parsePowerWatts,
  parseResistanceOhms,
  parseTolerancePct,
  parseVoltageVolts,
  type ParsedElectricalSpecs,
} from './units-parser.js';
import {
  lintBomProposal,
  type BomCostSummary,
  type BomLintReport,
} from './bom-linter.js';

export type PartOrigin = 'domestic' | 'international';
export type SolderabilityLevel = 'easy' | 'medium' | 'hard';
export type IntegrationLevel = 'high' | 'medium' | 'low';
export type PartFormFactor = 'smd_passive' | 'ic' | 'module' | 'connector' | 'electromechanical';

export const PASSIVE_CATEGORIES = ['resistor', 'capacitor', 'led'] as const;
export const RF_FEATURE_TAGS = ['ble', 'bluetooth', 'wifi'] as const;

/** Small-outline IC packages that count as "compact / highly integrated". */
export const SMALL_IC_PACKAGES = new Set([
  'SOT-23-5',
  'SOT-23-3',
  'SOT-23',
  'SOP-8',
  'SOP-14',
  'MSOP-8',
  'QFN-16',
]);

/** Large packages that count against "compact" goals. */
export const LARGE_PACKAGES = new Set([
  '1206',
  'TQFP-48',
  'TQFP-64',
  'LQFP-100',
  'TO-92',
  'TH-4P',
]);

export function valuesEqual(
  a: string | number | boolean,
  b: string | number | boolean,
): boolean {
  if (typeof a === 'string' && typeof b === 'string') {
    return a.trim().toLowerCase() === b.trim().toLowerCase();
  }
  return a === b;
}

// ---------------------------------------------------------------------------
// 1. Attribute recognition & normalization
// ---------------------------------------------------------------------------

const CANONICAL_PACKAGES = new Set([
  'SOT-23-5',
  'SOT-23-3',
  'SOT-23',
  'SOT-223',
  'SOP-8',
  'SOP-14',
  'SOP-16',
  'TSSOP-20',
  'TQFP-48',
  'QFN-28',
  'QFN-32',
  'QFN-16',
  'DFN-8',
  'BGA',
  'LGA',
  'SMD',
  'TH',
]);

/**
 * Normalize a package string: `R0603`/`C0603`/`0603WAF104K500` -> `0603`,
 * `TO-92-3` -> `TO-92`, `TH-4P` -> `TH`, `HDR-2.54-1x4` -> `2.54MM`,
 * and canonicalize the supported SMD/through-hole families.
 */
export function normalizePackageName(pkg?: string): string | undefined {
  if (typeof pkg !== 'string') return undefined;
  const raw = pkg.trim();
  if (!raw) return undefined;

  let s = raw.toUpperCase();

  // R0603 / C0603 / L0603 -> 0603
  s = s.replace(/^(R|C|L)(0201|0402|0603|0805|1206)$/, '$2');

  // Leading size code such as 0603WAF104K500 / 0402Y105K500
  const leadingSize = s.match(/^(0201|0402|0603|0805|1206)(?![0-9])/);
  if (leadingSize) return leadingSize[1];

  // through_hole enum value -> TH
  if (s === 'THROUGH_HOLE' || s === 'THROUGH_HOLE_PTH') return 'TH';

  s = s.replace(/^TO-92-\d+$/, 'TO-92');
  s = s.replace(/^TH[-\s]*/, 'TH');

  if (/^2\.54(\s*MM)?$/.test(s)) return '2.54MM';
  if (/^HDR-2\.54/i.test(s)) return '2.54MM';

  if (CANONICAL_PACKAGES.has(s)) return s;
  // Module-style footprints (e.g. WIFIM-SMD_ESP32-C3-MINI-1) are kept verbatim.
  return s;
}

/**
 * Whether a raw package string denotes a through-hole family: either its
 * normalized form is `TH` (e.g. `through_hole`, `TH-4P`) or the raw text carries
 * a through-hole marker (`插件`, `直插`, `弯插`, `DIP`, `PDIP`, `TO-92`,
 * `AXIAL`, `RADIAL`, `DO-41`, `DO-27`, `THT`, `HDR`, `2.54MM`, ...).
 */
export function isThroughHolePackage(pkg?: string): boolean {
  if (normalizePackageName(pkg) === 'TH') return true;
  return /插件|直插|弯插|DIP|PDIP|TO-92|A-405|AXIAL|RADIAL|DO-41|DO-27|THT|HDR|2\.54MM/i.test(
    pkg ?? '',
  );
}

/**
 * Compare a candidate's raw package string against a normalized target package.
 * A `TH` target accepts any through-hole marker, so a requirement like
 * `"3P 直插 排母"` (normalized to `TH`) still matches a genuine through-hole part
 * whose package is `"弯插,P=2.54mm"`; any other target is compared after
 * normalization.
 */
function packageMatchesTarget(candidateRawPkg: string, targetNormalizedPkg: string): boolean {
  return targetNormalizedPkg === 'TH'
    ? isThroughHolePackage(candidateRawPkg)
    : normalizePackageName(candidateRawPkg) === targetNormalizedPkg;
}

/**
 * DEF-05: external agents frequently write a *descriptive* connector package word
 * (e.g. `"usb-c-16p-receptacle"`, `"TYPE-C-16P"`, `"USB-C 母座"`) instead of a real PCB
 * footprint size (`"SMD"`). Such strings are connector descriptions, not footprint
 * sizes, and must not be compared literally against `entry.package`.
 *
 * Real footprint names (`"SOD-323"`, `"0603"`, `"HDR-2.54-1x4"`, `"SMD"`) are never
 * descriptive, so strict rejection semantics for non-connector parts are preserved.
 */
export function isDescriptiveConnectorPackage(rawPkg?: string): boolean {
  if (typeof rawPkg !== 'string') return false;
  const s = rawPkg.trim().toLowerCase();
  if (!s) return false;
  if (/receptacle|connector|header|母座|排针/.test(s)) return true;
  // `usb-c` / `type-c` mentions are descriptive unless they are exactly a standard
  // surface-mount size token (SMD / TH).
  if (/usb[\s_-]*c|type[\s_-]*c/.test(s) && !/^(smd|th|through[-_ ]?hole)$/.test(s)) {
    return true;
  }
  return false;
}

/**
 * DEF-05: a descriptive connector package word only cross-checks pin counts for
 * connector entries that actually claim USB-C identity. A plain pin header
 * (`hdr-1x6-254`) must never be tolerated against a `usb-c-*-receptacle`
 * requirement just because its form factor happens to be `connector`.
 */
export function descriptiveConnectorMatchesEntry(entry: GoldenPartEntry, rawPkg: string): boolean {
  if (entry.formFactor !== 'connector' || !isDescriptiveConnectorPackage(rawPkg)) return false;
  if (/usb[\s_-]*c|type[\s_-]*c/i.test(rawPkg)) {
    const isUsbC =
      (entry.features ?? []).includes('usb_c') ||
      (entry.roles ?? []).some((r) => /usbc|type[_-]?c/i.test(r));
    if (!isUsbC) return false;
  }
  return true;
}

/** Extract the pin count implied by a descriptive package word (`"usb-c-16p-..."` -> 16). */
function descriptivePackagePinCount(rawPkg: string): number | undefined {
  const match = rawPkg.toLowerCase().match(/(\d+)\s*p\b/);
  return match ? Number(match[1]) : undefined;
}

/**
 * DEF-05 pin-count cross-check: a descriptive connector package word that implies a
 * pin count (16P/6P) must agree with the candidate's `specs.pins` when that spec is
 * present. A missing `pins` spec is tolerated (legacy missing-key semantics).
 */
function connectorPinCountContradicts(entry: GoldenPartEntry, rawPkg: string): boolean {
  const expectedPins = descriptivePackagePinCount(rawPkg);
  if (expectedPins === undefined) return false;
  const candPins = specCandidateValue(entry, 'pins');
  return candPins !== undefined && !valuesEqual(candPins, expectedPins);
}

const INTERNATIONAL_KEMET = /KEMET/i;

const DOMESTIC_ORIGIN_PATTERNS: RegExp[] = [
  /乐鑫|Espressif/i,
  /沁恒|WCH\b/i,
  /兆易创新|GigaDevice/i,
  /微盟|Microne/i,
  /首韩|SHOU\s*HAN/i,
  /厚声|UNI-ROYAL/i,
  /国巨|YAGEO/i,
  /风华/i,
  /星坤|XKB/i,
  /国星光电/i,
  /KENTO/i,
  /肯特/i,
  /灿科盟|Ckmtw/i,
  /合泰|Holtek/i,
  /安信可|Ai-Thinker/i,
  /泰凌微|Telink/i,
  /奉加微/i,
  /国民技术/i,
  /灵动微/i,
  /极海/i,
  /华大|HDSC/i,
  /雅特力|Action Instruments/i,
  /芯圣/i,
  /辉芒微/i,
  /合宙|Luat/i,
  /立锜|Richtek/i,
  // Common domestic Chinese vendors seen on LCSC (WP-B1 P1-4 expansion).
  /南京|深圳|上海|北京|广州|苏州|杭州|无锡|东莞|珠海|厦门|西安|成都/i,
  /拓微|TOPPOWER/i,
  /鼎德丰|DDF/i,
  /奥松/i,
  /思瑞浦|3PEAK/i,
  /圣邦|SGMICRO/i,
  /矽力杰|Silergy/i,
  /芯洲/i,
  /纳芯微/i,
  /中微/i,
  /芯龙|XLSEMI/i,
  /辰达|MDD/i,
  /合科泰|HKT/i,
  /顺络|Sunlord/i,
  /岑科|CENKER/i,
  /讯普|XUNPU/i,
  /康奈克斯|KANGNEX/i,
  /科发|KEFA/i,
  /美森科|MSKSEMI/i,
  /杰盛微|JSMSEMI/i,
  /芯力特|SIT/i,
  /静芯微/i,
  /ElecSuper/i,
  /成兴光|XINGLIGHT/i,
  /航天民芯/i,
  /幸亚|Tyohm/i,
  /千志|CCO/i,
  /翔胜/i,
  /VO\(/i,
  /宏嘉诚/i,
  /美丽微|FMS/i,
];

const INTERNATIONAL_ORIGIN_PATTERNS: RegExp[] = [
  /Texas Instruments|\bTI\b/i,
  /STM|STMicro|意法半导体/i,
  /NXP/i,
  /Microchip/i,
  /Nordic/i,
  /Infineon/i,
  /Analog Devices|\bADI\b/i,
  /SAMSUNG|三星/i,
  /Murata/i,
  /\bTDK\b/i,
  /Advanced Monolithic Systems|\bAMS\b/i,
  /Hroparts/i,
  /ON Semiconductor/i,
  /Vishay/i,
  /Rohm/i,
  /Toshiba/i,
  /Maxim/i,
  // WP-B1 P1-4: additional international vendors.
  /TI\(德州仪器\)|德州仪器/i,
  /Sensirion|盛思锐/i,
  /Everlight|亿光/i,
  /Liteon|光宝/i,
  /Kingbright|今台/i,
  /\bDiodes\b/i,
  /\bNexperia\b/i,
  /\bST\b/i,
  /\bMPS\b/i,
  /芯源/i,
  /MaxLinear|迈凌/i,
  /ADI\(亚德诺\)|亚德诺/i,
  /MAXIM|美信/i,
];

/**
 * Classify a part's origin from manufacturer / free text.
 * KEMET (international) wins over YAGEO/国巨 (domestic) when both appear; an
 * explicit international brand (TI/Samsung/ADI/...) always outranks a domestic
 * city/vendor guess.
 */
export function classifyOrigin(
  manufacturer?: string,
  text?: string,
): 'domestic' | 'international' | 'unknown' {
  const haystack = [manufacturer, text]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' ');
  if (!haystack) return 'unknown';
  if (INTERNATIONAL_KEMET.test(haystack)) return 'international';
  if (INTERNATIONAL_ORIGIN_PATTERNS.some((re) => re.test(haystack))) return 'international';
  if (DOMESTIC_ORIGIN_PATTERNS.some((re) => re.test(haystack))) return 'domestic';
  return 'unknown';
}

/**
 * Infer hand-solderability from the package (and form factor):
 * - `hard`: 0402/0201, QFN/VQFN/DFN/LGA/BGA (fine-pitch leadless).
 * - `easy`: TH/through-hole, TO-92, 2.54mm headers, 1206/0805, SOT-223, SOP-8/16,
 *   castellated (邮票孔) modules.
 * - `medium`: 0603, SOT-23, TSSOP/TQFP, SMD connectors, ordinary modules.
 */
export function classifyPackageSolderability(
  pkg?: string,
  formFactor?: string,
): SolderabilityLevel {
  const p = (pkg ?? '').trim().toUpperCase();
  const ff = (formFactor ?? '').trim().toLowerCase();
  if (!p) return 'medium';

  // Fine-pitch leadless / ultra-small SMD packages are hard to hand-solder.
  if (/^(WLCSP|CSP|BGA|UFBGA|TFBGA|QFN|VQFN|DFN|LGA|MLP|0201|0402|01005)/.test(p)) {
    return 'hard';
  }

  if (/^(TH|THROUGH|DIP|PDIP|SMT_PTH|TO-92|2\.54MM|HDR|1206|0805|SOP-|SOIC-|ESOP-|SOT-223|DO-41|DO-27|A-405|SMA\b|SMB\b|SMC\b|插件|直插|弯插)/.test(p)) {
    return 'easy';
  }

  if (/^(0603|SOT-23|TSSOP|TQFP|QSOP|MSOP|ETSSOP|HTSSOP)/.test(p)) return 'medium';
  if (ff === 'connector' && /^SMD/.test(p)) return 'medium';
  if (ff === 'module') return 'medium';
  return 'medium';
}

const FEATURE_RULES: Array<{ feature: string; pattern: RegExp }> = [
  { feature: 'bluetooth', pattern: /蓝牙|bluetooth/i },
  { feature: 'ble', pattern: /\bble\b|低功耗蓝牙|ble\b|蓝牙/i },
  { feature: 'wifi', pattern: /wi-?fi|无线网络|wifi/i },
  { feature: 'usb', pattern: /\busb\b|usb[- ]?c/i },
  { feature: 'uart', pattern: /串口|uart|serial port|串行/i },
  {
    feature: 'crystal_less',
    pattern: /免晶振|无晶振|内置晶振|crystal[- ]?less|no crystal/i,
  },
  {
    feature: 'onboard_antenna',
    pattern: /板载天线|内置天线|板载陶瓷天线|onboard[- ]?antenna|integrated antenna/i,
  },
  { feature: 'pre_certified', pattern: /预认证|pre[- ]?certified|certified/i },
  { feature: 'power_only', pattern: /仅供电|只供电|power only/i },
  { feature: 'castellated', pattern: /邮票孔|castellated|边缘焊盘/i },
  { feature: 'risc_v', pattern: /risc[- ]?v|risc v/i },
  { feature: 'arm_cortex_m3', pattern: /cortex[- ]?m3|cortex m3|arm[- ]?cortex/i },
  { feature: 'dual_core', pattern: /双核|dual[- ]?core/i },
  { feature: 'dtr_rts', pattern: /dtr|rts|硬件流控/i },
  { feature: 'can', pattern: /\bcan\b总线|can bus|canbus/i },
];

/** Recognize structured feature tags from free-form part / wish text. */
export function inferFeaturesFromText(text: string): string[] {
  const features: string[] = [];
  const seen = new Set<string>();
  for (const rule of FEATURE_RULES) {
    if (rule.pattern.test(text) && !seen.has(rule.feature)) {
      seen.add(rule.feature);
      features.push(rule.feature);
    }
  }
  return features;
}

// ---------------------------------------------------------------------------
// 2. Natural-language preference parsing & BOM needs analysis
// ---------------------------------------------------------------------------

export interface ParsedBomPreferences {
  preferredPassivePackage?: '0402' | '0603' | '0805' | '1206' | 'through_hole';
  allowedPassivePackages?: Array<'0402' | '0603' | '0805' | '1206' | 'through_hole'>;
  goals: Array<'easy_solder' | 'high_integration' | 'low_cost' | 'compact' | 'jlc_basic_first' | 'domestic_first'>;
  origin?: 'domestic' | 'international' | 'any';
  detectedFeatures: string[];
  detectedRoles: string[];
  preferModule?: boolean;
  allowBareRfChip?: boolean;
  naturalLanguageNotes: string[];
  /** Packages explicitly ruled out by negated mentions ("严禁使用 0402" -> ['0402']). */
  avoidPackages?: string[];
}

/** Package tokens detectable from free text (passive sizes + fine-pitch IC packages). */
type PackageToken = '0402' | '0603' | '0805' | '1206' | 'through_hole' | 'QFN' | 'DFN' | 'BGA';

/** Passive-size tokens that may become `preferredPassivePackage`. */
const PASSIVE_PACKAGE_TOKENS: ReadonlySet<string> = new Set(['0402', '0603', '0805', '1206', 'through_hole']);

type PassivePackageToken = NonNullable<ParsedBomPreferences['preferredPassivePackage']>;
function isPassivePackageToken(pkg: PackageToken): pkg is PassivePackageToken {
  return pkg === '0402' || pkg === '0603' || pkg === '0805' || pkg === '1206' || pkg === 'through_hole';
}

const PACKAGE_KEYWORDS: Array<{
  package: PackageToken;
  patterns: RegExp[];
}> = [
  { package: '0402', patterns: [/\b0402\b/g, /0402封装/, /0402 封装/] },
  { package: '0603', patterns: [/\b0603\b/g, /0603封装/, /0603 封装/] },
  { package: '0805', patterns: [/\b0805\b/g, /0805封装/, /0805 封装/] },
  { package: '1206', patterns: [/\b1206\b/g, /1206封装/, /1206 封装/] },
  {
    package: 'through_hole',
    patterns: [/插件|直插|通过孔|through[-_ ]?hole|\bPTH\b/g, /2\.54mm.*插件/, /邮票孔/],
  },
  { package: 'QFN', patterns: [/\bV?QFN\b/gi] },
  { package: 'DFN', patterns: [/\bDFN\b/gi] },
  { package: 'BGA', patterns: [/\bBGA\b/gi] },
];

/**
 * Negation prefixes (Chinese + English) that turn a package mention into an
 * exclusion ("严禁使用 0402 封装" -> avoid 0402, NOT prefer it).
 */
const PACKAGE_NEGATION_RE =
  /(?:严禁|禁止|不要|不用|禁用|排除|避免|不得|切忌|勿用|别用|avoid|no|not|without|forbid|ban|exclude|never)[^，。,.;；\n]{0,16}$/i;

/** Text of the clause (delimited by `，。,.;；\n`) immediately preceding `index`. */
function precedingClause(text: string, index: number): string {
  const before = text.slice(0, index);
  const boundaryMatch = before.match(/[，。,.;；\n][^，。,.;；\n]*$/);
  return boundaryMatch ? (boundaryMatch[0] ?? '') : before;
}

/** Collect negated / non-negated package mentions from free text (P1-3). */
function parsePackageMentions(trimmed: string): {
  preferredPassivePackage?: ParsedBomPreferences['preferredPassivePackage'];
  avoidPackages?: string[];
} {
  const avoidPackages: string[] = [];
  let preferredPassivePackage: ParsedBomPreferences['preferredPassivePackage'];
  for (const { package: pkg, patterns } of PACKAGE_KEYWORDS) {
    for (const pattern of patterns) {
      const scan = new RegExp(
        pattern.source,
        pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`,
      );
      let match: RegExpExecArray | null;
      while ((match = scan.exec(trimmed)) !== null) {
        if (match[0] === undefined || match.index === undefined) continue;
        const window = precedingClause(trimmed, match.index).slice(-18);
        if (PACKAGE_NEGATION_RE.test(window)) {
          if (!avoidPackages.includes(pkg)) avoidPackages.push(pkg);
        } else if (isPassivePackageToken(pkg) && preferredPassivePackage === undefined) {
          preferredPassivePackage = pkg;
        }
      }
    }
  }
  return {
    preferredPassivePackage,
    ...(avoidPackages.length > 0 ? { avoidPackages } : {}),
  };
}

function parseGoals(text: string): ParsedBomPreferences['goals'] {
  const goals: ParsedBomPreferences['goals'] = [];
  const push = (goal: ParsedBomPreferences['goals'][number]) => {
    if (!goals.includes(goal)) goals.push(goal);
  };
  if (/易于焊接|好焊|手工焊|手工可焊|易焊接|easy[- ]?solder|hand[- ]?solder|solderable/i.test(text)) {
    push('easy_solder');
  }
  if (/高集成度|高集成|集成度高|紧凑|小型化|免晶振|high[- ]?integration|compact|crystal[- ]?less/i.test(text)) {
    push('high_integration');
  }
  if (/低成本|便宜|经济|低物料成本|low[- ]?cost|cheap/i.test(text)) {
    push('low_cost');
  }
  if (/基础库|嘉立创基础|basic parts|jlc basic/i.test(text)) {
    push('jlc_basic_first');
    push('low_cost');
  }
  if (/国产优先|优先国产|domestic[- ]?first/i.test(text)) {
    push('domestic_first');
  }
  return goals;
}

/**
 * Parse Chinese/English natural-language BOM wishes into structured preferences:
 * "我要0603封装" -> preferredPassivePackage '0603'; "易于焊接"/"手工焊" -> easy_solder;
 * "高集成度"/"紧凑"/"免晶振" -> high_integration; "低成本"/"基础库" -> low_cost + jlc_basic_first;
 * "国产" -> origin domestic; "带蓝牙"/"BLE" -> ble; "MCU"/"单片机" -> mcu role.
 */
export function parseBomPreferencesFromText(text: string): ParsedBomPreferences {
  const trimmed = (text ?? '').trim();
  const result: ParsedBomPreferences = {
    goals: [],
    detectedFeatures: [],
    detectedRoles: [],
    naturalLanguageNotes: trimmed ? [trimmed] : [],
  };

  if (!trimmed) return result;

  // P1-3: negation-aware package parsing — a negated mention ("严禁使用 0402")
  // becomes an avoidPackages entry and never sets preferredPassivePackage.
  const packageMentions = parsePackageMentions(trimmed);
  result.preferredPassivePackage = packageMentions.preferredPassivePackage;
  result.avoidPackages = packageMentions.avoidPackages;

  result.goals = parseGoals(trimmed);

  if (/国产|国内|国产化|made in china|domestic(?!_first)/i.test(trimmed)) {
    result.origin = 'domestic';
  } else if (/海外|进口品牌|international/i.test(trimmed)) {
    result.origin = 'international';
  }

  const features = inferFeaturesFromText(trimmed);
  result.detectedFeatures = [...new Set(features)];

  const roles: string[] = [];
  if (/\bMCU\b|单片机|微控制器|microcontroller/i.test(trimmed)) roles.push('mcu');
  if (/\bLDO\b|稳压|regulator/i.test(trimmed)) roles.push('ldo');
  if (/USB[- ]?C|TYPE[- ]?C|Type-?C/i.test(trimmed)) roles.push('usbc_receptacle');
  if (/\bLED\b|发光二极管|指示灯/i.test(trimmed)) roles.push('led');
  if (/电阻|resistor/i.test(trimmed)) roles.push('resistor');
  if (/电容|capacitor|cap/i.test(trimmed)) roles.push('capacitor');
  if (/开关|按键|button|tactile/i.test(trimmed)) roles.push('tactile_switch');
  if (/蓝牙模组|ble module|ble 模组/i.test(trimmed)) roles.push('ble_module');
  if (/usb转串口|usb[\s_-]*to[\s_-]*(serial|uart)|usb[\s_-]*uart/i.test(trimmed)) {
    roles.push('usb_uart');
  }
  if (/排母|排针|pin\s*header|female\s*header/i.test(trimmed)) roles.push('header');
  result.detectedRoles = [...new Set(roles)];

  if (/模组|module/i.test(trimmed)) result.preferModule = true;
  if (/裸片|裸芯片|bare chip|bare die/i.test(trimmed)) result.allowBareRfChip = true;

  return result;
}

export interface ClarificationQuestion {
  id: string;
  topic: string;
  question: string;
  options?: string[];
}

export interface BomNeedsAnalysis {
  effectivePreferences: BomPreferences;
  detectedFeatures: string[];
  detectedRoles: string[];
  conflicts: string[];
  clarificationQuestions: ClarificationQuestion[];
  strategySummary: string;
}

export interface AnalyzeBomNeedsInput {
  wish?: string;
  spec?: HardwareSpec;
  prompt?: string;
}

function mergeParsedIntoPreferences(
  base: BomPreferences,
  parsed: ParsedBomPreferences,
): BomPreferences {
  return {
    ...base,
    goals: [...new Set([...(base.goals ?? []), ...parsed.goals])],
    ...(parsed.preferredPassivePackage
      ? { preferredPassivePackage: parsed.preferredPassivePackage }
      : {}),
    ...(parsed.detectedFeatures.length > 0
      ? { naturalLanguageNotes: [...(base.naturalLanguageNotes ?? []), ...parsed.naturalLanguageNotes] }
      : {}),
    ...(parsed.origin ? { origin: parsed.origin } : {}),
    ...(parsed.allowBareRfChip !== undefined ? { allowBareRfChip: parsed.allowBareRfChip } : {}),
    ...(parsed.avoidPackages && parsed.avoidPackages.length > 0
      ? { avoidPackages: parsed.avoidPackages }
      : {}),
  };
}

/**
 * Merge `spec.bomPreferences` with natural-language extraction from `wish`/`prompt`,
 * detect preference conflicts, and emit structured clarification questions plus a
 * strategy summary describing the 3-tier arbitration plan.
 */
export function analyzeBomNeeds(input: AnalyzeBomNeedsInput): BomNeedsAnalysis {
  const { wish, prompt, spec } = input;
  const specPrefs = spec?.bomPreferences;

  const parsedWish = parseBomPreferencesFromText(wish ?? '');
  const parsedPrompt = parseBomPreferencesFromText(prompt ?? '');
  const parsedSpec = spec?.summary ? parseBomPreferencesFromText(spec.summary) : null;

  const parsedList = [parsedSpec, parsedWish, parsedPrompt].filter(
    (p): p is ParsedBomPreferences => p !== null,
  );
  const merged: ParsedBomPreferences = {
    preferredPassivePackage:
      parsedList.find((p) => p.preferredPassivePackage)?.preferredPassivePackage,
    goals: [...new Set(parsedList.flatMap((p) => p.goals))],
    origin: parsedList.find((p) => p.origin)?.origin,
    detectedFeatures: [...new Set(parsedList.flatMap((p) => p.detectedFeatures))],
    detectedRoles: [...new Set(parsedList.flatMap((p) => p.detectedRoles))],
    preferModule: parsedList.find((p) => p.preferModule !== undefined)?.preferModule,
    allowBareRfChip: parsedList.find((p) => p.allowBareRfChip !== undefined)?.allowBareRfChip,
    naturalLanguageNotes: [...new Set(parsedList.flatMap((p) => p.naturalLanguageNotes))],
    avoidPackages: [...new Set(parsedList.flatMap((p) => p.avoidPackages ?? []))],
  };

  // Explicit spec.bomPreferences wins over parsed text for the same field.
  const mergedAvoidPackages = [
    ...(merged.avoidPackages ?? []),
    ...(specPrefs?.avoidPackages ?? []),
  ];
  const effectivePreferences: BomPreferences = {
    ...mergeParsedIntoPreferences({}, merged),
    ...(specPrefs ?? {}),
    goals: [...new Set([...(merged.goals ?? []), ...(specPrefs?.goals ?? [])])],
    ...(mergedAvoidPackages.length > 0
      ? { avoidPackages: [...new Set(mergedAvoidPackages)] }
      : {}),
  };

  const goals = effectivePreferences.goals ?? [];
  const conflicts: string[] = [];

  const passivePackage = effectivePreferences.preferredPassivePackage;
  if (passivePackage && passivePackage !== 'through_hole' && goals.includes('easy_solder')) {
    conflicts.push(
      `阻容按显式封装 ${passivePackage} 锁定（优先级 1 硬约束）；IC/连接器等其他器件优先按 easy_solder 选择易焊封装（0805/SOT-223/SOP/TO-92 等）`,
    );
  }
  if (goals.includes('easy_solder') && goals.includes('high_integration')) {
    conflicts.push(
      'easy_solder 与 high_integration 并存：避免 0402/QFN/VQFN 等难焊封装，优选 SOP/模组/免外围晶振方案',
    );
  }
  if (passivePackage === 'through_hole' && goals.includes('compact')) {
    conflicts.push('through_hole 插件封装与 compact 目标冲突：插件器件天然占用较大板面，建议二选一');
  }

  const rfRelevant = merged.detectedFeatures.some((f) => (RF_FEATURE_TAGS as readonly string[]).includes(f));
  if (rfRelevant && effectivePreferences.allowBareRfChip !== true) {
    conflicts.push(
      '需求涉及 BLE/WiFi 且未显式允许裸片：默认优先预认证板载天线模组（如 ESP32-C3-MINI-1/WROOM 系列），维持 G005 射频天线围栏（板载天线净空与外置天线接口不在 V1 自动布局范围）',
    );
  }

  const clarificationQuestions: ClarificationQuestion[] = [];

  const passiveRelevant =
    merged.detectedRoles.some((r) => ['resistor', 'capacitor', 'led'].includes(r)) ||
    (spec?.bomRequirements ?? []).some((req) =>
      ['resistor', 'capacitor', 'led'].includes(req.role) ||
      ['resistor', 'capacitor', 'led'].includes(req.category ?? ''),
    );
  if (passiveRelevant && !passivePackage) {
    clarificationQuestions.push({
      id: 'passive_package',
      topic: '阻容封装',
      question: '待确认阻容/LED 封装：0402（难焊、高密度）/ 0603（均衡）/ 0805（易焊）/ 1206（大容量、易焊）/ through_hole（插件）？',
      options: ['0402', '0603', '0805', '1206', 'through_hole'],
    });
  }

  if (passiveRelevant && !goals.includes('easy_solder') && !goals.includes('high_integration')) {
    clarificationQuestions.push({
      id: 'solder_preference',
      topic: '焊接偏好',
      question: '待确认焊接偏好：手工焊优先 easy（0805/SOP/TO-92/插件），还是追求高密度 medium/hard（0603/0402/QFN）？',
      options: ['easy', 'medium', 'hard'],
    });
  }

  if (!effectivePreferences.origin) {
    clarificationQuestions.push({
      id: 'origin',
      topic: '国产约束',
      question: '待确认国产约束：是否要求国产优先（阻容默认国产厚声/国巨，IC 默认乐鑫/沁恒/兆易等）？',
      options: ['domestic', 'international', 'any'],
    });
  }

  if (rfRelevant && effectivePreferences.allowBareRfChip === undefined) {
    clarificationQuestions.push({
      id: 'ble_module_vs_bare',
      topic: 'BLE 实现形态',
      question: '待确认 BLE 方案：预认证板载天线模组（免射频设计、易集成）还是裸片 + 外部天线（成本低但需射频/天线设计且触碰 G005 围栏）？',
      options: ['module', 'bare_chip'],
    });
  }

  const usbcRelevant = merged.detectedRoles.includes('usbc_receptacle') ||
    (spec?.bomRequirements ?? []).some((req) => req.role.startsWith('usbc'));
  if (usbcRelevant && !(spec?.bomRequirements ?? []).some((req) => typeof req.specs?.pins === 'number')) {
    clarificationQuestions.push({
      id: 'usbc_6p_vs_16p',
      topic: 'USB-C 触点',
      question: '待确认 USB-C 形态：仅供电 6P（CC 短接/无数据，成本与体积更小）还是全功能 16P（支持 USB 2.0 数据）？',
      options: ['6p', '16p'],
    });
  }

  const strategyParts: string[] = [
    '三级仲裁：优先级 1 单器件显式硬约束（preferredLcscId/catalogId/封装/origin/requiredFeatures/specs 数值）> 优先级 2 全局具体硬约束（preferredPassivePackage/allowedPassivePackages/origin/avoidPackages，仅作用于阻容贴片件且让位于单器件显式约束）> 优先级 3 抽象偏好软目标加权（easy_solder/high_integration/low_cost/jlc_basic_first/compact/domestic_first）',
  ];
  if (rfRelevant && effectivePreferences.allowBareRfChip !== true) {
    strategyParts.push(
      '射频策略：BLE/WiFi 需求默认按 preferModule !== false 且未放行裸片处理——预认证板载天线模组加高分，requiresExternalRf 裸片扣分并给出天线净空/G005 警示',
    );
  } else if (rfRelevant) {
    strategyParts.push('射频策略：已显式放行裸片（allowBareRfChip），按封装/成本常规打分');
  }
  if (goals.includes('jlc_basic_first') || goals.includes('low_cost')) {
    strategyParts.push('成本策略：优先 JLCPCB Basic Part，Extended 仅在无 Basic 覆盖时入选');
  }

  return {
    effectivePreferences,
    detectedFeatures: merged.detectedFeatures,
    detectedRoles: merged.detectedRoles,
    conflicts,
    clarificationQuestions,
    strategySummary: strategyParts.join('；'),
  };
}

// ---------------------------------------------------------------------------
// 3. 3-tier arbitration: hard constraints + soft scoring
// ---------------------------------------------------------------------------

export interface EvaluationContext {
  req: BomRequirement;
  globalPrefs?: BomPreferences;
}

export interface PartEvaluation {
  lcscId: string;
  partKey?: string;
  name: string;
  description: string;
  value: string;
  package: string;
  manufacturer?: string;
  jlcTier: 'basic' | 'extended';
  origin: 'domestic' | 'international' | 'unknown';
  solderability: SolderabilityLevel;
  integrationLevel: IntegrationLevel;
  formFactor?: PartFormFactor;
  requiresExternalRf: boolean;
  features: string[];
  score: number;
  satisfiesHardConstraints: boolean;
  unmetConstraints: string[];
  matchedReasons: string[];
  tradeoffs: string[];
  warnings: string[];
  source: 'golden_catalog' | 'parametric_db' | 'live_search';
  /** Structured electrical specs extracted from the candidate description/specs (P1-4). */
  electricalSpecs?: ParsedElectricalSpecs;
  /** Live-stock quantity when the live library reports it. */
  stock?: number;
  /** Live unit price in USD when the live library reports it. */
  priceUsd?: number;
  /** Live datasheet URL when the live library reports it. */
  datasheetUrl?: string;
  /** Capability map (P1-4 rich live evaluation). */
  capabilities?: Record<string, string | number | boolean>;
  gender?: 'male' | 'female' | 'na';
  dfmRisk?: 'low' | 'medium' | 'high';
  dfmNotes?: string;
  recommendedEdgeOrientationDeg?: Record<string, number>;
}

/** Passive-like parts: smd_passive form factor or resistor/capacitor/led category. */
export function isPassiveLike(entry: GoldenPartEntry): boolean {
  if (entry.formFactor === 'smd_passive') return true;
  const category = entry.category ?? '';
  if ((PASSIVE_CATEGORIES as readonly string[]).includes(category)) return true;
  return (entry.roles ?? []).some((r) => (PASSIVE_CATEGORIES as readonly string[]).includes(r));
}

function specCandidateValue(
  entry: GoldenPartEntry,
  key: string,
): string | number | boolean | undefined {
  if (key === 'package') {
    return typeof entry.specs?.package === 'string' ? entry.specs.package : entry.package;
  }
  return entry.specs?.[key];
}

export interface HardConstraintResult {
  ok: boolean;
  unmet: string[];
}

/**
 * DEF-05 role synonyms: external agents often write descriptive or mixed-language role
 * names (`"蓝牙mcu"`, `"ble"`, `"type-c"`, `"cc下拉电阻"`, `"稳压"`, `"usb转串口"`) instead
 * of the exact catalog role. Map them (case-insensitively) to canonical catalog roles so
 * association and hard-constraint evaluation keep working.
 */
const ROLE_SYNONYMS: Record<string, string> = {
  '蓝牙mcu': 'ble_mcu',
  'ble mcu': 'ble_mcu',
  'ble_mcu': 'ble_mcu',
  'ble': 'ble_mcu',
  '蓝牙模组': 'ble_module',
  'ble module': 'ble_module',
  'ble_module': 'ble_module',
  'usbc_receptacle': 'usbc_receptacle',
  'usbc receptacle': 'usbc_receptacle',
  'type-c': 'usbc_receptacle',
  'type c': 'usbc_receptacle',
  'type_c': 'usbc_receptacle',
  'usb-c': 'usbc_receptacle',
  'usb c': 'usbc_receptacle',
  'cc下拉电阻': 'cc_pulldown_resistor',
  'cc下拉': 'cc_pulldown_resistor',
  'cc pulldown': 'cc_pulldown_resistor',
  'cc_pulldown': 'cc_pulldown_resistor',
  '稳压': 'ldo',
  '稳压芯片': 'ldo',
  'ldo': 'ldo',
  'usb转串口': 'usb_uart',
  'usb to serial': 'usb_uart',
  'usb to uart': 'usb_uart',
  'usb_uart': 'usb_uart',
};

/** Numeric value of a spec key, or undefined when absent / non-numeric. */
function numericSpecValue(
  specs: BomRequirement['specs'],
  key: string,
): number | undefined {
  const value = specs?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Requirement capacitance in farads: `capacitanceF`, `capacitanceUf`, or a unit string like `100nF`. */
function requirementCapacitanceFarads(specs: BomRequirement['specs']): number | undefined {
  const farads = numericSpecValue(specs, 'capacitanceF');
  if (farads !== undefined) return farads;
  const microfarads = numericSpecValue(specs, 'capacitanceUf');
  if (microfarads !== undefined) return microfarads * 1e-6;
  const raw = specs?.capacitance;
  if (typeof raw === 'string' && raw.trim().length > 0) return parseCapacitanceFarads(raw);
  return undefined;
}

/** Candidate capacitance in farads: numeric `capacitanceF` or a unit string like `100nF`. */
function candidateCapacitanceFarads(entry: GoldenPartEntry): number | undefined {
  const farads = numericSpecValue(entry.specs, 'capacitanceF');
  if (farads !== undefined) return farads;
  const raw = entry.specs?.capacitance;
  if (typeof raw === 'string' && raw.trim().length > 0) return parseCapacitanceFarads(raw);
  return undefined;
}

/**
 * Tier 1 + Tier 2 hard constraints. A missing spec key on the candidate is tolerated
 * (matching legacy role-branch semantics); a present-but-mismatching key fails.
 */
export function evaluateHardConstraints(
  entry: GoldenPartEntry,
  ctx: EvaluationContext,
): HardConstraintResult {
  const unmet: string[] = [];
  const { req, globalPrefs } = ctx;

  // V1 BGA/WLCSP ban (v1.g005): fine-pitch leadless packages stay out of V1 scope.
  if (!req.preferredLcscId) {
    const pkgName = normalizePackageName(entry.package) ?? entry.package;
    if (/^(BGA|FBGA|TFBGA|UFBGA|WLCSP|CSP)\b/i.test(pkgName)) {
      unmet.push('v1.g005: BGA/WLCSP package forbidden in V1');
    }
  }

  const reqPkgRaw =
    typeof req.preferredPackage === 'string'
      ? req.preferredPackage
      : typeof req.specs?.package === 'string'
        ? req.specs.package
        : undefined;
  const reqPkg = normalizePackageName(reqPkgRaw);
  const candPkg = normalizePackageName(entry.package);
  if (reqPkg && candPkg && !packageMatchesTarget(entry.package, reqPkg)) {
    // DEF-05: descriptive connector package words (e.g. "usb-c-16p-receptacle") are not
    // PCB footprint sizes. For connector-form-factor entries tolerate the mismatch and
    // cross-check the implied pin count (16P -> pins 16) instead. Real footprint names
    // (e.g. "SOD-323" against a "1N4148WS" diode) stay strictly rejected.
    if (reqPkgRaw && descriptiveConnectorMatchesEntry(entry, reqPkgRaw)) {
      if (connectorPinCountContradicts(entry, reqPkgRaw)) {
        unmet.push(
          `package: part "${entry.partKey}" has ${JSON.stringify(specCandidateValue(entry, 'pins'))} pins, requirement "${reqPkgRaw}" implies a different pin count`,
        );
      }
    } else {
      unmet.push(
        `package: part "${entry.partKey}" is ${entry.package}, requirement pins ${reqPkgRaw}`,
      );
    }
  }

  for (const [key, expected] of Object.entries(req.specs ?? {})) {
    if (key === 'package') continue;
    // Numeric keys are compared with tolerance parity below instead of exact equality.
    if (
      key === 'ohms' ||
      key === 'capacitanceF' ||
      key === 'capacitanceUf' ||
      key === 'capacitance' ||
      key === 'pins'
    ) {
      continue;
    }
    const candidate = specCandidateValue(entry, key);
    if (candidate === undefined) continue;
    if (!valuesEqual(candidate, expected as string | number | boolean)) {
      unmet.push(
        `specs.${key}: part "${entry.partKey}" has ${JSON.stringify(candidate)}, requirement expects ${JSON.stringify(expected)}`,
      );
    }
  }

  // Numeric tolerance parity (P1-4): small unit/parse drift must not silently reject.
  const reqOhms = numericSpecValue(req.specs, 'ohms');
  const candOhms = numericSpecValue(entry.specs, 'ohms');
  if (reqOhms !== undefined && candOhms !== undefined && reqOhms > 0) {
    if (Math.abs(candOhms - reqOhms) / Math.max(reqOhms, 1e-9) > 0.05) {
      unmet.push(
        `specs.ohms: part "${entry.partKey}" has ${candOhms}Ω, requirement expects ${reqOhms}Ω (±5% tolerance)`,
      );
    }
  }

  const reqCapF = requirementCapacitanceFarads(req.specs);
  const candCapF = candidateCapacitanceFarads(entry);
  if (reqCapF !== undefined && candCapF !== undefined && reqCapF > 0) {
    if (Math.abs(candCapF - reqCapF) / reqCapF > 0.15) {
      unmet.push(
        `specs.capacitance: part "${entry.partKey}" has ${candCapF}F, requirement expects ${reqCapF}F (±15% tolerance)`,
      );
    }
  }

  // Pin-count parity: explicit req.specs.pins or a count implied by the package word
  // (`HDR-2.54-1x3` -> 3). Only rejects when the candidate's pin count is known.
  const reqPins = numericSpecValue(req.specs, 'pins') ?? parsePinCount(reqPkgRaw ?? '');
  const candPins = numericSpecValue(entry.specs, 'pins');
  if (reqPins !== undefined && candPins !== undefined && reqPins !== candPins) {
    unmet.push(
      `specs.pins: part "${entry.partKey}" has ${candPins} pins, requirement expects ${reqPins}`,
    );
  }

  const reqOrigin = req.origin && req.origin !== 'any' ? req.origin : undefined;
  if (reqOrigin && entry.origin !== reqOrigin) {
    unmet.push(
      `origin: part "${entry.partKey}" is "${entry.origin ?? 'unknown'}", requirement requires "${reqOrigin}"`,
    );
  }

  const candidateFeatures = [...(entry.features ?? [])];
  for (const feature of req.requiredFeatures ?? []) {
    // `usb` and `usb_c` describe the same connector family (P0-2b): a user asking for
    // `usb` must not hard-reject a `usb_c` receptacle.
    const hasFeature =
      candidateFeatures.includes(feature) ||
      (feature === 'usb' && candidateFeatures.includes('usb_c')) ||
      (feature === 'usb_c' && candidateFeatures.includes('usb'));
    if (!hasFeature) {
      unmet.push(`requiredFeature "${feature}" missing on part "${entry.partKey}"`);
    }
  }

  // Mounting preference (P1-4): through_hole vs smd package families.
  if (req.mounting === 'through_hole' || req.mounting === 'smd') {
    const isThroughHole = isThroughHolePackage(entry.package);
    if (req.mounting === 'through_hole' && !isThroughHole) {
      unmet.push(
        `mounting: part "${entry.partKey}" package ${entry.package} is not through_hole`,
      );
    } else if (req.mounting === 'smd' && isThroughHole) {
      unmet.push(
        `mounting: part "${entry.partKey}" package ${entry.package} is through_hole, requirement requires smd`,
      );
    }
  }

  // Gender preference (P1-4): reject when both sides are known and disagree.
  if (
    (req.gender === 'male' || req.gender === 'female') &&
    entry.gender &&
    entry.gender !== req.gender
  ) {
    unmet.push(
      `gender: part "${entry.partKey}" is "${entry.gender}", requirement requires "${req.gender}"`,
    );
  }

  // Required capabilities (P1-4): entries that declare a capabilities map must
  // satisfy every required capability; legacy entries without the map are tolerated.
  if (entry.capabilities) {
    for (const [capKey, expected] of Object.entries(req.requiredCapabilities ?? {})) {
      const candCap = entry.capabilities[capKey];
      if (candCap === undefined) {
        unmet.push(
          `capabilities.${capKey}: part "${entry.partKey}" does not declare capability "${capKey}"`,
        );
      } else if ((expected === true && candCap === false) || !valuesEqual(candCap, expected)) {
        unmet.push(
          `capabilities.${capKey}: part "${entry.partKey}" has ${JSON.stringify(candCap)}, requirement expects ${JSON.stringify(expected)}`,
        );
      }
    }
  }

  if (globalPrefs) {
    for (const avoided of globalPrefs.avoidPackages ?? []) {
      const norm = normalizePackageName(avoided);
      if (norm && packageMatchesTarget(entry.package, norm)) {
        unmet.push(`global.avoidPackages: part "${entry.partKey}" package ${entry.package} is avoided`);
      }
    }

    const globalOrigin = globalPrefs.origin && globalPrefs.origin !== 'any' ? globalPrefs.origin : undefined;
    if (globalOrigin && (!reqOrigin || reqOrigin === globalOrigin) && entry.origin !== globalOrigin) {
      unmet.push(
        `global.origin: part "${entry.partKey}" is "${entry.origin ?? 'unknown'}", global preference requires "${globalOrigin}"`,
      );
    }

    if (isPassiveLike(entry)) {
      const allowed = (globalPrefs.allowedPassivePackages ?? []).map((p) => normalizePackageName(p)).filter(Boolean) as string[];
      if (allowed.length > 0 && !allowed.some((a) => packageMatchesTarget(entry.package, a))) {
        unmet.push(
          `global.allowedPassivePackages: part "${entry.partKey}" package ${entry.package} not in allowed list`,
        );
      }

      const globalPkg = globalPrefs.preferredPassivePackage
        ? normalizePackageName(globalPrefs.preferredPassivePackage)
        : undefined;
      if (globalPkg && !reqPkg && !packageMatchesTarget(entry.package, globalPkg)) {
        unmet.push(
          `global.preferredPassivePackage: part "${entry.partKey}" package ${entry.package} != preferred ${globalPrefs.preferredPassivePackage}`,
        );
      }
    }
  }

  return { ok: unmet.length === 0, unmet };
}

/**
 * Tier-1 association: structural hit (role / alias / category, with no contradicting
 * spec) or full specs compatibility (every required spec key present and matching).
 * Unrelated parts (e.g. a `1N4148WS` diode against an `SOD-323` spec) never associate.
 *
 * DEF-05: role / alias matching is case-insensitive and understands common Chinese /
 * English role synonyms (`"蓝牙mcu"` / `"type-c"` / `"cc下拉电阻"` / `"稳压"` /
 * `"usb转串口"`); descriptive connector package words are tolerated for connector
 * entries instead of counting as spec contradictions.
 */
export function associationReasons(entry: GoldenPartEntry, req: BomRequirement): string[] {
  const reasons: string[] = [];
  const reqSpecs = req.specs ?? {};
  const reqSpecKeys = Object.keys(reqSpecs);

  let fullSpecMatch = reqSpecKeys.length > 0;
  let contradicts = false;
  const matchedSpecKeys: string[] = [];
  for (const key of reqSpecKeys) {
    const candidate = specCandidateValue(entry, key);
    if (candidate === undefined) {
      fullSpecMatch = false;
      continue;
    }
    if (valuesEqual(candidate, reqSpecs[key] as string | number | boolean)) {
      matchedSpecKeys.push(key);
    } else {
      // DEF-05: descriptive connector package words are not footprint sizes — tolerate
      // them on connector-form-factor entries (pin-count cross-check) instead of
      // treating them as contradictions.
      if (
        key === 'package' &&
        descriptiveConnectorMatchesEntry(
          entry,
          typeof reqSpecs[key] === 'string' ? reqSpecs[key] : '',
        ) &&
        !connectorPinCountContradicts(entry, reqSpecs[key] as string)
      ) {
        continue;
      }
      contradicts = true;
    }
  }

  // DEF-05: case-insensitive role / alias matching plus role-synonym resolution.
  const reqRole = (req.role ?? '').trim();
  const reqRoleLower = reqRole.toLowerCase();
  const canonicalRole = ROLE_SYNONYMS[reqRoleLower] ?? reqRole;
  const canonicalRoleLower = canonicalRole.toLowerCase();
  const entryRoles = (entry.roles ?? []).map((r) => r.toLowerCase());
  const entryAliases = (entry.aliases ?? []).map((a) => a.toLowerCase());

  // DEF-05: case-insensitive category comparison — CDFER-derived entries carry
  // capitalized categories ('Resistor') while requirements often say 'resistor'.
  const reqCategory = (req.category ?? '').trim();
  const entryCategory = (entry.category ?? '').trim();
  const categoryMatches =
    reqCategory !== '' && entryCategory.toLowerCase() === reqCategory.toLowerCase();

  const structural =
    entryRoles.includes(reqRoleLower) ||
    entryAliases.includes(reqRoleLower) ||
    entryRoles.includes(canonicalRoleLower) ||
    entryAliases.includes(canonicalRoleLower) ||
    categoryMatches;

  if (structural && !contradicts) {
    if (entryRoles.includes(reqRoleLower)) reasons.push(`role:${req.role}`);
    if (entryAliases.includes(reqRoleLower)) reasons.push(`alias:${req.role}`);
    if (
      canonicalRoleLower !== reqRoleLower &&
      (entryRoles.includes(canonicalRoleLower) || entryAliases.includes(canonicalRoleLower))
    ) {
      reasons.push(`synonym:${req.role}->${canonicalRole}`);
    }
    if (categoryMatches) reasons.push(`category:${req.category}`);
  }

  if (fullSpecMatch) {
    for (const key of matchedSpecKeys) reasons.push(`spec:${key}`);
  }

  return reasons;
}

/** Roles that imply RF (BLE/WiFi) relevance even when `requiredFeatures` is not explicit. */
const RF_IMPLIED_ROLES = new Set(['ble_mcu', 'ble_module', 'ble_soc', 'wifi_ble_mcu']);

function rfRelevantFor(ctx: EvaluationContext): boolean {
  // RF-relevant roles (e.g. ble_mcu / ble_module / ble_soc / wifi_ble_mcu) imply BLE/WiFi
  // involvement even when `requiredFeatures` is not spelled out explicitly.
  if (RF_IMPLIED_ROLES.has(ctx.req.role)) return true;
  // BLE/WiFi mentioned via role or free-text description also counts as RF-relevant.
  const descFeatures = inferFeaturesFromText(`${ctx.req.role} ${ctx.req.description}`);
  return (
    (ctx.req.requiredFeatures ?? []).some((f) =>
      (RF_FEATURE_TAGS as readonly string[]).includes(f),
    ) ||
    descFeatures.some((f) => (RF_FEATURE_TAGS as readonly string[]).includes(f))
  );
}

function scoreEntry(
  entry: GoldenPartEntry,
  ctx: EvaluationContext,
): { score: number; tradeoffs: string[]; warnings: string[] } {
  let score = entry.jlcTierHint === 'basic' ? 10 : 0;
  const tradeoffs: string[] = [];
  const warnings: string[] = [];

  // DFM risk penalty (P1-4): high-risk parts are strongly discouraged with an explicit note.
  if (entry.dfmRisk === 'high') {
    score -= 35;
    warnings.push(
      `DFM warning: "${entry.partKey}" (${entry.lcscId}) has high PCB DFM risk${
        entry.dfmNotes ? `: ${entry.dfmNotes}` : ''
      }`,
    );
  }

  const goals = new Set([
    ...(ctx.req.goals ?? []),
    ...(ctx.globalPrefs?.goals ?? []),
  ]);

  const solderability = entry.solderability ?? 'medium';
  if (goals.has('easy_solder')) {
    score += solderability === 'easy' ? 40 : solderability === 'hard' ? -40 : 0;
  }

  if (goals.has('high_integration')) {
    const integration = entry.integrationLevel ?? 'medium';
    score += integration === 'high' ? 30 : integration === 'medium' ? 10 : -15;
    if ((entry.features ?? []).includes('crystal_less')) score += 15;
    if (entry.formFactor === 'module') score += 10;
    const pkg = normalizePackageName(entry.package);
    if (pkg && SMALL_IC_PACKAGES.has(pkg)) score += 10;
  }

  if (goals.has('low_cost')) {
    score += entry.jlcTierHint === 'basic' ? 20 : -10;
  }
  if (goals.has('jlc_basic_first')) {
    score += entry.jlcTierHint === 'basic' ? 25 : -10;
  }

  if (goals.has('compact')) {
    const pkg = normalizePackageName(entry.package);
    if (pkg && (pkg === '0402' || pkg === '0603' || SMALL_IC_PACKAGES.has(pkg))) {
      score += 15;
    } else if (pkg && LARGE_PACKAGES.has(pkg)) {
      score -= 10;
    }
  }

  if (goals.has('domestic_first')) {
    score += entry.origin === 'domestic' ? 25 : entry.origin === 'international' ? -15 : -5;
  }

  // RF arbitration: pre-certified onboard-antenna modules win unless bare chips allowed.
  if (rfRelevantFor(ctx)) {
    const allowBare = ctx.globalPrefs?.allowBareRfChip === true;
    // `preferModule` is a per-requirement flag (`BomRequirement`), not a global preference.
    const preferModule = ctx.req.preferModule !== false;
    const features = entry.features ?? [];
    const hasRf = features.some((f) => (RF_FEATURE_TAGS as readonly string[]).includes(f));
    if (hasRf || entry.requiresExternalRf) {
      if (entry.requiresExternalRf && !allowBare) {
        score -= 50;
        warnings.push(
          `RF guardrail: "${entry.partKey}" (${entry.lcscId}) is a bare RF part (requiresExternalRf) — antenna matching/network clearance design required; V1 G005 keeps external antenna designs out of auto-layout scope`,
        );
      } else if (entry.requiresExternalRf && allowBare) {
        // Bare chip explicitly allowed: still no silent choice — the RF/antenna design
        // burden and the G005 fence remain, so keep an explicit warning attached.
        warnings.push(
          `RF note: "${entry.partKey}" (${entry.lcscId}) is a bare RF part selected with allowBareRfChip — antenna matching and RF network clearance design are still required; V1 G005 keeps external antenna designs out of auto-layout scope`,
        );
      } else if (
        preferModule &&
        features.includes('onboard_antenna') &&
        features.includes('pre_certified')
      ) {
        score += 50;
      } else if (preferModule && entry.formFactor === 'module') {
        score += 20;
      }
    }
  }

  // Tier 2 vs Tier 1 tradeoff notes.
  const reqPkgRaw =
    typeof ctx.req.preferredPackage === 'string'
      ? ctx.req.preferredPackage
      : typeof ctx.req.specs?.package === 'string'
        ? ctx.req.specs.package
        : undefined;
  const globalPkg = ctx.globalPrefs?.preferredPassivePackage;
  if (
    globalPkg &&
    reqPkgRaw &&
    isPassiveLike(entry) &&
    normalizePackageName(globalPkg) !== normalizePackageName(reqPkgRaw)
  ) {
    tradeoffs.push(
      `global preferredPassivePackage=${globalPkg} overridden by explicit per-part package=${reqPkgRaw} (tier 1 wins)`,
    );
  }
  const reqOrigin = ctx.req.origin && ctx.req.origin !== 'any' ? ctx.req.origin : undefined;
  const globalOrigin = ctx.globalPrefs?.origin;
  if (
    globalOrigin &&
    globalOrigin !== 'any' &&
    reqOrigin &&
    reqOrigin !== globalOrigin &&
    entry.origin &&
    entry.origin !== reqOrigin
  ) {
    tradeoffs.push(
      `global origin=${globalOrigin} overridden by explicit per-part origin=${reqOrigin} (tier 1 wins)`,
    );
  }

  return { score, tradeoffs, warnings };
}

/** Structured electrical specs lifted from a catalog entry's free-form specs record. */
function electricalSpecsFromEntry(entry: GoldenPartEntry): ParsedElectricalSpecs {
  const specs: ParsedElectricalSpecs = {};
  const raw = entry.specs ?? {};
  const num = (key: string): number | undefined => numericSpecValue(raw, key);
  const ohms = num('ohms');
  if (ohms !== undefined) specs.ohms = ohms;
  const capF =
    num('capacitanceF') ??
    (typeof raw.capacitance === 'string' ? parseCapacitanceFarads(raw.capacitance) : undefined);
  if (capF !== undefined) specs.capacitanceF = capF;
  const inductanceH = num('inductanceH');
  if (inductanceH !== undefined) specs.inductanceH = inductanceH;
  const powerW = num('powerW') ?? entry.powerW;
  if (powerW !== undefined) specs.powerW = powerW;
  const voltageV = num('voltageV') ?? entry.voltageV;
  if (voltageV !== undefined) specs.voltageV = voltageV;
  const currentA = num('currentA') ?? entry.currentA;
  if (currentA !== undefined) specs.currentA = currentA;
  const tolerancePct = num('tolerancePct');
  if (tolerancePct !== undefined) specs.tolerancePct = tolerancePct;
  const pins = num('pins');
  if (pins !== undefined) specs.pins = pins;
  const pitchMm = num('pitchMm');
  if (pitchMm !== undefined) specs.pitchMm = pitchMm;
  return specs;
}

/** Build the full structured evaluation for one candidate entry. */
export function evaluateCandidate(
  entry: GoldenPartEntry,
  ctx: EvaluationContext,
  matchedReasons: string[],
  source: 'golden_catalog' | 'parametric_db' | 'live_search' = 'golden_catalog',
): PartEvaluation {
  const hard = evaluateHardConstraints(entry, ctx);
  let { score, tradeoffs, warnings } = scoreEntry(entry, ctx);

  // Structured-association relevance bonus: a direct `role:` hit always outranks a
  // pure `spec:` coincidence, so a genuine USB-C receptacle beats a pin-compatible
  // pin header on `usb-c-*-receptacle` requirements.
  if (matchedReasons.some((r) => r.startsWith('role:'))) score += 40;
  else if (matchedReasons.some((r) => r.startsWith('alias:') || r.startsWith('synonym:'))) score += 30;
  else if (matchedReasons.some((r) => r.startsWith('category:'))) score += 15;

  const matched = [
    ...matchedReasons,
    `tier:${entry.jlcTierHint}`,
    ...(entry.origin ? [`origin:${entry.origin}`] : []),
    ...(entry.features ?? []).map((f) => `feature:${f}`),
  ];

  return {
    lcscId: entry.lcscId,
    partKey: entry.partKey,
    name: entry.value,
    description: entry.description,
    value: entry.value,
    package: entry.package,
    ...(entry.manufacturer ? { manufacturer: entry.manufacturer } : {}),
    jlcTier: entry.jlcTierHint,
    origin: entry.origin ?? 'unknown',
    solderability: entry.solderability ?? classifyPackageSolderability(entry.package, entry.formFactor),
    integrationLevel: entry.integrationLevel ?? 'medium',
    ...(entry.formFactor ? { formFactor: entry.formFactor } : {}),
    requiresExternalRf: entry.requiresExternalRf ?? false,
    features: entry.features ?? [],
    score,
    satisfiesHardConstraints: hard.ok,
    unmetConstraints: hard.unmet,
    matchedReasons: [...new Set(matched)],
    tradeoffs,
    warnings,
    source,
    electricalSpecs: electricalSpecsFromEntry(entry),
    ...(entry.capabilities ? { capabilities: entry.capabilities } : {}),
    ...(entry.gender ? { gender: entry.gender } : {}),
    ...(entry.dfmRisk ? { dfmRisk: entry.dfmRisk } : {}),
    ...(entry.dfmNotes ? { dfmNotes: entry.dfmNotes } : {}),
    ...(entry.recommendedEdgeOrientationDeg
      ? { recommendedEdgeOrientationDeg: entry.recommendedEdgeOrientationDeg }
      : {}),
  };
}

/** Rank all associated golden candidates (best first). */
export function rankGoldenCandidates(
  catalog: GoldenCatalog,
  req: BomRequirement,
  globalPrefs?: BomPreferences,
): PartEvaluation[] {
  const ctx: EvaluationContext = { req, globalPrefs };
  const ranked: Array<{ evaluation: PartEvaluation; order: number }> = [];

  catalog.parts.forEach((entry, order) => {
    const reasons = associationReasons(entry, req);
    if (reasons.length === 0) return;
    ranked.push({ evaluation: evaluateCandidate(entry, ctx, reasons), order });
  });

  ranked.sort((a, b) => {
    if (a.evaluation.satisfiesHardConstraints !== b.evaluation.satisfiesHardConstraints) {
      return a.evaluation.satisfiesHardConstraints ? -1 : 1;
    }
    if (a.evaluation.score !== b.evaluation.score) return b.evaluation.score - a.evaluation.score;
    const tierA = a.evaluation.jlcTier === 'basic' ? 0 : 1;
    const tierB = b.evaluation.jlcTier === 'basic' ? 0 : 1;
    if (tierA !== tierB) return tierA - tierB;
    return a.order - b.order;
  });

  return ranked.map((r) => r.evaluation);
}

/** Highest-scoring golden entry satisfying all hard constraints (or undefined). */
export function findBestGoldenEntry(
  catalog: GoldenCatalog,
  req: BomRequirement,
  globalPrefs?: BomPreferences,
): GoldenPartEntry | undefined {
  for (const evaluation of rankGoldenCandidates(catalog, req, globalPrefs)) {
    if (evaluation.satisfiesHardConstraints) {
      return catalog.parts.find((p) => p.lcscId === evaluation.lcscId && p.partKey === evaluation.partKey);
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// 4. Search & proposal backends
// ---------------------------------------------------------------------------

export interface EffectivePreferences {
  goals: string[];
  preferredPassivePackage?: string;
  allowedPassivePackages?: string[];
  origin?: string;
  avoidPackages?: string[];
  allowBareRfChip?: boolean;
  preferModule?: boolean;
}

export interface SearchPartsInput {
  req: BomRequirement;
  catalog?: GoldenCatalog;
  catalogPath?: string;
  globalPrefs?: BomPreferences;
  client?: LiveLibraryClient;
  source?: 'catalog' | 'local' | 'auto' | 'live';
  limit?: number;
  /**
   * The user/agent's original query text (P0-2a). When provided and non-empty it is
   * forwarded to `buildLiveSearchQuery` so MPN / value tokens ("MAX485ESA+T",
   * "0.1Ω 0805") survive instead of being mangled into generic structured tokens.
   */
  rawQuery?: string;
  /**
   * WP-C2: an already-open local parametric SQLite database. When `source` is
   * `'local'` / `'auto'` its records join the Golden Catalog hits (CDFER commerce
   * metadata included); the caller owns closing it.
   */
  parametricDb?: ParametricPartsDb;
  /** WP-C2: open the default on-disk parametric DB read-only when `parametricDb` is absent. */
  parametricDbPath?: string;
  /** WP-C2: restrict parametric SQL hits to JLCPCB Basic parts. */
  basicOnly?: boolean;
  /** WP-C2: restrict parametric SQL hits to verified-stock (or Golden-only) parts. */
  inStockOnly?: boolean;
}

export interface SearchPartsResult {
  req: BomRequirement;
  source: 'golden_catalog' | 'parametric_db' | 'live_search' | 'mixed';
  candidates: PartEvaluation[];
  appliedPreferences: EffectivePreferences;
  warnings: string[];
}

function extractLcscIdLocal(dev: RawDeviceItem): string | undefined {
  const raw = dev.supplierId || dev.otherProperty?.['Supplier Part'] || undefined;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim().toUpperCase() : undefined;
}

/** Pure filler noise stripped from long raw queries only (never short MPN-bearing queries). */
const RAW_QUERY_FILLER_RE =
  /(我要|使用|带|的|功能|芯片|模块|易于焊接|好焊|手工焊|国产|国内|please|help me|i need|we need)/g;

/**
 * Clean a user/agent raw query for live search (P0-2a): keep MPN & value tokens
 * verbatim ("MAX485ESA+T", "0.1Ω", "100mΩ", "SS34"), map `through_hole` to the
 * LCSC-searchable `直插`, and strip pure Chinese filler noise ONLY when the query is
 * long enough that filler dominates — short queries are returned untouched.
 */
function cleanRawQuery(rawQuery: string): string {
  const mapped = rawQuery
    .replace(/\bthrough[-_ ]?hole\b/gi, '直插')
    .replace(/\bPTH\b/g, '直插');
  if (mapped.length <= 24) return mapped;
  const stripped = mapped.replace(RAW_QUERY_FILLER_RE, ' ').replace(/\s+/g, ' ').trim();
  return stripped.length >= 2 ? stripped : mapped;
}

/** Whether role/category/description text indicates an LDO / linear regulator. */
function isLdoLikeRequirement(req: BomRequirement, specs: BomRequirement['specs']): boolean {
  const haystack = [
    req.description,
    req.role,
    req.category ?? '',
    typeof specs.part === 'string' ? specs.part : '',
    typeof specs.mpn === 'string' ? specs.mpn : '',
  ]
    .filter((v) => v.length > 0)
    .join(' ');
  return (
    /\bldo\b|linear.?reg|ams1117|稳压/i.test(haystack) &&
    !/buck|boost|dc[-_]?dc|step[-_]?down|step[-_]?up|switch|降压|升压/i.test(haystack)
  );
}

function buildLiveSearchQuery(req: BomRequirement, rawQuery?: string): string {
  // P0-2a: when the caller forwards the original query, preserve its MPN / value
  // tokens instead of re-assembling generic structured tokens.
  if (rawQuery !== undefined && rawQuery.trim().length > 0) {
    return cleanRawQuery(rawQuery);
  }
  const specs = req.specs ?? {};
  const tokens: string[] = [];
  if (typeof specs.part === 'string') tokens.push(specs.part);
  if (typeof specs.mpn === 'string') tokens.push(specs.mpn);
  if (typeof specs.capacitance === 'string') tokens.push(specs.capacitance);
  if (typeof specs.ohms === 'number') {
    const ohms = specs.ohms;
    tokens.push(
      ohms >= 1_000_000 ? `${ohms / 1_000_000}M` : ohms >= 1_000 ? `${ohms / 1_000}k` : `${ohms}R`,
    );
  }
  if (typeof specs.outputVoltageV === 'number') {
    // Only LDO/linear-regulator parts get the "XV LDO" query form; buck / boost /
    // DC-DC / switch regulators (e.g. a 24V buck or a TVS diode) must never be
    // turned into "24V LDO".
    if (isLdoLikeRequirement(req, specs)) {
      tokens.push(`${specs.outputVoltageV}V LDO`);
    } else {
      tokens.push(`${specs.outputVoltageV}V`);
    }
  }
  if (typeof specs.color === 'string') tokens.push(`LED ${specs.color}`);
  if (typeof specs.package === 'string') tokens.push(specs.package);
  if (tokens.length > 0) return tokens.join(' ');
  return req.description.slice(0, 60);
}

function inferFormFactor(text: string): PartFormFactor | undefined {
  if (/module|模组|wroom|wifim|wirelm|buletm/i.test(text)) return 'module';
  if (/type-?c|usb[- ]?c|header|hdr|排针|连接器/i.test(text)) return 'connector';
  if (/switch|开关|按键|tactile/i.test(text)) return 'electromechanical';
  if (/sot-|sop-|tssop|tqfp|qfn|to-92|soic|msop|diode|ic\b|芯片|单片机|mcu/i.test(text)) return 'ic';
  return undefined;
}

/** Adapt a live LCSC device into a scorable catalog-shaped entry (no static geometry). */
function liveEntryFromDevice(dev: RawDeviceItem, req: BomRequirement): GoldenPartEntry | null {
  const lcscId = extractLcscIdLocal(dev);
  if (!lcscId || !/^C[0-9]+$/i.test(lcscId) || /^C99\d{6,}$/i.test(lcscId)) return null;

  const text = [dev.name, dev.displayTitle, dev.description, dev.footprintName]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .join(' ');
  // `specs.package` is `string | number | boolean` — only a string value is a usable package.
  const reqSpecPkg = typeof req.specs?.package === 'string' ? req.specs.package : undefined;
  const pkg =
    dev.footprintName ||
    dev.otherProperty?.['Supplier Footprint'] ||
    reqSpecPkg ||
    'UNKNOWN';
  const features = inferFeaturesFromText(text);
  const formFactor = inferFormFactor(text);
  const manufacturer = dev.manufacturer || dev.otherProperty?.['Manufacturer'];
  const jlcClass = dev.otherProperty?.['JLCPCB Part Class'] ?? '';
  const requiresExternalRf =
    features.some((f) => (RF_FEATURE_TAGS as readonly string[]).includes(f)) &&
    !features.includes('onboard_antenna') &&
    !features.includes('pre_certified') &&
    formFactor !== 'module';
  const origin = classifyOrigin(manufacturer, text);

  // P1-4 rich live evaluation: parse structured electrical specs from the device
  // description / otherProperty so hard constraints can verify them numerically.
  const parsedSpecs = parseDeviceDescriptionSpecs(dev.description ?? '', dev.otherProperty);
  const specs: Record<string, string | number | boolean> = {};
  if (parsedSpecs.ohms !== undefined) specs.ohms = parsedSpecs.ohms;
  if (parsedSpecs.capacitanceF !== undefined) specs.capacitanceF = parsedSpecs.capacitanceF;
  if (parsedSpecs.inductanceH !== undefined) specs.inductanceH = parsedSpecs.inductanceH;
  if (parsedSpecs.powerW !== undefined) specs.powerW = parsedSpecs.powerW;
  if (parsedSpecs.voltageV !== undefined) specs.voltageV = parsedSpecs.voltageV;
  if (parsedSpecs.currentA !== undefined) specs.currentA = parsedSpecs.currentA;
  if (parsedSpecs.tolerancePct !== undefined) specs.tolerancePct = parsedSpecs.tolerancePct;
  if (parsedSpecs.pins !== undefined) specs.pins = parsedSpecs.pins;
  if (parsedSpecs.pitchMm !== undefined) specs.pitchMm = parsedSpecs.pitchMm;

  // Gender from descriptive text (P1-4): 排母/母座/female/socket vs 排针/公头/male.
  let gender: 'male' | 'female' | undefined;
  if (/排母|母座|female|socket|receptacle/i.test(text)) gender = 'female';
  else if (/排针|公头|\bmale\b|pin header/i.test(text)) gender = 'male';

  return {
    partKey: lcscId,
    lcscId,
    roles: [],
    description: text || lcscId,
    value: dev.manufacturerId || dev.name || lcscId,
    package: pkg,
    jlcTierHint: /basic/i.test(jlcClass) ? 'basic' : 'extended',
    specs,
    ...(manufacturer ? { manufacturer } : {}),
    ...(origin !== 'unknown' ? { origin } : {}),
    solderability: classifyPackageSolderability(pkg, formFactor),
    integrationLevel: formFactor === 'module' ? 'high' : 'medium',
    ...(formFactor ? { formFactor } : {}),
    requiresExternalRf,
    features,
    ...(gender ? { gender } : {}),
    aliases: [],
  };
}

/** Parse stock / price / datasheet hints out of live device metadata (best effort). */
function liveCommerceMetadata(dev: RawDeviceItem): {
  stock?: number;
  priceUsd?: number;
  datasheetUrl?: string;
} {
  const props = dev.otherProperty ?? {};
  const stockRaw = props['In Stock'] ?? props['Stock'];
  const stock = typeof stockRaw === 'string' ? Number(stockRaw.replace(/[^0-9.]/g, '')) : undefined;
  const priceRaw = props['Price (USD)'] ?? props['Price'];
  const priceUsd =
    typeof priceRaw === 'string'
      ? Number(priceRaw.replace(/[^0-9.]/g, ''))
      : typeof priceRaw === 'number'
        ? priceRaw
        : undefined;
  const datasheetUrl =
    typeof props['Datasheet'] === 'string' && /^https?:\/\//i.test(props['Datasheet'])
      ? props['Datasheet']
      : undefined;
  return {
    ...(stock !== undefined && Number.isFinite(stock) ? { stock } : {}),
    ...(priceUsd !== undefined && Number.isFinite(priceUsd) ? { priceUsd } : {}),
    ...(datasheetUrl ? { datasheetUrl } : {}),
  };
}

/**
 * Evaluate one live LCSC device against a requirement context (adapts the device into a
 * scorable entry, then runs the standard hard-constraint + scoring pipeline). Returns
 * `null` for devices that cannot produce a valid LCSC part id. Shared by `searchParts`
 * live mode and the WP2b resolver so live evaluation never duplicates logic.
 */
export function evaluateLiveDevice(
  dev: RawDeviceItem,
  ctx: EvaluationContext,
  matchedReasons: string[] = ['live_search_keyword'],
): PartEvaluation | null {
  const entry = liveEntryFromDevice(dev, ctx.req);
  if (!entry) return null;
  const evaluation = evaluateCandidate(entry, ctx, matchedReasons, 'live_search');
  const commerce = liveCommerceMetadata(dev);
  if (commerce.stock !== undefined) evaluation.stock = commerce.stock;
  if (commerce.priceUsd !== undefined) evaluation.priceUsd = commerce.priceUsd;
  if (commerce.datasheetUrl !== undefined) evaluation.datasheetUrl = commerce.datasheetUrl;
  return evaluation;
}

function toEffectivePreferences(
  globalPrefs?: BomPreferences,
  preferModule?: boolean,
): EffectivePreferences {
  return {
    goals: globalPrefs?.goals ?? [],
    preferredPassivePackage: globalPrefs?.preferredPassivePackage,
    allowedPassivePackages: globalPrefs?.allowedPassivePackages,
    origin: globalPrefs?.origin,
    avoidPackages: globalPrefs?.avoidPackages,
    allowBareRfChip: globalPrefs?.allowBareRfChip,
    preferModule,
  };
}

// ---------------------------------------------------------------------------
// WP-C2: ParametricPartsDb integration
// ---------------------------------------------------------------------------

/** Outcome of resolving the parametric database for one catalog call. */
export interface ResolvedParametricDb {
  /** The open database, or `undefined` when none applies / exists. */
  db: ParametricPartsDb | undefined;
  /** True when this call opened the database itself and must close it. */
  owned: boolean;
}

/**
 * Resolve the parametric database for one `searchParts` / `proposeBomForSpec` call:
 * - `source: 'catalog'` stays strictly Golden-only and `'live'` stays strictly
 *   live, so both keep their existing semantics (and all existing tests green);
 * - otherwise (`'local'` / `'auto'`) an explicitly passed `parametricDb` wins,
 *   and when absent the default on-disk path is opened read-only (owned).
 */
export function resolveParametricDbForCall(input: {
  parametricDb?: ParametricPartsDb;
  parametricDbPath?: string;
  source?: string;
}): ResolvedParametricDb {
  if (input.source === 'catalog' || input.source === 'live') {
    return { db: undefined, owned: false };
  }
  if (input.parametricDb) {
    return { db: input.parametricDb, owned: false };
  }
  const dbPath = input.parametricDbPath ?? resolveDefaultParametricDbPath();
  if (dbPath !== undefined && existsSync(dbPath)) {
    return { db: ParametricPartsDb.open(dbPath, { readonly: true }), owned: true };
  }
  return { db: undefined, owned: false };
}

/** Capability keys required by a `BomRequirement.requiredCapabilities` record. */
function requiredCapabilityKeys(record: BomRequirement['requiredCapabilities']): string[] {
  if (!record) return [];
  const keys: string[] = [];
  for (const [key, value] of Object.entries(record)) {
    if (key.trim() === '') continue;
    if (typeof value === 'string' && value.trim().toLowerCase() === 'true') {
      keys.push(key);
      continue;
    }
    if (value !== undefined && value !== null && value !== '' && value !== false) keys.push(key);
  }
  return keys;
}

/**
 * Build the structured `ParametricSearchQuery` for one requirement: explicit
 * role / category / mounting / gender / origin (unless `'any'`), global
 * `avoidPackages`, required capabilities, numeric specs (ohms / capacitance /
 * inductance + min power / voltage / current / pin count / pitch), basic-only /
 * in-stock-only flags, the raw query (or requirement description) as FTS text,
 * and a broad recall limit (`max(limit * 3, 25)`).
 */
export function buildParametricSearchQueryForRequirement(input: {
  req: BomRequirement;
  globalPrefs?: BomPreferences;
  rawQuery?: string;
  limit?: number;
  basicOnly?: boolean;
  inStockOnly?: boolean;
}): ParametricSearchQuery {
  const { req, globalPrefs, rawQuery, limit = 10, basicOnly, inStockOnly } = input;
  const specs = req.specs ?? {};
  const query: ParametricSearchQuery = {
    ...(req.role.trim() !== '' ? { role: req.role } : {}),
    ...(req.category ? { category: req.category } : {}),
    ...(req.mounting && req.mounting !== 'any' ? { mounting: req.mounting } : {}),
    ...(req.gender && req.gender !== 'any' ? { gender: req.gender } : {}),
    ...(req.origin && req.origin !== 'any' ? { origin: req.origin } : {}),
    ...(globalPrefs?.avoidPackages?.length ? { avoidPackages: globalPrefs.avoidPackages } : {}),
    ...(requiredCapabilityKeys(req.requiredCapabilities).length > 0
      ? { requiredCapabilities: requiredCapabilityKeys(req.requiredCapabilities) }
      : {}),
    ...(numericSpecValue(specs, 'ohms') !== undefined ? { ohms: numericSpecValue(specs, 'ohms') } : {}),
    ...(requirementCapacitanceFarads(specs) !== undefined
      ? { farads: requirementCapacitanceFarads(specs) }
      : {}),
    ...(numericSpecValue(specs, 'inductanceH') !== undefined
      ? { henrys: numericSpecValue(specs, 'inductanceH') }
      : {}),
    ...(numericSpecValue(specs, 'minPowerW') !== undefined
      ? { minPowerW: numericSpecValue(specs, 'minPowerW') }
      : {}),
    ...(numericSpecValue(specs, 'powerW') !== undefined
      ? { minPowerW: numericSpecValue(specs, 'powerW') }
      : {}),
    ...(numericSpecValue(specs, 'minVoltageV') !== undefined
      ? { minVoltageV: numericSpecValue(specs, 'minVoltageV') }
      : {}),
    ...(numericSpecValue(specs, 'minCurrentA') !== undefined
      ? { minCurrentA: numericSpecValue(specs, 'minCurrentA') }
      : {}),
    ...(numericSpecValue(specs, 'pins') !== undefined ? { pinCount: numericSpecValue(specs, 'pins') } : {}),
    ...(numericSpecValue(specs, 'pitchMm') !== undefined
      ? { pitchMm: numericSpecValue(specs, 'pitchMm') }
      : {}),
    ...(basicOnly === true ? { basicOnly: true } : {}),
    ...(inStockOnly !== false ? { inStockOnly: true } : {}),
    query: rawQuery || req.description,
    limit: Math.max(limit * 3, 25),
  };
  return query;
}

/** Convert one parametric record into a scorable Golden-shaped entry. */
export function parametricRecordToGoldenEntry(rec: ParametricPartRecord): GoldenPartEntry {
  if (rec.goldenEntry) return rec.goldenEntry;
  const capabilities: Record<string, string | number | boolean> = {};
  for (const cap of rec.capabilities) capabilities[cap] = true;
  return {
    partKey: rec.lcscId,
    lcscId: rec.lcscId,
    roles: rec.roles.length > 0 ? rec.roles : rec.role !== null ? [rec.role] : ['part'],
    description: rec.description ?? rec.lcscId,
    value: rec.mpn ?? rec.manufacturer ?? rec.lcscId,
    package: rec.package ?? 'UNKNOWN',
    jlcTierHint: rec.basic === 1 ? 'basic' : 'extended',
    specs: {
      ...(rec.ohms !== null ? { ohms: rec.ohms } : {}),
      ...(rec.farads !== null ? { capacitanceF: rec.farads } : {}),
      ...(rec.henrys !== null ? { inductanceH: rec.henrys } : {}),
      ...(rec.powerW !== null ? { powerW: rec.powerW } : {}),
      ...(rec.voltageV !== null ? { voltageV: rec.voltageV } : {}),
      ...(rec.currentA !== null ? { currentA: rec.currentA } : {}),
      ...(rec.tolerancePct !== null ? { tolerancePct: rec.tolerancePct } : {}),
      ...(rec.pinCount !== null ? { pins: rec.pinCount } : {}),
      ...(rec.pitchMm !== null ? { pitchMm: rec.pitchMm } : {}),
    },
    ...(rec.manufacturer ? { manufacturer: rec.manufacturer } : {}),
    // Lowercase standard categories so `associationReasons` / `isPassiveLike`
    // comparisons against lowercase requirement categories ('resistor') work
    // regardless of the CDFER capitalization ('Resistor').
    ...(rec.category ? { category: rec.category.trim().toLowerCase() } : {}),
    ...(rec.origin === 'domestic' || rec.origin === 'international' ? { origin: rec.origin } : {}),
    ...(Object.keys(capabilities).length > 0 ? { capabilities } : {}),
    ...(rec.gender ? { gender: rec.gender } : {}),
    ...(rec.dfmRisk === 'low' || rec.dfmRisk === 'medium' || rec.dfmRisk === 'high' ? { dfmRisk: rec.dfmRisk } : {}),
    ...(rec.dfmNotes ? { dfmNotes: rec.dfmNotes } : {}),
    ...(rec.recommendedEdgeOrientationDeg
      ? { recommendedEdgeOrientationDeg: rec.recommendedEdgeOrientationDeg }
      : {}),
  };
}

/** Commerce fields lifted from one evaluation onto a merged duplicate. */
function parametricCommerceOf(evaluation: PartEvaluation): {
  stock?: number;
  priceUsd?: number;
  datasheetUrl?: string;
} {
  return {
    ...(evaluation.stock !== undefined ? { stock: evaluation.stock } : {}),
    ...(evaluation.priceUsd !== undefined ? { priceUsd: evaluation.priceUsd } : {}),
    ...(evaluation.datasheetUrl !== undefined ? { datasheetUrl: evaluation.datasheetUrl } : {}),
  };
}

/**
 * Search the parametric database for one requirement and evaluate every hit via
 * the shared hard-constraint + scoring pipeline. When the strict query (narrow
 * FTS text + structured filters) yields fewer than three hits, a relaxed fallback
 * search broadens recall so phrasing mismatches never hide an exact passive value
 * match:
 * - Attempt 1 (strict): `db.search(query)` with the full role / category / FTS /
 *   numeric filters.
 * - Attempt 2 (relaxed, when `hits.length < 3` and narrow filters are present):
 *   the narrow FTS `query` AND the `role` are dropped (`{ ...query, query:
 *   undefined, role: undefined }`). Real callers pass custom role aliases
 *   ('pullup', 'decoupling_cap', 'cc_pulldown_resistor', ...) that CDFER rows
 *   never carry (their inferred roles are the generic 'resistor' / 'capacitor' /
 *   'connector'), so dropping the role lets the structured specs (ohms / farads /
 *   henrys / category / minPowerW / minVoltageV / mounting / gender / pinCount)
 *   always surface the matching CDFER row.
 */
export function searchParametricCandidates(
  db: ParametricPartsDb,
  input: {
    req: BomRequirement;
    globalPrefs?: BomPreferences;
    rawQuery?: string;
    limit?: number;
    basicOnly?: boolean;
    inStockOnly?: boolean;
  },
): PartEvaluation[] {
  const query = buildParametricSearchQueryForRequirement(input);
  const hits = db.search(query);

  const hasNarrowFilters =
    query.ohms !== undefined ||
    query.farads !== undefined ||
    query.henrys !== undefined ||
    query.category !== undefined ||
    query.role !== undefined ||
    query.minPowerW !== undefined ||
    query.minVoltageV !== undefined ||
    query.minCurrentA !== undefined ||
    query.pinCount !== undefined ||
    query.pitchMm !== undefined ||
    query.mounting !== undefined ||
    query.gender !== undefined;
  if (hits.length < 3 && hasNarrowFilters) {
    const relaxedRecords = db.search({ ...query, query: undefined, role: undefined });
    const seen = new Set(hits.map((r) => r.lcscId));
    for (const record of relaxedRecords) {
      if (!seen.has(record.lcscId)) {
        seen.add(record.lcscId);
        hits.push(record);
      }
    }
  }

  const ctx: EvaluationContext = { req: input.req, globalPrefs: input.globalPrefs };
  const evaluations: PartEvaluation[] = [];
  for (const record of hits) {
    const entry = parametricRecordToGoldenEntry(record);
    const reasons = associationReasons(entry, input.req);
    if (reasons.length === 0) continue;
    const evaluation = evaluateCandidate(entry, ctx, reasons, 'parametric_db');
    if (record.stock !== null && record.stock !== undefined) evaluation.stock = record.stock;
    if (record.priceUsd !== null && record.priceUsd !== undefined) {
      evaluation.priceUsd = record.priceUsd;
    }
    if (record.datasheetUrl) evaluation.datasheetUrl = record.datasheetUrl;
    if (record.gender) evaluation.gender = record.gender;
    evaluations.push(evaluation);
  }
  return evaluations;
}

/**
 * Merge Golden and parametric candidates by LCSC id: the higher evaluation score
 * wins, and a surviving Golden hit is enriched with the CDFER commerce metadata
 * (stock / price / datasheet) carried by the parametric side.
 */
function mergeGoldenAndParametric(
  golden: PartEvaluation[],
  parametric: PartEvaluation[],
): PartEvaluation[] {
  const parametricById = new Map<string, PartEvaluation>();
  for (const evaluation of parametric) parametricById.set(evaluation.lcscId, evaluation);

  const merged: PartEvaluation[] = [];
  for (const evaluation of golden) {
    const parametricHit = parametricById.get(evaluation.lcscId);
    if (parametricHit === undefined) {
      merged.push(evaluation);
      continue;
    }
    if (parametricHit.score > evaluation.score) {
      merged.push({ ...parametricHit, ...parametricCommerceOf(evaluation) });
    } else {
      merged.push({ ...evaluation, ...parametricCommerceOf(parametricHit) });
    }
  }
  for (const evaluation of parametric) {
    if (golden.some((g) => g.lcscId === evaluation.lcscId)) continue;
    merged.push(evaluation);
  }
  return merged;
}

/**
 * Search parts for one BOM requirement.
 * - `source: 'catalog'` (or no client): pure golden-catalog search, zero Electron.
 * - `source: 'live'`: live LCSC search only.
 * - `source: 'local'`: Golden + local `ParametricPartsDb` hits; NEVER calls the live
 *   client even when one is passed.
 * - `source: 'auto'`: Golden + local parametric DB first; live `searchDevices`
 *   supplements only when fewer than `min(limit, 3)` local candidates satisfy the
 *   hard constraints (and only when a client is present).
 * Candidates are sorted by hard-constraint satisfaction then score.
 */
export async function searchParts(input: SearchPartsInput): Promise<SearchPartsResult> {
  const {
    req,
    catalog,
    catalogPath,
    globalPrefs,
    client,
    source = 'catalog',
    limit = 10,
    rawQuery,
    parametricDb: inputDb,
    parametricDbPath,
    basicOnly,
    inStockOnly,
  } = input;

  const warnings: string[] = [];
  const ctx: EvaluationContext = { req, globalPrefs };

  const loaded = catalog ?? loadGoldenCatalog(catalogPath);

  const resolvedDb = resolveParametricDbForCall({ parametricDb: inputDb, parametricDbPath, source });
  try {
    // `source: 'live'` searches the live LCSC library only — golden-catalog hits must not
    // leak into the results (no silent mixing of static and live candidates).
    const golden = source === 'live' ? [] : rankGoldenCandidates(loaded, req, globalPrefs);

    // WP-C2: local parametric database hits join the Golden candidates for
    // `'local'` / `'auto'` sources; `'catalog'` / `'live'` stay strictly single-source.
    const parametric =
      (source === 'local' || source === 'auto') && resolvedDb.db
        ? searchParametricCandidates(resolvedDb.db, {
            req,
            globalPrefs,
            rawQuery,
            limit,
            basicOnly,
            inStockOnly,
          })
        : [];

    const localCandidates = mergeGoldenAndParametric(golden, parametric);
    const localSatisfying = localCandidates.filter((c) => c.satisfiesHardConstraints);

    let live: PartEvaluation[] = [];
    let resolvedSource: 'golden_catalog' | 'parametric_db' | 'live_search' | 'mixed' =
      'golden_catalog';

    const wantsLive = source === 'live';
    const needsSupplement =
      source === 'auto' && Boolean(client) && localSatisfying.length < Math.min(limit, 3);

    if (wantsLive && !client) {
      warnings.push('live/auto source requested without a library client; fell back to golden catalog only');
    } else if (source === 'auto' && !client && localSatisfying.length === 0) {
      warnings.push('live/auto source requested without a library client; fell back to golden catalog only');
    }

    if ((wantsLive || needsSupplement) && client && (source === 'live' || needsSupplement || localCandidates.length === 0)) {
      const query = buildLiveSearchQuery(req, rawQuery);
      const devices = await client.searchDevices(query, { itemsOfPage: 20, page: 1 });
      const seen = new Set(localCandidates.map((c) => c.lcscId));
      for (const dev of devices) {
        const evaluation = evaluateLiveDevice(dev, ctx);
        if (!evaluation) continue;
        if (seen.has(evaluation.lcscId)) continue;
        seen.add(evaluation.lcscId);
        live.push(evaluation);
      }
      resolvedSource = localCandidates.length > 0 ? 'mixed' : 'live_search';
    }

    if (live.length === 0) {
      const hasGolden = golden.length > 0;
      const hasParametric = parametric.length > 0;
      resolvedSource = hasGolden && hasParametric ? 'mixed' : hasParametric ? 'parametric_db' : 'golden_catalog';
    }

    const merged = [...localCandidates, ...live].sort((a, b) => {
      if (a.satisfiesHardConstraints !== b.satisfiesHardConstraints) {
        return a.satisfiesHardConstraints ? -1 : 1;
      }
      return b.score - a.score;
    });

    return {
      req,
      source: resolvedSource,
      candidates: merged.slice(0, Math.max(1, limit)),
      appliedPreferences: toEffectivePreferences(globalPrefs, req.preferModule),
      warnings,
    };
  } finally {
    if (resolvedDb.owned) resolvedDb.db?.close();
  }
}

/**
 * Extract common value tokens from free text (P0-2a): `"5.1k"` -> `ohms: 5100`,
 * `"100mΩ"` -> `ohms: 0.1` (unit-parser backed, never `100_000_000`),
 * `"100nF"` -> `capacitance: '100nF'` + `capacitanceF: 1e-7`,
 * `"3.3V LDO"` -> `outputVoltageV: 3.3`, `"1x3"` -> `pins: 3`.
 * `outputVoltageV` is only extracted in an explicit regulator/LDO output context so
 * `"24V TVS"`, `"MP1584 24V buck"` and `"SS34 40V"` never leak an input/rating
 * voltage into the output spec. Package size words (`0603`) are NOT value tokens.
 */
export function extractValueTokens(text: string): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  if (!text) return out;

  // Resistance via the unit parser: `100mΩ` -> 0.1, `10MΩ` -> 1e7, `5.1k` -> 5100.
  const ohms = parseResistanceOhms(text);
  if (ohms !== undefined) out.ohms = ohms;

  // Capacitance: keep the human-readable token plus the parsed farads value.
  const cap = text.match(/\b(\d+(?:\.\d+)?)\s*(nF|uF|pF|μF|uf)\b/i);
  if (cap && cap[1] !== undefined && cap[2] !== undefined) {
    out.capacitance = `${cap[1]}${cap[2].toLowerCase()}`;
  }
  const capacitanceF = parseCapacitanceFarads(text);
  if (capacitanceF !== undefined) out.capacitanceF = capacitanceF;

  // Output voltage ONLY in an explicit regulator/LDO-output context (or an explicit
  // `24V转3.3V` conversion) — never for TVS / buck / diode / protection parts.
  // (CJK alternatives carry no `\b` word boundary in JS regex.)
  const isRegulatorContext = /\bldo\b|稳压|输出/i.test(text);
  const isConversion = /(\d+(?:\.\d+)?)\s*V\s*(?:转|->|→|to)\s*(\d+(?:\.\d+)?)\s*V/i.test(text);
  const isNonOutputContext = /buck|降压|tvs|二极管|diode|肖特基|schottky|保护|boost|升压|输入/i.test(text);
  if ((isRegulatorContext || isConversion) && !isNonOutputContext) {
    const conversion = text.match(
      /(\d+(?:\.\d+)?)\s*V\s*(?:转|->|→|to)\s*(\d+(?:\.\d+)?)\s*V/i,
    );
    if (conversion && conversion[2] !== undefined) {
      out.outputVoltageV = Number(conversion[2]);
    } else {
      const volts = parseVoltageVolts(text);
      if (volts !== undefined) out.outputVoltageV = volts;
    }
  }

  // Pin count when clearly stated (`1x3` -> 3, `16P` -> 16, `3位` -> 3).
  const pins = parsePinCount(text);
  if (pins !== undefined) out.pins = pins;

  const inductanceH = parseInductanceHenrys(text);
  if (inductanceH !== undefined) out.inductanceH = inductanceH;
  const currentA = parseCurrentAmps(text);
  if (currentA !== undefined) out.currentA = currentA;
  const powerW = parsePowerWatts(text);
  if (powerW !== undefined) out.powerW = powerW;
  const tolerancePct = parseTolerancePct(text);
  if (tolerancePct !== undefined) out.tolerancePct = tolerancePct;
  const pitchMm = parsePitchMm(text);
  if (pitchMm !== undefined) out.pitchMm = pitchMm;

  return out;
}

/** Split a free-text query into searchable tokens (latin/digit/CJK runs, length >= 2). */
function tokenizeQueryText(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

/** Token hits of one golden entry against query tokens (value/description/alias/feature/manufacturer). */
function queryTokenHits(entry: GoldenPartEntry, tokens: string[]): string[] {
  if (tokens.length === 0) return [];
  const haystack = [
    entry.value,
    entry.description,
    entry.partKey,
    ...(entry.aliases ?? []),
    ...(entry.features ?? []),
    entry.manufacturer ?? '',
  ]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .join(' ')
    .toLowerCase();
  const hits: string[] = [];
  for (const token of tokens) {
    if (haystack.includes(token)) hits.push(token);
  }
  return [...new Set(hits)];
}

export interface SearchPartsByQueryInput {
  /** Natural-language or keyword query, e.g. `"国产带蓝牙功能的mcu"`, `"0603 5.1k"`, `"易于焊接的稳压芯片"`. */
  query?: string;
  /** Explicit structured role; defaults to the first role detected in `query`. */
  role?: string;
  category?: string;
  preferredPackage?: string;
  origin?: 'domestic' | 'international' | 'any';
  requiredFeatures?: string[];
  goals?: BomSelectionGoal[];
  preferModule?: boolean;
  allowBareRfChip?: boolean;
  catalog?: GoldenCatalog;
  catalogPath?: string;
  client?: LiveLibraryClient;
  source?: 'catalog' | 'local' | 'auto' | 'live';
  limit?: number;
  /** WP-C2: an already-open local parametric SQLite database. */
  parametricDb?: ParametricPartsDb;
  /** WP-C2: open the default on-disk parametric DB read-only when `parametricDb` is absent. */
  parametricDbPath?: string;
  // WP-C2 Plane A structured filters (all optional):
  mounting?: 'smd' | 'through_hole' | 'any';
  gender?: 'male' | 'female' | 'any';
  ohms?: number;
  farads?: number;
  henrys?: number;
  minPowerW?: number;
  minVoltageV?: number;
  minCurrentA?: number;
  pinCount?: number;
  pitchMm?: number;
  requiredCapabilities?: string[];
  avoidPackages?: string[];
  basicOnly?: boolean;
  inStockOnly?: boolean;
}

/**
 * Natural-language / keyword part search (DEF-05) for WP3 `WorkflowManager` and
 * WP4 `wish_search_parts`:
 * - parses the query into goals / origin / preferredPassivePackage / detectedFeatures /
 *   detectedRoles / preferModule / allowBareRfChip via `parseBomPreferencesFromText`, and
 *   extracts common value tokens (`"5.1k"` -> ohms, `"100nF"` -> capacitance,
 *   `"3.3V"` -> outputVoltageV);
 * - explicit input parameters always win over values inferred from the query text;
 * - builds a `BomRequirement` + `BomPreferences` and runs the standard `searchParts`
 *   pipeline, with keyword-match score reinforcement when a query is present;
 * - free-text queries without an explicit structured role get token-based association
 *   (value / description / alias / feature hits) as a supplement.
 */
export async function searchPartsByQuery(
  input: SearchPartsByQueryInput,
): Promise<SearchPartsResult> {
  const {
    query = '',
    role,
    category,
    preferredPackage,
    origin,
    requiredFeatures,
    goals,
    preferModule,
    allowBareRfChip,
    catalog,
    catalogPath,
    client,
    source = 'catalog',
    limit = 10,
    parametricDb,
    parametricDbPath,
    mounting,
    gender,
    ohms,
    farads,
    henrys,
    minPowerW,
    minVoltageV,
    minCurrentA,
    pinCount,
    pitchMm,
    requiredCapabilities: requiredCapabilitiesInput,
    avoidPackages: avoidPackagesInput,
    basicOnly,
    inStockOnly,
  } = input;

  const trimmedQuery = (query ?? '').trim();
  const parsed = parseBomPreferencesFromText(trimmedQuery);
  const valueTokens = trimmedQuery ? extractValueTokens(trimmedQuery) : {};

  // Explicit parameters win over values inferred from the query text.
  const resolvedRole = role ?? parsed.detectedRoles[0];
  // A query like "3P 直插 排母" infers `preferredPassivePackage = 'through_hole'`
  // from the 直插 keyword. That enum value normalizes to `TH` and would otherwise
  // be forwarded as a literal `preferredPackage`/`specs.package` requirement that
  // rejects genuine through-hole parts (e.g. "弯插,P=2.54mm"). With no explicit
  // preferredPackage, keep it as an inferred mounting preference instead.
  const inferredThroughHole =
    preferredPackage === undefined && parsed.preferredPassivePackage === 'through_hole';
  const resolvedPreferredPackage =
    preferredPackage ?? (inferredThroughHole ? undefined : parsed.preferredPassivePackage);
  const resolvedMounting = mounting ?? (inferredThroughHole ? 'through_hole' : undefined);
  const resolvedOrigin = origin ?? parsed.origin;
  // P0-2b: free-text features are NOT promoted to tier-1 hard requiredFeatures
  // blindly. Only an explicit `requiredFeatures` input, or RF features (ble /
  // bluetooth / wifi) detected while the role is MCU / unspecified, keep hard
  // RF relevance; non-RF features (usb / uart / can) score softly instead.
  const rfDetected = parsed.detectedFeatures.filter((f) =>
    (RF_FEATURE_TAGS as readonly string[]).includes(f),
  );
  const resolvedRequiredFeatures =
    requiredFeatures ??
    (rfDetected.length > 0 && (role === undefined || role.toLowerCase() === 'mcu')
      ? rfDetected
      : undefined);
  const resolvedGoals = goals ?? parsed.goals;
  const resolvedPreferModule = preferModule ?? parsed.preferModule;
  const resolvedAllowBareRfChip = allowBareRfChip ?? parsed.allowBareRfChip;

  const description = trimmedQuery || (resolvedRole ?? 'free-text search');
  // WP-C2: structured Plane A filters forwarded onto the requirement (mounting /
  // gender / required capabilities) and its specs (numeric values), so the standard
  // `searchParts` pipeline (and the parametric SQL builder) see them.
  const resolvedRequiredCapabilities: Record<string, string | number | boolean> | undefined =
    requiredCapabilitiesInput && requiredCapabilitiesInput.length > 0
      ? Object.fromEntries(
          requiredCapabilitiesInput.map((cap): [string, boolean] => [cap, true]),
        )
      : undefined;
  const req: BomRequirement = {
    role: resolvedRole ?? description,
    description,
    count: 1,
    ...(category ? { category } : {}),
    ...(resolvedPreferredPackage ? { preferredPackage: resolvedPreferredPackage } : {}),
    ...(resolvedOrigin && resolvedOrigin !== 'any' ? { origin: resolvedOrigin } : {}),
    ...(resolvedRequiredFeatures && resolvedRequiredFeatures.length > 0
      ? { requiredFeatures: resolvedRequiredFeatures }
      : {}),
    ...(resolvedRequiredCapabilities ? { requiredCapabilities: resolvedRequiredCapabilities } : {}),
    ...(resolvedMounting && resolvedMounting !== 'any' ? { mounting: resolvedMounting } : {}),
    ...(gender && gender !== 'any' ? { gender } : {}),
    ...(resolvedPreferModule !== undefined ? { preferModule: resolvedPreferModule } : {}),
    ...(resolvedGoals && resolvedGoals.length > 0 ? { goals: resolvedGoals } : {}),
    specs: {
      ...valueTokens,
      ...(resolvedPreferredPackage ? { package: resolvedPreferredPackage } : {}),
      ...(ohms !== undefined ? { ohms } : {}),
      ...(farads !== undefined ? { capacitanceF: farads } : {}),
      ...(henrys !== undefined ? { inductanceH: henrys } : {}),
      ...(minPowerW !== undefined ? { minPowerW } : {}),
      ...(minVoltageV !== undefined ? { minVoltageV } : {}),
      ...(minCurrentA !== undefined ? { minCurrentA } : {}),
      ...(pinCount !== undefined ? { pins: pinCount } : {}),
      ...(pitchMm !== undefined ? { pitchMm } : {}),
    },
  };

  // WP-C2: avoided packages merge into the global tier-2 hard constraints.
  const resolvedAvoidPackages = [
    ...(parsed.avoidPackages ?? []),
    ...(avoidPackagesInput ?? []),
  ];
  const globalPrefs: BomPreferences = {
    ...(resolvedGoals && resolvedGoals.length > 0 ? { goals: resolvedGoals } : {}),
    ...(resolvedOrigin && resolvedOrigin !== 'any' ? { origin: resolvedOrigin } : {}),
    ...(resolvedAllowBareRfChip !== undefined
      ? { allowBareRfChip: resolvedAllowBareRfChip }
      : {}),
    ...(resolvedAvoidPackages.length > 0 ? { avoidPackages: resolvedAvoidPackages } : {}),
    ...(trimmedQuery ? { naturalLanguageNotes: [trimmedQuery] } : {}),
  };

  const result = await searchParts({
    req,
    catalog,
    catalogPath,
    globalPrefs,
    client,
    source,
    limit,
    ...(parametricDb ? { parametricDb } : {}),
    ...(parametricDbPath ? { parametricDbPath } : {}),
    ...(basicOnly !== undefined ? { basicOnly } : {}),
    ...(inStockOnly !== undefined ? { inStockOnly } : {}),
    ...(trimmedQuery ? { rawQuery: trimmedQuery } : {}),
  });

  // P0-2b: non-RF features inferred from free text (usb / uart / can / ...) give a
  // soft scoring bonus on candidates that carry them instead of hard-rejecting parts
  // whose feature tag differs (e.g. a `usb` wish against a `usb_c` receptacle).
  const softFeatures = parsed.detectedFeatures.filter((f) =>
    !(RF_FEATURE_TAGS as readonly string[]).includes(f),
  );
  if (softFeatures.length > 0) {
    for (const candidate of result.candidates) {
      const matched = softFeatures.filter((f) => (candidate.features ?? []).includes(f));
      if (matched.length === 0) continue;
      candidate.score += 20;
      if (!candidate.matchedReasons.some((r) => r.startsWith('soft_feature:'))) {
        candidate.matchedReasons.push(`soft_feature:${matched.join(',')}`);
      }
    }
  }

  // Free-text queries without an explicit structured role: token-based association
  // (value / description / alias / feature hits) supplements spec-driven golden hits,
  // with a keyword-match score reinforcement for every hit entry. `source: 'live'`
  // NEVER leaks Golden Catalog items into live results (P0-2b).
  if (source !== 'live' && !role && trimmedQuery) {
    const loaded = catalog ?? loadGoldenCatalog(catalogPath);
    const tokens = tokenizeQueryText(trimmedQuery);
    const hitsByKey = new Map<string, string[]>();
    for (const entry of loaded.parts) {
      const hits = queryTokenHits(entry, tokens);
      if (hits.length > 0) hitsByKey.set(`${entry.lcscId}:${entry.partKey}`, hits);
    }
    if (hitsByKey.size > 0) {
      for (const candidate of result.candidates) {
        const hits = hitsByKey.get(`${candidate.lcscId}:${candidate.partKey ?? ''}`);
        if (!hits) continue;
        candidate.score += hits.length * 5;
        if (!candidate.matchedReasons.some((r) => r.startsWith('query_token:'))) {
          candidate.matchedReasons.push(`query_token:${hits.join(',')}`);
        }
      }
      const seenKeys = new Set(
        result.candidates.map((c) => `${c.lcscId}:${c.partKey ?? ''}`),
      );
      const extra: PartEvaluation[] = [];
      for (const entry of loaded.parts) {
        const key = `${entry.lcscId}:${entry.partKey}`;
        if (seenKeys.has(key)) continue;
        const hits = hitsByKey.get(key) ?? [];
        if (hits.length === 0) continue;
        const evaluation = evaluateCandidate(
          entry,
          { req, globalPrefs },
          [`query_token:${hits.join(',')}`],
          'golden_catalog',
        );
        evaluation.score += hits.length * 5;
        extra.push(evaluation);
      }
      if (extra.length > 0) {
        const merged = [...result.candidates, ...extra].sort((a, b) => {
          if (a.satisfiesHardConstraints !== b.satisfiesHardConstraints) {
            return a.satisfiesHardConstraints ? -1 : 1;
          }
          return b.score - a.score;
        });
        result.candidates = merged.slice(0, Math.max(1, limit));
        if (result.source === 'golden_catalog') result.source = 'mixed';
      }
    }
  }

  return result;
}

export interface ProposeBomInput {
  spec: HardwareSpec;
  catalog?: GoldenCatalog;
  catalogPath?: string;
  globalPrefs?: BomPreferences;
  client?: LiveLibraryClient;
  source?: 'catalog' | 'local' | 'auto' | 'live';
  /** WP-C2: an already-open local parametric SQLite database shared across the loop. */
  parametricDb?: ParametricPartsDb;
  /** WP-C2: open the default on-disk parametric DB read-only when `parametricDb` is absent. */
  parametricDbPath?: string;
  topK?: number;
}

export interface BomProposalItem {
  role: string;
  description: string;
  count: number;
  candidates: PartEvaluation[];
}

export interface BomProposalResult {
  projectName: string;
  specSha256: string;
  effectivePreferences: EffectivePreferences;
  conflicts: string[];
  warnings: string[];
  clarificationQuestions: ClarificationQuestion[];
  allHardConstraintsSatisfied: boolean;
  proposals: BomProposalItem[];
  /** WP-E: requirement slots without a fully-resolving proposal candidate (B001). */
  unresolvedSlots?: number;
  /** WP-E: deterministic cost summary across unique SKUs (B009). */
  costSummary?: BomCostSummary;
  /** WP-E: deterministic B001–B009 engineering lint report. */
  lintReport?: BomLintReport;
}

/**
 * Propose Top-K golden/live candidates for every `spec.bomRequirements` item.
 * Items without a fully-satisfying candidate still get the closest
 * `satisfiesHardConstraints: false` candidates with `unmetConstraints` for human/agent decisions.
 */
export async function proposeBomForSpec(input: ProposeBomInput): Promise<BomProposalResult> {
  const {
    spec,
    catalog,
    catalogPath,
    globalPrefs,
    client,
    source = 'catalog',
    topK = 3,
    parametricDb: inputDb,
    parametricDbPath,
  } = input;

  const warnings: string[] = [];
  const needs = analyzeBomNeeds({ spec, prompt: spec.summary });

  // Natural-language / spec-summary extraction already produced effective preferences;
  // fall back to them whenever the caller did not pass explicit global preferences.
  const resolvedGlobalPrefs = globalPrefs ?? needs.effectivePreferences;

  // WP-C2: open the parametric database ONCE for the whole requirement loop (owned
  // only when this call opened it itself) and share it across every `searchParts`.
  const resolvedDb = resolveParametricDbForCall({ parametricDb: inputDb, parametricDbPath, source });

  // Load the Golden Catalog once and share it across search + lint (no duplicate open).
  const loaded = catalog ?? loadGoldenCatalog(catalogPath);

  const proposals: BomProposalItem[] = [];
  let allSatisfied = true;
  let lintReport: BomLintReport;

  try {
    for (const req of spec.bomRequirements) {
      const search = await searchParts({
        req,
        catalog: loaded,
        globalPrefs: resolvedGlobalPrefs,
        client,
        source,
        limit: Math.max(topK, 5),
        ...(resolvedDb.db ? { parametricDb: resolvedDb.db } : {}),
      });
      warnings.push(...search.warnings.map((w) => `[${req.role}] ${w}`));

      const candidates = search.candidates.slice(0, Math.max(1, topK));
      if (candidates.length === 0) {
        warnings.push(`[${req.role}] no golden or live candidate found for this requirement`);
        proposals.push({ role: req.role, description: req.description, count: req.count, candidates: [] });
        allSatisfied = false;
        continue;
      }
      if (!candidates.some((c) => c.satisfiesHardConstraints)) {
        allSatisfied = false;
        warnings.push(
          `[${req.role}] no candidate satisfies all hard constraints; closest options attached with unmetConstraints for human decision`,
        );
      }
      proposals.push({
        role: req.role,
        description: req.description,
        count: req.count,
        candidates,
      });
    }

    // WP-E: deterministic B001–B009 engineering lint on the proposal-stage BOM.
    // Runs inside the try block so the shared parametric DB is still open, and
    // never throws on advisory data (lintReport surfaces structured blockers).
    lintReport = lintBomProposal(spec, proposals, {
      catalog: loaded,
      ...(resolvedDb.db ? { parametricDb: resolvedDb.db } : {}),
      globalPrefs: resolvedGlobalPrefs,
    });
  } finally {
    if (resolvedDb.owned) resolvedDb.db?.close();
  }

  return {
    projectName: spec.projectName,
    specSha256: sha256CanonicalJson(spec),
    effectivePreferences: toEffectivePreferences(resolvedGlobalPrefs),
    conflicts: needs.conflicts,
    warnings,
    clarificationQuestions: needs.clarificationQuestions,
    allHardConstraintsSatisfied: allSatisfied,
    proposals,
    unresolvedSlots: lintReport.unresolvedSlots,
    costSummary: lintReport.costSummary,
    lintReport,
  };
}
