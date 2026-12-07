/**
 * WP-E Gate-1 deterministic BOM engineering linter tests (rules B001–B009).
 *
 * Direct positive + negative tests for every rule using realistic S0 / P04 /
 * P05 / P06 / P07 / P08 / P09 / P10 scenarios, plus integration checks that
 * `proposeBomForSpec` and `resolveBomFromSpec` populate `lintReport` &
 * `costSummary`.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HardwareSpec, LockedPart, BomLock, BomPreferences } from '@jlc/ir';
import { HardwareSpecSchema } from '@jlc/ir';
import { describe, expect, it } from 'vitest';
import {
  lintBomProposal,
  lintLockedBom,
  loadGoldenCatalog,
  proposeBomForSpec,
  resolveBomFromSpec,
  ParametricPartsDb,
  type BomLintReport,
  type LiveLibraryClient,
  type PartEvaluation,
} from '../src/index.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type EvalOverrides = Partial<PartEvaluation> & { lcscId: string };

/** Minimal realistic `PartEvaluation` for linter tests. */
function makeEval(overrides: EvalOverrides): PartEvaluation {
  const base: PartEvaluation = {
    lcscId: overrides.lcscId,
    partKey: overrides.partKey ?? overrides.lcscId.toLowerCase(),
    name: overrides.name ?? `Part-${overrides.lcscId}`,
    description: overrides.description ?? `${overrides.lcscId} part`,
    value: overrides.value ?? `VAL-${overrides.lcscId}`,
    package: overrides.package ?? '0603',
    jlcTier: overrides.jlcTier ?? 'extended',
    origin: overrides.origin ?? 'unknown',
    solderability: overrides.solderability ?? 'medium',
    integrationLevel: overrides.integrationLevel ?? 'medium',
    requiresExternalRf: overrides.requiresExternalRf ?? false,
    features: overrides.features ?? [],
    score: overrides.score ?? 0,
    satisfiesHardConstraints: overrides.satisfiesHardConstraints ?? true,
    unmetConstraints: overrides.unmetConstraints ?? [],
    matchedReasons: overrides.matchedReasons ?? [],
    tradeoffs: overrides.tradeoffs ?? [],
    warnings: overrides.warnings ?? [],
    source: overrides.source ?? 'golden_catalog',
    electricalSpecs: overrides.electricalSpecs,
    ...(overrides.capabilities !== undefined ? { capabilities: overrides.capabilities } : {}),
    ...(overrides.gender !== undefined ? { gender: overrides.gender } : {}),
    ...(overrides.dfmRisk !== undefined ? { dfmRisk: overrides.dfmRisk } : {}),
    ...(overrides.dfmNotes !== undefined ? { dfmNotes: overrides.dfmNotes } : {}),
    ...(overrides.stock !== undefined ? { stock: overrides.stock } : {}),
    ...(overrides.priceUsd !== undefined ? { priceUsd: overrides.priceUsd } : {}),
  };
  return base;
}

/** Minimal `BomProposalItem` wrapper around one or more evaluations. */
function makeProposal(role: string, evals: PartEvaluation[], count = 1) {
  return { role, description: `${role} requirement`, count, candidates: evals };
}

/** Locked-part factory for locked-BOM lint tests. */
function makeLockedPart(overrides: Partial<LockedPart> & { partKey: string; lcscId: string }): LockedPart {
  return {
    partKey: overrides.partKey,
    lcscId: overrides.lcscId,
    deviceUuid: `dev-${overrides.lcscId}`,
    symbolUuid: `sym-${overrides.lcscId}`,
    footprintUuid: `fp-${overrides.lcscId}`,
    jlcTier: overrides.jlcTier ?? 'extended',
    value: overrides.value ?? `VAL-${overrides.lcscId}`,
    package: overrides.package ?? 'SMD',
    pins:
      overrides.pins ??
      ([
        { number: '1', name: '1', electricalType: 'unspecified' },
      ] as LockedPart['pins']),
    footprintBboxMil: {
      minX: -50,
      minY: -30,
      maxX: 50,
      maxY: 30,
    },
    verifiedAt: overrides.verifiedAt ?? '2026-12-05T00:00:00.000Z',
    ...(overrides.dfmWarnings !== undefined ? { dfmWarnings: overrides.dfmWarnings } : {}),
  };
}

type SpecRequirementInput = {
  role: string;
  description: string;
} & Partial<{
  count: number;
  specs: Record<string, string | number | boolean>;
  gender: 'male' | 'female' | 'any';
  mounting: 'smd' | 'through_hole' | 'any';
  requiredCapabilities: Record<string, string | number | boolean>;
}>;

