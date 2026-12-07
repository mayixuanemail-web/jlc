import { EventEmitter } from 'node:events';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  abortSession,
  batchModifyPcbComponents,
  batchSearchDevices,
  BridgeError,
  clearPcbRouting,
  CliRunner,
  closeSession,
  configurePcbDesignRules,
  createEprj3Project,
  createPcbBoardOutline,
  createPcbMountingHole,
  createPcbPour,
  decodeExportedCsvBytes,
  deleteProject,
  exportPcbBomCsv,
  exportPcbCplCsv,
  exportPcbDsn,
  exportPcbGerber,
  exportPcbSidePng,
  getAllPcbComponents,
  getAllRatlines,
  getPcbCanvasOrigin,
  HeadlessBridgeDaemon,
  importChangesFromSchematic,
  importPcbSes,
  openAndActivatePcbDocument,
  openSession,
  parsePcbDrcDetailedResponse,
  runPcbDrcDetailed,
  savePcbDocument,
  searchDevices,
  setPcbCanvasOrigin,
  startCalculatingRatlines,
  waitForSchDocsConsistent,
  withSession,
  type ManagedSession,
} from '../src/index.js';

function createMockRunner(
  handler: (args: readonly string[]) => unknown,
): CliRunner {
  const runner = new CliRunner({ executable: '/mock/lceda-pro' });
  vi.spyOn(runner, 'execJson').mockImplementation(async (args) => ({
    ok: true,
    value: handler(args),
    logs: [],
    durationMs: 1,
  }));
  return runner;
}

