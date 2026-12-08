import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PART_OVERRIDES_PATH,
  DEFAULT_ROLE_RULES_PATH,
  classifyMatchConfidence,
  consolidateBomHints,
  estimateAssemblyCost,
  getPartOverride,
  loadPartOverrides,
  loadRoleRules,
  matchRoleRule,
} from '../src/index.js';

describe('curated-overlay & role-rules', () => {
  it('loads default role-rules.json and maps semantic passive roles to numeric queries', () => {
    const rules = loadRoleRules(DEFAULT_ROLE_RULES_PATH);
    expect(rules.rules.length).toBeGreaterThanOrEqual(15);

    const cc = matchRoleRule(rules, 'cc_pulldown_resistor', { preferredPackage: '0402' });
    expect(cc).toBeDefined();
    expect(cc?.query.category).toBe('resistor');
    expect(cc?.query.ohms).toBe(5100);
    expect(cc?.query.package).toBe('0402');
    expect(cc?.query.basicOnly).toBe(true);

    const i2c = matchRoleRule(rules, 'unknown_slot', {
      description: 'I2C上拉电阻 3.3V',
    });
    expect(i2c?.rule.id).toBe('i2c-pullup-resistor');
    expect(i2c?.query.ohmsMin).toBe(2200);
    expect(i2c?.query.ohmsMax).toBe(10000);
  });

  it('loads default part-overrides.json with DFM risk and legacy blocklists', () => {
    const overrides = loadPartOverrides(DEFAULT_PART_OVERRIDES_PATH);
    const c165948 = getPartOverride(overrides, 'c165948');
    expect(c165948?.kind).toBe('dfm_warning');
    expect(c165948?.dfmRisk).toBe('high');
    expect(c165948?.preferredReplacementLcscId).toBe('C2765186');

    const bad = getPartOverride(overrides, 'C965790');
    expect(bad?.kind).toBe('blocklist');
  });

  it('classifies match confidence honestly for passives, pinned parts, and text-matched ICs', () => {
    expect(
      classifyMatchConfidence({ isPassive: true, matchedByNumericSpec: true }).status,
    ).toBe('matched');
    expect(
      classifyMatchConfidence({ isPassive: false, matchedByNumericSpec: false }).status,
    ).toBe('needs_review');
    expect(
      classifyMatchConfidence({
        pinnedLcscId: 'C2765186',
        isPassive: false,
        matchedByNumericSpec: false,
      }).status,
    ).toBe('preassigned');
    expect(
      classifyMatchConfidence({
        pinnedLcscId: 'C165948',
        isPassive: false,
        matchedByNumericSpec: false,
        dfmRisk: 'high',
      }).status,
    ).toBe('needs_review');
  });

  it('estimates assembly cost with quantity price breaks and deduplicated extended loading fees', () => {
    const est = estimateAssemblyCost(
      [
        {
          lcscId: 'C25804',
          refs: ['R1', 'R2'],
          qtyPerBoard: 2,
          tier: 'basic',
          priceBreaks: [
            { minQty: 1, unitPriceUsd: 0.002 },
            { minQty: 50, unitPriceUsd: 0.0008 },
          ],
          attritionQty: 10,
          jlcAssemblyStock: 500000,
        },
        {
          lcscId: 'C2765186',
          refs: ['J1'],
          qtyPerBoard: 1,
          tier: 'extended',
          unitPriceUsd: 0.16,
          jlcAssemblyStock: 10000,
        },
        {
          lcscId: 'C2765186',
          refs: ['J2'],
          qtyPerBoard: 1,
          tier: 'extended',
          unitPriceUsd: 0.16,
          jlcAssemblyStock: 10000,
        },
      ],
      20,
    );

    expect(est.uniqueParts).toBe(2);
    expect(est.basicSkuCount).toBe(1);
    expect(est.extendedSkuCount).toBe(1);
    expect(est.loadingFeesTotalUsd).toBe(3);
    expect(est.componentsTotalUsd).toBeCloseTo(6.44, 2);
    expect(est.grandTotalUsd).toBeCloseTo(9.44, 2);
  });

  it('flags passive package splits and voltage-rating upgrade merge opportunities', () => {
    const hints = consolidateBomHints([
      {
        lcscId: 'C14663',
        refs: ['C1', 'C2'],
        category: 'capacitor',
        valueKey: '100nF',
        package: '0603',
        tier: 'basic',
        voltageV: 50,
      },
      {
        lcscId: 'C999999',
        refs: ['C3'],
        category: 'capacitor',
        valueKey: '100nF',
        package: '0805',
        tier: 'extended',
        voltageV: 50,
      },
      {
        lcscId: 'C15850',
        refs: ['C4'],
        category: 'capacitor',
        valueKey: '10uF',
        package: '0805',
        tier: 'basic',
        voltageV: 25,
      },
      {
        lcscId: 'C888888',
        refs: ['C5'],
        category: 'capacitor',
        valueKey: '10uF',
        package: '0805',
        tier: 'extended',
        voltageV: 10,
      },
    ]);

    expect(hints).toHaveLength(2);
    const pkgHint = hints.find((h) => h.kind === 'package_split');
    expect(pkgHint?.recommendedTargetLcscId).toBe('C14663');
    expect(pkgHint?.estimatedFeeSavingUsd).toBe(3);

    const voltHint = hints.find((h) => h.kind === 'voltage_upgrade_merge');
    expect(voltHint?.recommendedTargetLcscId).toBe('C15850');
    expect(voltHint?.estimatedFeeSavingUsd).toBe(3);
  });
});