/** Realistic S0-style spec (24V industrial rail by default). */
function makeSpec(
  requirements: SpecRequirementInput[],
  opts: { maxVoltageV?: number; globalPrefs?: BomPreferences } = {},
): HardwareSpec {
  const maxVoltageV = opts.maxVoltageV ?? 24;
  return HardwareSpecSchema.parse({
    projectName: 'wp-e-lint-test',
    title: 'WP-E BOM linter test',
    summary: 'Deterministic B001-B009 engineering lint scenarios',
    estimatedComponentCount: Math.max(
      requirements.reduce((sum, r) => sum + (r.count ?? 1), 0),
      1,
    ),
    maxVoltageV: maxVoltageV,
    isAcMains: false,
    board: { layers: 2, widthMm: 50, heightMm: 30 },
    powerRails: [
      { name: 'VIN', nominalVoltageV: maxVoltageV, maxCurrentMa: 2000, source: 'input' },
      { name: 'GND', nominalVoltageV: 0, maxCurrentMa: 2000, source: 'ground' },
    ],
    bomRequirements: requirements.map((r) => ({
      role: r.role,
      description: r.description,
      count: r.count ?? 1,
      ...(r.specs ? { specs: r.specs } : {}),
      ...(r.gender ? { gender: r.gender } : {}),
      ...(r.mounting ? { mounting: r.mounting } : {}),
      ...(r.requiredCapabilities
        ? { requiredCapabilities: r.requiredCapabilities }
        : {}),
    })),
    ...(opts.globalPrefs ? { bomPreferences: opts.globalPrefs } : {}),
  });
}

/** Issues of one rule code from a report. */
function issuesOf(report: BomLintReport, code: string) {
  return report.issues.filter((issue) => issue.code === code);
}

/** Build a locked BOM around one part binding (or none). */
function makeLockedBom(
  parts: LockedPart[],
  bindings: Array<{ reqId: string; role: string; count: number; partKey: string; lcscId: string }>,
): BomLock {
  return {
    schemaVersion: '1.0.0',
    projectName: 'wp-e-lint-test',
    specSha256: 'a'.repeat(64),
    parts,
    requirementBindings: bindings,
  };
}

// ---------------------------------------------------------------------------
// B001 — 100% requirement coverage
// ---------------------------------------------------------------------------

