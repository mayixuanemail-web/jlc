import { describe, expect, it } from 'vitest';
import { loadEprj3Project, runLayoutLintGate } from '../src/index.js';
import {
  buildCleanBench01Files,
  createCleanBench01ProjectOnDisk,
  rec,
  withTempDir,
  writeSyntheticProject,
} from './helpers/synthetic-project.js';

describe('G3 Schematic Layout Lint Gate (L001–L010)', () => {
  it('passes cleanly on valid synthetic bench-01 schematic', async () => {
    await withTempDir('jlc-lint-ok-', async (dir) => {
      await createCleanBench01ProjectOnDisk(dir);
      const proj = await loadEprj3Project(dir);
      const res = runLayoutLintGate(proj);
      expect(res.ok).toBe(true);
      expect(res.issues).toEqual([]);
    });
  });

  it('L001: detects overlapping component symbol bodies', async () => {
    await withTempDir('jlc-l001-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      const r2 = mainSch.records.find((r) => r.header.id === 'c_r2')!;
      (r2.payload as Record<string, unknown>).x = 405;
      (r2.payload as Record<string, unknown>).y = 585; // overlaps R1 at (400, 580)
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runLayoutLintGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('L001');
    });
  });

  it('L002: detects component outside sheet frame or straddling functional box', async () => {
    await withTempDir('jlc-l002-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      const c4 = mainSch.records.find((r) => r.header.id === 'c_c4')!;
      (c4.payload as Record<string, unknown>).x = 1175; // extends past 1170 frame edge
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runLayoutLintGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('L002');
    });
  });

  it('L003: detects non-orthogonal schematic wire segment', async () => {
    await withTempDir('jlc-l003-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      const seg = mainSch.records.find((r) => r.header.id === 'w_r1_2_seg')!;
      (seg.payload as Record<string, unknown>).endY = 595; // diagonal from (420,580) to (440,595)
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runLayoutLintGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('L003');
    });
  });

  it('L004: detects schematic wire crossing through component symbol body', async () => {
    await withTempDir('jlc-l004-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      mainSch.records.push(
        rec('WIRE', 'w_cross', 910, { groupId: '', zIndex: 2 }),
        rec('LINE', 'w_cross_seg', 911, {
          lineGroup: 'w_cross',
          startX: 390,
          startY: 580,
          endX: 410,
          endY: 580, // passes through R1 body [390..410, 570..590]
          strokeColor: null,
          strokeStyle: null,
          fillColor: null,
          strokeWidth: null,
          fillStyle: null,
        }),
      );
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runLayoutLintGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('L004');
    });
  });

  it('L005: detects zero-length wire segment', async () => {
    await withTempDir('jlc-l005-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      mainSch.records.push(
        rec('WIRE', 'w_zero', 910, { groupId: '', zIndex: 2 }),
        rec('LINE', 'w_zero_seg', 911, {
          lineGroup: 'w_zero',
          startX: 100,
          startY: 100,
          endX: 100,
          endY: 100,
          strokeColor: null,
          strokeStyle: null,
          fillColor: null,
          strokeWidth: null,
          fillStyle: null,
        }),
      );
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runLayoutLintGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('L005');
    });
  });

  it('L006 & L007: detects text/netLabel overlap with another label and with symbol body', async () => {
    await withTempDir('jlc-l006-l007-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      mainSch.records.push(
        rec('TEXT', 'txt_1', 910, {
          x: 400,
          y: 580, // overlaps R1 symbol body (L007)
          rotation: 0,
          value: 'NOTE1',
          color: null,
          fillColor: null,
          fontFamily: null,
          fontSize: 12,
          strikeout: false,
          underline: false,
          italic: false,
          fontWeight: false,
          align: 'LEFT_MIDDLE',
          zIndex: 4,
        }),
        rec('TEXT', 'txt_2', 911, {
          x: 402,
          y: 580, // overlaps txt_1 (L006)
          rotation: 0,
          value: 'NOTE2',
          color: null,
          fillColor: null,
          fontFamily: null,
          fontSize: 12,
          strikeout: false,
          underline: false,
          italic: false,
          fontWeight: false,
          align: 'LEFT_MIDDLE',
          zIndex: 4,
        }),
      );
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runLayoutLintGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toEqual(
        expect.arrayContaining(['L006', 'L007']),
      );
    });
  });

  it('L008: detects off-grid component origin and wire endpoint', async () => {
    await withTempDir('jlc-l008-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      const r1 = mainSch.records.find((r) => r.header.id === 'c_r1')!;
      (r1.payload as Record<string, unknown>).x = 400.25;
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runLayoutLintGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('L008');
    });
  });

  it('L009: detects dangling wire endpoint', async () => {
    await withTempDir('jlc-l009-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      mainSch.records.push(
        rec('WIRE', 'w_dangle', 920, { groupId: '', zIndex: 2 }),
        rec('LINE', 'w_dangle_seg', 921, {
          lineGroup: 'w_dangle',
          startX: 100,
          startY: 100,
          endX: 150,
          endY: 100,
          strokeColor: null,
          strokeStyle: null,
          fillColor: null,
          strokeWidth: null,
          fillStyle: null,
        }),
      );
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runLayoutLintGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('L009');
    });
  });

  it('L010: detects overlapping collinear redundant wire segments', async () => {
    await withTempDir('jlc-l010-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      mainSch.records.push(
        rec('LINE', 'w_dup_seg', 930, {
          lineGroup: 'w_r1_2',
          startX: 420,
          startY: 580,
          endX: 440,
          endY: 580,
          strokeColor: null,
          strokeStyle: null,
          fillColor: null,
          strokeWidth: null,
          fillStyle: null,
        }),
      );
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runLayoutLintGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('L010');
    });
  });
});
