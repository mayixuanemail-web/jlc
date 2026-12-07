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

/** Per-part live verification result returned by the batched headless script. */
interface CatalogVerificationResult {
  partKey: string;
  lcscId: string;
  found: boolean;
  supplierId: string;
  discontinued: boolean;
  pinCount: number;
  hasValidBbox: boolean;
  error?: string;
}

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

  it(
    'verifies all golden catalog parts live against lceda-pro on mayx in one batched session.invoke',
    async () => {
      const catalog = loadGoldenCatalog();
      expect(catalog.parts.length).toBeGreaterThanOrEqual(90);

      const bridge = await LcedaBridge.create({
        allowedModes: ['HALF_OFFLINE'],
        daemon: { preferredDisplay: 99 },
      });

      try {
        const results = await bridge.withSession(
          { headless: true },
          async (session) =>
            session.invoke<CatalogVerificationResult[]>(
              String.raw`
const { entries } = __CLI__.args;

const sleep = (ms) =>
  new Promise((resolve) =>
    eda.sys_Timer.setTimeoutTimer('catalog-verify-' + Math.random(), ms, resolve),
  );

// Query the system library UUID once up front; HALF_OFFLINE sessions
// transiently answer "库列表尚未初始化" before the library list is ready.
let sysLibUuid = '';
for (let attempt = 0; attempt < 6 && !sysLibUuid; attempt++) {
  try {
    sysLibUuid = await eda.lib_LibrariesList.getSystemLibraryUuid();
  } catch (e) {
    sysLibUuid = '';
  }
  if (!sysLibUuid) await sleep(600);
}
if (!sysLibUuid) {
  throw new Error('system library uuid unavailable');
}

// eda.lib_Device.getByLcscIds expects a SINGLE string LCSC ID. Retry
// transient DOCUMENT_NOT_READY / "库列表尚未初始化" cold-start errors.
const getDeviceByLcscId = async (lcscId) => {
  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await eda.lib_Device.getByLcscIds(lcscId);
      return Array.isArray(res)
        ? (res[0] ?? null)
        : res && typeof res === 'object'
          ? res
          : null;
    } catch (e) {
      lastErr = e;
      const msg = String((e && e.message) || e);
      if (
        attempt < 4 &&
        ((e && e.code === 'DOCUMENT_NOT_READY') ||
          msg.includes('DOCUMENT_NOT_READY') ||
          msg.includes('库列表尚未初始化'))
      ) {
        await sleep(600);
        continue;
      }
      throw e;
    }
  }
  throw lastErr;
};

const isDiscontinued = (dev) => {
  const text = [
    (dev.otherProperty && dev.otherProperty['LCSC Part Name']) || '',
    dev.name || '',
    dev.description || '',
    dev.displayTitle || '',
  ]
    .filter((v) => typeof v === 'string' && v.length > 0)
    .join(' ');
  return /停产|discontinued|obsolete/i.test(text);
};

// Official v4.1.126 API: LIB_Symbol / LIB_Footprint expose
// getDocumentSource(uuid, libraryUuid) returning the raw .esym / .efoo
// source string, while .get(uuid, libraryUuid) returns item properties.
// Prefer getDocumentSource and fall back to .get only when the source API
// is missing or returns no usable source.
const verifyOne = async (entry) => {
  const base = {
    partKey: entry.partKey,
    lcscId: entry.lcscId,
    found: false,
    supplierId: '',
    discontinued: false,
    pinCount: 0,
    hasValidBbox: false,
  };

  let dev = null;
  try {
    dev = await getDeviceByLcscId(entry.lcscId);
  } catch (e) {
    return { ...base, error: 'device not found by LCSC ID' };
  }

  if (!dev) {
    return { ...base, error: 'device not found by LCSC ID' };
  }

  const supplierId = String(
    (dev.supplierId ||
      (dev.otherProperty && dev.otherProperty['Supplier Part']) ||
      ''),
  )
    .trim()
    .toUpperCase();

  const symUuid =
    (dev.symbol && dev.symbol.uuid) ||
    dev.symbolUuid ||
    (dev.otherProperty && dev.otherProperty['Symbol']) ||
    '';
  const symLibUuid =
    (dev.symbol && dev.symbol.libraryUuid) || dev.libraryUuid || sysLibUuid;
  const fpUuid =
    (dev.footprint && dev.footprint.uuid) ||
    dev.footprintUuid ||
    (dev.otherProperty && dev.otherProperty['Footprint']) ||
    '';
  const fpLibUuid =
    (dev.footprint && dev.footprint.libraryUuid) || dev.libraryUuid || sysLibUuid;

  if (!symUuid || !fpUuid) {
    return {
      ...base,
      found: true,
      supplierId,
      discontinued: isDiscontinued(dev),
      error: 'missing symbolUuid or footprintUuid',
    };
  }

  const discontinued = isDiscontinued(dev);

  let symGeo = null;
  let fpGeo = null;
  let errMsg = '';
  try {
    [symGeo, fpGeo] = await Promise.all([
      eda.lib_Symbol.getGeometry(symUuid, symLibUuid),
      eda.lib_Footprint.getGeometry(fpUuid, fpLibUuid),
    ]);
  } catch (e) {
    errMsg = String((e && e.message) || e);
  }

  const pinCount = Array.isArray(symGeo && symGeo.pins)
    ? symGeo.pins.length
    : 0;
  const bbox =
    fpGeo &&
    (fpGeo.fullBBox || fpGeo.overallBBox || fpGeo.bodyBBox || fpGeo.bbox);
  const hasValidBbox =
    Boolean(
      bbox &&
        Number.isFinite(bbox.minX) &&
        Number.isFinite(bbox.maxX) &&
        Number.isFinite(bbox.minY) &&
        Number.isFinite(bbox.maxY) &&
        bbox.maxX > bbox.minX &&
        bbox.maxY > bbox.minY,
    );

  return {
    ...base,
    found: true,
    supplierId,
    discontinued,
    pinCount,
    hasValidBbox,
    ...(errMsg ? { error: errMsg } : {}),
  };
};

// ONE batched IPC: verify all 57 entries in concurrency chunks of 6.
const results = [];
for (let i = 0; i < entries.length; i += 6) {
  const batch = entries.slice(i, i + 6);
  const batchResults = await Promise.all(
    batch.map((entry) => verifyOne(entry)),
  );
  results.push(...batchResults);
}
return results;
`,
              {
                args: {
                  entries: catalog.parts.map((part) => ({
                    partKey: part.partKey,
                    lcscId: part.lcscId,
                  })),
                },
                timeoutMs: 150_000,
              },
            ),
        );

        expect(results.length).toBe(catalog.parts.length);

        const missing = results.filter(
          (result) =>
            !result.found ||
            result.error !== undefined ||
            result.supplierId.toUpperCase() !== result.lcscId ||
            /^C99\d{6,}$/i.test(result.supplierId) ||
            result.discontinued !== false ||
            result.pinCount < 2 ||
            !result.hasValidBbox,
        );
        if (missing.length > 0) {
          console.error(
            'Golden catalog live verification failures:\n' +
              missing.map((result) => JSON.stringify(result)).join('\n'),
          );
        }
        expect(missing).toEqual([]);

        for (const result of results) {
          expect(result.found).toBe(true);
          expect(result.supplierId.toUpperCase()).toBe(result.lcscId);
          expect(result.supplierId).not.toMatch(/^C99\d{6,}$/i);
          expect(result.discontinued).toBe(false);
          expect(result.pinCount).toBeGreaterThanOrEqual(2);
          expect(result.hasValidBbox).toBe(true);
        }
      } finally {
        await bridge.dispose();
      }
    },
    180_000,
  );

  it(
    'resolves customer preferences (0603 + easy_solder + domestic BLE MCU) to exact golden parts live',
    async () => {
      const spec = HardwareSpecSchema.parse({
        projectName: 'customer-preference-bom',
        title:
          'Customer preference BOM: 0603 passives, easy solder, domestic BLE MCU',
        summary: '客户偏好：我要0603封装，我要易于焊接，国产带蓝牙功能的mcu',
        estimatedComponentCount: 5,
        maxVoltageV: 5,
        board: { layers: 2, widthMm: 50, heightMm: 30 },
        powerRails: [
          {
            name: 'VCC',
            nominalVoltageV: 5,
            maxCurrentMa: 500,
            source: 'input',
          },
          {
            name: 'GND',
            nominalVoltageV: 0,
            maxCurrentMa: 0,
            source: 'ground',
          },
        ],
        bomPreferences: {
          goals: ['easy_solder'],
          preferredPassivePackage: '0603',
          origin: 'domestic',
        },
        bomRequirements: [
          {
            role: 'resistor',
            description: '10k pull-up resistor',
            count: 2,
            specs: { ohms: 10000 },
          },
          {
            role: 'capacitor',
            description: '100nF decoupling capacitor',
            count: 2,
            specs: { capacitanceUf: 0.1 },
          },
          {
            role: 'mcu',
            description: '国产带蓝牙功能的mcu',
            count: 1,
            requiredFeatures: ['ble'],
            preferModule: true,
          },
        ],
      });

      const bridge = await LcedaBridge.create({
        allowedModes: ['HALF_OFFLINE'],
        daemon: { preferredDisplay: 99 },
      });

      try {
        const result = await bridge.withSession(
          { headless: true },
          async (session) =>
            resolveBomFromSpec(createBridgeLibraryClient(session), spec),
        );

        const bomLock = BomLockSchema.parse(result.bomLock);
        expect(bomLock.parts).toHaveLength(3);

        const byRole = new Map(
          result.resolutions.map((resolution) => [resolution.role, resolution]),
        );
        const resistor = byRole.get('resistor');
        const capacitor = byRole.get('capacitor');
        const mcu = byRole.get('mcu');
        expect(resistor).toBeDefined();
        expect(capacitor).toBeDefined();
        expect(mcu).toBeDefined();

        expect(resistor?.part.lcscId).toBe('C25804');
        expect(resistor?.part.package).toBe('0603');
        expect(capacitor?.part.lcscId).toBe('C14663');
        expect(capacitor?.part.package).toBe('0603');
        expect(['C2935306', 'C2980301']).toContain(mcu?.part.lcscId);

        for (const part of bomLock.parts) {
          expect(part.pins.length).toBeGreaterThanOrEqual(2);
          expect(part.footprintBboxMil.maxX).toBeGreaterThan(
            part.footprintBboxMil.minX,
          );
          expect(part.footprintBboxMil.maxY).toBeGreaterThan(
            part.footprintBboxMil.minY,
          );
        }

        const conflicts = result.conflicts ?? [];
        expect(conflicts.length).toBeGreaterThan(0);
        expect(conflicts.some((conflict) => conflict.includes('0603'))).toBe(
          true,
        );
      } finally {
        await bridge.dispose();
      }
    },
    180_000,
  );
});
