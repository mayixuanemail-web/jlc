import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BomLockSchema,
  HardwareSpecSchema,
  parseYamlFile,
  sha256CanonicalJson,
} from '@jlc/ir';
import { describe, expect, it } from 'vitest';
import { LcedaBridge } from '@jlc/bridge';
import {
  createBridgeLibraryClient,
  loadGoldenCatalog,
  resolveBomFromSpec,
  resolveRequirement,
} from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH_SPEC_PATH = resolve(
  __dirname,
  '../../../benchmarks/bench-01-usbc-ldo/spec.yaml',
);

describe('@jlc/catalog live E2E BOM resolution on mayx', () => {
  it('locks all 11 instances (8 unique parts) of bench-01-usbc-ldo with real LCSC IDs and live geometry', async () => {
    const spec = await parseYamlFile(BENCH_SPEC_PATH, HardwareSpecSchema);
    const bridge = await LcedaBridge.create({
      allowedModes: ['HALF_OFFLINE'],
      daemon: { preferredDisplay: 99 },
    });

    try {
      const result = await bridge.withSession({ headless: true }, async (session) => {
        const client = createBridgeLibraryClient(session);
        const resolvedBom = await resolveBomFromSpec(client, spec);

        // Also exercise live LCSC keyword search fallback for a non-golden part
        const catalog = loadGoldenCatalog();
        const liveDiode = await resolveRequirement(client, catalog, {
          role: 'small_signal_diode',
          description: '1N4148WS SOD-323 switching diode',
          count: 1,
          specs: { part: '1N4148WS', package: 'SOD-323' },
        });

        return { resolvedBom, liveDiode };
      });

      const { bomLock, resolutions, totalInstanceCount } = result.resolvedBom;
      expect(totalInstanceCount).toBe(11);
      expect(resolutions).toHaveLength(8);
      expect(bomLock.parts).toHaveLength(8);
      expect(bomLock.specSha256).toBe(sha256CanonicalJson(spec));

      const parsed = BomLockSchema.parse(bomLock);
      for (const part of parsed.parts) {
        expect(part.lcscId).toMatch(/^C[0-9]+$/);
        expect(part.deviceUuid.length).toBeGreaterThan(8);
        expect(part.symbolUuid.length).toBeGreaterThan(8);
        expect(part.footprintUuid.length).toBeGreaterThan(8);
        expect(part.pins.length).toBeGreaterThanOrEqual(2);
        for (const pin of part.pins) {
          expect(pin.offsetSchUnits).toBeDefined();
          expect(Number.isFinite(pin.offsetSchUnits?.x)).toBe(true);
          expect(Number.isFinite(pin.offsetSchUnits?.y)).toBe(true);
        }
        expect(part.footprintBboxMil.maxX).toBeGreaterThan(
          part.footprintBboxMil.minX,
        );
        expect(part.footprintBboxMil.maxY).toBeGreaterThan(
          part.footprintBboxMil.minY,
        );
      }

      expect(result.liveDiode.source).toBe('live_search');
      expect(result.liveDiode.part.lcscId).toMatch(/^C[0-9]+$/);
      expect(result.liveDiode.part.lcscId).not.toMatch(/^C99\d{6,}$/);
      expect(result.liveDiode.part.pins.length).toBeGreaterThanOrEqual(2);
    } finally {
      await bridge.dispose();
    }
  });
});
