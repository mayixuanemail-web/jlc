/**
 * Deterministic SI unit & parametric parsers for electronic component
 * descriptions (modeled on the yaqwsx/jlcparts normalization approach).
 *
 * Zero external runtime dependencies. Every parser is a pure function that
 * returns `undefined` when no *confident* match exists, so callers can fall
 * back gracefully instead of guessing. Case sensitivity matters:
 * lowercase `m` is milli, uppercase `M` is mega.
 */

export interface ParsedElectricalSpecs {
  /** Resistance in ohms. */
  ohms?: number;
  /** Capacitance in farads. */
  capacitanceF?: number;
  /** Inductance in henrys. */
  inductanceH?: number;
  /** Power in watts. */
  powerW?: number;
  /** Voltage in volts. */
  voltageV?: number;
  /** Current in amps. */
  currentA?: number;
  /** Tolerance in percent. */
  tolerancePct?: number;
  /** Pin count. */
  pins?: number;
  /** Pin pitch in millimeters. */
  pitchMm?: number;
}

// ---------------------------------------------------------------------------
// Resistance (ohms)
// ---------------------------------------------------------------------------

/**
 * Infix notation where the multiplier letter sits between digits:
 * `2R2` -> 2.2, `R100` -> 0.1, `5k1` -> 5100, `1M5` -> 1.5e6.
 * The leading lookbehind keeps part prefixes (`CH32V003`, `LM358R`) out.
 */
const INFIX_R_RE = /(?<![A-Za-z0-9.])(\d{0,6}(?:\.\d+)?)[Rr](\d{1,6}(?:\.\d+)?)(?![\dA-Za-z.])/;
const INFIX_K_RE = /(?<![A-Za-z0-9.])(\d{0,6}(?:\.\d+)?)[Kk](\d{1,6}(?:\.\d+)?)(?![\dA-Za-z.])/;
const INFIX_M_RE = /(?<![A-Za-z0-9.])(\d{0,6}(?:\.\d+)?)M(\d{1,6}(?:\.\d+)?)(?![\dA-Za-z.])/;

/**
 * Prefix notation: number followed by an explicit unit. Compound units
 * (`mΩ`, `kΩ`, `MΩ`, ...) are tried before single letters so that
 * `10MΩ` never degrades into a bare `M` match, and the trailing guard
 * rejects `MHz` / `Mbps` / `MB` / `mA` / `mm` / `mF` / `mH` lookalikes.
 */
const PREFIX_RESISTANCE_RE =
  /(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)\s*(mΩ|mOhm|mohm|mR|kΩ|kOhm|MΩ|MOhm|Ω|Ohm|ohm|M|K|k|R)(?![\dA-Za-z.Ω])/;

/**
 * Parse a resistance value in ohms from free-form text.
 *
 * - `mΩ` / `mOhm` / `mohm` / `mR` are MILLIOhms (`100mΩ` -> 0.1).
 * - `MΩ` / `MOhm` / bare uppercase `M` are MEGOhms (`10MΩ` -> 1e7).
 * - `kΩ` / `kOhm` / `K` / `k` are kiloohms; `Ω` / `Ohm` / `ohm` / `R` are ohms.
 * - Infix notation: `2R2` -> 2.2, `0R1` / `R100` / `R03` -> 0.1 / 0.1 / 0.03,
 *   `5k1` / `4K7` -> 5100 / 4700, `1M5` -> 1.5e6.
 * - Package codes (`0201`, `0603`, `2512`, ...), currents, powers, package
 *   dimensions and clock/bit rates never match.
 */
