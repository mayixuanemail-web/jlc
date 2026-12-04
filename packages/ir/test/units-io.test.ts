import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MM_TO_MIL,
  canonicalJsonStringify,
  milToMm,
  milToSchUnit,
  mmToMil,
  parseJsonFile,
  schUnitToMil,
  sha256CanonicalJson,
  sha256File,
  snapToGrid,
  WishInputSchema,
} from '../src/index.js';

describe('units and deterministic IO helpers', () => {
  it('converts between mm, mil, and schematic units accurately', () => {
    expect(MM_TO_MIL).toBeCloseTo(39.37007874, 8);
    expect(mmToMil(25.4)).toBeCloseTo(1000, 10);
    expect(milToMm(1000)).toBeCloseTo(25.4, 10);
    expect(milToMm(mmToMil(35))).toBeCloseTo(35, 10);
    expect(schUnitToMil(5)).toBe(50);
    expect(milToSchUnit(100)).toBe(10);
  });

  it('snaps values to grid and guards invalid grid steps', () => {
    expect(snapToGrid(14, 10)).toBe(10);
    expect(snapToGrid(16, 10)).toBe(20);
    expect(snapToGrid(-0.2, 10)).toBe(0);
    expect(Object.is(snapToGrid(-0.2, 10), -0)).toBe(false);
    expect(() => snapToGrid(10, 0)).toThrow(RangeError);
    expect(() => snapToGrid(10, -5)).toThrow(RangeError);
  });

  it('computes identical SHA-256 regardless of object key order while preserving arrays', () => {
    const a = { z: 1, nested: { b: true, a: [2, 1] }, a: 'hello', ignored: undefined };
    const b = { a: 'hello', nested: { a: [2, 1], b: true }, z: 1 };
    const c = { a: 'hello', nested: { a: [1, 2], b: true }, z: 1 };

    expect(canonicalJsonStringify(a)).toBe(canonicalJsonStringify(b));
    expect(sha256CanonicalJson(a)).toBe(sha256CanonicalJson(b));
    expect(sha256CanonicalJson(a)).not.toBe(sha256CanonicalJson(c));
  });

  it('hashes and parses JSON files on disk', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'jlc-ir-test-'));
    try {
      const filePath = join(dir, 'wish.json');
      await writeFile(
        filePath,
        JSON.stringify({
          projectName: 'demo-board',
          title: 'Demo',
          prompt: 'Build a demo board',
        }),
        'utf8',
      );
      const parsed = await parseJsonFile(filePath, WishInputSchema);
      expect(parsed.schemaVersion).toBe('1.0.0');
      expect(parsed.constraints).toEqual([]);

      const digest = await sha256File(filePath);
      expect(digest).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
