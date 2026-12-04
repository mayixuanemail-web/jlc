import { describe, expect, it } from 'vitest';
import { LAYER_CODE, loadEprj3Project, runPcbDrcGate } from '../src/index.js';
import {
  buildCleanBench01Files,
  createCleanBench01ProjectOnDisk,
  rec,
  withTempDir,
  writeSyntheticProject,
} from './helpers/synthetic-project.js';

describe('G4 Offline PCB DRC/DFM Gate (D001–D014)', () => {
  it('passes with 0 violations on valid synthetic bench-01 PCB', async () => {
    await withTempDir('jlc-drc-ok-', async (dir) => {
      await createCleanBench01ProjectOnDisk(dir);
      const proj = await loadEprj3Project(dir);
      const res = runPcbDrcGate(proj);
      expect(res.ok).toBe(true);
      expect(res.issues).toEqual([]);
    });
  });

  it('D001: detects same-layer copper clearance violation between different nets', async () => {
    await withTempDir('jlc-d001-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      // Track on net CC2 placed 2 mil away from CC1 track at y=560 (8 mil widths -> center diff 10 -> 2 mil gap < 6 mil)
      pcbMain.records.push(
        rec('LINE', 'tr_close', 950, {
          groupId: 0,
          layerId: LAYER_CODE.TOP,
          locked: false,
          zIndex: 1,
          netName: 'CC2',
          startX: 140,
          startY: 570,
          endX: 250,
          endY: 570,
          width: 8,
        }),
      );
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runPcbDrcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('D001');
    });
  });

  it('D002: detects track width below minimum', async () => {
    await withTempDir('jlc-d002-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      const tr = pcbMain.records.find((r) => r.header.id === 'tr_leda_1')!;
      (tr.payload as Record<string, unknown>).width = 4;
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runPcbDrcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('D002');
    });
  });

  it('D003: detects copper too close to or outside board outline', async () => {
    await withTempDir('jlc-d003-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      pcbMain.records.push(
        rec('LINE', 'tr_edge', 950, {
          groupId: 0,
          layerId: LAYER_CODE.TOP,
          locked: false,
          zIndex: 1,
          netName: 'CC1',
          startX: 100,
          startY: 6, // 6 - 4 = 2 mil from y=0 board edge (< 12 mil)
          endX: 200,
          endY: 6,
          width: 8,
        }),
      );
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runPcbDrcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('D003');
    });
  });

  it('D004: detects disconnected multi-pad net (unrouted ratline / missing POURED bridge)', async () => {
    await withTempDir('jlc-d004-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      pcbMain.records = pcbMain.records.filter((r) => r.header.id !== 'tr_leda_1');
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runPcbDrcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('D004');
    });
  });

  it('D005: detects missing board outline', async () => {
    await withTempDir('jlc-d005-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      pcbMain.records = pcbMain.records.filter((r) => r.header.type !== 'BOARD');
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runPcbDrcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('D005');
    });
  });

  it('D006: detects copper placed on inner layers exceeding 2-layer limit', async () => {
    await withTempDir('jlc-d006-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      pcbMain.records.push(
        rec('LINE', 'tr_inner1', 950, {
          groupId: 0,
          layerId: LAYER_CODE.INNER_MIN, // layer 15
          locked: false,
          zIndex: 1,
          netName: 'VBUS',
          startX: 200,
          startY: 200,
          endX: 300,
          endY: 200,
          width: 10,
        }),
      );
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runPcbDrcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('D006');
    });
  });

  it('D007: detects explicit 0 solder mask expansion instead of null inheritance', async () => {
    await withTempDir('jlc-d007-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      const via = pcbMain.records.find((r) => r.header.id === 'via_gnd_j1')!;
      (via.payload as Record<string, unknown>).topSolderExpansion = 0;
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runPcbDrcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('D007');
    });
  });

  it('D008: detects bottom-layer string without mirror=true', async () => {
    await withTempDir('jlc-d008-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      pcbMain.records.push(
        rec('STRING', 'str_bot_unmirrored', 950, {
          groupId: 0,
          layerId: LAYER_CODE.BOTTOM_SILK,
          locked: false,
          zIndex: 1,
          x: 500,
          y: 200,
          text: 'REV1',
          fontFamily: 'default',
          fontSize: 40,
          strokeWidth: 6,
          bold: false,
          italic: false,
          origin: 'CENTER_MIDDLE',
          angle: 0,
          reverse: false,
          expansion: 0,
          mirror: false,
        }),
      );
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runPcbDrcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('D008');
    });
  });

  it('D009 & D010: detects drill diameter < 12 mil and annular ring < 4 mil', async () => {
    await withTempDir('jlc-d009-d010-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      const via1 = pcbMain.records.find((r) => r.header.id === 'via_gnd_j1')!;
      (via1.payload as Record<string, unknown>).holeDiameter = 8; // D009 (<12)
      const via2 = pcbMain.records.find((r) => r.header.id === 'via_gnd_c1')!;
      (via2.payload as Record<string, unknown>).holeDiameter = 12;
      (via2.payload as Record<string, unknown>).viaDiameter = 16; // ring = 2 < 4 (D010)
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runPcbDrcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toEqual(
        expect.arrayContaining(['D009', 'D010']),
      );
    });
  });

  it('D011: detects silkscreen overlapping exposed pad on matching side', async () => {
    await withTempDir('jlc-d011-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      pcbMain.records.push(
        rec('STRING', 'str_on_pad', 950, {
          groupId: 0,
          layerId: LAYER_CODE.TOP_SILK,
          locked: false,
          zIndex: 1,
          x: 285,
          y: 660, // overlaps C1.1 pad at (290, 660)
          text: 'C1',
          fontFamily: 'default',
          fontSize: 30,
          strokeWidth: 5,
          bold: false,
          italic: false,
          origin: 'CENTER_MIDDLE',
          angle: 0,
          reverse: false,
          expansion: 0,
          mirror: false,
        }),
      );
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runPcbDrcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('D011');
    });
  });

  it('D012: detects acute trace corner < 45 degrees', async () => {
    await withTempDir('jlc-d012-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      // Meet tr_leda_1 (930,420)->(1030,420) at (930,420) with a ~26.5 deg acute return
      pcbMain.records.push(
        rec('LINE', 'tr_acute', 950, {
          groupId: 0,
          layerId: LAYER_CODE.TOP,
          locked: false,
          zIndex: 1,
          netName: 'LED_A',
          startX: 930,
          startY: 420,
          endX: 980,
          endY: 445,
          width: 8,
        }),
      );
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runPcbDrcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('D012');
    });
  });

  it('D013 & D014: detects PCB component courtyard overlap and out-of-board placement', async () => {
    await withTempDir('jlc-d013-d014-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      const c2 = pcbMain.records.find((r) => r.header.id === 'pc_c2')!;
      (c2.payload as Record<string, unknown>).x = 340; // overlaps C1 at x=320 (D013)
      const c4 = pcbMain.records.find((r) => r.header.id === 'pc_c4')!;
      (c4.payload as Record<string, unknown>).x = 1400; // outside 1378 board width (D014)
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runPcbDrcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toEqual(
        expect.arrayContaining(['D013', 'D014']),
      );
    });
  });
});