describe('B001 requirement coverage', () => {
  it('flags a requirement with no proposal at all (proposal mode)', () => {
    const spec = makeSpec([
      { role: 'mcu', description: 'RISC-V MCU' },
      { role: 'led', description: 'status LED' },
    ]);
    const report = lintBomProposal(spec, [makeProposal('mcu', [makeEval({ lcscId: 'C5187096' })])]);

    const b001 = issuesOf(report, 'B001');
    expect(b001).toHaveLength(1);
    expect(b001[0]?.severity).toBe('error');
    expect(b001[0]?.role).toBe('led');
    expect(report.unresolvedSlots).toBe(1);
    expect(report.ok).toBe(false);
  });

  it('flags a proposal whose candidates all violate hard constraints', () => {
    const spec = makeSpec([{ role: 'mcu', description: 'RISC-V MCU' }]);
    const report = lintBomProposal(spec, [
      makeProposal('mcu', [
        makeEval({
          lcscId: 'C5187096',
          satisfiesHardConstraints: false,
          unmetConstraints: ['origin: part is "unknown", requirement requires "domestic"'],
        }),
      ]),
    ]);

    const b001 = issuesOf(report, 'B001');
    expect(b001).toHaveLength(1);
    expect(b001[0]?.severity).toBe('error');
    expect(b001[0]?.suggestion).toContain('hard constraints');
    expect(report.unresolvedSlots).toBe(1);
  });

  it('flags a missing requirementBinding in a locked BOM (locked mode)', () => {
    const spec = makeSpec([
      { role: 'mcu', description: 'RISC-V MCU' },
      { role: 'decoupling_cap', description: '100nF decoupling capacitor' },
    ]);
    const part = makeLockedPart({ partKey: 'mcu', lcscId: 'C5187096' });
    const bomLock = makeLockedBom([part], [
      { reqId: 'mcu#1', role: 'mcu', count: 1, partKey: 'mcu', lcscId: 'C5187096' },
    ]);

    const report = lintLockedBom(spec, bomLock);
    const b001 = issuesOf(report, 'B001');
    expect(b001).toHaveLength(1);
    expect(b001[0]?.severity).toBe('error');
    expect(b001[0]?.reqId).toBe('decoupling_cap#2');
    expect(report.unresolvedSlots).toBe(1);
  });

  it('flags a locked BOM without requirementBindings and with zero parts', () => {
    const spec = makeSpec([{ role: 'mcu', description: 'RISC-V MCU' }]);
    const noBindings = makeLockedBom(
      [makeLockedPart({ partKey: 'mcu', lcscId: 'C5187096' })],
      [],
    );
    const noBindingsReport = lintLockedBom(spec, noBindings);
    expect(issuesOf(noBindingsReport, 'B001').map((i) => i.message)).toContain(
      'Locked BOM has no requirementBindings; 100% requirement coverage cannot be verified',
    );

    const emptyParts = makeLockedBom([], []);
    const emptyPartsReport = lintLockedBom(spec, emptyParts);
    expect(issuesOf(emptyPartsReport, 'B001').map((i) => i.message)).toContain(
      'Locked BOM has zero parts; requirements cannot be covered',
    );
    expect(emptyPartsReport.unresolvedSlots).toBe(1);
  });

  it('flags a requirementBinding referencing an unknown partKey', () => {
    const spec = makeSpec([{ role: 'mcu', description: 'RISC-V MCU' }]);
    const bomLock = makeLockedBom(
      [makeLockedPart({ partKey: 'mcu', lcscId: 'C5187096' })],
      [
        { reqId: 'mcu#1', role: 'mcu', count: 1, partKey: 'ghost-part', lcscId: 'C5187096' },
      ],
    );
    const report = lintLockedBom(spec, bomLock);
    const b001 = issuesOf(report, 'B001');
    expect(b001.some((i) => i.partKey === 'ghost-part')).toBe(true);
    expect(report.unresolvedSlots).toBe(1);
  });

  it('passes when every requirement is covered (both modes)', () => {
    const spec = makeSpec([{ role: 'mcu', description: 'RISC-V MCU' }]);
    const proposalReport = lintBomProposal(spec, [
      makeProposal('mcu', [makeEval({ lcscId: 'C5187096', satisfiesHardConstraints: true })]),
    ]);
    expect(issuesOf(proposalReport, 'B001')).toHaveLength(0);
    expect(proposalReport.unresolvedSlots).toBe(0);

    const bomLock = makeLockedBom(
      [makeLockedPart({ partKey: 'mcu', lcscId: 'C5187096' })],
      [{ reqId: 'mcu#1', role: 'mcu', count: 1, partKey: 'mcu', lcscId: 'C5187096' }],
    );
    const lockedReport = lintLockedBom(spec, bomLock);
    expect(issuesOf(lockedReport, 'B001')).toHaveLength(0);
    expect(lockedReport.unresolvedSlots).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// B002 — voltage derating & industrial rail safety
// ---------------------------------------------------------------------------

describe('B002 voltage derating & rail safety', () => {
  const bulkCapEval = (voltageV: number, extra?: Partial<PartEvaluation>) =>
    makeEval({
      lcscId: 'C15850',
      description: `bulk input filter capacitor ${voltageV}V 470uF`,
      package: '0805',
      electricalSpecs: { capacitanceF: 470e-6, voltageV },
      ...extra,
    });

  it('errors when a 10V bulk cap sits on a 24V rail', () => {
    const spec = makeSpec([
      { role: 'bulk_cap', description: 'bulk input filter capacitor 10V 470uF', specs: { voltageV: 10 } },
    ]);
    const report = lintBomProposal(spec, [makeProposal('bulk_cap', [bulkCapEval(10)])]);
    const b002Errors = issuesOf(report, 'B002').filter((i) => i.severity === 'error');
    expect(b002Errors).toHaveLength(1);
    expect(b002Errors[0]?.suggestion).toContain('36V');
  });

  it('warns when a 25V bulk cap gives less than 1.5x derating on a 24V rail', () => {
    const spec = makeSpec([
      { role: 'bulk_cap', description: 'bulk input filter capacitor 25V 470uF', specs: { voltageV: 25 } },
    ]);
    const report = lintBomProposal(spec, [makeProposal('bulk_cap', [bulkCapEval(25)])]);
    const b002 = issuesOf(report, 'B002');
    expect(b002.some((i) => i.severity === 'warning' && i.message.includes('1.5x'))).toBe(true);
    expect(b002.some((i) => i.severity === 'error')).toBe(false);
  });

  it('passes a 50V bulk cap on a 5V rail (comfortable derating)', () => {
    const spec = makeSpec(
      [{ role: 'bulk_cap', description: 'bulk input filter capacitor 50V 470uF' }],
      { maxVoltageV: 5 },
    );
    const report = lintBomProposal(spec, [makeProposal('bulk_cap', [bulkCapEval(50)])]);
    expect(issuesOf(report, 'B002')).toHaveLength(0);
  });

  it('warns about an LDO on a 24V rail without a buck converter', () => {
    const spec = makeSpec([
      { role: 'ldo_3v3', description: 'AMS1117-3.3 3.3V LDO regulator' },
    ]);
    const report = lintBomProposal(spec, [
      makeProposal('ldo_3v3', [
        makeEval({
          lcscId: 'C6186',
          description: 'AMS1117-3.3 1A 3.3V fixed output LDO regulator SOT-223',
          package: 'SOT-223',
        }),
      ]),
    ]);
    const b002 = issuesOf(report, 'B002');
    expect(b002.some((i) => i.message.includes('LDO') && i.message.includes('buck'))).toBe(true);
    expect(b002.some((i) => i.severity === 'warning')).toBe(true);
  });

  it('warns about missing TVS protection on an 18V+ rail and clears when present', () => {
    const spec = makeSpec([{ role: 'input_protection', description: 'input protection diode' }], { maxVoltageV: 24 });
    const withoutTvs = lintBomProposal(spec, [
      makeProposal('input_protection', [
        makeEval({
          lcscId: 'C19077579',
          description: 'SMBJ24CA 24V bidirectional TVS diode SMB DO-214AA',
          package: 'SMB',
        }),
      ]),
    ]);
    // The TVS part itself satisfies protection; only the LDO warning may appear.
    expect(withoutTvs.issues.some((i) => i.code === 'B002' && i.message.includes('lacks TVS'))).toBe(false);

    const noProtection = lintBomProposal(spec, [
      makeProposal('input_protection', [
        makeEval({ lcscId: 'C12345', description: 'ferrite bead on input', package: '0603' }),
      ]),
    ]);
    expect(
      noProtection.issues.some(
        (i) => i.code === 'B002' && i.message.includes('lacks TVS') && i.severity === 'warning',
      ),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// B003 — current-sense / shunt power rating
// ---------------------------------------------------------------------------

describe('B003 shunt power rating', () => {
  it('errors on a 0.1 ohm 0402 shunt without a power rating', () => {
    const spec = makeSpec([
      {
        role: 'current_sense_shunt',
        description: '0.1 ohm current sense shunt resistor',
        specs: { ohms: 0.1 },
      },
    ]);
    const report = lintBomProposal(spec, [
      makeProposal('current_sense_shunt', [
        makeEval({
          lcscId: 'C25076',
          description: '0.1 ohm 1% 0402 thick-film resistor',
          package: '0402',
          electricalSpecs: { ohms: 0.1 },
        }),
      ]),
    ]);
    const b003 = issuesOf(report, 'B003');
    expect(b003).toHaveLength(1);
    expect(b003[0]?.severity).toBe('error');
    expect(b003[0]?.suggestion).toContain('C25334');
  });

  it('errors on a 0.1 ohm 0603 shunt rated below 0.25W', () => {
    const spec = makeSpec([
      {
        role: 'shunt',
        description: '0.1 ohm shunt 采样电阻',
        specs: { ohms: 0.1 },
      },
    ]);
    const report = lintBomProposal(spec, [
      makeProposal('shunt', [
        makeEval({
          lcscId: 'C22787',
          description: '0.1 ohm 1% 125mW 0603 shunt resistor',
          package: '0603',
          electricalSpecs: { ohms: 0.1, powerW: 0.125 },
        }),
      ]),
    ]);
    const b003 = issuesOf(report, 'B003');
    expect(b003).toHaveLength(1);
    expect(b003[0]?.severity).toBe('error');
  });

  it('passes a 1206 0.25W shunt such as C25334', () => {
    const spec = makeSpec([
      {
        role: 'current_sense_shunt',
        description: '0.1 ohm 1% 250mW 1206 current-sense shunt resistor',
        specs: { ohms: 0.1 },
      },
    ]);
    const report = lintBomProposal(spec, [
      makeProposal('current_sense_shunt', [
        makeEval({
          lcscId: 'C25334',
          description: '0.1 ohm 1% 250mW 1206 current-sense shunt resistor',
          package: '1206',
          electricalSpecs: { ohms: 0.1, powerW: 0.25 },
        }),
      ]),
    ]);
    expect(issuesOf(report, 'B003')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// B004 — connector gender, mounting & pin-count parity
// ---------------------------------------------------------------------------

describe('B004 connector parity', () => {
  it('errors on gender conflict (female requirement vs male part)', () => {
    const spec = makeSpec([
      { role: 'output_header', description: '2.54mm 1x4 female header socket', gender: 'female' },
    ]);
    const report = lintBomProposal(spec, [
      makeProposal('output_header', [
        makeEval({
          lcscId: 'C124378',
          description: '2.54mm 1x4P vertical pin header',
          package: 'HDR-2.54-1x4',
          gender: 'male',
          electricalSpecs: { pins: 4 },
        }),
      ]),
    ]);
    const b004 = issuesOf(report, 'B004');
    expect(b004.some((i) => i.message.includes('is male') && i.message.includes('requires female'))).toBe(true);
    expect(b004.some((i) => i.severity === 'error')).toBe(true);
  });

  it('errors on mounting conflict (through_hole requirement vs SMD part)', () => {
    const spec = makeSpec([
      { role: 'programming_header', description: '2.54mm 1x3 through-hole programming header', mounting: 'through_hole' },
    ]);
    const report = lintBomProposal(spec, [
      makeProposal('programming_header', [
        makeEval({
          lcscId: 'C124376',
          description: '2.54mm 1x3P vertical pin header',
          package: 'SMD',
          electricalSpecs: { pins: 3 },
        }),
      ]),
    ]);
    const b004 = issuesOf(report, 'B004');
    expect(b004.some((i) => i.message.includes('is smd') && i.message.includes('requires through_hole'))).toBe(true);
  });

  it('errors on pin-count mismatch (1x4 expectation vs 3-pin part)', () => {
    const spec = makeSpec([
      { role: 'output_header', description: '2.54mm 1x4 pin header', specs: { pins: 4 } },
    ]);
    const report = lintBomProposal(spec, [
      makeProposal('output_header', [
        makeEval({
          lcscId: 'C124376',
          description: '2.54mm 1x3P vertical pin header',
          package: 'HDR-2.54-1x3',
          electricalSpecs: { pins: 3 },
        }),
      ]),
    ]);
    const b004 = issuesOf(report, 'B004');
    expect(b004.some((i) => i.message.includes('has 3 pins') && i.message.includes('expects 4'))).toBe(true);
  });

  it('passes gender/mounting/pin-count parity', () => {
    const spec = makeSpec([
      {
        role: 'output_header',
        description: '2.54mm 1x4 female header socket',
        gender: 'female',
        mounting: 'through_hole',
        specs: { pins: 4 },
      },
    ]);
    const report = lintBomProposal(spec, [
      makeProposal('output_header', [
        makeEval({
          lcscId: 'C7423131',
          description: '2.54mm 1x4P female header socket vertical through-hole',
          package: '1x4THT2.54mm',
          gender: 'female',
          electricalSpecs: { pins: 4 },
        }),
      ]),
    ]);
    expect(issuesOf(report, 'B004')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// B005 — required capability gap
// ---------------------------------------------------------------------------

describe('B005 required capability gap', () => {
  it('errors when required usb capability is missing on the part', () => {
    const spec = makeSpec([
      {
        role: 'usb_mcu',
        description: 'RISC-V MCU with USB',
        requiredCapabilities: { usb: true },
      },
    ]);
    const report = lintBomProposal(spec, [
      makeProposal('usb_mcu', [
        makeEval({
          lcscId: 'C5187096',
          description: 'CH32V003F4P6 low-cost RISC-V MCU TSSOP-20',
          package: 'TSSOP-20',
        }),
      ]),
    ]);
    const b005 = issuesOf(report, 'B005');
    expect(b005).toHaveLength(1);
    expect(b005[0]?.severity).toBe('error');
    expect(b005[0]?.message).toContain('usb');
  });

  it('passes when the part declares the required capability', () => {
    const spec = makeSpec([
      {
        role: 'usb_mcu',
        description: 'RISC-V MCU with USB',
        requiredCapabilities: { usb: true, ble: 'true' },
      },
    ]);
    const report = lintBomProposal(spec, [
      makeProposal('usb_mcu', [
        makeEval({
          lcscId: 'C3001175',
          description: 'CH582F bare BLE SoC QFN-28 with USB',
          package: 'QFN-28',
          capabilities: { usb: true, ble: true },
        }),
      ]),
    ]);
    expect(issuesOf(report, 'B005')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// B006 — USB-C 5.1k CC pulldowns
// ---------------------------------------------------------------------------

describe('B006 USB-C CC pulldowns', () => {
  const usbc16pEval = () =>
    makeEval({
      lcscId: 'C2765186',
      description: 'USB Type-C 16P SMD mid-mount receptacle',
      package: 'SMD',
      features: ['usb_c'],
      electricalSpecs: { pins: 16 },
    });

  const ccPulldownEval = (count = 1) =>
    makeEval({
      lcscId: 'C23186',
      description: '5.1k ohm 1% 0603 thick-film resistor',
      package: '0603',
      electricalSpecs: { ohms: 5100 },
    });

  it('errors when a 16P USB-C receptacle has no 5.1k CC pulldown', () => {
    const spec = makeSpec([
      { role: 'usbc_receptacle', description: 'USB Type-C 16P full-function receptacle' },
    ]);
    const report = lintBomProposal(spec, [makeProposal('usbc_receptacle', [usbc16pEval()])]);
    const b006 = issuesOf(report, 'B006');
    expect(b006).toHaveLength(1);
    expect(b006[0]?.severity).toBe('error');
    expect(b006[0]?.message).toContain('16P');
  });

  it('passes when two 5.1k CC pulldowns accompany the receptacle', () => {
    const spec = makeSpec([
      { role: 'usbc_receptacle', description: 'USB Type-C 16P full-function receptacle' },
      { role: 'cc_pulldown_resistor', description: '5.1k CC pulldown resistor', count: 2 },
    ]);
    const report = lintBomProposal(spec, [
      makeProposal('usbc_receptacle', [usbc16pEval()]),
      makeProposal('cc_pulldown_resistor', [ccPulldownEval()], 2),
    ]);
    expect(issuesOf(report, 'B006')).toHaveLength(0);
  });

  it('warns (not errors) for a generic 6P USB-C without pulldowns', () => {
    const spec = makeSpec([
      { role: 'usbc_power_receptacle', description: 'USB Type-C 6P power-only receptacle' },
    ]);
    const report = lintBomProposal(spec, [
      makeProposal('usbc_power_receptacle', [
        makeEval({
          lcscId: 'C456012',
          description: 'USB Type-C 6P power-only SMD receptacle',
          package: 'SMD',
          features: ['usb_c'],
          electricalSpecs: { pins: 6 },
        }),
      ]),
    ]);
    const b006 = issuesOf(report, 'B006');
    expect(b006).toHaveLength(1);
    expect(b006[0]?.severity).toBe('warning');
  });
});

// ---------------------------------------------------------------------------
// B007 — critical companion passives
// ---------------------------------------------------------------------------

describe('B007 companion passives', () => {
  it('warns when an MCU has no ~100nF decoupling capacitor', () => {
    const spec = makeSpec([{ role: 'mcu', description: 'RISC-V MCU' }]);
    const report = lintBomProposal(spec, [
      makeProposal('mcu', [
        makeEval({
          lcscId: 'C5187096',
          description: 'CH32V003F4P6 low-cost RISC-V MCU TSSOP-20',
          package: 'TSSOP-20',
        }),
      ]),
    ]);
    const b007 = issuesOf(report, 'B007');
    expect(b007.some((i) => i.message.includes('100nF'))).toBe(true);
  });

  it('passes when a 100nF decoupling capacitor is present', () => {
    const spec = makeSpec([
      { role: 'mcu', description: 'RISC-V MCU' },
      { role: 'decoupling_cap', description: '100nF decoupling capacitor' },
    ]);
    const report = lintBomProposal(spec, [
      makeProposal('mcu', [
        makeEval({
          lcscId: 'C5187096',
          description: 'CH32V003F4P6 low-cost RISC-V MCU TSSOP-20',
          package: 'TSSOP-20',
        }),
      ]),
      makeProposal('decoupling_cap', [
        makeEval({
          lcscId: 'C14663',
          description: '100nF 50V X7R 0603 MLCC capacitor',
          package: '0603',
          electricalSpecs: { capacitanceF: 1e-7 },
        }),
      ]),
    ]);
    expect(issuesOf(report, 'B007')).toHaveLength(0);
  });

  it('warns when an RS485 transceiver lacks a 120 ohm termination resistor', () => {
    const spec = makeSpec([{ role: 'rs485_transceiver', description: 'SP3485EN RS-485 transceiver' }]);
    const report = lintBomProposal(spec, [
      makeProposal('rs485_transceiver', [
        makeEval({
          lcscId: 'C8963',
          description: 'SP3485EN-L/TR RS-485 transceiver SOIC-8',
          package: 'SOIC-8',
        }),
      ]),
    ]);
    const b007 = issuesOf(report, 'B007');
    expect(b007.some((i) => i.message.includes('120Ω'))).toBe(true);
  });

  it('passes when a 120 ohm termination resistor is present', () => {
    const spec = makeSpec([
      { role: 'rs485_transceiver', description: 'SP3485EN RS-485 transceiver' },
      { role: 'bus_termination', description: '120 ohm RS-485 termination resistor', specs: { ohms: 120 } },
    ]);
    const report = lintBomProposal(spec, [
      makeProposal('rs485_transceiver', [
        makeEval({
          lcscId: 'C8963',
          description: 'SP3485EN-L/TR RS-485 transceiver SOIC-8',
          package: 'SOIC-8',
        }),
      ]),
      makeProposal('bus_termination', [
        makeEval({
          lcscId: 'C22787',
          description: '120 ohm 1% 0603 thick-film resistor',
          package: '0603',
          electricalSpecs: { ohms: 120 },
        }),
      ]),
    ]);
    expect(issuesOf(report, 'B007')).toHaveLength(0);
  });

  it('warns when an I2C sensor lacks 2k-10k pull-ups', () => {
    const spec = makeSpec([{ role: 'i2c_sensor', description: 'AHT20 temperature & humidity sensor I2C' }]);
    const report = lintBomProposal(spec, [
      makeProposal('i2c_sensor', [
        makeEval({
          lcscId: 'C2757850',
          description: 'AHT20 temperature & humidity sensor SMD',
          package: 'SMD',
        }),
      ]),
    ]);
    const b007 = issuesOf(report, 'B007');
    expect(b007.some((i) => i.message.includes('pull-up'))).toBe(true);
  });

  it('passes when 4.7k pull-ups accompany the I2C sensor', () => {
    const spec = makeSpec([
      { role: 'i2c_sensor', description: 'AHT20 temperature & humidity sensor I2C' },
      { role: 'i2c_pullup', description: '4.7k I2C pull-up resistor', specs: { ohms: 4700 } },
    ]);
    const report = lintBomProposal(spec, [
      makeProposal('i2c_sensor', [
        makeEval({
          lcscId: 'C2757850',
          description: 'AHT20 temperature & humidity sensor SMD',
          package: 'SMD',
        }),
      ]),
      makeProposal('i2c_pullup', [
        makeEval({
          lcscId: 'C23162',
          description: '4.7k ohm 1% 0603 thick-film resistor',
          package: '0603',
          electricalSpecs: { ohms: 4700 },
        }),
      ]),
    ]);
    expect(issuesOf(report, 'B007')).toHaveLength(0);
  });

  it('warns when a buck converter lacks a power inductor', () => {
    const spec = makeSpec([{ role: 'buck_converter', description: 'XL1509-5.0 24V to 5V buck converter' }]);
    const report = lintBomProposal(spec, [
      makeProposal('buck_converter', [
        makeEval({
          lcscId: 'C61063',
          description: 'XL1509-5.0E1 5V 2A 40V input buck converter SOIC-8',
          package: 'SOIC-8',
        }),
      ]),
    ]);
    const b007 = issuesOf(report, 'B007');
    expect(b007.some((i) => i.message.includes('inductor'))).toBe(true);
  });

  it('passes when a power inductor accompanies the buck converter', () => {
    const spec = makeSpec([
      { role: 'buck_converter', description: 'XL1509-5.0 24V to 5V buck converter' },
      { role: 'power_inductor', description: '10uH shielded SMD power inductor' },
    ]);
    const report = lintBomProposal(spec, [
      makeProposal('buck_converter', [
        makeEval({
          lcscId: 'C61063',
          description: 'XL1509-5.0E1 5V 2A 40V input buck converter SOIC-8',
          package: 'SOIC-8',
        }),
      ]),
      makeProposal('power_inductor', [
        makeEval({
          lcscId: 'C79272',
          description: 'SWPA6045S100MT 10uH 2.45A shielded SMD inductor',
          package: '6x6mm',
          electricalSpecs: { inductanceH: 10e-6 },
        }),
      ]),
    ]);
    expect(issuesOf(report, 'B007')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// B008 — V1 DFM & package risk
// ---------------------------------------------------------------------------

describe('B008 DFM & package risk', () => {
  it('errors on a BGA package (prohibited in V1)', () => {
    const spec = makeSpec([{ role: 'fpga', description: 'FPGA with BGA package' }]);
    const report = lintBomProposal(spec, [
      makeProposal('fpga', [
        makeEval({
          lcscId: 'C7437027',
          description: 'CH32X035G8U6 RISC-V MCU with USB QFN-28 4x4',
          package: 'BGA-256',
        }),
      ]),
    ]);
    const b008 = issuesOf(report, 'B008');
    expect(b008).toHaveLength(1);
    expect(b008[0]?.severity).toBe('error');
    expect(b008[0]?.message).toContain('BGA');
  });

  it('errors when a part violates global avoidPackages', () => {
    const spec = makeSpec([{ role: 'shunt', description: '0.1 ohm shunt resistor' }], {
      globalPrefs: { avoidPackages: ['0402'] },
    });
    const report = lintBomProposal(
      spec,
      [
        makeProposal('shunt', [
          makeEval({
            lcscId: 'C25076',
            description: '0.1 ohm 1% 0402 thick-film resistor',
            package: '0402',
            electricalSpecs: { ohms: 0.1 },
          }),
        ]),
      ],
      { globalPrefs: { avoidPackages: ['0402'] } },
    );
    const b008 = issuesOf(report, 'B008');
    expect(b008.some((i) => i.message.includes('avoidPackages') && i.severity === 'error')).toBe(true);
  });

  it('warns on C165948 high DFM risk via catalog enrichment (locked BOM)', () => {
    const catalog = loadGoldenCatalog();
    const spec = makeSpec([
      { role: 'usbc_receptacle', description: 'USB Type-C 16P receptacle' },
    ]);
    const part = makeLockedPart({
      partKey: 'usbc-16p-hroparts',
      lcscId: 'C165948',
      package: 'SMD',
    });
    const bomLock = makeLockedBom([part], [
      { reqId: 'usbc_receptacle#1', role: 'usbc_receptacle', count: 1, partKey: 'usbc-16p-hroparts', lcscId: 'C165948' },
    ]);
    const report = lintLockedBom(spec, bomLock, { catalog });
    const b008 = issuesOf(report, 'B008');
    expect(b008).toHaveLength(1);
    expect(b008[0]?.severity).toBe('warning');
    expect(b008[0]?.suggestion).toContain('C2765186');
    expect(b008[0]?.suggestion).toContain('C456012');
  });

  it('passes a low-DFM part without avoidPackages', () => {
    const spec = makeSpec([{ role: 'usbc_receptacle', description: 'USB Type-C 16P receptacle' }]);
    const report = lintBomProposal(spec, [
      makeProposal('usbc_receptacle', [
        makeEval({
          lcscId: 'C2765186',
          description: 'USB Type-C 16P SMD mid-mount receptacle',
          package: 'SMD',
          features: ['usb_c'],
          electricalSpecs: { pins: 16 },
        }),
      ]),
    ]);
    expect(issuesOf(report, 'B008')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// B009 — extended fee & stock sanity + cost summary
// ---------------------------------------------------------------------------

describe('B009 extended fee & stock sanity', () => {
  it('summarizes extended SKUs, the JIT fee and unit cost', () => {
    const spec = makeSpec([
      { role: 'mcu', description: 'RISC-V MCU', count: 2 },
      { role: 'connector', description: 'USB-C 16P receptacle', count: 1 },
    ]);
    const report = lintBomProposal(spec, [
      makeProposal('mcu', [
        makeEval({
          lcscId: 'C5187096',
          description: 'CH32V003F4P6 low-cost RISC-V MCU TSSOP-20',
          package: 'TSSOP-20',
          jlcTier: 'extended',
          priceUsd: 0.5,
        }),
      ], 2),
      makeProposal('connector', [
        makeEval({
          lcscId: 'C2765186',
          description: 'USB Type-C 16P SMD mid-mount receptacle',
          package: 'SMD',
          jlcTier: 'extended',
          priceUsd: 0.25,
        }),
      ]),
    ]);

    expect(report.costSummary.uniqueParts).toBe(2);
    expect(report.costSummary.totalInstances).toBe(3);
    expect(report.costSummary.basicCount).toBe(0);
    expect(report.costSummary.preferredCount).toBe(0);
    expect(report.costSummary.extendedCount).toBe(2);
    expect(report.costSummary.estimatedExtendedFeeUsd).toBe(6);
    expect(report.costSummary.unitPartsCostUsd).toBeCloseTo(1.25, 4);
    expect(report.costSummary.lowStockPartKeys).toEqual([]);

    const b009 = issuesOf(report, 'B009');
    expect(b009.some((i) => i.message.includes('$6 USD across 2 extended SKU'))).toBe(true);
  });

  it('flags SKUs whose verified stock is below 10x the BOM need', () => {
    const spec = makeSpec([{ role: 'mcu', description: 'RISC-V MCU', count: 2 }]);
    const report = lintBomProposal(spec, [
      makeProposal('mcu', [
        makeEval({
          lcscId: 'C5187096',
          description: 'CH32V003F4P6 low-cost RISC-V MCU TSSOP-20',
          package: 'TSSOP-20',
          jlcTier: 'extended',
          stock: 5,
          priceUsd: 0.5,
        }),
      ], 2),
    ]);
    expect(report.costSummary.lowStockPartKeys).toEqual(['c5187096']);
    const b009 = issuesOf(report, 'B009');
    expect(b009.some((i) => i.partKey === 'c5187096' && i.message.includes('Low stock'))).toBe(true);
  });

  it('counts parametric-DB preferred SKUs as preferred (no extended fee)', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'wp-e-parametric-'));
    try {
      const csvPath = join(tmpDir, 'parts.csv');
      writeFileSync(
        csvPath,
        [
          'lcsc,fetched_at,present,sync_seen,category,subcategory,mfr,package,joints,manufacturer,library_type,preferred,last_on_stock,description,datasheet,stock,price,attributes,rohs,eccn,assembly,assembly_process,assembly_mode,website_component_id,attrition,basic,min_order_qty,attrition_qty',
          'C999001,2026-12-05,true,true,Resistor,Fixed Resistor,ACME,0805,2,ACME,EXT,1,2026-12-05,0.1 ohm 250mW shunt resistor,,100,0.05,,,SMT,smd,smd,,,1,1,3,0',
          '',
        ].join('\n'),
      );
      const db = ParametricPartsDb.buildFromSources({ cdferCsvPath: csvPath });

      const spec = makeSpec([{ role: 'shunt', description: '0.1 ohm 250mW shunt resistor' }]);
      const report = lintBomProposal(
        spec,
        [
          makeProposal('shunt', [
            makeEval({
              lcscId: 'C999001',
              description: '0.1 ohm 250mW 0805 shunt resistor',
              package: '0805',
              jlcTier: 'extended',
              electricalSpecs: { ohms: 0.1, powerW: 0.25 },
            }),
          ]),
        ],
        { parametricDb: db },
      );

      expect(report.costSummary.uniqueParts).toBe(1);
      expect(report.costSummary.preferredCount).toBe(1);
      expect(report.costSummary.extendedCount).toBe(0);
      expect(report.costSummary.estimatedExtendedFeeUsd).toBe(0);
      expect(report.costSummary.basicCount).toBe(0);
      expect(report.costSummary.unitPartsCostUsd).toBeCloseTo(0.05, 4);
      expect(issuesOf(report, 'B009')).toHaveLength(0);
      db.close();
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Integration — proposeBomForSpec / resolveBomFromSpec populate lintReport
// ---------------------------------------------------------------------------

describe('integration', () => {
  function createMockLibraryClient(): LiveLibraryClient {
    return {
      getSystemLibraryUuid: async () => 'sys-lib-uuid',
      getDeviceByLcscId: async (lcscId) => ({
        uuid: `dev-${lcscId}`,
        libraryUuid: 'sys-lib-uuid',
        name: `Part-${lcscId}`,
        manufacturer: 'UNI-ROYAL',
        manufacturerId: `MPN-${lcscId}`,
        supplierId: lcscId,
        symbolUuid: `sym-${lcscId}`,
        footprintUuid: `fp-${lcscId}`,
        otherProperty: {
          'Supplier Part': lcscId,
          'JLCPCB Part Class': 'Basic Part',
          'Supplier Footprint': 'SMD',
        },
      }),
      searchDevices: async () => [],
      getSymbolGeometry: async (symbolUuid) => {
        // A real 16P USB-C receptacle symbol carries 16 pins; other parts get 1.
        const pinCount = symbolUuid.includes('C2765186') ? 16 : 1;
        return {
          uuid: symbolUuid,
          pins: Array.from({ length: pinCount }, (_, i) => ({
            pinNumber: String(i + 1),
            pinName: String(i + 1),
            direction: 'IN',
            x: -20,
            y: 0,
          })),
        };
      },
      getFootprintGeometry: async () => ({
        uuid: 'fp',
        bodyBBox: { minX: -50, minY: -30, maxX: 50, maxY: 30 },
        pads: [],
      }),
    };
  }

  it('proposeBomForSpec populates lintReport + costSummary', async () => {
    const spec = makeSpec([
      { role: 'mcu', description: 'RISC-V MCU', count: 2 },
      { role: 'capacitor', description: '100nF decoupling capacitor', count: 3 },
    ]);
    const result = await proposeBomForSpec({ spec });

    expect(result.lintReport).toBeDefined();
    expect(result.costSummary).toBeDefined();
    expect(result.unresolvedSlots).toBe(0);
    expect(result.lintReport?.unresolvedSlots).toBe(0);
    expect(result.costSummary?.uniqueParts).toBe(2);
    expect(result.costSummary?.totalInstances).toBe(5);
    // No engineering-error rules fire on this clean BOM (warnings may appear).
    const errorIssues = (result.lintReport?.issues ?? []).filter((i) => i.severity === 'error');
    expect(errorIssues).toHaveLength(0);
    expect(result.lintReport?.ok).toBe(true);
    // Extended SKUs surface the B009 JIT fee warning.
    expect(
      result.lintReport?.issues.some(
        (i) => i.code === 'B009' && i.message.includes('extended SKU'),
      ),
    ).toBe(true);
  });

  it('resolveBomFromSpec populates lintReport + costSummary without throwing', async () => {
    const spec = makeSpec([
      { role: 'mcu', description: 'RISC-V MCU', count: 1 },
      { role: 'usbc_receptacle', description: 'USB Type-C 16P receptacle', specs: { pins: 16 } },
      { role: 'cc_pulldown_resistor', description: '5.1k CC pulldown resistor', count: 2 },
    ]);
    const result = await resolveBomFromSpec(createMockLibraryClient(), spec);

    expect(result.lintReport).toBeDefined();
    expect(result.costSummary).toBeDefined();
    expect(result.lintReport?.unresolvedSlots).toBe(0);
    expect(result.costSummary?.uniqueParts).toBe(3);
    expect(result.costSummary?.totalInstances).toBe(4);
    // B006 is satisfied by the two CC pulldowns; only advisory warnings remain.
    expect(result.lintReport?.ok).toBe(true);
    expect(result.bomLock.parts.length).toBeGreaterThan(0);
  });
});
