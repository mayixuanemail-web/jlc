import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HardwareSpecSchema,
  WishInputSchema,
  evaluateV1Guardrails,
  parseYamlFile,
  sha256CanonicalJson,
  type HardwareSpec,
} from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH_DIR = resolve(__dirname, '../../../benchmarks/bench-01-usbc-ldo');

async function loadBenchSpec(): Promise<HardwareSpec> {
  return parseYamlFile(resolve(BENCH_DIR, 'spec.yaml'), HardwareSpecSchema);
}

describe('bench-01-usbc-ldo fixtures & V1 guardrails', () => {
  it('validates wish.yaml and spec.yaml and passes all V1 guardrails', async () => {
    const wish = await parseYamlFile(
      resolve(BENCH_DIR, 'wish.yaml'),
      WishInputSchema,
    );
    expect(wish.projectName).toBe('bench-01-usbc-ldo');

    const spec = await loadBenchSpec();
    expect(spec.projectName).toBe('bench-01-usbc-ldo');
    expect(spec.board.layers).toBe(2);
    expect(spec.estimatedComponentCount).toBe(11);

    const res = evaluateV1Guardrails(spec);
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.warnings).toEqual([]);
  });

  it('populates default manufacturing rules when omitted', () => {
    const parsed = HardwareSpecSchema.parse({
      projectName: 'minimal-test',
      title: 'Minimal Test',
      summary: 'Minimal valid spec',
      estimatedComponentCount: 5,
      maxVoltageV: 5,
      board: { layers: 2, widthMm: 30, heightMm: 20 },
      powerRails: [
        { name: 'VCC', nominalVoltageV: 5, maxCurrentMa: 500, source: 'input' },
        { name: 'GND', nominalVoltageV: 0, maxCurrentMa: 500, source: 'ground' },
      ],
    });
    expect(parsed.manufacturing.fab).toBe('jlc_standard_2layer');
    expect(parsed.manufacturing.minTraceMil).toBe(6);
    expect(parsed.manufacturing.copperToEdgeMil).toBe(12);
    expect(evaluateV1Guardrails(parsed).ok).toBe(true);
  });

  it('G001: rejects non-2-layer boards', async () => {
    const spec = await loadBenchSpec();
    spec.board.layers = 4;
    const res = evaluateV1Guardrails(spec);
    expect(res.ok).toBe(false);
    expect(res.errors.map((e) => e.code)).toContain('G001');
  });

  it('G002: rejects >40 components via estimate or BOM sum', async () => {
    const spec1 = await loadBenchSpec();
    spec1.estimatedComponentCount = 41;
    expect(evaluateV1Guardrails(spec1).errors.map((e) => e.code)).toContain('G002');

    const spec2 = await loadBenchSpec();
    spec2.bomRequirements[0]!.count = 35; // sum becomes 45
    const res2 = evaluateV1Guardrails(spec2);
    expect(res2.ok).toBe(false);
    expect(res2.errors.map((e) => e.code)).toContain('G002');
  });

  it('G003: rejects AC mains designs', async () => {
    const spec = await loadBenchSpec();
    spec.isAcMains = true;
    const res = evaluateV1Guardrails(spec);
    expect(res.ok).toBe(false);
    expect(res.errors.map((e) => e.code)).toContain('G003');
  });

  it('G004: rejects >48V DC on spec or power rails', async () => {
    const spec1 = await loadBenchSpec();
    spec1.maxVoltageV = 60;
    expect(evaluateV1Guardrails(spec1).errors.map((e) => e.code)).toContain('G004');

    const spec2 = await loadBenchSpec();
    spec2.powerRails[0]!.nominalVoltageV = 50;
    expect(evaluateV1Guardrails(spec2).errors.map((e) => e.code)).toContain('G004');

    const spec3 = await loadBenchSpec();
    spec3.powerRails[0]!.maxVoltageV = 52;
    expect(evaluateV1Guardrails(spec3).errors.map((e) => e.code)).toContain('G004');

    const spec4 = await loadBenchSpec();
    spec4.powerRails[0]!.nominalVoltageV = -50;
    expect(evaluateV1Guardrails(spec4).errors.map((e) => e.code)).toContain('G004');
  });

  it.each([
    'ac_mains',
    'high_voltage_isolation',
    'rf_antenna',
    'bga',
    'high_speed_length_match',
    'impedance_controlled_diff_pair',
  ])('G005: rejects forbidden feature tag "%s"', async (tag) => {
    const spec = await loadBenchSpec();
    spec.featureTags.push(tag);
    const res = evaluateV1Guardrails(spec);
    expect(res.ok).toBe(false);
    expect(res.errors.map((e) => e.code)).toContain('G005');
  });

  it('G006: rejects out-of-range board dimensions', async () => {
    const tooSmall = await loadBenchSpec();
    tooSmall.board.widthMm = 9.5;
    expect(evaluateV1Guardrails(tooSmall).errors.map((e) => e.code)).toContain('G006');

    const tooLarge = await loadBenchSpec();
    tooLarge.board.heightMm = 151;
    expect(evaluateV1Guardrails(tooLarge).errors.map((e) => e.code)).toContain('G006');
  });

  it('G007: rejects manufacturing rules below JLCPCB 2-layer minimums', async () => {
    const cases: Array<Partial<HardwareSpec['manufacturing']>> = [
      { minTraceMil: 4 },
      { minClearanceMil: 4.5 },
      { minDrillMil: 10 },
      { minAnnularRingMil: 3 },
      { copperToEdgeMil: 10 },
    ];
    for (const override of cases) {
      const spec = await loadBenchSpec();
      spec.manufacturing = { ...spec.manufacturing, ...override };
      const res = evaluateV1Guardrails(spec);
      expect(res.ok).toBe(false);
      expect(res.errors.map((e) => e.code)).toContain('G007');
    }
  });

  it('G008: requires at least one ground power rail', async () => {
    const spec = await loadBenchSpec();
    spec.powerRails = spec.powerRails.filter((r) => r.source !== 'ground');
    const res = evaluateV1Guardrails(spec);
    expect(res.ok).toBe(false);
    expect(res.errors.map((e) => e.code)).toContain('G008');
  });

  it('W001: warns when BOM count sum differs from estimatedComponentCount', async () => {
    const spec = await loadBenchSpec();
    spec.estimatedComponentCount = 12;
    const res = evaluateV1Guardrails(spec);
    expect(res.ok).toBe(true);
    expect(res.warnings.map((w) => w.code)).toContain('W001');
  });

  it('keeps bench-01 spec.yaml canonical SHA-256 unchanged after schema extension', async () => {
    const spec = await loadBenchSpec();
    expect(sha256CanonicalJson(spec)).toBe(
      '59d5b00bc352873119f285c30bdc1c3e0a410e65840d07a97b8683f481aa3ab6',
    );
  });

  it('accepts bomPreferences and extended bomRequirements through parse and V1 guardrails', async () => {
    const base = await loadBenchSpec();
    const parsed = HardwareSpecSchema.parse({
      ...base,
      bomPreferences: {
        goals: ['easy_solder', 'high_integration'],
        preferredPassivePackage: '0603',
        allowedPassivePackages: ['0402', '0603'],
        origin: 'domestic',
        preferBasicParts: true,
        avoidPackages: ['through_hole'],
        allowBareRfChip: false,
        naturalLanguageNotes: ['0603 only for hand solderability'],
      },
      bomRequirements: [
        ...base.bomRequirements,
        {
          role: 'mcu_ble',
          description: 'BLE-capable domestic MCU',
          category: 'mcu',
          preferredPackage: 'QFN-28',
          origin: 'domestic',
          requiredFeatures: ['ble'],
          preferModule: true,
          goals: ['high_integration'],
          strictConstraints: true,
          count: 1,
        },
      ],
    });

    expect(parsed.bomPreferences?.preferredPassivePackage).toBe('0603');
    expect(parsed.bomPreferences?.goals).toEqual(['easy_solder', 'high_integration']);
    expect(parsed.bomPreferences?.origin).toBe('domestic');
    const mcu = parsed.bomRequirements[parsed.bomRequirements.length - 1]!;
    expect(mcu.category).toBe('mcu');
    expect(mcu.origin).toBe('domestic');
    expect(mcu.requiredFeatures).toEqual(['ble']);
    expect(mcu.goals).toEqual(['high_integration']);

    const res = evaluateV1Guardrails(parsed);
    expect(res.ok).toBe(true);
  });

  it('rejects invalid bomPreferences / bomRequirements enum values via safeParse', () => {
    const minimal = {
      projectName: 'prefs-reject',
      title: 'Prefs Reject',
      summary: 'Invalid enum values must be rejected',
      estimatedComponentCount: 5,
      maxVoltageV: 5,
      board: { layers: 2, widthMm: 30, heightMm: 20 },
      powerRails: [
        { name: 'VCC', nominalVoltageV: 5, maxCurrentMa: 500, source: 'input' },
        { name: 'GND', nominalVoltageV: 0, maxCurrentMa: 500, source: 'ground' },
      ],
    };

    const badPackage = HardwareSpecSchema.safeParse({
      ...minimal,
      bomPreferences: { preferredPassivePackage: '0501' },
    });
    expect(badPackage.success).toBe(false);

    const badOrigin = HardwareSpecSchema.safeParse({
      ...minimal,
      bomPreferences: { origin: 'usa' },
    });
    expect(badOrigin.success).toBe(false);

    const badGoal = HardwareSpecSchema.safeParse({
      ...minimal,
      bomPreferences: { goals: ['easy_solder', 'waterproof'] },
    });
    expect(badGoal.success).toBe(false);

    const badReqOrigin = HardwareSpecSchema.safeParse({
      ...minimal,
      bomRequirements: [{ role: 'r', description: 'd', origin: 'europe' }],
    });
    expect(badReqOrigin.success).toBe(false);
  });
});
