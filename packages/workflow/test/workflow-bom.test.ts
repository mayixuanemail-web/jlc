import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LcedaBridge, ManagedSession } from '@jlc/bridge';
import {
  CatalogError,
  ParametricPartsDb,
  type GoldenCatalog,
  type LiveLibraryClient,
} from '@jlc/catalog';
import { CircuitIRSchema, HardwareSpecSchema, sha256CanonicalJson, type WishInput } from '@jlc/ir';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  extractCauseDiagnostics,
  WORKFLOW_FILES,
  WorkflowError,
  WorkflowManager,
  type SearchCatalogPartsOptions,
  type WorkflowManagerDeps,
} from '../src/index.js';

// ---------------------------------------------------------------------------
// Fixtures & helpers (all local temp dirs; no `lceda-pro` dependency)
// ---------------------------------------------------------------------------

function makeTempDir(): string {
  return join(tmpdir(), `jlc-wp3-bom-${randomUUID()}`);
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

const WISH: WishInput = {
  schemaVersion: '1.0.0',
  projectName: 'bom-wp3-test',
  title: '蓝牙温湿度控制器',
  prompt: '0603封装 易于焊接 国产带蓝牙功能的mcu',
  constraints: ['低成本', 'JLC基础库优先'],
  targetApps: ['desktop'],
  notes: '手工焊接优先',
};

function buildSpec(overrides?: Record<string, unknown>): Record<string, unknown> {
  return {
    projectName: 'bom-wp3-test',
    title: 'WP3 BOM orchestration test board',
    summary: '0603 阻容 易焊 国产带蓝牙功能的mcu',
    estimatedComponentCount: 3,
    maxVoltageV: 5,
    isAcMains: false,
    featureTags: [],
    board: { layers: 2, widthMm: 50, heightMm: 30 },
    manufacturing: {
      fab: 'jlc_standard_2layer',
      minTraceMil: 6,
      minClearanceMil: 6,
      minDrillMil: 12,
      minAnnularRingMil: 4,
      copperToEdgeMil: 12,
    },
    powerRails: [
      { name: 'VCC', nominalVoltageV: 5, maxCurrentMa: 500, source: 'regulated' },
      { name: 'GND', nominalVoltageV: 0, maxCurrentMa: 1000, source: 'ground' },
    ],
    bomRequirements: [
      {
        role: 'resistor',
        description: '0603 10k pull-up resistor',
        count: 2,
        category: 'resistor',
        specs: { ohms: 10000, package: '0603' },
      },
    ],
    bomPreferences: { goals: ['easy_solder'] },
    ...overrides,
  };
}

function buildCircuitIr(partKey: string, bomLock: unknown): Record<string, unknown> {
  return {
    projectName: 'bom-wp3-test',
    bomSha256: sha256CanonicalJson(bomLock),
    blocks: [{ id: 'block-power', name: 'Power' }],
    components: [
      { ref: 'R1', partKey, blockId: 'block-power' },
      { ref: 'R2', partKey, blockId: 'block-power' },
    ],
    nets: [
      { name: 'VCC', kind: 'power', connections: [{ ref: 'R1', pin: '1' }] },
      { name: 'GND', kind: 'ground', connections: [{ ref: 'R1', pin: '2' }] },
    ],
    noConnect: [],
    intents: [],
  };
}

const MOCK_DEVICE = {
  uuid: 'mock-device-uuid',
  supplierId: 'C25804',
  name: 'Mock 0603 10k Resistor',
  manufacturer: 'Mock',
  manufacturerId: 'Mock-MF-10K',
  symbol: { uuid: 'mock-symbol-uuid', libraryUuid: 'mock-symbol-library' },
  footprint: {
    uuid: 'mock-footprint-uuid',
    libraryUuid: 'mock-footprint-library',
    name: '0603',
  },
};

const MOCK_SYMBOL_GEOMETRY = {
  pins: [
    { pinNumber: '1', pinName: 'A', x: 0, y: 0 },
    { pinNumber: '2', pinName: 'B', x: 0.4, y: 0 },
  ],
};

const MOCK_FOOTPRINT_GEOMETRY = {
  fullBBox: { minX: 0, minY: 0, maxX: 40, maxY: 20 },
};

function createEmptyLibraryClient(): LiveLibraryClient {
  return {
    getSystemLibraryUuid: async () => 'mock-system-library-uuid',
    getDeviceByLcscId: async () => null,
    searchDevices: async () => [],
    getSymbolGeometry: async () => null,
    getFootprintGeometry: async () => null,
  } as unknown as LiveLibraryClient;
}

function createResolvingLibraryClient(): LiveLibraryClient {
  return {
    getSystemLibraryUuid: async () => 'mock-system-library-uuid',
    getDeviceByLcscId: async () => MOCK_DEVICE,
    searchDevices: async () => [],
    getSymbolGeometry: async () => MOCK_SYMBOL_GEOMETRY,
    getFootprintGeometry: async () => MOCK_FOOTPRINT_GEOMETRY,
  } as unknown as LiveLibraryClient;
}

function createPartNotFoundLibraryClient(): LiveLibraryClient {
  return {
    getSystemLibraryUuid: async () => {
      throw new CatalogError('PART_NOT_FOUND', 'No live LCSC candidate satisfies all hard constraints', {
        role: 'resistor',
        triedQueries: ['0603 10k pull-up', '10k resistor 0603'],
        unmetConstraints: ['origin=domestic'],
        closestCandidates: [],
      });
    },
    getDeviceByLcscId: async () => null,
    searchDevices: async () => [],
    getSymbolGeometry: async () => null,
    getFootprintGeometry: async () => null,
  } as unknown as LiveLibraryClient;
}

/**
 * WP-F test double for `LcedaBridge`: counts `withSession` calls, parks each
 * callback until the warm pool releases it, and lets `dispose()` await full
 * teardown. ZERO Electron.
 */
class MockWarmBridge {
  withSessionCalls = 0;
  disposed = false;
  injectNextInvokeError: unknown;
  private readonly pending = new Set<Promise<unknown>>();

  async withSession<T>(
    _options: { path?: string; headless?: boolean } | undefined,
    fn: (session: ManagedSession) => Promise<T>,
  ): Promise<T> {
    this.withSessionCalls += 1;
    const session: ManagedSession = {
      sessionId: `mock-cli-session-${this.withSessionCalls}`,
      renderId: -1,
      headless: true,
      path: '',
      runner: undefined as unknown as ManagedSession['runner'],
      invoke: <R>(code: string, invokeOpts?: { args?: Record<string, unknown> }): Promise<R> =>
        this.handleInvoke(code, invokeOpts) as Promise<R>,
    };
    let run!: Promise<T>;
    run = (async (): Promise<T> => {
      try {
        return await fn(session);
      } finally {
        this.pending.delete(run);
      }
    })();
    this.pending.add(run);
    return await run;
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.pending]);
    this.disposed = true;
  }

  private handleInvoke(
    code: string,
    invokeOpts?: { args?: Record<string, unknown> },
  ): Promise<unknown> {
    if (this.injectNextInvokeError !== undefined) {
      const injected = this.injectNextInvokeError;
      this.injectNextInvokeError = undefined;
      throw injected;
    }
    const args = invokeOpts?.args ?? {};
    if (Array.isArray(args['lcscIds'])) {
      return Promise.resolve(
        (args['lcscIds'] as string[]).map((id) => ({
          lcscId: id.trim().toUpperCase(),
          device: MOCK_DEVICE,
          symbolGeometry: MOCK_SYMBOL_GEOMETRY,
          footprintGeometry: MOCK_FOOTPRINT_GEOMETRY,
        })),
      );
    }
    if (code.includes('getSystemLibraryUuid')) {
      return Promise.resolve('mock-system-library-uuid');
    }
    if (typeof args['lcscId'] === 'string') {
      return Promise.resolve(MOCK_DEVICE);
    }
    if (typeof args['keyword'] === 'string') {
      return Promise.resolve([MOCK_DEVICE]);
    }
    if (typeof args['symbolUuid'] === 'string') {
      return Promise.resolve(MOCK_SYMBOL_GEOMETRY);
    }
    if (typeof args['footprintUuid'] === 'string') {
      return Promise.resolve(MOCK_FOOTPRINT_GEOMETRY);
    }
    return Promise.reject(
      new Error(`mock session: unhandled invoke (args=${JSON.stringify(args)})`),
    );
  }
}

