import { describe, expect, it } from 'vitest';
import { loadEprj3Project, runErcGate } from '../src/index.js';
import {
  buildCleanBench01Files,
  createCleanBench01ProjectOnDisk,
  loadBench01Circuit,
  rec,
  withTempDir,
  writeSyntheticProject,
} from './helpers/synthetic-project.js';

describe('G2 Electrical Rules Check (E001–E008, W001–W003)', () => {
  it('passes with 0 errors and 0 warnings on clean bench-01 project + CircuitIR', async () => {
    const circuit = await loadBench01Circuit();
    await withTempDir('jlc-erc-ok-', async (dir) => {
      await createCleanBench01ProjectOnDisk(dir);
      const proj = await loadEprj3Project(dir);
      const res = runErcGate(proj, circuit);
      expect(res.ok).toBe(true);
      expect(res.issues).toEqual([]);
    });
  });

  it('E001: detects unconnected pin without No-Connect marker', async () => {
    await withTempDir('jlc-e001-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      mainSch.records = mainSch.records.filter((r) => r.header.id !== 'nc_j1_a6');
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runErcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('E001');
    });
  });

  it('E002: detects single-pin dangling net', async () => {
    await withTempDir('jlc-e002-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      const r1Net = mainSch.records.find((r) => r.header.id === 'w_r1_1_net')!;
      (r1Net.payload as Record<string, unknown>).value = 'LONELY_NET';
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runErcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('E002');
    });
  });

  it('E003: detects schematic netlist mismatch vs CircuitIR', async () => {
    const circuit = await loadBench01Circuit();
    await withTempDir('jlc-e003-', async (dir) => {
      await createCleanBench01ProjectOnDisk(dir);
      const proj = await loadEprj3Project(dir);
      circuit.nets[0]!.connections[0]!.pin = 'B5'; // alter IR expectation
      const res = runErcGate(proj, circuit);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('E003');
    });
  });

  it('E004: detects duplicate schematic component designator', async () => {
    await withTempDir('jlc-e004-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      const r2Des = mainSch.records.find((r) => r.header.id === 'c_r2_des')!;
      (r2Des.payload as Record<string, unknown>).value = 'R1';
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runErcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('E004');
    });
  });

  it('E005 & E006: detects SCH-missing-in-PCB and PCB-missing-in-SCH components', async () => {
    await withTempDir('jlc-e005-e006-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      // Rename R2 designator on PCB to R99 -> R2 missing in PCB (E005), R99 missing in SCH (E006)
      const pcbR2Des = pcbMain.records.find((r) => r.header.id === 'pc_r2_des')!;
      (pcbR2Des.payload as Record<string, unknown>).value = 'R99';
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runErcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toEqual(
        expect.arrayContaining(['E005', 'E006']),
      );
      expect(mainSch.records.length).toBeGreaterThan(0);
    });
  });

  it('E007: detects conflicting net labels merged onto the same electrical wire node', async () => {
    await withTempDir('jlc-e007-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      // Connect J1.A4 (VBUS) stub endpoint (220, 600) to a second wire labeled GND
      mainSch.records.push(
        rec('WIRE', 'w_short', 950, { groupId: '', zIndex: 2 }),
        rec('LINE', 'w_short_seg', 951, {
          lineGroup: 'w_short',
          startX: 220,
          startY: 600,
          endX: 250,
          endY: 600,
          strokeColor: null,
          strokeStyle: null,
          fillColor: null,
          strokeWidth: null,
          fillStyle: null,
        }),
        rec('ATTR', 'w_short_net', 952, {
          parentId: 'w_short',
          key: 'NET',
          value: 'GND',
          keyVisible: false,
          valueVisible: true,
          x: 250,
          y: 600,
          rotation: 0,
          zIndex: 3,
          color: null,
          fillColor: null,
          fontFamily: null,
          fontSize: null,
          underline: null,
          italic: null,
          fontWeight: null,
          align: 'LEFT_MIDDLE',
        }),
      );
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runErcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('E007');
    });
  });

  it('E008: detects multiple declared output pins driving the same net', async () => {
    await withTempDir('jlc-e008-', async (dir) => {
      const files = buildCleanBench01Files();
      const sym2Pin = files.schDocs.find((d) => d.uuid === 'sym_2pin')!;
      const etypeAttr = sym2Pin.records.find((r) => r.header.id === 'p1_etype')!;
      (etypeAttr.payload as Record<string, unknown>).value = 'output';
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runErcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('E008');
    });
  });

  it('W001, W002, W003: emits expected ERC warnings without failing ok', async () => {
    await withTempDir('jlc-w001-w003-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      // W001: remove NET label on both CC1 wires and connect them physically -> unnamed N$1
      mainSch.records = mainSch.records.filter(
        (r) => r.header.id !== 'w_j1_a5_net' && r.header.id !== 'w_r1_1_net',
      );
      mainSch.records.push(
        rec('WIRE', 'w_cc1_join', 960, { groupId: '', zIndex: 2 }),
        rec('LINE', 'w_cc1_join_1', 961, {
          lineGroup: 'w_cc1_join',
          startX: 220,
          startY: 580,
          endX: 380,
          endY: 580,
          strokeColor: null,
          strokeStyle: null,
          fillColor: null,
          strokeWidth: null,
          fillStyle: null,
        }),
      );
      // W002: clear Value attribute on R2
      const r2Val = mainSch.records.find((r) => r.header.id === 'c_r2_val')!;
      (r2Val.payload as Record<string, unknown>).value = '';
      // W003: tie a power pin (J1.A4 VBUS) to a signal-named net 'SIG_PWR_TEST'
      const j1Net = mainSch.records.find((r) => r.header.id === 'w_j1_a4_net')!;
      (j1Net.payload as Record<string, unknown>).value = 'SIG_PWR_TEST';
      const c1Net = mainSch.records.find((r) => r.header.id === 'w_c1_1_net')!;
      (c1Net.payload as Record<string, unknown>).value = 'SIG_PWR_TEST';

      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runErcGate(proj);
      expect(res.ok).toBe(true);
      expect(res.issues.map((i) => i.code)).toEqual(
        expect.arrayContaining(['W001', 'W002', 'W003']),
      );
    });
  });
});