describe('@jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers', () => {
  it('protects origin="user" sessions (USER_SESSION_PROTECTED) on closeSession and abortSession', async () => {
    const runner = createMockRunner((args) => {
      if (args[0] === 'session' && args[1] === 'list') {
        return [
          {
            sessionId: 'user-win-1',
            renderId: 1,
            status: 'alive',
            headless: false,
            origin: 'user',
            path: '/tmp/user-proj.eprj3',
            title: 'User Project',
          },
          {
            sessionId: 'cli-win-2',
            renderId: 2,
            status: 'alive',
            headless: true,
            origin: 'cli',
            path: null,
            title: 'Headless',
          },
        ];
      }
      return {};
    });

    await expect(closeSession(runner, 'user-win-1')).rejects.toMatchObject({
      code: 'USER_SESSION_PROTECTED',
    });
    await expect(abortSession(runner, 'user-win-1')).rejects.toMatchObject({
      code: 'USER_SESSION_PROTECTED',
    });

    await closeSession(runner, 'cli-win-2');
    expect(runner.execJson).toHaveBeenCalledWith(
      ['session', 'close', '--session', 'cli-win-2', '--destroy'],
      { timeoutMs: 15_000 },
    );
  });

  it('throws SESSION_OPEN_FAILED on missing sessionId and always destroys session in withSession', async () => {
    const badRunner = createMockRunner(() => ({}));
    await expect(openSession(badRunner)).rejects.toMatchObject({
      code: 'SESSION_OPEN_FAILED',
    });

    const calls: Array<readonly string[]> = [];
    const runner = createMockRunner((args) => {
      calls.push([...args]);
      if (args[0] === 'open') {
        return {
          sessionId: 'cli-s-99',
          renderId: 99,
          path: '',
          headless: true,
        };
      }
      return {};
    });

    await expect(
      withSession(runner, { headless: true }, async () => {
        throw new Error('boom inside callback');
      }),
    ).rejects.toThrow('boom inside callback');

    expect(
      calls.some(
        (c) =>
          c[0] === 'session' &&
          c[1] === 'close' &&
          c.includes('--destroy') &&
          c.includes('cli-s-99'),
      ),
    ).toBe(true);
  });

  it('handles DAEMON_LOCK_TIMEOUT for live PID lock and recovers stale dead PID lock', async () => {
    const lockPath = join(tmpdir(), `jlc-test-lock-${Date.now()}.lock`);
    try {
      // Live lock held by current process PID should time out cleanly
      writeFileSync(
        lockPath,
        JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }),
        'utf8',
      );
      const lockedDaemon = new HeadlessBridgeDaemon({
        cliExecutable: '/mock/lceda-pro',
        lockFilePath: lockPath,
        lockTimeoutMs: 250,
      });
      await expect(lockedDaemon.start()).rejects.toMatchObject({
        code: 'DAEMON_LOCK_TIMEOUT',
      });

      // Stale lock held by dead PID 999999 should be cleared and allow fast-path reuse
      writeFileSync(
        lockPath,
        JSON.stringify({ pid: 999999, createdAt: new Date().toISOString() }),
        'utf8',
      );
      const staleRecoveryDaemon = new HeadlessBridgeDaemon({
        cliExecutable: '/mock/lceda-pro',
        lockFilePath: lockPath,
        lockTimeoutMs: 500,
        doctorFn: async () => ({
          endpoint: 'mock',
          connected: true,
          bridgeVersion: '4.1.123',
          versionMatch: true,
          resultChannel: null,
        }),
      });
      await staleRecoveryDaemon.start();
      expect(staleRecoveryDaemon.isOwnedBridge).toBe(false);
      await staleRecoveryDaemon.stop();
      expect(existsSync(lockPath)).toBe(false);
    } finally {
      try {
        unlinkSync(lockPath);
      } catch {
        // ignore
      }
    }
  });

  it('throws DAEMON_START_FAILED when Xvfb or owner process exits prematurely', async () => {
    const lockPath = join(tmpdir(), `jlc-test-fail-${Date.now()}.lock`);
    const daemon = new HeadlessBridgeDaemon({
      cliExecutable: '/mock/lceda-pro',
      lockFilePath: lockPath,
      preferredDisplay: 180,
      startTimeoutMs: 400,
      doctorFn: async () => ({
        endpoint: 'mock',
        connected: false,
        bridgeVersion: null,
        versionMatch: null,
        resultChannel: null,
      }),
      fileExistsFn: (p) => p.includes('/tmp/.X11-unix/X'),
      spawnFn: (() => {
        const proc = new EventEmitter() as EventEmitter & {
          pid: number;
          unref: () => void;
        };
        proc.pid = 888888;
        proc.unref = () => {};
        setTimeout(() => proc.emit('exit', 1), 20);
        return proc;
      }) as never,
      killFn: (() => {
        const err = new Error('ESRCH') as NodeJS.ErrnoException;
        err.code = 'ESRCH';
        throw err;
      }) as never,
    });

    await expect(daemon.start()).rejects.toMatchObject({
      code: 'DAEMON_START_FAILED',
    });
    expect(existsSync(lockPath)).toBe(false);
  });

  it('rejects INCOMPLETE_RESULT with DRC_INCOMPLETE_RESULT and wraps API_OPERATION_FAILED cleanly', async () => {
    expect(() =>
      parsePcbDrcDetailedResponse({
        ok: false,
        errorCode: 'INCOMPLETE_RESULT',
        errorMessage: 'Track rule check failed',
      }),
    ).toThrowError(expect.objectContaining({ code: 'DRC_INCOMPLETE_RESULT' }));

    const mockSession: ManagedSession = {
      sessionId: 's1',
      renderId: 1,
      headless: true,
      path: '',
      runner: new CliRunner({ executable: '/mock/lceda-pro' }),
      invoke: vi.fn(async (code: string) => {
        if (code.includes('pcb_Drc.checkDetailed')) {
          return {
            ok: false,
            errorCode: 'INCOMPLETE_RESULT',
            errorMessage: 'Clearance check aborted',
          };
        }
        if (code.includes('dmt_Project.createProject')) {
          return { ok: false, reason: 'disk readonly' };
        }
        if (code.includes('pcb_Document.importChanges')) {
          return false;
        }
        if (code.includes('pcb_Document.save')) {
          return false;
        }
        if (code.includes('dmt_Project.deleteProject')) {
          return false;
        }
        if (code.includes('waitForAllDocsConsistent')) {
          return { ok: false, timeout: false };
        }
        return true;
      }) as unknown as ManagedSession['invoke'],
    };

    await expect(runPcbDrcDetailed(mockSession)).rejects.toMatchObject({
      code: 'DRC_INCOMPLETE_RESULT',
    });
    await expect(
      createEprj3Project(mockSession, { friendlyName: 'fail-proj' }),
    ).rejects.toMatchObject({ code: 'API_OPERATION_FAILED' });
    await expect(
      importChangesFromSchematic(mockSession, 'sch-uuid-1'),
    ).rejects.toMatchObject({ code: 'API_OPERATION_FAILED' });
    await expect(savePcbDocument(mockSession)).rejects.toMatchObject({
      code: 'API_OPERATION_FAILED',
    });
    await expect(
      deleteProject(mockSession, 'proj-uuid-1'),
    ).rejects.toMatchObject({ code: 'API_OPERATION_FAILED' });
    await expect(waitForSchDocsConsistent(mockSession)).rejects.toMatchObject({
      code: 'API_OPERATION_FAILED',
    });
  });

  it('falls back cleanly from batchSearchDevices to searchDevices on known v4.1.123 error', async () => {
    const mockSession: ManagedSession = {
      sessionId: 's2',
      renderId: 2,
      headless: true,
      path: '',
      runner: new CliRunner({ executable: '/mock/lceda-pro' }),
      invoke: vi.fn(async (code: string, opts?: { args?: Record<string, unknown> }) => {
        if (code.includes('batchSearchDevices')) {
          throw new BridgeError(
            'CLI_ENVELOPE_ERROR',
            'CLI command failed: unexpected batch-search response shape: "result.lists" is not an array',
            { cliErrorCode: 'EXECUTION_ERROR' },
          );
        }
        const kw = (opts?.args as { keyword?: string } | undefined)?.keyword;
        return [
          {
            uuid: 'dev-1',
            name: kw,
            supplierId: 'C14663',
          },
        ];
      }) as unknown as ManagedSession['invoke'],
    };

    const groups = await batchSearchDevices(mockSession, [
      { wd: '100nF 0603', limit: 3 },
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.usedFallback).toBe(true);
    expect(groups[0]?.devices[0]?.supplierId).toBe('C14663');
  });

  it('decodes UTF-16LE BOM TSV and UTF-8 BOM/plain CSV cleanly via decodeExportedCsvBytes', () => {
    const tsvText = 'Designator\tComment\tFootprint\r\nC1\t100nF, 16V\t0603\r\nU1\t"AMS1117"\tSOT-223\r\n';
    const utf16Body = Buffer.from(tsvText, 'utf16le');
    const utf16WithBom = new Uint8Array(2 + utf16Body.length);
    utf16WithBom[0] = 0xff;
    utf16WithBom[1] = 0xfe;
    utf16WithBom.set(utf16Body, 2);

    const decodedCsv = decodeExportedCsvBytes(utf16WithBom, true);
    expect(decodedCsv).toBe(
      'Designator,Comment,Footprint\nC1,"100nF, 16V",0603\nU1,AMS1117,SOT-223\n',
    );

    const decodedTsv = decodeExportedCsvBytes(utf16WithBom, false);
    expect(decodedTsv).toContain('\t');
    expect(decodedTsv).not.toContain('\r');

    const utf8Text = 'Designator,Mid X,Mid Y\nR1,10.0,12.5\n';
    const utf8Plain = new TextEncoder().encode(utf8Text);
    expect(decodeExportedCsvBytes(utf8Plain, false)).toBe(utf8Text);

    const utf8Bom = new Uint8Array(3 + utf8Plain.length);
    utf8Bom[0] = 0xef;
    utf8Bom[1] = 0xbb;
    utf8Bom[2] = 0xbf;
    utf8Bom.set(utf8Plain, 3);
    expect(decodeExportedCsvBytes(utf8Bom, true)).toBe(utf8Text);
  });

  it('handles PCB document activation, origin, outline, mounting hole, components, rules, and pours', async () => {
    const existingNetClasses: Array<{ name: string; nets: string[] }> = [
      { name: 'SIG', nets: ['CC1'] },
    ];
    const addNetCalls: Array<{ name: string; nets: string | string[] }> = [];
    let overwrittenCfg: Record<string, unknown> | null = null;
    let overwrittenNetRules: unknown[] | null = null;

    const fakeEda = {
      dmt_EditorControl: {
        openDocument: vi.fn(async (uuid: string) => (uuid === 'pcb-uuid-1' ? 'tab-pcb-1' : undefined)),
        waitForDocumentReady: vi.fn(async () => true),
        activateDocument: vi.fn(async () => true),
      },
      pcb_Document: {
        setCanvasOrigin: vi.fn(async () => true),
        getCanvasOrigin: vi.fn(async () => ({ offsetX: 0, offsetY: 0 })),
        clearRouting: vi.fn(async () => true),
      },
      pcb_MathPolygon: {
        createPolygon: vi.fn((path: unknown[]) => ({ getSource: () => path })),
      },
      pcb_PrimitivePolyline: {
        create: vi.fn(async () => ({ getState_PrimitiveId: () => 'outline-1' })),
      },
      pcb_PrimitivePad: {
        create: vi.fn(async () => ({ getState_PrimitiveId: () => 'mh-1' })),
      },
      pcb_PrimitiveComponent: {
        getAll: vi.fn(async () => [
          {
            getState_PrimitiveId: () => 'comp-1',
            getState_Designator: () => 'R1',
            getState_Name: () => '10k',
            getState_Layer: () => 1,
            getState_X: () => 500,
            getState_Y: () => 400,
            getState_Rotation: () => 90,
            getAllPins: async () => [
              {
                getState_PrimitiveId: () => 'pad-1',
                getState_PadNumber: () => '1',
                getState_X: () => 500,
                getState_Y: () => 430,
                getState_Rotation: () => 90,
                getState_Layer: () => 1,
                getState_Net: () => 'VCC',
                getState_Pad: () => ['RECT', 30, 20],
                getState_Hole: () => null,
              },
            ],
          },
        ]),
      },
      pcb_Drc: {
        getAllNetClasses: vi.fn(async () => existingNetClasses),
        createNetClass: vi.fn(async (name: string, nets: string[]) => {
          existingNetClasses.push({ name, nets });
          return true;
        }),
        addNetToNetClass: vi.fn(async (name: string, nets: string | string[]) => {
          addNetCalls.push({ name, nets });
          return true;
        }),
        getCurrentRuleConfiguration: vi.fn(async () => ({
          name: 'JLCPCB',
          config: {
            Spacing: {
              'Safe Spacing': {
                copperThickness1oz: {
                  row: ['Track', 'Board Outline', 'Hole'],
                  tables: { '1': { content: [[0.102], [0.3, 0.3], [0.2, 0.2]] } },
                },
              },
            },
            Physics: {
              Track: {
                copperThickness1oz: {
                  editName: 'copperThickness1oz',
                  form: { data: { '1': { minValue: 0.127, defaultValue: 0.254, maxValue: 2.54 } } },
                },
              },
              'Via Size': {
                viaSize: {
                  editName: 'viaSize',
                  form: {
                    viaInnerdiameterMin: 0.3,
                    viaInnerdiameterDefault: 0.305,
                    viaOuterdiameterMin: 0.5,
                    viaOuterdiameterDefault: 0.61,
                  },
                },
              },
            },
          },
        })),
        overwriteCurrentRuleConfiguration: vi.fn(async (cfg: Record<string, unknown>) => {
          overwrittenCfg = cfg;
          return true;
        }),
        getNetRules: vi.fn(async () => [
          {
            type: 'netClass',
            name: 'PWR',
            Track: 'default',
            sub: [{ type: 'net', name: 'VBUS', Track: 'default' }],
          },
          {
            type: 'netClass',
            name: 'SIG',
            Track: 'default',
            sub: [{ type: 'net', name: 'CC1', Track: 'default' }],
          },
        ]),
        overwriteNetRules: vi.fn(async (rules: unknown[]) => {
          overwrittenNetRules = rules;
          return true;
        }),
      },
      pcb_PrimitivePour: {
        create: vi.fn(async () => ({
          getState_PrimitiveId: () => 'pour-1',
          getState_PourName: () => 'POUR_GND_bottom',
          getState_PourPriority: () => 0,
        })),
      },
    };

    const mockSession: ManagedSession = {
      sessionId: 'pcb-s1',
      renderId: 10,
      headless: true,
      path: '',
      runner: new CliRunner({ executable: '/mock/lceda-pro' }),
      invoke: vi.fn(async (code: string, opts?: { args?: Record<string, unknown> }) => {
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
          ...args: string[]
        ) => (eda: unknown, __CLI__: { args: Record<string, unknown> }) => Promise<unknown>;
        const fn = new AsyncFunction('eda', '__CLI__', code);
        return await fn(fakeEda, { args: opts?.args ?? {} });
      }) as unknown as ManagedSession['invoke'],
    };

    const tabId = await openAndActivatePcbDocument(mockSession, 'pcb-uuid-1');
    expect(tabId).toBe('tab-pcb-1');
    await expect(openAndActivatePcbDocument(mockSession, 'missing-uuid')).rejects.toMatchObject({
      code: 'API_OPERATION_FAILED',
    });

    await setPcbCanvasOrigin(mockSession, 0, 0);
    expect(await getPcbCanvasOrigin(mockSession)).toEqual({
      offsetX: 0,
      offsetY: 0,
    });

    expect(
      await createPcbBoardOutline(mockSession, ['R', 0, 866, 1378, 866, 0, 39], 10),
    ).toEqual({ primitiveId: 'outline-1' });
    expect(fakeEda.pcb_PrimitivePolyline.create).toHaveBeenCalledWith(
      '',
      11,
      expect.anything(),
      10,
      false,
    );

    expect(
      await createPcbMountingHole(mockSession, {
        padNumber: 'MH1',
        x: 708.66,
        y: 118.11,
        drillMil: 86.61,
      }),
    ).toEqual({ primitiveId: 'mh-1' });
    expect(fakeEda.pcb_PrimitivePad.create).toHaveBeenCalledWith(
      12,
      'MH1',
      708.66,
      118.11,
      0,
      ['ELLIPSE', expect.any(Number), expect.any(Number)],
      '',
      ['ROUND', 86.61],
      0,
      0,
      0,
      false,
      0,
      undefined,
      null,
      null,
      false,
    );

    const comps = await getAllPcbComponents(mockSession);
    expect(comps).toHaveLength(1);
    expect(comps[0]?.designator).toBe('R1');
    // 30x20 rotated 90 deg -> world width 20 (minX=490..510), height 30 (minY=415..445)
    expect(comps[0]?.pads[0]?.bbox.minX).toBeCloseTo(490, 5);
    expect(comps[0]?.pads[0]?.bbox.maxX).toBeCloseTo(510, 5);
    expect(comps[0]?.pads[0]?.bbox.minY).toBeCloseTo(415, 5);
    expect(comps[0]?.pads[0]?.bbox.maxY).toBeCloseTo(445, 5);

    const rulesRes = await configurePcbDesignRules(mockSession, {
      netClasses: [
        { name: 'PWR', nets: ['VBUS', 'GND'], traceWidthMil: 20 },
        { name: 'SIG', nets: ['CC1', 'CC2'], traceWidthMil: 8 },
      ],
      manufacturingRules: { minTraceWidthMil: 5, copperToEdgeMil: 12 },
    });
    expect(rulesRes).toEqual({
      netClassesCreated: ['PWR'],
      netClassesUpdated: ['SIG'],
      ruleConfigUpdated: true,
      netRulesUpdated: true,
    });
    expect(addNetCalls).toEqual([{ name: 'SIG', nets: ['CC2'] }]);
    expect(overwrittenCfg).not.toBeNull();
    expect(overwrittenNetRules).toEqual([
      {
        type: 'netClass',
        name: 'PWR',
        Track: 'JLC_PWR',
        sub: [{ type: 'net', name: 'VBUS', Track: 'JLC_PWR' }],
      },
      {
        type: 'netClass',
        name: 'SIG',
        Track: 'JLC_SIG',
        sub: [{ type: 'net', name: 'CC1', Track: 'JLC_SIG' }],
      },
    ]);

    expect(await clearPcbRouting(mockSession, 'all')).toBe(true);

    await expect(
      createPcbPour(mockSession, {
        net: '',
        layer: 'bottom',
        path: ['R', 12, 854, 1354, 842, 0, 27],
      }),
    ).rejects.toMatchObject({ code: 'API_OPERATION_FAILED' });

    expect(
      await createPcbPour(mockSession, {
        net: 'GND',
        layer: 'bottom',
        path: ['R', 12, 854, 1354, 842, 0, 27],
        pourName: 'POUR_GND_bottom',
        priority: 0,
      }),
    ).toEqual({
      primitiveId: 'pour-1',
      pourName: 'POUR_GND_bottom',
      priority: 0,
    });
  });

  it('commits batchModifyPcbComponents and rolls back command group on modify failure', async () => {
    const emptyResult = await batchModifyPcbComponents(
      { invoke: vi.fn() } as unknown as ManagedSession,
      [],
    );
    expect(emptyResult).toEqual({ updatedCount: 0, primitiveIds: [] });

    const runWithFakeEda = (modifyFn: (id: string, props: Record<string, unknown>) => Promise<unknown>) => {
      const events: string[] = [];
      const fakeEda = {
        pcb_Document: {
          beginCommandGroup: vi.fn(async (name: string) => {
            events.push(`begin:${name}`);
            return { groupId: 'grp-99' };
          }),
          commitCommandGroup: vi.fn(async (gid: string) => {
            events.push(`commit:${gid}`);
            return true;
          }),
          rollbackCommandGroup: vi.fn(async (gid: string) => {
            events.push(`rollback:${gid}`);
            return true;
          }),
        },
        pcb_PrimitiveComponent: {
          modify: vi.fn(async (id: string, props: Record<string, unknown>) => {
            events.push(`modify:${id}`);
            return await modifyFn(id, props);
          }),
        },
      };
      const session: ManagedSession = {
        sessionId: 'pcb-s2',
        renderId: 11,
        headless: true,
        path: '',
        runner: new CliRunner({ executable: '/mock/lceda-pro' }),
        invoke: vi.fn(async (code: string, opts?: { args?: Record<string, unknown> }) => {
          expect(code).toContain('/*batch:pcbPlacement*/');
          const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
            ...args: string[]
          ) => (eda: unknown, __CLI__: { args: Record<string, unknown> }) => Promise<unknown>;
          const fn = new AsyncFunction('eda', '__CLI__', code);
          return await fn(fakeEda, { args: opts?.args ?? {} });
        }) as unknown as ManagedSession['invoke'],
      };
      return { session, events };
    };

    const okCtx = runWithFakeEda(async () => ({}));
    const res = await batchModifyPcbComponents(okCtx.session, [
      { primitiveId: 'c1', x: 200, y: 300, rotation: 0 },
      { primitiveId: 'c2', x: 500, y: 300, rotation: 90, layer: 1 },
    ]);
    expect(res).toEqual({
      updatedCount: 2,
      primitiveIds: ['c1', 'c2'],
      groupId: 'grp-99',
    });
    expect(okCtx.events).toEqual([
      'begin:pcbPlacement',
      'modify:c1',
      'modify:c2',
      'commit:grp-99',
    ]);

    const failCtx = runWithFakeEda(async (id) => (id === 'c2' ? undefined : {}));
    await expect(
      batchModifyPcbComponents(failCtx.session, [
        { primitiveId: 'c1', x: 200, y: 300 },
        { primitiveId: 'c2', x: 500, y: 300 },
      ]),
    ).rejects.toMatchObject({
      code: 'API_OPERATION_FAILED',
      message: expect.stringContaining('rolled back'),
      details: expect.objectContaining({
        rolledBack: true,
        primitiveId: 'c2',
      }),
    });
    expect(failCtx.events).toEqual([
      'begin:pcbPlacement',
      'modify:c1',
      'modify:c2',
      'rollback:grp-99',
    ]);
  });

  it('paginates getAllRatlines across cursors and exports Gerber/BOM/CPL/DSN/SES/PNG cleanly', async () => {
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const makeUtf16BomTsvBytes = (tsv: string): Uint8Array => {
      const body = Buffer.from(tsv, 'utf16le');
      return new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), body]));
    };
    const makeFakeFile = (name: string, type: string, bytes: Uint8Array) => ({
      name,
      type,
      size: bytes.byteLength,
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    });

    const layerCalls: Array<{ visible: number[]; active?: number }> = [];
    const importedSesFiles: File[] = [];
    let ratlinePage = 0;

    const fakeEda = {
      pcb_Document: {
        startCalculatingRatline: vi.fn(async () => true),
        getRatlines: vi.fn(async (opts?: { cursor?: string }) => {
          ratlinePage += 1;
          if (!opts?.cursor) {
            return {
              items: [{ net: 'VBUS' }, { net: 'GND' }],
              hasMore: true,
              nextCursor: 'cursor-2',
            };
          }
          return {
            items: [{ net: '3V3' }],
            hasMore: false,
          };
        }),
        importAutoRouteSesFile: vi.fn(async (file: File) => {
          importedSesFiles.push(file);
          return true;
        }),
        zoomToBoardOutline: vi.fn(async () => true),
      },
      pcb_ManufactureData: {
        getGerberFile: vi.fn(async () =>
          makeFakeFile('Gerber', 'application/zip', zipBytes),
        ),
        getBomFile: vi.fn(async () =>
          makeFakeFile(
            'BOM.csv',
            'text/csv',
            makeUtf16BomTsvBytes('No.\tDesignator\tValue\r\n1\tR1\t10k\r\n'),
          ),
        ),
        getPickAndPlaceFile: vi.fn(async () =>
          makeFakeFile(
            'CPL',
            'text/csv',
            makeUtf16BomTsvBytes(
              'Designator\tMid X\tMid Y\tLayer\tRotation\r\nR1\t10.5mm\t12.0mm\tTop\t90\r\n',
            ),
          ),
        ),
        getDsnFile: vi.fn(async () =>
          makeFakeFile('bench01', 'text/plain', new TextEncoder().encode('(PCB "board")')),
        ),
      },
      pcb_Layer: {
        setLayerVisible: vi.fn(async (layers: number[]) => {
          layerCalls.push({ visible: layers });
          return true;
        }),
        selectLayer: vi.fn(async (layer: number) => {
          const last = layerCalls[layerCalls.length - 1];
          if (last) last.active = layer;
          return true;
        }),
      },
      dmt_EditorControl: {
        getCurrentRenderedAreaImage: vi.fn(async () =>
          makeFakeFile('canvas.png', 'image/png', pngBytes),
        ),
      },
    };

    const mockSession: ManagedSession = {
      sessionId: 'pcb-s4',
      renderId: 13,
      headless: true,
      path: '',
      runner: new CliRunner({ executable: '/mock/lceda-pro' }),
      invoke: vi.fn(async (code: string, opts?: { args?: Record<string, unknown> }) => {
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
          ...args: string[]
        ) => (eda: unknown, __CLI__: { args: Record<string, unknown> }) => Promise<unknown>;
        const fn = new AsyncFunction('eda', '__CLI__', code);
        return await fn(fakeEda, { args: opts?.args ?? {} });
      }) as unknown as ManagedSession['invoke'],
    };

    await startCalculatingRatlines(mockSession);
    const ratlines = await getAllRatlines(mockSession, { limit: 2 });
    expect(ratlinePage).toBe(2);
    expect(ratlines).toEqual({
      items: [{ net: 'VBUS' }, { net: 'GND' }, { net: '3V3' }],
      total: 3,
    });

    const gerber = await exportPcbGerber(mockSession, 'Gerber.zip');
    expect(gerber.fileName).toBe('Gerber.zip');
    expect(Array.from(gerber.bytes.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);

    const bom = await exportPcbBomCsv(mockSession, 'BOM');
    expect(bom.fileName).toBe('BOM.csv');
    expect(bom.text).toBe('No.,Designator,Value\n1,R1,10k\n');
    expect(Buffer.from(bom.bytes).toString('utf8')).toBe(bom.text);

    const cpl = await exportPcbCplCsv(mockSession, 'CPL');
    expect(cpl.fileName).toBe('CPL.csv');
    expect(cpl.text).toBe(
      'Designator,Mid X,Mid Y,Layer,Rotation\nR1,10.5mm,12.0mm,Top,90\n',
    );

    const dsn = await exportPcbDsn(mockSession, 'bench01');
    expect(dsn.fileName).toBe('bench01.dsn');
    expect(dsn.text).toBe('(PCB "board")');

    await importPcbSes(mockSession, 'bench01.ses', '(session "bench01")');
    expect(importedSesFiles).toHaveLength(1);
    expect(importedSesFiles[0]?.name).toBe('bench01.ses');
    expect(await importedSesFiles[0]?.text()).toBe('(session "bench01")');

    const topPng = await exportPcbSidePng(mockSession, {
      tabId: 'tab-pcb-1',
      side: 'top',
      settleMs: 0,
      fileName: 'bench-01-top.png',
    });
    expect(topPng.fileName).toBe('bench-01-top.png');
    expect(Array.from(topPng.bytes)).toEqual(Array.from(pngBytes));

    const bottomPng = await exportPcbSidePng(mockSession, {
      tabId: 'tab-pcb-1',
      side: 'bottom',
      settleMs: 0,
      fileName: 'bench-01-bottom.png',
    });
    expect(bottomPng.fileName).toBe('bench-01-bottom.png');
    expect(layerCalls).toEqual([
      { visible: [1, 3, 5, 11, 12, 47, 48], active: 1 },
      { visible: [1, 2, 3, 4, 5, 6, 11, 12, 47, 48], active: 1 },
      { visible: [2, 4, 6, 11, 12, 47, 48], active: 2 },
      { visible: [1, 2, 3, 4, 5, 6, 11, 12, 47, 48], active: 1 },
    ]);
  });

  it('retries searchDevices on v4.1.126 Chinese cold-start error and forwards args', async () => {
    const searchCalls: Array<{ keyword: string; itemsOfPage: number; page: number }> = [];
    let coldStart = true;
    const fakeEda = {
      lib_Device: {
        search: vi.fn(async (keyword: string, _libraryUuid: unknown, _u1: unknown, _u2: unknown, itemsOfPage: number, page: number) => {
          searchCalls.push({ keyword, itemsOfPage, page });
          if (coldStart) {
            coldStart = false;
            throw new Error('库列表尚未初始化，请稍后重试');
          }
          return [{ uuid: 'dev-9', name: keyword, supplierId: 'C12345' }];
        }),
      },
      sys_Timer: {
        setTimeoutTimer: vi.fn(async (_name: string, _ms: number, resolve: () => void) => resolve()),
      },
    };

    const session: ManagedSession = {
      sessionId: 's-lib',
      renderId: 3,
      headless: true,
      path: '',
      runner: new CliRunner({ executable: '/mock/lceda-pro' }),
      invoke: vi.fn(async (code: string, opts?: { args?: Record<string, unknown> }) => {
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
          ...args: string[]
        ) => (eda: unknown, __CLI__: { args: Record<string, unknown> }) => Promise<unknown>;
        const fn = new AsyncFunction('eda', '__CLI__', code);
        return await fn(fakeEda, { args: opts?.args ?? {} });
      }) as unknown as ManagedSession['invoke'],
    };

    const devices = await searchDevices(session, '100nF 0603', { itemsOfPage: 5, page: 2 });

    expect(fakeEda.lib_Device.search).toHaveBeenCalledTimes(2);
    expect(fakeEda.sys_Timer.setTimeoutTimer).toHaveBeenCalledTimes(1);
    expect(searchCalls).toEqual([
      { keyword: '100nF 0603', itemsOfPage: 5, page: 2 },
      { keyword: '100nF 0603', itemsOfPage: 5, page: 2 },
    ]);
    expect(devices).toEqual([{ uuid: 'dev-9', name: '100nF 0603', supplierId: 'C12345' }]);
  });

  it('searchDevices still retries on DOCUMENT_NOT_READY code for older versions', async () => {
    let calls = 0;
    const fakeEda = {
      lib_Device: {
        search: vi.fn(async () => {
          calls += 1;
          if (calls === 1) {
            const err = new Error('document not ready') as Error & { code?: string };
            err.code = 'DOCUMENT_NOT_READY';
            throw err;
          }
          return [];
        }),
      },
      sys_Timer: {
        setTimeoutTimer: vi.fn(async (_name: string, _ms: number, resolve: () => void) => resolve()),
      },
    };

    const session: ManagedSession = {
      sessionId: 's-lib-2',
      renderId: 4,
      headless: true,
      path: '',
      runner: new CliRunner({ executable: '/mock/lceda-pro' }),
      invoke: vi.fn(async (code: string, opts?: { args?: Record<string, unknown> }) => {
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
          ...args: string[]
        ) => (eda: unknown, __CLI__: { args: Record<string, unknown> }) => Promise<unknown>;
        const fn = new AsyncFunction('eda', '__CLI__', code);
        return await fn(fakeEda, { args: opts?.args ?? {} });
      }) as unknown as ManagedSession['invoke'],
    };

    const devices = await searchDevices(session, '100nF');
    expect(calls).toBe(2);
    expect(devices).toEqual([]);
  });

  it('searchDevices throws immediately on unrelated errors without waiting', async () => {
    const fakeEda = {
      lib_Device: {
        search: vi.fn(async () => {
          throw new Error('network down');
        }),
      },
      sys_Timer: {
        setTimeoutTimer: vi.fn(),
      },
    };

    const session: ManagedSession = {
      sessionId: 's-lib-3',
      renderId: 5,
      headless: true,
      path: '',
      runner: new CliRunner({ executable: '/mock/lceda-pro' }),
      invoke: vi.fn(async (code: string, opts?: { args?: Record<string, unknown> }) => {
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
          ...args: string[]
        ) => (eda: unknown, __CLI__: { args: Record<string, unknown> }) => Promise<unknown>;
        const fn = new AsyncFunction('eda', '__CLI__', code);
        return await fn(fakeEda, { args: opts?.args ?? {} });
      }) as unknown as ManagedSession['invoke'],
    };

    await expect(searchDevices(session, 'cap', { maxRetries: 5 })).rejects.toThrow('network down');
    expect(fakeEda.lib_Device.search).toHaveBeenCalledTimes(1);
    expect(fakeEda.sys_Timer.setTimeoutTimer).not.toHaveBeenCalled();
  });
});
