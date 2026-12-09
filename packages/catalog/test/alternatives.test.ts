import { HardwareSpecSchema } from '@jlc/ir';
import { describe, expect, it } from 'vitest';
import {
  enrichBomProposal,
  findPartAlternatives,
  proposeBomForSpec,
  resolveRoleParametricQuery,
} from '../src/index.js';

describe('alternatives & BOM proposal enrichment', () => {
  it('merges role-rules numeric constraints into resolveRoleParametricQuery', () => {
    const query = resolveRoleParametricQuery({
      req: {
        role: 'cc_pulldown_resistor',
        description: 'USB-C CC pulldown',
        count: 2,
        specs: {},
      },
    });
    expect(query.category).toBe('resistor');
    expect(query.ohms).toBe(5100);
    expect(query.ohmsTolerancePct).toBe(1);
    expect(query.package).toBe('0603');
  });

  it('prioritizes curated overlay replacement in findPartAlternatives', async () => {
    const res = await findPartAlternatives({ lcscId: 'C165948', limit: 3 });
    expect(res.sourceLcscId).toBe('C165948');
    expect(res.overrideReplacementLcscId).toBe('C2765186');
    expect(res.alternatives[0]?.lcscId).toBe('C2765186');
  });

  it('enriches a BOM proposal with boardQty assemblyCost, consolidationHints, and needsReviewRoles', async () => {
    const base = await proposeBomForSpec({
      spec: HardwareSpecSchema.parse({
        projectName: 'tco-smoke',
        title: 'TCO Smoke Board',
        summary: 'USB-C 5V LDO',
        board: { layers: 2, widthMm: 35, heightMm: 22 },
        maxVoltageV: 5,
        estimatedComponentCount: 3,
        powerRails: [
          { name: 'VBUS', nominalVoltageV: 5, maxCurrentMa: 1000, source: 'input' },
          { name: 'GND', nominalVoltageV: 0, maxCurrentMa: 1000, source: 'ground' },
        ],
        bomRequirements: [
          { role: 'usbc_receptacle', description: 'USB-C 16P', count: 1, specs: { pins: 16 } },
          { role: 'cc_pulldown_resistor', description: '5.1k 0603', count: 2, specs: { ohms: 5100 } },
        ],
      }),
      source: 'catalog',
    });

    const enriched = enrichBomProposal(base, { boardQty: 20 });
    expect(enriched.assemblyCost.boardQty).toBe(20);
    expect(enriched.assemblyCost.uniqueParts).toBe(2);
    expect(Array.isArray(enriched.consolidationHints)).toBe(true);
    expect(enriched.needsReviewRoles).toContain('usbc_receptacle');
  });
});
