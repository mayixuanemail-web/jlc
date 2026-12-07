import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CatalogError,
  DEFAULT_GOLDEN_CATALOG_PATH,
  DEFAULT_REFERENCE_BLOCKS_PATH,
  loadGoldenCatalog,
  loadReferenceBlocks,
  matchReferenceBlocks,
} from '../src/index.js';

describe('reference blocks library', () => {
  it('loads DEFAULT_REFERENCE_BLOCKS_PATH with 16 unique blocks', () => {
    const library = loadReferenceBlocks(DEFAULT_REFERENCE_BLOCKS_PATH);
    expect(library.schemaVersion).toBe('1.0.0');
    expect(library.updatedAt).toBe('2026-12-06');
    expect(library.blocks).toHaveLength(16);

    const ids = library.blocks.map((block) => block.id);
    expect(new Set(ids).size).toBe(16);
    for (const id of ids) {
      expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }

    for (const block of library.blocks) {
      expect(block.name.length).toBeGreaterThan(0);
      expect(block.titleZh.length).toBeGreaterThan(0);
      expect(block.tags.length).toBeGreaterThan(0);
      expect(block.summary.length).toBeGreaterThan(0);
      expect(block.voltageRangeV.min).toBeLessThanOrEqual(block.voltageRangeV.max);
      expect(block.slots.length).toBeGreaterThan(0);
      expect(block.keyRules.length).toBeGreaterThan(0);
      for (const slot of block.slots) {
        expect(slot.role.length).toBeGreaterThan(0);
        expect(slot.description.length).toBeGreaterThan(0);
        expect(slot.rationale.length).toBeGreaterThan(0);
        expect(slot.count).toBeGreaterThanOrEqual(1);
        expect(slot.recommendedLcscId).toMatch(/^C[0-9]+$/);
      }
    }
  });

  it('cross-checks every recommendedLcscId and alternative against the golden catalog', () => {
    const golden = loadGoldenCatalog(DEFAULT_GOLDEN_CATALOG_PATH);
    const activeIds = new Set(
      golden.parts.map((part) => part.lcscId.toUpperCase()),
    );
    const library = loadReferenceBlocks(DEFAULT_REFERENCE_BLOCKS_PATH);

    const staleIds: string[] = [];
    let checkedIds = 0;
    for (const block of library.blocks) {
      for (const slot of block.slots) {
        checkedIds += 1;
        if (!activeIds.has(slot.recommendedLcscId.toUpperCase())) {
          staleIds.push(
            `${block.id}/${slot.role}: recommended ${slot.recommendedLcscId}`,
          );
        }
        for (const alternative of slot.alternatives ?? []) {
          checkedIds += 1;
          if (!activeIds.has(alternative.toUpperCase())) {
            staleIds.push(
              `${block.id}/${slot.role}: alternative ${alternative}`,
            );
          }
        }
      }
    }

    expect(checkedIds).toBeGreaterThan(50);
    expect(staleIds).toEqual([]);
  });

  it('never references the known-bad legacy IDs C965790 or C2856703', () => {
    const library = loadReferenceBlocks(DEFAULT_REFERENCE_BLOCKS_PATH);
    const referenced = new Set<string>();
    for (const block of library.blocks) {
      for (const slot of block.slots) {
        referenced.add(slot.recommendedLcscId.toUpperCase());
        for (const alternative of slot.alternatives ?? []) {
          referenced.add(alternative.toUpperCase());
        }
      }
    }
    expect(referenced.has('C965790')).toBe(false);
    expect(referenced.has('C2856703')).toBe(false);
  });

  it('ranks natural-language and English queries to the right block', () => {
    const cases: Array<[string, string]> = [
      ['RS485', 'rs485-transceiver-bus'],
      ['24V 降压 buck', 'industrial-24v-buck-5v'],
      ['USB-C', 'usb-c-5v-sink'],
      ['TP4056 锂电池', 'tp4056-liion-charger-boost'],
      ['INA219 电流采样', 'ina219-current-sense-shunt'],
      ['LM386 音频', 'lm386-th-audio-amp'],
      ['AHT20', 'aht20-i2c-temp-humidity'],
    ];
    for (const [query, expectedId] of cases) {
      const result = matchReferenceBlocks({ query });
      expect(result.totalBlocks).toBe(16);
      expect(result.blocks[0]?.id).toBe(expectedId);
    }
  });

  it('filters by tag (case-insensitive, AND semantics)', () => {
    const result = matchReferenceBlocks({ tags: ['ble'] });
    expect(result.totalBlocks).toBe(16);
    expect(result.matched).toBe(1);
    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0]?.id).toBe('esp32-c3-ble-wifi-module');
  });

  it('filters by category', () => {
    const result = matchReferenceBlocks({ category: 'power', maxResults: 16 });
    expect(result.totalBlocks).toBe(16);
    expect(result.matched).toBe(4);
    expect(result.blocks).toHaveLength(4);
    for (const block of result.blocks) {
      expect(block.category).toBe('power');
    }
  });

  it('caps results at maxResults (default 6, hard cap 16)', () => {
    expect(matchReferenceBlocks().blocks).toHaveLength(6);
    expect(matchReferenceBlocks({ maxResults: 2 }).blocks).toHaveLength(2);
    expect(matchReferenceBlocks({ maxResults: 99 }).blocks).toHaveLength(16);
    expect(matchReferenceBlocks({ maxResults: 0 }).blocks).toHaveLength(0);
    for (const result of [
      matchReferenceBlocks(),
      matchReferenceBlocks({ maxResults: 99 }),
    ]) {
      expect(result.totalBlocks).toBe(16);
    }
  });

  it('throws CATALOG_INVALID_DATA for missing, malformed or schema-invalid files', () => {
    expect(() =>
      loadReferenceBlocks('/nonexistent/reference-blocks.json'),
    ).toThrow(CatalogError);

    const tmpDir = mkdtempSync(join(tmpdir(), 'ref-blocks-'));
    const invalidJsonPath = join(tmpDir, 'invalid-json.json');
    const invalidSchemaPath = join(tmpDir, 'invalid-schema.json');
    writeFileSync(invalidJsonPath, '{ not json', 'utf8');
    writeFileSync(
      invalidSchemaPath,
      JSON.stringify({ schemaVersion: '1.0.0', updatedAt: 'x', blocks: [] }),
      'utf8',
    );
    try {
      for (const badPath of [invalidJsonPath, invalidSchemaPath]) {
        let caught: CatalogError | undefined;
        try {
          loadReferenceBlocks(badPath);
        } catch (err) {
          caught = err as CatalogError;
        }
        expect(caught).toBeDefined();
        expect(caught?.code).toBe('CATALOG_INVALID_DATA');
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
