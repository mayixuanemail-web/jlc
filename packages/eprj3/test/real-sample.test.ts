import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  diffEprj3Projects,
  loadEprj3Project,
  parseLineLog,
  runFormatGate,
  serializeLineLog,
} from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REAL_SAMPLE_DIR = resolve(__dirname, './fixtures/real-lceda-sample');

describe('real lceda-pro v4.1.123 exported .eprj3 fixture', () => {
  it('loads the real client fixture cleanly and passes G1 format gate', async () => {
    const project = await loadEprj3Project(REAL_SAMPLE_DIR);
    expect(project.manifestValid).toBe(true);
    expect(project.manifest.name).toBe('real-lceda-sample');
    expect(project.sheets.length).toBeGreaterThanOrEqual(2);
    expect(project.pcbs.length).toBe(2);
    expect(project.panels.length).toBe(1);

    const g1 = runFormatGate(project);
    expect(g1.ok).toBe(true);
    expect(g1.issues).toEqual([]);
  });

  it('round-trips every embedded real container without delimiter or parse defects', async () => {
    const project = await loadEprj3Project(REAL_SAMPLE_DIR);
    for (const sheet of project.sheets) {
      const reSerialized = serializeLineLog(sheet.parsed.docs);
      const reParsed = parseLineLog(reSerialized, sheet.filePath);
      expect(reParsed.issues).toEqual([]);
    }
    for (const pcb of project.pcbs) {
      const reSerialized = serializeLineLog(pcb.parsed.docs);
      const reParsed = parseLineLog(reSerialized, pcb.filePath);
      expect(reParsed.issues).toEqual([]);
    }

    const selfDiff = diffEprj3Projects(project, project);
    expect(selfDiff.hasChanges).toBe(false);
  });
});