export function parseResistanceOhms(text: string): number | undefined {
  if (!text) return undefined;

  const infixR = text.match(INFIX_R_RE);
  if (infixR) {
    const intPart = infixR[1] ?? '';
    const fracPart = infixR[2] ?? '';
    const value = parseFloat(`${intPart}.${fracPart}`);
    return Number.isFinite(value) ? value : undefined;
  }
  const infixK = text.match(INFIX_K_RE);
  if (infixK) {
    const value = Number(
      (parseFloat(`${infixK[1] || '0'}.${infixK[2] || '0'}`) * 1_000).toPrecision(12),
    );
    return Number.isFinite(value) ? value : undefined;
  }
  const infixM = text.match(INFIX_M_RE);
  if (infixM) {
    const value = Number(
      (parseFloat(`${infixM[1] || '0'}.${infixM[2] || '0'}`) * 1_000_000).toPrecision(12),
    );
    return Number.isFinite(value) ? value : undefined;
  }

  const prefix = text.match(PREFIX_RESISTANCE_RE);
  if (prefix) {
    const value = parseFloat(prefix[1] ?? '');
    if (!Number.isFinite(value)) return undefined;
    const unit = prefix[2] ?? '';
    let factor: number;
    if (unit.startsWith('m')) factor = 1e-3; // mΩ / mOhm / mohm / mR (milli)
    else if (unit.startsWith('k') || unit.startsWith('K')) factor = 1e3; // kΩ / kOhm / K / k
    else if (unit.startsWith('M')) factor = 1e6; // MΩ / MOhm / M (mega)
    else factor = 1; // Ω / Ohm / ohm / R
    // Sub-units use division so results stay exactly representable (0.1, 1e-7, ...).
    return unit.startsWith('m') ? value / 1000 : value * factor;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Capacitance (farads)
// ---------------------------------------------------------------------------

const CAPACITANCE_RE = /(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)\s*(pF|nF|uF|μF|µF|mF)/i;

/**
 * Parse a capacitance in farads. `pF` (1e-12), `nF` (1e-9), `uF`/`μF`/`µF`
 * (1e-6) and `mF` (1e-3); unit matching is case-insensitive.
 */
export function parseCapacitanceFarads(text: string): number | undefined {
  if (!text) return undefined;
  const match = text.match(CAPACITANCE_RE);
  if (!match) return undefined;
  const value = parseFloat(match[1] ?? '');
  if (!Number.isFinite(value)) return undefined;
  const unit = (match[2] ?? '').toLowerCase();
  // Division keeps results exactly representable (1e-7, 1e-5, ...).
  const factor = unit.startsWith('p')
    ? 1e12
    : unit.startsWith('n')
      ? 1e9
      : unit.startsWith('u') || unit.startsWith('μ') || unit.startsWith('µ')
        ? 1e6
        : 1e3;
  return value / factor;
}

// ---------------------------------------------------------------------------
// Inductance (henrys)
// ---------------------------------------------------------------------------

const INDUCTANCE_RE = /(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)\s*(uH|μH|µH|nH|mH)/i;

/**
 * Parse an inductance in henrys. `nH` (1e-9), `uH`/`μH`/`µH` (1e-6),
 * `mH` (1e-3); unit matching is case-insensitive.
 */
export function parseInductanceHenrys(text: string): number | undefined {
  if (!text) return undefined;
  const match = text.match(INDUCTANCE_RE);
  if (!match) return undefined;
  const value = parseFloat(match[1] ?? '');
  if (!Number.isFinite(value)) return undefined;
  const unit = (match[2] ?? '').toLowerCase();
  // Division keeps results exactly representable (1e-5, 4.7e-5, ...).
  const factor = unit.startsWith('n')
    ? 1e9
    : unit.startsWith('u') || unit.startsWith('μ') || unit.startsWith('µ')
      ? 1e6
      : 1e3;
  return value / factor;
}

// ---------------------------------------------------------------------------
// Power (watts)
// ---------------------------------------------------------------------------

const FRACTION_POWER_RE = /(?<![A-Za-z0-9.])(\d+)\s*\/\s*(\d+)\s*W(?![A-Za-z])/;
const MILLIWATT_RE = /(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)\s*mW(?![A-Za-z])/i;
const WATT_RE = /(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)\s*W(?![A-Za-z0-9])/;

/**
 * Parse a power dissipation in watts. Supports fractional wattages
 * (`1/4W` -> 0.25, `1/16W` -> 0.0625), milliwatts (`250mW` -> 0.25) and
 * plain watts (`1W` -> 1). The leading boundary keeps `W` inside part
 * names (`WROOM`, `SWPA6045S100MT`, `WS2812`) from matching.
 */
export function parsePowerWatts(text: string): number | undefined {
  if (!text) return undefined;

  const fraction = text.match(FRACTION_POWER_RE);
  if (fraction) {
    const numerator = Number(fraction[1]);
    const denominator = Number(fraction[2]);
    if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
      return undefined;
    }
    return numerator / denominator;
  }
  const milli = text.match(MILLIWATT_RE);
  if (milli) {
    const value = parseFloat(milli[1] ?? '');
    return Number.isFinite(value) ? value / 1000 : undefined;
  }
  const watt = text.match(WATT_RE);
  if (watt) {
    const value = parseFloat(watt[1] ?? '');
    return Number.isFinite(value) ? value : undefined;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Voltage (volts)
// ---------------------------------------------------------------------------

const VOLTAGE_RE = /(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)\s*(mV|kV|V)(?![\dA-Za-z])/g;

/**
 * Parse a voltage in volts (`mV` 1e-3, `kV` 1e3, `V` 1). When several
 * voltages appear — e.g. a rating range `4.5V~40V` — the MAXIMUM is
 * returned as the conservative worst-case rating. `CH32V003`-style part
 * prefixes never match because the digit run must not be embedded in
 * alphanumerics and `V` must not be followed by another alphanumeric.
 */
export function parseVoltageVolts(text: string): number | undefined {
  if (!text) return undefined;
  let best: number | undefined;
  for (const match of text.matchAll(VOLTAGE_RE)) {
    const value = parseFloat(match[1] ?? '');
    if (!Number.isFinite(value)) continue;
    const unit = match[2] ?? '';
    const factor = unit === 'kV' ? 1e3 : unit === 'mV' ? 1 / 1000 : 1;
    const scaled = unit === 'mV' ? value / 1000 : value * factor;
    if (best === undefined || scaled > best) best = scaled;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Current (amps)
// ---------------------------------------------------------------------------

const CURRENT_RE =
  /(?:^|[\s:;,(/~@-])(\d+(?:\.\d+)?)\s*(uA|μA|µA|mA|A)(?=$|[\s:;,-/~@]|[^\x00-\x7F])/;

/**
 * Parse a current in amps (`uA`/`μA`/`µA` 1e-6, `mA` 1e-3, `A` 1). The
 * value must sit on a separator boundary so part suffixes such as
 * `1N5819A`, `SMAJ24A` or `T52A` never match.
 */
export function parseCurrentAmps(text: string): number | undefined {
  if (!text) return undefined;
  const match = text.match(CURRENT_RE);
  if (!match) return undefined;
  const value = parseFloat(match[1] ?? '');
  if (!Number.isFinite(value)) return undefined;
  const unit = match[2] ?? '';
  // Division keeps results exactly representable (1e-4, 2.2e-5, ...).
  const factor = unit.startsWith('u') || unit.startsWith('μ') || unit.startsWith('µ')
    ? 1e6
    : unit === 'mA'
      ? 1e3
      : 1;
  return value / factor;
}

// ---------------------------------------------------------------------------
// Tolerance (percent)
// ---------------------------------------------------------------------------

const TOLERANCE_RE = /(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)\s*%(?![A-Za-z])/;

/**
 * Parse a tolerance in percent: `±1%` -> 1, `±20%` -> 20, `1%` -> 1.
 */
export function parseTolerancePct(text: string): number | undefined {
  if (!text) return undefined;
  const match = text.match(TOLERANCE_RE);
  if (!match) return undefined;
  const value = parseFloat(match[1] ?? '');
  return Number.isFinite(value) ? value : undefined;
}

// ---------------------------------------------------------------------------
// Pin count
// ---------------------------------------------------------------------------

/** Matrix form `NxM` / `N*M` (e.g. `1x3`, `2*2p`), decimals and `mm` excluded. */
const PIN_MATRIX_RE = /(?<![A-Za-z0-9.])(\d{1,2})\s*[xX*]\s*(\d{1,2})(?![\d.])(?!mm)/;
/** Suffix form: `16P`, `16PIN`, `6P`. */
const PIN_SUFFIX_RE = /(?<![A-Za-z0-9.])(\d{1,3})\s*P(?:IN)?(?![A-Za-z0-9])/;
/** Chinese suffix form: `3位`, `4针`, `3脚`. */
const PIN_CN_RE = /(?<![A-Za-z0-9.])(\d{1,3})\s*[位针脚]/;

/**
 * Parse a pin count. Matrix form `NxM` (e.g. `1x3` -> 3, `2x4` -> 8,
 * `HDR-2.54-1x3` -> 3) only counts when `N <= 10 && M <= 40` with no
 * decimal point and not followed by `mm`, so `5.0x5.0mm` / `L5.0-W5.0`
 * dimensions are never read as 25 pins. Suffix forms: `16P`, `16PIN`,
 * `6P`, `3位`, `4针`, `3脚`.
 */
export function parsePinCount(text: string): number | undefined {
  if (!text) return undefined;

  const matrix = text.match(PIN_MATRIX_RE);
  if (matrix) {
    const rows = Number(matrix[1]);
    const cols = Number(matrix[2]);
    if (
      Number.isInteger(rows) &&
      Number.isInteger(cols) &&
      rows >= 1 &&
      rows <= 10 &&
      cols >= 1 &&
      cols <= 40
    ) {
      return rows * cols;
    }
  }
  const suffix = text.match(PIN_SUFFIX_RE);
  if (suffix) return Number(suffix[1]);
  const chinese = text.match(PIN_CN_RE);
  if (chinese) return Number(chinese[1]);
  return undefined;
}

/** Parse a bare integer pin count such as the CDFER "Number of Pins" value. */
function parsePlainPinCount(text: string): number | undefined {
  const trimmed = text.trim();
  if (!/^\d{1,3}$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 1 || value > 999) return undefined;
  return value;
}

// ---------------------------------------------------------------------------
// Pitch (mm)
// ---------------------------------------------------------------------------

const PITCH_MM_RE = /(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)\s*mm\b/;
const PITCH_P_RE = /(?<![A-Za-z0-9.])P\s*=?\s*(\d+(?:\.\d+)?)(?![\dA-Za-z])/;

/**
 * Parse a pin pitch in millimeters: `P=2.54mm`, `P2.54`, `2.54mm`,
 * `P=5.08mm`, `P1.27` all resolve to their numeric value.
 */
export function parsePitchMm(text: string): number | undefined {
  if (!text) return undefined;
  const mm = text.match(PITCH_MM_RE);
  if (mm) {
    const value = parseFloat(mm[1] ?? '');
    return Number.isFinite(value) ? value : undefined;
  }
  const prefixed = text.match(PITCH_P_RE);
  if (prefixed) {
    const value = parseFloat(prefixed[1] ?? '');
    return Number.isFinite(value) ? value : undefined;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Device description -> structured specs
// ---------------------------------------------------------------------------

type SpecField = keyof ParsedElectricalSpecs;

const SPEC_KEY_RULES: Array<{
  pattern: RegExp;
  field: SpecField;
  parse: (text: string) => number | undefined;
}> = [
  { pattern: /阻值|电阻值|resistance/, field: 'ohms', parse: parseResistanceOhms },
  { pattern: /电容值|电容|capacitance/, field: 'capacitanceF', parse: parseCapacitanceFarads },
  { pattern: /电感值|电感|inductance/, field: 'inductanceH', parse: parseInductanceHenrys },
  { pattern: /功率|power/, field: 'powerW', parse: parsePowerWatts },
  { pattern: /电压|voltage|vrwm|\bvr\b/, field: 'voltageV', parse: parseVoltageVolts },
  { pattern: /电流|current/, field: 'currentA', parse: parseCurrentAmps },
  { pattern: /精度|公差|tolerance/, field: 'tolerancePct', parse: parseTolerancePct },
  {
    pattern: /引脚数|引脚|针数|插孔|pins/,
    field: 'pins',
    parse: (text) => parsePinCount(text) ?? parsePlainPinCount(text),
  },
  { pattern: /间距|pitch/, field: 'pitchMm', parse: parsePitchMm },
];

/**
 * Apply the first matching key rule to a KV value. First key wins per field:
 * once a field is populated, later keys mapping to the same field are ignored.
 */
function applySpecKey(specs: ParsedElectricalSpecs, key: string, value: unknown): void {
  const text = typeof value === 'string' ? value : value == null ? undefined : String(value);
  if (text === undefined) return;
  const lowerKey = key.toLowerCase();
  for (const rule of SPEC_KEY_RULES) {
    if (rule.pattern.test(lowerKey)) {
      if (specs[rule.field] === undefined) {
        const parsed = rule.parse(text);
        if (parsed !== undefined) specs[rule.field] = parsed;
      }
      return;
    }
  }
}

/** Parse a `key:value` description (lceda-pro Chinese `;`-separated KV form). */
function applyDescriptionKv(specs: ParsedElectricalSpecs, description: string): void {
  const segments = description.split(/[;；\n]/);
  for (const segment of segments) {
    const separatorIndex = segment.search(/[:：]/);
    if (separatorIndex < 1) continue; // no usable key:value pair
    const key = segment.slice(0, separatorIndex).trim();
    const value = segment.slice(separatorIndex + 1).trim();
    if (!key || !value) continue;
    applySpecKey(specs, key, value);
  }
}

/** Scan free text with the unit parsers, filling only missing fields. */
function applyFallbackScan(specs: ParsedElectricalSpecs, texts: string[]): void {
  const fill = (parse: (text: string) => number | undefined, pick: keyof ParsedElectricalSpecs) => {
    if (specs[pick] !== undefined) return;
    for (const text of texts) {
      const value = parse(text);
      if (value !== undefined) {
        specs[pick] = value;
        return;
      }
    }
  };
  fill(parseResistanceOhms, 'ohms');
  fill(parseCapacitanceFarads, 'capacitanceF');
  fill(parseInductanceHenrys, 'inductanceH');
  fill(parsePowerWatts, 'powerW');
  fill(parseVoltageVolts, 'voltageV');
  fill(parseCurrentAmps, 'currentA');
  fill(parseTolerancePct, 'tolerancePct');
  fill(parsePinCount, 'pins');
  fill(parsePitchMm, 'pitchMm');
}

/**
 * Parse structured electrical specs out of a device description.
 *
 * Three sources are consulted in order:
 *   1. CDFER-style JSON `attributes` object (`rawAttributesJson`), keys such
 *      as `Resistance`, `Power(Watts)`, `Voltage Rating`, `Number of Pins`.
 *   2. lceda-pro Chinese (or English) semicolon-separated `key:value`
 *      description, e.g. `阻值:30.1Ω;精度:±1%;功率:250mW`.
 *   3. Fallback scanning of the description and relevant `otherProperty`
 *      string values with the individual unit parsers.
 *
 * First key wins within a source; later sources only fill missing fields.
 */
export function parseDeviceDescriptionSpecs(
  description: string,
  otherProperty?: Record<string, unknown>,
  rawAttributesJson?: string,
): ParsedElectricalSpecs {
  const specs: ParsedElectricalSpecs = {};

  if (typeof rawAttributesJson === 'string' && rawAttributesJson !== '') {
    try {
      const parsed = JSON.parse(rawAttributesJson) as unknown;
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          applySpecKey(specs, key, value);
        }
      }
    } catch {
      // Malformed attributes JSON is simply ignored (fallback sources remain).
    }
  }

  if (description !== '') {
    applyDescriptionKv(specs, description);
  }

  const fallbackTexts: string[] = [];
  if (description !== '') fallbackTexts.push(description);
  if (otherProperty !== undefined) {
    for (const value of Object.values(otherProperty)) {
      if (typeof value === 'string' && value !== '') fallbackTexts.push(value);
    }
  }
  applyFallbackScan(specs, fallbackTexts);

  return specs;
}

// ---------------------------------------------------------------------------
// MPN packaging suffix stripping
// ---------------------------------------------------------------------------

/**
 * Strip MPN packaging suffixes and return deduplicated search stems in
 * descending specificity: the full MPN, an intermediate form (core part
 * number plus its alpha package code, with separator-delimited packaging
 * tokens such as `+T`, `-L`, `/TR`, `_A/I` removed), and the bare
 * digit-terminated core part number.
 *
 * Examples:
 *   `MAX485ESA+T`     -> ["MAX485ESA+T", "MAX485ESA", "MAX485"]
 *   `SP3485EN-L/TR`   -> ["SP3485EN-L/TR", "SP3485EN", "SP3485"]
 *   `SMAJ24CAHE3_A/I` -> ["SMAJ24CAHE3_A/I", "SMAJ24CA", "SMAJ24"]
 */
export function stripMpnPackagingSuffix(mpn: string): string[] {
  const trimmed = mpn.trim();
  if (trimmed === '') return [];
  if (!/[0-9]/.test(trimmed)) return [trimmed];

  const stems: string[] = [trimmed];
  let current = trimmed;

  // Pass 1: strip trailing packaging tokens — separator-delimited chunks
  // (`+T`, `-L`, `/TR`, `_A/I`), the TI-style single trailing `R`
  // (tape & reel), and short attached chunks containing digits (`HE3`).
  let stripped = true;
  while (stripped) {
    stripped = false;
    const sepChunk = current.match(/[-+/_][A-Za-z]{1,4}$/);
    if (sepChunk && sepChunk[0] !== undefined) {
      current = current.slice(0, current.length - sepChunk[0].length);
      stripped = true;
      continue;
    }
    if (current.length > 1 && /R$/i.test(current)) {
      current = current.slice(0, -1);
      stripped = true;
      continue;
    }
    const attached = current.match(/[A-Za-z][A-Za-z0-9]{0,2}$/);
    if (attached && attached[0] !== undefined && /[0-9]/.test(attached[0] ?? '')) {
      const remainder = current.slice(0, current.length - (attached[0]?.length ?? 0));
      if (remainder !== '' && /[0-9]/.test(remainder)) {
        current = remainder;
        stripped = true;
      }
    }
  }
  if (current !== trimmed) stems.push(current);

  // Pass 2: strip the trailing alpha suffix (`ESA`, `EN`, `BIDCN`, `CA`)
  // down to the digit-terminated core part number (letter prefixes such as
  // `MAX`, `SP`, `MP`, `INA`, `SMAJ` are preserved).
  const coreMatch = current.match(/^([A-Za-z]*[0-9]+)([A-Za-z]+)$/);
  const core = coreMatch?.[1];
  if (core !== undefined && core !== '') {
    stems.push(core);
  }

  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const stem of stems) {
    if (!seen.has(stem)) {
      seen.add(stem);
      deduped.push(stem);
    }
  }
  return deduped;
}