/** In-memory parametric DB with three 0.1Ω / 250mW mock resistors (zero disk, zero Electron). */
function createInMemoryParametricDb(): ParametricPartsDb {
  const catalog: GoldenCatalog = {
    schemaVersion: '1.0.0',
    updatedAt: '2026-12-01T00:00:00.000Z',
    parts: ['C18199188', 'C18199189', 'C18199190'].map((lcscId) => ({
      partKey: lcscId,
      lcscId,
      roles: ['resistor'],
      description: `0603 0.1Ω 250mW mock resistor ${lcscId}`,
      value: '0.1Ω',
      package: '0603',
      jlcTierHint: 'basic',
      specs: { ohms: 0.1, powerW: 0.25, minPowerW: 0.25 },
      category: 'resistor',
      origin: 'domestic',
    })),
  };
  return ParametricPartsDb.buildFromSources({ goldenCatalog: catalog });
}

/** Error carrier with `code` + `details` used to verify DEF-06 cause passthrough. */
class DefectiveError extends Error {
  readonly code: string;
  readonly details: unknown;

  constructor(code: string, message: string, details: unknown) {
    super(message);
    this.name = 'DefectiveError';
    this.code = code;
    this.details = details;
  }
}

async function initSpecWorkspace(dir: string): Promise<void> {
  const manager = new WorkflowManager();
  await manager.initProject(dir, WISH);
  writeJson(join(dir, WORKFLOW_FILES.spec), buildSpec());
  await manager.validateSpecStage(dir);
}

