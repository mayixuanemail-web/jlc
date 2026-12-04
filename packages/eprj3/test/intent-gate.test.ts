import { describe, expect, it } from 'vitest';
import { loadEprj3Project, runIntentGate } from '../src/index.js';
import {
  buildCleanBench01Files,
  createCleanBench01ProjectOnDisk,
  loadBench01Circuit,
  rec,
  withTempDir,
  writeSyntheticProject,
} from './helpers/synthetic-project.js';

describe('G5 Design Intent Gate (I001–I006)', () => {
  it('passes cleanly on valid bench-01 project + CircuitIR and supports shunt TVS allowShunt=true', async () => {
    const circuit = await loadBench01Circuit();
    await withTempDir('jlc-int-ok-', async (dir) => {
      await createCleanBench01ProjectOnDisk(dir);
      const proj = await loadEprj3Project(dir);
      expect(runIntentGate(proj, circuit).ok).toBe(true);

      // Simulate shunt TVS (anode on GND, cathode on VBUS) with allowShunt=true
      const shuntCircuit = structuredClone(circuit);
      shuntCircuit.intents.push({
        kind: 'polarity',
        ref: 'D1',
        positivePin: '1', // pin 1 is GND
        negativePin: '2',
        allowShunt: true,
      });
      const resShunt = runIntentGate(proj, shuntCircuit);
      expect(resShunt.ok).toBe(true);
    });
  });

  it('I001: detects reversed polarity when anode is tied to GND (allowShunt omitted)', async () => {
    const circuit = await loadBench01Circuit();
    await withTempDir('jlc-i001-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      // Swap D1 pin labels so positivePin(2)=GND and negativePin(1)=LED_A
      const d1p1 = mainSch.records.find((r) => r.header.id === 'w_d1_1_net')!;
      const d1p2 = mainSch.records.find((r) => r.header.id === 'w_d1_2_net')!;
      (d1p1.payload as Record<string, unknown>).value = 'LED_A';
      (d1p2.payload as Record<string, unknown>).value = 'GND';
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runIntentGate(proj, circuit);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('I001');
    });
  });

  it('I002: detects missing power rail decoupling capacitor', async () => {
    const circuit = await loadBench01Circuit();
    await withTempDir('jlc-i002-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      // Disconnect C1 and C2 from VBUS by renaming their pin1 nets
      for (const id of ['w_c1_1_net', 'w_c2_1_net']) {
        const r = mainSch.records.find((x) => x.header.id === id)!;
        (r.payload as Record<string, unknown>).value = 'FLOATING_NODE';
      }
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runIntentGate(proj, circuit);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('I002');
    });
  });

  it('I003: detects shared/missing/wrong-value USB-C CC pulldown resistors', async () => {
    const circuit = await loadBench01Circuit();
    await withTempDir('jlc-i003-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      // Wrong resistor value 10k instead of 5.1k on R2
      const r2Val = mainSch.records.find((r) => r.header.id === 'c_r2_val')!;
      (r2Val.payload as Record<string, unknown>).value = '10k';
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runIntentGate(proj, circuit);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('I003');
    });
  });

  it('I004: detects LED without series current-limiting resistor', async () => {
    const circuit = await loadBench01Circuit();
    await withTempDir('jlc-i004-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      // Short LED directly across 3V3 and GND
      const d1p2 = mainSch.records.find((r) => r.header.id === 'w_d1_2_net')!;
      (d1p2.payload as Record<string, unknown>).value = '3V3';
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runIntentGate(proj, circuit);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('I004');
    });
  });

  it('I005: detects missing or out-of-range resistor/capacitor values', async () => {
    const circuit = await loadBench01Circuit();
    await withTempDir('jlc-i005-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      const r3Val = mainSch.records.find((r) => r.header.id === 'c_r3_val')!;
      (r3Val.payload as Record<string, unknown>).value = 'TBD';
      const c1Val = mainSch.records.find((r) => r.header.id === 'c_c1_val')!;
      (c1Val.payload as Record<string, unknown>).value = '50mF'; // > 10mF
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runIntentGate(proj, circuit);
      expect(res.ok).toBe(false);
      expect(res.issues.filter((i) => i.code === 'I005').length).toBe(2);
    });
  });

  it('I006: validates voltage_divider positively and catches wrong ratio/tolerance', async () => {
    const circuit = await loadBench01Circuit();
    const files = buildCleanBench01Files();
    const mainSch = files.schDocs[files.schDocs.length - 1]!;

    // Add R4 (10k) and R5 (10k) divider from VBUS -> DIV_MID -> GND
    mainSch.records.push(
      rec('COMPONENT', 'c_r4', 900, { partId: 'part1', x: 600, y: 650, rotation: 0, isMirror: false, zIndex: 1, attrs: { DeviceName: '10k' } }),
      rec('ATTR', 'c_r4_sym', 901, { parentId: 'c_r4', key: 'Symbol', value: 'sym_2pin', keyVisible: false, valueVisible: false, x: null, y: null, rotation: 0, zIndex: 2, color: null, fillColor: null, fontFamily: null, fontSize: null, underline: null, italic: null, fontWeight: null, align: 'CENTER_MIDDLE' }),
      rec('ATTR', 'c_r4_dev', 902, { parentId: 'c_r4', key: 'Device', value: 'dev_r1k', keyVisible: false, valueVisible: false, x: null, y: null, rotation: 0, zIndex: 2, color: null, fillColor: null, fontFamily: null, fontSize: null, underline: null, italic: null, fontWeight: null, align: 'CENTER_MIDDLE' }),
      rec('ATTR', 'c_r4_des', 903, { parentId: 'c_r4', key: 'Designator', value: 'R4', keyVisible: false, valueVisible: true, x: 600, y: 690, rotation: 0, zIndex: 2, color: null, fillColor: null, fontFamily: null, fontSize: null, underline: null, italic: null, fontWeight: null, align: 'CENTER_MIDDLE' }),
      rec('ATTR', 'c_r4_val', 904, { parentId: 'c_r4', key: 'Value', value: '10k', keyVisible: false, valueVisible: true, x: 600, y: 610, rotation: 0, zIndex: 2, color: null, fillColor: null, fontFamily: null, fontSize: null, underline: null, italic: null, fontWeight: null, align: 'CENTER_MIDDLE' }),
      rec('WIRE', 'w_r4_1', 905, { groupId: '', zIndex: 2 }),
      rec('LINE', 'w_r4_1_seg', 906, { lineGroup: 'w_r4_1', startX: 580, startY: 650, endX: 580, endY: 675, strokeColor: null, strokeStyle: null, fillColor: null, strokeWidth: null, fillStyle: null }),
      rec('ATTR', 'w_r4_1_net', 907, { parentId: 'w_r4_1', key: 'NET', value: 'VBUS', keyVisible: false, valueVisible: true, x: 580, y: 675, rotation: 0, zIndex: 3, color: null, fillColor: null, fontFamily: null, fontSize: null, underline: null, italic: null, fontWeight: null, align: 'LEFT_MIDDLE' }),
      rec('WIRE', 'w_r4_2', 908, { groupId: '', zIndex: 2 }),
      rec('LINE', 'w_r4_2_seg', 909, { lineGroup: 'w_r4_2', startX: 620, startY: 650, endX: 640, endY: 650, strokeColor: null, strokeStyle: null, fillColor: null, strokeWidth: null, fillStyle: null }),
      rec('ATTR', 'w_r4_2_net', 910, { parentId: 'w_r4_2', key: 'NET', value: 'DIV_MID', keyVisible: false, valueVisible: true, x: 640, y: 650, rotation: 0, zIndex: 3, color: null, fillColor: null, fontFamily: null, fontSize: null, underline: null, italic: null, fontWeight: null, align: 'LEFT_MIDDLE' }),

      rec('COMPONENT', 'c_r5', 911, { partId: 'part1', x: 800, y: 650, rotation: 0, isMirror: false, zIndex: 1, attrs: { DeviceName: '10k' } }),
      rec('ATTR', 'c_r5_sym', 912, { parentId: 'c_r5', key: 'Symbol', value: 'sym_2pin', keyVisible: false, valueVisible: false, x: null, y: null, rotation: 0, zIndex: 2, color: null, fillColor: null, fontFamily: null, fontSize: null, underline: null, italic: null, fontWeight: null, align: 'CENTER_MIDDLE' }),
      rec('ATTR', 'c_r5_dev', 913, { parentId: 'c_r5', key: 'Device', value: 'dev_r1k', keyVisible: false, valueVisible: false, x: null, y: null, rotation: 0, zIndex: 2, color: null, fillColor: null, fontFamily: null, fontSize: null, underline: null, italic: null, fontWeight: null, align: 'CENTER_MIDDLE' }),
      rec('ATTR', 'c_r5_des', 914, { parentId: 'c_r5', key: 'Designator', value: 'R5', keyVisible: false, valueVisible: true, x: 800, y: 690, rotation: 0, zIndex: 2, color: null, fillColor: null, fontFamily: null, fontSize: null, underline: null, italic: null, fontWeight: null, align: 'CENTER_MIDDLE' }),
      rec('ATTR', 'c_r5_val', 915, { parentId: 'c_r5', key: 'Value', value: '10k', keyVisible: false, valueVisible: true, x: 800, y: 610, rotation: 0, zIndex: 2, color: null, fillColor: null, fontFamily: null, fontSize: null, underline: null, italic: null, fontWeight: null, align: 'CENTER_MIDDLE' }),
      rec('WIRE', 'w_r5_1', 916, { groupId: '', zIndex: 2 }),
      rec('LINE', 'w_r5_1_seg', 917, { lineGroup: 'w_r5_1', startX: 780, startY: 650, endX: 780, endY: 675, strokeColor: null, strokeStyle: null, fillColor: null, strokeWidth: null, fillStyle: null }),
      rec('ATTR', 'w_r5_1_net', 918, { parentId: 'w_r5_1', key: 'NET', value: 'DIV_MID', keyVisible: false, valueVisible: true, x: 780, y: 675, rotation: 0, zIndex: 3, color: null, fillColor: null, fontFamily: null, fontSize: null, underline: null, italic: null, fontWeight: null, align: 'LEFT_MIDDLE' }),
      rec('WIRE', 'w_r5_2', 919, { groupId: '', zIndex: 2 }),
      rec('LINE', 'w_r5_2_seg', 920, { lineGroup: 'w_r5_2', startX: 820, startY: 650, endX: 840, endY: 650, strokeColor: null, strokeStyle: null, fillColor: null, strokeWidth: null, fillStyle: null }),
      rec('ATTR', 'w_r5_2_net', 921, { parentId: 'w_r5_2', key: 'NET', value: 'GND', keyVisible: false, valueVisible: true, x: 840, y: 650, rotation: 0, zIndex: 3, color: null, fillColor: null, fontFamily: null, fontSize: null, underline: null, italic: null, fontWeight: null, align: 'LEFT_MIDDLE' }),
    );

    const divCircuitOk = structuredClone(circuit);
    divCircuitOk.intents.push({
      kind: 'voltage_divider',
      topRef: 'R4',
      bottomRef: 'R5',
      inputNet: 'VBUS',
      midNet: 'DIV_MID',
      groundNet: 'GND',
      expectedRatio: 0.5,
      tolerancePct: 5,
    });

    await withTempDir('jlc-i006-', async (dir) => {
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      expect(runIntentGate(proj, divCircuitOk).ok).toBe(true);

      const divBadRatio = structuredClone(divCircuitOk);
      divBadRatio.intents[divBadRatio.intents.length - 1] = {
        kind: 'voltage_divider',
        topRef: 'R4',
        bottomRef: 'R5',
        inputNet: 'VBUS',
        midNet: 'DIV_MID',
        groundNet: 'GND',
        expectedRatio: 0.25,
        tolerancePct: 5,
      };
      const resFail = runIntentGate(proj, divBadRatio);
      expect(resFail.ok).toBe(false);
      expect(resFail.issues.map((i) => i.code)).toContain('I006');
    });
  });
});
