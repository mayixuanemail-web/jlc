import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEprj3Project, runFormatGate } from '../src/index.js';
import {
  buildCleanBench01Files,
  createCleanBench01ProjectOnDisk,
  rec,
  withTempDir,
  writeSyntheticProject,
} from './helpers/synthetic-project.js';

describe('G1 Format Gate (FMT001–FMT012)', () => {
  it('passes cleanly on valid synthetic bench-01 .eprj3 project', async () => {
    await withTempDir('jlc-fmt-ok-', async (dir) => {
      await createCleanBench01ProjectOnDisk(dir);
      const proj = await loadEprj3Project(dir);
      const res = runFormatGate(proj);
      expect(res.ok).toBe(true);
      expect(res.issues).toEqual([]);
    });
  });

  it('FMT001: detects invalid or missing .eprj3 manifest', async () => {
    await withTempDir('jlc-fmt001-', async (dir) => {
      await createCleanBench01ProjectOnDisk(dir);
      await writeFile(join(dir, 'bench-01-synth.eprj3'), '{"format":"sqlite"}', 'utf8');
      const proj = await loadEprj3Project(dir);
      const res = runFormatGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('FMT001');
    });
  });

  it('FMT002: detects missing referenced .esch2/.ecfg/.epcb2 file', async () => {
    await withTempDir('jlc-fmt002-', async (dir) => {
      await createCleanBench01ProjectOnDisk(dir);
      await rm(join(dir, 'sch', 'Main', 'Main.ecfg'));
      const proj = await loadEprj3Project(dir);
      const res = runFormatGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('FMT002');
    });
  });

  it('FMT003: detects malformed JSON, missing ||, or record before DOCHEAD', async () => {
    await withTempDir('jlc-fmt003-', async (dir) => {
      await createCleanBench01ProjectOnDisk(dir);
      await writeFile(
        join(dir, 'sch', 'Main', 'Main.ecfg'),
        '{"type":"META","ticket":1}||{"title":"Main"}\n',
        'utf8',
      );
      const proj = await loadEprj3Project(dir);
      const res = runFormatGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('FMT003');
    });
  });

  it('FMT004: detects missing or spurious trailing pipe delimiter', async () => {
    await withTempDir('jlc-fmt004-', async (dir) => {
      await createCleanBench01ProjectOnDisk(dir);
      await writeFile(
        join(dir, 'sch', 'Main', 'Main.ecfg'),
        '{"type":"DOCHEAD"}||{"docType":"SCH","uuid":"sch0000000000001","client":"a"}\n' +
          '{"type":"META","ticket":1}||{"title":"Main"}|',
        'utf8',
      );
      const proj = await loadEprj3Project(dir);
      const res = runFormatGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('FMT004');
    });
  });

  it('FMT005: detects duplicate (ticket, id) within the same embedded doc', async () => {
    await withTempDir('jlc-fmt005-', async (dir) => {
      const files = buildCleanBench01Files();
      const ecfg = files.ecfgDocs[0]!;
      ecfg.records.push(rec('RULE', 'dup_rule', 10, { a: 1 }));
      ecfg.records.push(rec('RULE', 'dup_rule', 10, { a: 2 }));
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runFormatGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('FMT005');
    });
  });

  it('FMT006: detects main document not placed last in container', async () => {
    await withTempDir('jlc-fmt006-', async (dir) => {
      const files = buildCleanBench01Files();
      const last = files.schDocs.pop()!; // SCH_PAGE
      files.schDocs.unshift(last); // move SCH_PAGE before embedded libs
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runFormatGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('FMT006');
    });
  });

  it('FMT007: detects forbidden CANVAS row in DEVICE or SCH doc', async () => {
    await withTempDir('jlc-fmt007-', async (dir) => {
      const files = buildCleanBench01Files();
      files.ecfgDocs[0]!.records.push(
        rec('CANVAS', 'CANVAS', 99, { originX: 0, originY: 0 }),
      );
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runFormatGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('FMT007');
    });
  });

  it('FMT008: detects broken Symbol/Device/Footprint reference', async () => {
    await withTempDir('jlc-fmt008-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      const symAttr = mainSch.records.find((r) => r.header.id === 'c_r1_sym')!;
      (symAttr.payload as Record<string, unknown>).value = 'missing_symbol_uuid';
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runFormatGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('FMT008');
    });
  });

  it('FMT009: detects schematic LINE referencing missing WIRE group', async () => {
    await withTempDir('jlc-fmt009-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      mainSch.records.push(
        rec('LINE', 'orphan_line', 999, {
          lineGroup: 'missing_wire_group',
          startX: 100,
          startY: 100,
          endX: 120,
          endY: 100,
        }),
      );
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runFormatGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('FMT009');
    });
  });

  it('FMT010: detects populated PCB missing mandatory empty net ["NET",""]', async () => {
    await withTempDir('jlc-fmt010-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      pcbMain.records = pcbMain.records.filter(
        (r) => !(r.header.type === 'NET' && r.header.id === '["NET",""]'),
      );
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runFormatGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('FMT010');
    });
  });

  it('FMT011: detects named NET declared after PAD_NET', async () => {
    await withTempDir('jlc-fmt011-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      pcbMain.records.push(
        rec('NET', '["NET","LATE_NET"]', 998, {
          netType: null,
          specialColor: null,
          retLine: false,
          differentialName: null,
          isPositiveNet: true,
          equalLengthGroupName: null,
        }),
      );
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runFormatGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('FMT011');
    });
  });

  it('FMT012: detects PAD_NET/LINE referencing missing COMPONENT or undeclared NET', async () => {
    await withTempDir('jlc-fmt012-', async (dir) => {
      const files = buildCleanBench01Files();
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;
      pcbMain.records.push(
        rec('LINE', 'bad_net_line', 999, {
          groupId: 0,
          layerId: 1,
          locked: false,
          zIndex: 1,
          netName: 'UNDECLARED_NET',
          startX: 100,
          startY: 100,
          endX: 150,
          endY: 100,
          width: 10,
        }),
      );
      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);
      const res = runFormatGate(proj);
      expect(res.ok).toBe(false);
      expect(res.issues.map((i) => i.code)).toContain('FMT012');
    });
  });
});