function readState(dir: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(join(dir, WORKFLOW_FILES.state), 'utf8'),
  ) as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('WP3 @jlc/workflow BOM orchestration (DEF-05 / DEF-06)', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeTempDir();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('extractCauseDiagnostics pulls code + details off Error-like rejections (DEF-06)', () => {
    const withCause = new DefectiveError('PART_NOT_FOUND', 'boom', { triedQueries: ['q'] });
    expect(extractCauseDiagnostics(withCause)).toEqual({
      causeCode: 'PART_NOT_FOUND',
      causeDetails: { triedQueries: ['q'] },
    });

    expect(
      extractCauseDiagnostics({ code: 'SCH_COMPILE_FAILED', details: { issues: [] } }),
    ).toEqual({ causeCode: 'SCH_COMPILE_FAILED', causeDetails: { issues: [] } });

    expect(extractCauseDiagnostics(new Error('no diagnostics'))).toEqual({});
    expect(extractCauseDiagnostics('plain string')).toEqual({});
    expect(extractCauseDiagnostics(null)).toEqual({});
    expect(extractCauseDiagnostics({ code: '', details: undefined })).toEqual({});
  });

  describe('analyzeBomNeeds', () => {
    it('analyzes a bare prompt without any workspace (0603 + easy_solder + BLE)', async () => {
      const manager = new WorkflowManager();
      const analysis = await manager.analyzeBomNeeds({
        prompt: '我要0603封装的电阻，易于焊接，国产带蓝牙功能的mcu',
      });

      expect(analysis.hasWish).toBe(false);
      expect(analysis.hasSpec).toBe(false);
      expect(analysis.effectivePreferences.preferredPassivePackage).toBe('0603');
      expect(analysis.effectivePreferences.goals).toContain('easy_solder');
      expect(analysis.detectedRoles).toContain('mcu');
      expect(analysis.detectedFeatures).toContain('ble');
      expect(analysis.conflicts.some((c) => c.includes('0603'))).toBe(true);
      expect(
        analysis.clarificationQuestions.some((q) => q.id === 'ble_module_vs_bare'),
      ).toBe(true);
      expect(analysis.strategySummary.length).toBeGreaterThan(0);
    });

    it('reads wish.yaml from an uninitialized project dir (state.json not required)', async () => {
      mkdirSync(dir, { recursive: true });
      writeJson(join(dir, WORKFLOW_FILES.wish), WISH);

      const manager = new WorkflowManager();
      const analysis = await manager.analyzeBomNeeds({ projectDir: dir });

      expect(analysis.hasWish).toBe(true);
      expect(analysis.hasSpec).toBe(false);
      expect(analysis.projectName).toBe('bom-wp3-test');
    });

    it('detects 0603 + easy_solder conflicts and clarification questions from wish.yaml + spec.yaml', async () => {
      mkdirSync(dir, { recursive: true });
      writeJson(join(dir, WORKFLOW_FILES.wish), WISH);
      writeJson(join(dir, WORKFLOW_FILES.spec), buildSpec());

      const manager = new WorkflowManager();
      const analysis = await manager.analyzeBomNeeds({ projectDir: dir });

      expect(analysis.hasWish).toBe(true);
      expect(analysis.hasSpec).toBe(true);
      expect(analysis.conflicts.some((c) => c.includes('0603'))).toBe(true);
      expect(analysis.clarificationQuestions.length).toBeGreaterThan(0);
    });

    it('rejects an invalid spec.yaml with INVALID_IR_FILE', async () => {
      mkdirSync(dir, { recursive: true });
      writeJson(join(dir, WORKFLOW_FILES.wish), WISH);
      writeJson(join(dir, WORKFLOW_FILES.spec), { projectName: 'bom-wp3-test', title: 123 });

      const manager = new WorkflowManager();
      await expect(manager.analyzeBomNeeds({ projectDir: dir })).rejects.toMatchObject({
        code: 'INVALID_IR_FILE',
      });
    });
  });

  describe('searchCatalogParts', () => {
    it('performs zero-Electron Golden Catalog search for "0603 5.1k"', async () => {
      const manager = new WorkflowManager();
      const result = await manager.searchCatalogParts({ query: '0603 5.1k' });

      expect(Array.isArray(result.candidates)).toBe(true);
      expect(result.candidates.length).toBeGreaterThan(0);
      expect(typeof result.source).toBe('string');
    });

    it('returns domestic BLE MCU candidates for "国产带蓝牙功能的mcu"', async () => {
      const manager = new WorkflowManager();
      const result = await manager.searchCatalogParts({
        query: '国产带蓝牙功能的mcu',
      });

      expect(result.candidates.length).toBeGreaterThan(0);
      expect(result.candidates[0]?.lcscId).toBeTruthy();
    });

    it('honors explicit goals (easy_solder) without Electron', async () => {
      const manager = new WorkflowManager();
      const result = await manager.searchCatalogParts({
        query: '0603 电阻',
        goals: ['easy_solder'] as SearchCatalogPartsOptions['goals'],
      });

      expect(result.candidates.length).toBeGreaterThan(0);
      expect(Array.isArray(result.warnings)).toBe(true);
    });

    it('uses an injected libraryClient for source auto/live without creating a bridge', async () => {
      const manager = new WorkflowManager({
        libraryClient: createEmptyLibraryClient(),
        bridgeFactory: (() => {
          throw new Error('BRIDGE_SHOULD_NOT_BE_CREATED');
        }) as unknown as WorkflowManagerDeps['bridgeFactory'],
      });

      for (const source of ['auto', 'live'] as const) {
        const result = await manager.searchCatalogParts({
          query: '0603 10k',
          source,
          libraryClient: createEmptyLibraryClient(),
        });
        expect(Array.isArray(result.candidates)).toBe(true);
      }
    });
  });

  describe('proposeBomStage (read-only proposal)', () => {
    it('returns Top-K candidates, strategy summary and conflicts without writing artifacts', async () => {
      mkdirSync(dir, { recursive: true });
      writeJson(join(dir, WORKFLOW_FILES.wish), WISH);
      writeJson(join(dir, WORKFLOW_FILES.spec), buildSpec());

      const manager = new WorkflowManager();
      const proposal = await manager.proposeBomStage(dir, {
        source: 'catalog',
        topK: 2,
      });

      expect(proposal.projectName).toBe('bom-wp3-test');
      expect(proposal.specSha256).toBe(sha256CanonicalJson(HardwareSpecSchema.parse(buildSpec())));
      expect(proposal.proposals.length).toBe(1);
      expect(proposal.proposals[0]?.candidates.length).toBeGreaterThan(0);
      expect(proposal.proposals[0]?.candidates.length).toBeLessThanOrEqual(2);
      expect(proposal.proposals[0]?.candidates[0]?.lcscId).toBeTruthy();
      expect(proposal.effectivePreferences.goals).toContain('easy_solder');
      expect(proposal.conflicts.some((c) => c.includes('0603'))).toBe(true);
      expect(Array.isArray(proposal.warnings)).toBe(true);
      expect(typeof proposal.allHardConstraintsSatisfied).toBe('boolean');
      expect(proposal.clarificationQuestions.length).toBeGreaterThan(0);

      // Key invariant: read-only — neither bom.lock.json nor state.json may appear.
      expect(existsSync(join(dir, WORKFLOW_FILES.bom))).toBe(false);
      expect(existsSync(join(dir, WORKFLOW_FILES.state))).toBe(false);
    });

    it('does not mutate an existing state.json (currentState / irHashes untouched)', async () => {
      const manager = new WorkflowManager();
      await manager.initProject(dir, WISH);
      writeJson(join(dir, WORKFLOW_FILES.spec), buildSpec());

      const before = readState(dir);
      await manager.proposeBomStage(dir, { source: 'catalog' });
      const after = readState(dir);

      expect(after.currentState).toBe(before.currentState);
      expect(after.irHashes).toEqual(before.irHashes);
      expect(existsSync(join(dir, WORKFLOW_FILES.bom))).toBe(false);
    });

    it('lets bomPreferencesOverride win over spec.bomPreferences and parsed wish text', async () => {
      mkdirSync(dir, { recursive: true });
      writeJson(join(dir, WORKFLOW_FILES.wish), WISH);
      writeJson(join(dir, WORKFLOW_FILES.spec), buildSpec());

      const manager = new WorkflowManager();
      const proposal = await manager.proposeBomStage(dir, {
        source: 'catalog',
        bomPreferencesOverride: { goals: ['compact'] },
      });

      expect(proposal.effectivePreferences.goals).toContain('compact');
    });
  });

  describe('resolveBomStage', () => {
    it('returns resolutions / warnings / conflicts alongside state + bomLock', async () => {
      await initSpecWorkspace(dir);

      const manager = new WorkflowManager();
      const res = await manager.resolveBomStage(dir, {
        libraryClient: createResolvingLibraryClient(),
      });

      expect(res.state.currentState).toBe('BOM_LOCKED');
      expect(res.bomLock.parts.length).toBeGreaterThan(0);
      expect(res.resolutions?.length).toBe(1);
      expect(res.resolutions?.[0]?.role).toBe('resistor');
      expect(res.resolutions?.[0]?.source).toBe('golden_catalog');
      expect(res.resolutions?.[0]?.part.lcscId).toBe('C25804');
      expect(res.warnings ?? []).toEqual(expect.any(Array));
      expect(res.conflicts?.some((c) => c.includes('0603'))).toBe(true);
      expect(existsSync(join(dir, WORKFLOW_FILES.bom))).toBe(true);
    });

    it('preserves PART_NOT_FOUND cause diagnostics on STAGE_EXECUTION_FAILED (DEF-06)', async () => {
      await initSpecWorkspace(dir);

      const manager = new WorkflowManager();
      let caught: unknown;
      try {
        await manager.resolveBomStage(dir, {
          libraryClient: createPartNotFoundLibraryClient(),
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(WorkflowError);
      expect(caught).toMatchObject({
        code: 'STAGE_EXECUTION_FAILED',
        details: {
          causeCode: 'PART_NOT_FOUND',
          causeDetails: {
            role: 'resistor',
            triedQueries: ['0603 10k pull-up', '10k resistor 0603'],
            unmetConstraints: ['origin=domestic'],
            closestCandidates: [],
          },
        },
      });
      expect((caught as WorkflowError).cause).toBeInstanceOf(CatalogError);
    });
  });

  describe('compile stage DEF-06 passthrough', () => {
    it('compileSchematicStage preserves SCH_COMPILE_FAILED cause diagnostics', async () => {
      await initSpecWorkspace(dir);
      const manager = new WorkflowManager({
        schematicCompiler: (async () => {
          throw new DefectiveError('SCH_COMPILE_FAILED', 'offline gate rejected netlist', [
            { code: 'SCH_G1', message: 'unconnected net VCC' },
          ]);
        }) as unknown as WorkflowManagerDeps['schematicCompiler'],
      });

      const res = await manager.resolveBomStage(dir, {
        libraryClient: createResolvingLibraryClient(),
      });
      await manager.approveGate(dir, 'gate1');
      const partKey = res.bomLock.parts[0]?.partKey ?? '';
      writeJson(join(dir, WORKFLOW_FILES.circuit), buildCircuitIr(partKey, res.bomLock));

      let caught: unknown;
      try {
        await manager.compileSchematicStage(dir);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(WorkflowError);
      expect(caught).toMatchObject({
        code: 'STAGE_EXECUTION_FAILED',
        details: {
          causeCode: 'SCH_COMPILE_FAILED',
          causeDetails: [{ code: 'SCH_G1', message: 'unconnected net VCC' }],
        },
      });
    });

    it('compilePcbStage preserves PCB_COMPILE_FAILED cause diagnostics', async () => {
      await initSpecWorkspace(dir);
      const manager = new WorkflowManager({
        schematicCompiler: (async () => {
          const projectDir = join(dir, 'mock-sch.eprj3');
          mkdirSync(projectDir, { recursive: true });
          const manifestPath = join(projectDir, 'mock-schematic.eprj3');
          writeFileSync(manifestPath, 'mock', 'utf8');
          return { projectName: 'bom-wp3-test', projectDir, manifestPath };
        }) as unknown as WorkflowManagerDeps['schematicCompiler'],
        pcbCompiler: (async () => {
          throw new DefectiveError('PCB_COMPILE_FAILED', 'DRC violations', [
            { code: 'DRC-01', message: 'trace clearance 4mil < 5mil' },
            { code: 'DRC-02', message: 'collision R1 vs footprint' },
          ]);
        }) as unknown as WorkflowManagerDeps['pcbCompiler'],
      });

      const res = await manager.resolveBomStage(dir, {
        libraryClient: createResolvingLibraryClient(),
      });
      await manager.approveGate(dir, 'gate1');
      const partKey = res.bomLock.parts[0]?.partKey ?? '';
      const circuitIr = buildCircuitIr(partKey, res.bomLock);
      writeJson(join(dir, WORKFLOW_FILES.circuit), circuitIr);

      await manager.compileSchematicStage(dir);
      await manager.approveGate(dir, 'gate2');

      writeJson(join(dir, WORKFLOW_FILES.pcb), {
        projectName: 'bom-wp3-test',
        circuitSha256: sha256CanonicalJson(CircuitIRSchema.parse(circuitIr)),
        board: { layers: 2, widthMm: 50, heightMm: 30 },
        placements: [
          { strategy: 'absolute', ref: 'R1', xMm: 5, yMm: 5 },
          { strategy: 'absolute', ref: 'R2', xMm: 15, yMm: 5 },
        ],
        netClasses: [],
        pours: [],
      });

      let caught: unknown;
      try {
        await manager.compilePcbStage(dir);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(WorkflowError);
      expect(caught).toMatchObject({
        code: 'STAGE_EXECUTION_FAILED',
        details: {
          causeCode: 'PCB_COMPILE_FAILED',
          causeDetails: [
            { code: 'DRC-01', message: 'trace clearance 4mil < 5mil' },
            { code: 'DRC-02', message: 'collision R1 vs footprint' },
          ],
        },
      });
    });
  });
});

describe('WP-F warm session pool + parametric DB + batch/reference blocks', () => {
  let dir: string;

  beforeEach(() => {
    dir = makeTempDir();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reuses ONE warm cli session across search / propose / resolve and closes cleanly on dispose()', async () => {
    const mockBridge = new MockWarmBridge();
    const manager = new WorkflowManager({
      bridgeFactory: async () => mockBridge as unknown as LcedaBridge,
    });

    const search = await manager.searchCatalogParts({ query: '0603 10k', source: 'live' });
    expect(search.candidates.length).toBeGreaterThan(0);

    await initSpecWorkspace(dir);
    const proposal = await manager.proposeBomStage(dir, { source: 'live' });
    expect(proposal.proposals.length).toBeGreaterThan(0);
    expect(proposal.proposals[0]?.candidates.length).toBeGreaterThan(0);

    const res = await manager.resolveBomStage(dir);
    expect(res.state.currentState).toBe('BOM_LOCKED');
    expect(res.bomLock.parts.length).toBeGreaterThan(0);

    // ZERO extra withSession: all three BOM entry points shared the warm session.
    expect(mockBridge.withSessionCalls).toBe(1);
    await manager.dispose();
    expect(mockBridge.disposed).toBe(true);
  });

  it('opens a fresh session per call when reuseLibrarySession is false', async () => {
    const created: MockWarmBridge[] = [];
    const manager = new WorkflowManager({
      reuseLibrarySession: false,
      bridgeFactory: async () => {
        const bridge = new MockWarmBridge();
        created.push(bridge);
        return bridge as unknown as LcedaBridge;
      },
    });

    for (let i = 0; i < 3; i++) {
      const result = await manager.searchCatalogParts({ query: '0603 10k', source: 'live' });
      expect(result.candidates.length).toBeGreaterThan(0);
    }

    expect(created.length).toBe(3);
    expect(created.every((bridge) => bridge.withSessionCalls === 1)).toBe(true);
    expect(created.every((bridge) => bridge.disposed)).toBe(true);
    await manager.dispose();
  });

  it('retries ONCE with a fresh warm session when a REUSED session dies (transport failure)', async () => {
    const mockBridge = new MockWarmBridge();
    const manager = new WorkflowManager({
      bridgeFactory: async () => mockBridge as unknown as LcedaBridge,
    });

    const first = await manager.searchCatalogParts({ query: '0603 10k', source: 'live' });
    expect(first.candidates.length).toBeGreaterThan(0);

    mockBridge.injectNextInvokeError = new Error('session invoke failed: transport closed');
    const second = await manager.searchCatalogParts({ query: '0603 10k', source: 'live' });
    expect(second.candidates.length).toBeGreaterThan(0);

    expect(mockBridge.withSessionCalls).toBe(2);
    await manager.dispose();
    expect(mockBridge.disposed).toBe(true);
  });

  it('never retries structured CatalogError outcomes on a REUSED session', async () => {
    const mockBridge = new MockWarmBridge();
    const manager = new WorkflowManager({
      bridgeFactory: async () => mockBridge as unknown as LcedaBridge,
    });

    const first = await manager.searchCatalogParts({ query: '0603 10k', source: 'live' });
    expect(first.candidates.length).toBeGreaterThan(0);

    mockBridge.injectNextInvokeError = new CatalogError('PART_NOT_FOUND', 'no live candidate', {
      role: 'resistor',
    });
    let caught: unknown;
    try {
      await manager.searchCatalogParts({ query: '0603 10k', source: 'live' });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(WorkflowError);
    expect(caught).toMatchObject({
      code: 'STAGE_EXECUTION_FAILED',
      details: { causeCode: 'PART_NOT_FOUND' },
    });
    // No retry: structured catalog outcomes must surface unchanged.
    expect(mockBridge.withSessionCalls).toBe(1);
    await manager.dispose();
  });

  it('searchCatalogPartsBatch runs multiple structured parametric queries with zero Electron', async () => {
    const manager = new WorkflowManager({
      parametricDb: createInMemoryParametricDb(),
      bridgeFactory: (() => {
        throw new Error('BRIDGE_SHOULD_NOT_BE_CREATED');
      }) as unknown as WorkflowManagerDeps['bridgeFactory'],
    });

    const batch = await manager.searchCatalogPartsBatch([
      { query: '0603 0.1Ω resistor', role: 'resistor', ohms: 0.1, source: 'local' },
      { ohms: 0.1, minPowerW: 0.25, source: 'auto' },
      { query: '0603', mounting: 'smd', source: 'local' },
    ]);

    expect(batch.totalQueries).toBe(3);
    expect(batch.results.length).toBe(3);
    expect(typeof batch.batchElapsedMs).toBe('number');
    expect(batch.results[0]?.candidates.length).toBeGreaterThan(0);
    expect(batch.results[1]?.source).toBe('parametric_db');
    expect(batch.results[2]?.candidates.length).toBeGreaterThan(0);
  });

  it('getReferenceBlocks returns matching V1 reference blocks (RS485 / 24V buck)', async () => {
    const manager = new WorkflowManager();

    const rs485 = await manager.getReferenceBlocks({ query: 'RS485' });
    expect(rs485.totalBlocks).toBe(16);
    expect(rs485.matched).toBeGreaterThan(0);
    expect(rs485.blocks[0]?.id).toBe('rs485-transceiver-bus');

    const buck = await manager.getReferenceBlocks({ query: '24V buck' });
    expect(buck.matched).toBeGreaterThan(0);
    expect(buck.blocks.some((block) => block.id === 'industrial-24v-buck-5v')).toBe(true);
  });

  it('proposeBomStage forwards lintReport / costSummary / unresolvedSlots (WP-E)', async () => {
    mkdirSync(dir, { recursive: true });
    writeJson(join(dir, WORKFLOW_FILES.wish), WISH);
    writeJson(join(dir, WORKFLOW_FILES.spec), buildSpec());

    const manager = new WorkflowManager();
    const proposal = await manager.proposeBomStage(dir, { source: 'catalog' });

    expect(proposal.lintReport).toBeDefined();
    expect(typeof proposal.lintReport?.ok).toBe('boolean');
    expect(typeof proposal.lintReport?.unresolvedSlots).toBe('number');
    expect(proposal.costSummary).toBeDefined();
    expect(proposal.costSummary?.uniqueParts).toBeGreaterThanOrEqual(1);
  });

  it('resolveBomStage forwards lintReport / costSummary / requirementBindings (WP-E)', async () => {
    await initSpecWorkspace(dir);
    const manager = new WorkflowManager();
    const res = await manager.resolveBomStage(dir, {
      libraryClient: createResolvingLibraryClient(),
    });

    expect(res.lintReport).toBeDefined();
    expect(typeof res.lintReport?.ok).toBe('boolean');
    expect(res.costSummary?.uniqueParts).toBeGreaterThanOrEqual(1);
    expect(res.requirementBindings?.length).toBe(1);
    expect(res.requirementBindings?.[0]?.role).toBe('resistor');
    expect(res.requirementBindings?.[0]?.partKey).toBeTruthy();
  });

  it('injected in-memory parametricDb enables zero-Electron auto search without invoking bridgeFactory', async () => {
    const manager = new WorkflowManager({
      parametricDb: createInMemoryParametricDb(),
      bridgeFactory: (() => {
        throw new Error('BRIDGE_SHOULD_NOT_BE_CREATED');
      }) as unknown as WorkflowManagerDeps['bridgeFactory'],
    });

    const result = await manager.searchCatalogParts({
      ohms: 0.1,
      minPowerW: 0.25,
      source: 'auto',
    });
    expect(result.candidates.length).toBeGreaterThanOrEqual(3);
    expect(result.source).toBe('parametric_db');
  });

  it('dispose() is idempotent and safe when idle', async () => {
    const manager = new WorkflowManager();
    await manager.dispose();
    await manager.dispose();
    expect(manager).toBeInstanceOf(WorkflowManager);
  });
});
