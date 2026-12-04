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

  it('D004: preserves POURED outer/hole rings and passes thermal-relief pads/vias within spoke tolerance', async () => {
    await withTempDir('jlc-d004-thermal-ok-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      const poured = pcbMain.records.find((r) => r.header.id === '["POURED","pour_gnd_bot"]')!;
      (poured.payload as Record<string, unknown>).pourFill = [
        {
          id: 'fill1',
          strokeWidth: 6,
          fill: true,
          path: [
            ['R', 20, 846, 1338, 826, 0, 0],
            // 10 mil anti-pad thermal cutouts around H1.3 (60x60 at 1260,460) and H1.4 (60x60 at 1260,360)
            ['R', 1220, 500, 80, 80, 0, 0],
            ['R', 1220, 400, 80, 80, 0, 0],
            // 10 mil anti-pad thermal cutout around via_gnd_c4 (r=12 at 1110,680 -> hole r=22)
            ['CIRCLE', 1110, 680, 22],
          ],
        },
      ];
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const pourModel = proj.pcbs[0]!.pours[0]!;
      expect(pourModel.filledPolygons.length).toBe(4);
      expect(pourModel.filledRegions).toHaveLength(1);
      expect(pourModel.filledRegions![0]!.holes).toHaveLength(3);

      const res = runPcbDrcGate(proj);
      expect(res.ok).toBe(true);
      expect(res.issues).toEqual([]);
    });
  });

  it('D004: supports legacy filledPolygons fallback when filledRegions is undefined', async () => {
    await withTempDir('jlc-d004-legacy-fallback-', async (dir) => {
      await createCleanBench01ProjectOnDisk(dir);
      const proj = await loadEprj3Project(dir);
      delete proj.pcbs[0]!.pours[0]!.filledRegions;
      const res = runPcbDrcGate(proj);
      expect(res.ok).toBe(true);
      expect(res.issues).toEqual([]);
    });
  });

  it('D004: classifies multiple outer islands and holes in a single POURED pourFill entry', async () => {
    await withTempDir('jlc-d004-multi-island-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      const poured = pcbMain.records.find((r) => r.header.id === '["POURED","pour_gnd_bot"]')!;
      (poured.payload as Record<string, unknown>).pourFill = [
        {
          id: 'fill1',
          strokeWidth: 6,
          fill: true,
          path: [
            // Left island covers all GND vias except H1.3/H1.4
            ['R', 20, 846, 1180, 826, 0, 0],
            // Right island covers H1.3/H1.4 with a thermal-relief cutout around H1.3
            ['R', 1210, 520, 140, 220, 0, 0],
            ['R', 1220, 500, 80, 80, 0, 0],
          ],
        },
      ];
      await writeSyntheticProject(dir, files);
      const splitProj = await loadEprj3Project(dir);
      const splitPour = splitProj.pcbs[0]!.pours[0]!;
      expect(splitPour.filledPolygons).toHaveLength(3);
      expect(splitPour.filledRegions).toHaveLength(2);
      const rightIsland = splitPour.filledRegions!.find((r) => r.holes.length === 1);
      expect(rightIsland).toBeDefined();

      // Without a bridge track between the two disconnected pour islands, D004 must fail
      const splitRes = runPcbDrcGate(splitProj);
      expect(splitRes.ok).toBe(false);
      expect(splitRes.issues.map((i) => i.code)).toContain('D004');

      // Bridging the two copper islands on Bottom layer resolves D004
      pcbMain.records.push(
        rec('LINE', 'tr_gnd_island_bridge', 980, {
          groupId: 0,
          layerId: LAYER_CODE.BOTTOM,
          locked: false,
          zIndex: 1,
          netName: 'GND',
          startX: 1150,
          startY: 460,
          endX: 1220,
          endY: 460,
          width: 20,
        }),
      );
      await writeSyntheticProject(dir, files);
      const bridgedProj = await loadEprj3Project(dir);
      const bridgedRes = runPcbDrcGate(bridgedProj);
      expect(bridgedRes.ok).toBe(true);
      expect(bridgedRes.issues).toEqual([]);
    });
  });

  it('D004: fails when a pad or via sits inside an oversized unspoked cutout (> 16 mil from copper)', async () => {
    await withTempDir('jlc-d004-oversized-cutout-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      const poured = pcbMain.records.find((r) => r.header.id === '["POURED","pour_gnd_bot"]')!;
      // Oversized cutout around H1.3: [1190..1330, 390..530] => 40 mil gap from pad bbox (> 16 mil)
      (poured.payload as Record<string, unknown>).pourFill = [
        {
          id: 'fill1',
          strokeWidth: 6,
          fill: true,
          path: [
            ['R', 20, 846, 1338, 826, 0, 0],
            ['R', 1190, 530, 140, 140, 0, 0],
          ],
        },
      ];
      await writeSyntheticProject(dir, files);
      const padProj = await loadEprj3Project(dir);
      const padRes = runPcbDrcGate(padProj);
      expect(padRes.ok).toBe(false);
      expect(padRes.issues.map((i) => i.code)).toContain('D004');

      // Also verify oversized unspoked circular cutout around via_gnd_c4 (r=12, hole r=36 => 24 mil gap > 16 mil)
      (poured.payload as Record<string, unknown>).pourFill = [
        {
          id: 'fill1',
          strokeWidth: 6,
          fill: true,
          path: [
            ['R', 20, 846, 1338, 826, 0, 0],
            ['CIRCLE', 1110, 680, 36],
          ],
        },
      ];
      await writeSyntheticProject(dir, files);
      const viaProj = await loadEprj3Project(dir);
      const viaRes = runPcbDrcGate(viaProj);
      expect(viaRes.ok).toBe(false);
      expect(viaRes.issues.map((i) => i.code)).toContain('D004');
    });
  });

  it('D004: fails when a pad lies outside the POURED outer ring even within 16 mil of its edge', async () => {
    await withTempDir('jlc-d004-outside-outer-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      const poured = pcbMain.records.find((r) => r.header.id === '["POURED","pour_gnd_bot"]')!;
      // Pour outer right edge at x=1220: H1.3/H1.4 bbox [1230..1290] is 10 mil OUTSIDE outer
      (poured.payload as Record<string, unknown>).pourFill = [
        {
          id: 'fill1',
          strokeWidth: 6,
          fill: true,
          path: [['R', 20, 846, 1200, 826, 0, 0]],
        },
      ];
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runPcbDrcGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('D004');
    });
  });

  it('D001: rotates pad width/height bounding boxes for rotated components and padAngle', async () => {
    await withTempDir('jlc-d001-rotated-pads-', async (dir) => {
      const files = buildCleanBench01Files();
      // Clone fp_0603 as fp_fine with fine-pitch tall pads (11.811 x 43.307) spaced 20 mil apart along local X,
      // then rotate R1 by 270 deg so world pads become 43.307 x 11.811 spaced 20 mil apart along Y (gap = 8.189 mil >= 6 mil).
      const fp0603 = files.pcbDocs.find((d) => d.uuid === 'fp_0603')!;
      const fpFine = {
        ...fp0603,
        uuid: 'fp_fine',
        head: { ...fp0603.head, uuid: 'fp_fine' },
        records: fp0603.records.map((r) => {
          if (r.header.type !== 'PAD') return r;
          const p = { ...(r.payload as Record<string, unknown>) };
          if (r.header.id === 'p1') p.centerX = -10;
          if (r.header.id === 'p2') p.centerX = 10;
          p.defaultPad = { padType: 'RECT', width: 11.811, height: 43.307, radius: 0 };
          return { ...r, payload: p };
        }),
      };
      files.pcbDocs.unshift(fpFine);

      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      const r1Comp = pcbMain.records.find((r) => r.header.id === 'pc_r1')!;
      (r1Comp.payload as Record<string, unknown>).angle = 270;
      (r1Comp.payload as Record<string, unknown>).attrs = {
        DeviceName: 'R1',
        Footprints: JSON.stringify([{ uuid: 'fp_fine' }]),
      };
      const r1FpAttr = pcbMain.records.find((r) => r.header.id === 'pc_r1_fp')!;
      (r1FpAttr.payload as Record<string, unknown>).value = 'fp_fine';

      // Re-align R1 tracks to rotated R1 pad centers: R1 at (320, 520), angle=270 -> p1=(320, 530), p2=(320, 510)
      const trCc12 = pcbMain.records.find((r) => r.header.id === 'tr_cc1_2')!;
      (trCc12.payload as Record<string, unknown>).endX = 320;
      (trCc12.payload as Record<string, unknown>).endY = 530;
      const trGndR1 = pcbMain.records.find((r) => r.header.id === 'tr_gnd_r1')!;
      (trGndR1.payload as Record<string, unknown>).startX = 320;
      (trGndR1.payload as Record<string, unknown>).startY = 510;
      (trGndR1.payload as Record<string, unknown>).width = 8;

      await writeSyntheticProject(dir, files);
      const okProj = await loadEprj3Project(dir);
      const r1Pads = okProj.pcbs[0]!.pads.filter((p) => p.designator === 'R1');
      expect(r1Pads[0]!.widthMil).toBeCloseTo(43.307, 3);
      expect(r1Pads[0]!.heightMil).toBeCloseTo(11.811, 3);
      const okRes = runPcbDrcGate(okProj);
      expect(okRes.issues.filter((i) => i.code === 'D001')).toEqual([]);

      // Also verify PAD.padAngle inside footprint (angle=0, padAngle=90, pads along Y at +/-10)
      (r1Comp.payload as Record<string, unknown>).angle = 0;
      for (const r of fpFine.records) {
        if (r.header.type === 'PAD') {
          const p = r.payload as Record<string, unknown>;
          p.centerX = 0;
          p.centerY = r.header.id === 'p1' ? 10 : -10;
          p.padAngle = 90;
        }
      }
      await writeSyntheticProject(dir, files);
      const padAngleProj = await loadEprj3Project(dir);
      const padAnglePads = padAngleProj.pcbs[0]!.pads.filter((p) => p.designator === 'R1');
      expect(padAnglePads[0]!.widthMil).toBeCloseTo(43.307, 3);
      expect(padAnglePads[0]!.heightMil).toBeCloseTo(11.811, 3);
      expect(runPcbDrcGate(padAngleProj).issues.filter((i) => i.code === 'D001')).toEqual([]);

      // Negative: move rotated pads closer (15 mil pitch => 15 - 11.811 = 3.189 mil < 6 mil clearance) -> must trigger D001
      for (const r of fpFine.records) {
        if (r.header.type === 'PAD') {
          const p = r.payload as Record<string, unknown>;
          p.centerY = r.header.id === 'p1' ? 7.5 : -7.5;
        }
      }
      await writeSyntheticProject(dir, files);
      const badProj = await loadEprj3Project(dir);
      const badRes = runPcbDrcGate(badProj);
      expect(badRes.ok).toBe(false);
      expect(badRes.issues.map((i) => i.code)).toContain('D001');
    });
  });

  it('D009 & D010: handles SLOT holes with relativeAngle and major-axis alignment properly', async () => {
    await withTempDir('jlc-d010-slot-holes-', async (dir) => {
      const files = buildCleanBench01Files();
      const fpHdr4 = files.pcbDocs.find((d) => d.uuid === 'fp_hdr4')!;
      for (const r of fpHdr4.records) {
        if (r.header.type === 'PAD' && r.header.id === 'ph3') {
          const p = r.payload as Record<string, unknown>;
          // Matches J1.13 shield pad: OVAL 43.307 x 74.803, SLOT hole 51.181 x 23.622, relativeAngle 90 => 9.84 mil ring
          p.defaultPad = { padType: 'OVAL', width: 43.307, height: 74.803 };
          p.hole = { holeType: 'SLOT', width: 51.181, height: 23.622 };
          p.relativeAngle = 90;
        }
        if (r.header.type === 'PAD' && r.header.id === 'ph4') {
          const p = r.payload as Record<string, unknown>;
          // Matches J1.14 shield pad: OVAL 47.244 x 62.992, SLOT hole 39.37 x 23.622, relativeAngle 90 => 11.81 mil ring
          p.defaultPad = { padType: 'OVAL', width: 47.244, height: 62.992 };
          p.hole = { holeType: 'SLOT', width: 39.37, height: 23.622 };
          p.relativeAngle = 90;
        }
      }

      await writeSyntheticProject(dir, files);
      const okProj = await loadEprj3Project(dir);
      const h1Pads = okProj.pcbs[0]!.pads.filter((p) => p.designator === 'H1');
      const ph3 = h1Pads.find((p) => p.padNumber === '3')!;
      expect(ph3.holeDiameterMil).toBeCloseTo(23.622, 3);
      const okRes = runPcbDrcGate(okProj);
      expect(okRes.issues.filter((i) => i.code === 'D009' || i.code === 'D010')).toEqual([]);

      // Also verify major-to-major alignment when relativeAngle is 0 and slot length > pad width
      for (const r of fpHdr4.records) {
        if (r.header.type === 'PAD' && r.header.id === 'ph3') {
          (r.payload as Record<string, unknown>).relativeAngle = 0;
        }
      }
      await writeSyntheticProject(dir, files);
      const alignedProj = await loadEprj3Project(dir);
      const alignedRes = runPcbDrcGate(alignedProj);
      expect(alignedRes.issues.filter((i) => i.code === 'D009' || i.code === 'D010')).toEqual([]);

      // Negative: SLOT hole with minor dim < 12 mil triggers D009, and SLOT hole exceeding pad annular ring triggers D010
      for (const r of fpHdr4.records) {
        if (r.header.type === 'PAD' && r.header.id === 'ph3') {
          const p = r.payload as Record<string, unknown>;
          p.defaultPad = { padType: 'OVAL', width: 43.307, height: 55 };
          p.hole = { holeType: 'SLOT', width: 51.181, height: 23.622 };
          p.relativeAngle = 90; // (55 - 51.181) / 2 = 1.91 mil < 4 mil => D010
        }
        if (r.header.type === 'PAD' && r.header.id === 'ph4') {
          const p = r.payload as Record<string, unknown>;
          p.defaultPad = { padType: 'OVAL', width: 47.244, height: 62.992 };
          p.hole = { holeType: 'SLOT', width: 39.37, height: 10 }; // 10 < 12 => D009
          p.relativeAngle = 90;
        }
      }
      await writeSyntheticProject(dir, files);
      const badProj = await loadEprj3Project(dir);
      const badRes = runPcbDrcGate(badProj);
      expect(badRes.ok).toBe(false);
      expect(badRes.issues.map((i) => i.code)).toEqual(expect.arrayContaining(['D009', 'D010']));
    });
  });

  it('D012: exempts autorouter pad-exit micro-stubs wholly inside same-net pad copper while preserving outside-pad D012 checks', async () => {
    await withTempDir('jlc-d012-micro-stub-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      // At R3.2 pad (930, 420), padBBox is [920..940, 410..430].
      // Add an autorouter 1.17 mil micro-stub inside R3.2 meeting tr_leda_1 (930,420)->(1030,420) at ~26.5 deg inside pad copper.
      pcbMain.records.push(
        rec('LINE', 'tr_micro_stub', 960, {
          groupId: 0,
          layerId: LAYER_CODE.TOP,
          locked: false,
          zIndex: 1,
          netName: 'LED_A',
          startX: 930,
          startY: 420,
          endX: 931,
          endY: 420.5,
          width: 8,
        }),
      );
      await writeSyntheticProject(dir, files);
      const okProj = await loadEprj3Project(dir);
      const okRes = runPcbDrcGate(okProj);
      expect(okRes.issues.filter((i) => i.code === 'D012')).toEqual([]);

      // Negative: acute corner outside any pad (at track midpoint 980,420) still triggers D012
      pcbMain.records.push(
        rec('LINE', 'tr_outside_acute_a', 961, {
          groupId: 0,
          layerId: LAYER_CODE.TOP,
          locked: false,
          zIndex: 1,
          netName: 'LED_A',
          startX: 980,
          startY: 420,
          endX: 1030,
          endY: 420,
          width: 8,
        }),
        rec('LINE', 'tr_outside_acute_b', 962, {
          groupId: 0,
          layerId: LAYER_CODE.TOP,
          locked: false,
          zIndex: 1,
          netName: 'LED_A',
          startX: 980,
          startY: 420,
          endX: 1010,
          endY: 435,
          width: 8,
        }),
      );
      await writeSyntheticProject(dir, files);
      const badProj = await loadEprj3Project(dir);
      const badRes = runPcbDrcGate(badProj);
      expect(badRes.ok).toBe(false);
      expect(badRes.issues.map((i) => i.code)).toContain('D012');
    });
  });

  it('D003: detects elongated 80x20 pad extending outside or within 12 mil of board edge along its major axis', async () => {
    await withTempDir('jlc-d003-elongated-pad-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      // Standalone 80x20 pad centered at (30, 500): minor half-span=10 (30-10=20 >= 12), major half-span=40 (x=-10 outside x=0)
      pcbMain.records.push(
        rec('PAD', 'pad_elongated_test', 970, {
          groupId: 0,
          layerId: LAYER_CODE.TOP,
          locked: false,
          zIndex: 1,
          netName: '',
          num: 'M1',
          centerX: 30,
          centerY: 500,
          padAngle: 0,
          hole: { holeType: 'ROUND', width: 0, height: 0 },
          defaultPad: { padType: 'RECT', width: 80, height: 20, radius: 0 },
          specialPad: [],
          plated: false,
        }),
      );
      await writeSyntheticProject(dir, files);
      const outProj = await loadEprj3Project(dir);
      const outRes = runPcbDrcGate(outProj);
      expect(outRes.ok).toBe(false);
      expect(outRes.issues.filter((i) => i.code === 'D003').map((i) => i.message)).toContain(
        "Pad '.M1' is outside board outline",
      );

      // Move center to (48, 500): left copper at x=8 (< 12 mil clearance) -> still fails D003
      const padRec = pcbMain.records.find((r) => r.header.id === 'pad_elongated_test')!;
      (padRec.payload as Record<string, unknown>).centerX = 48;
      await writeSyntheticProject(dir, files);
      const closeProj = await loadEprj3Project(dir);
      const closeRes = runPcbDrcGate(closeProj);
      expect(closeRes.ok).toBe(false);
      expect(closeRes.issues.filter((i) => i.code === 'D003').map((i) => i.message)).toContain(
        "Pad '.M1' violates 12 mil copper-to-edge clearance",
      );

      // Move center to (52, 500): left copper at x=12 (>= 12 mil) -> passes D003
      (padRec.payload as Record<string, unknown>).centerX = 52;
      await writeSyntheticProject(dir, files);
      const okProj = await loadEprj3Project(dir);
      expect(runPcbDrcGate(okProj).issues.filter((i) => i.code === 'D003')).toEqual([]);
    });
  });

  it('D012: does not allow an 8 mil trace outside pad to inherit a 20 mil stub exemption', async () => {
    await withTempDir('jlc-d012-own-width-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      // R3.2 pad is 20x20 at (930, 420) => bbox [920..940, 410..430].
      // Add a 20 mil track (len=50) and an 8 mil track (len=15 > 8 mil, endpoint at (943.4,426.7) outside pad)
      // meeting at (930,420) at ~26.5 deg -> 8 mil track must NOT inherit 20 mil width exemption.
      pcbMain.records.push(
        rec('LINE', 'tr_wide_20', 971, {
          groupId: 0,
          layerId: LAYER_CODE.TOP,
          locked: false,
          zIndex: 1,
          netName: 'LED_A',
          startX: 930,
          startY: 420,
          endX: 980,
          endY: 420,
          width: 20,
        }),
        rec('LINE', 'tr_thin_15', 972, {
          groupId: 0,
          layerId: LAYER_CODE.TOP,
          locked: false,
          zIndex: 1,
          netName: 'LED_A',
          startX: 930,
          startY: 420,
          endX: 943.4,
          endY: 426.7,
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
});
