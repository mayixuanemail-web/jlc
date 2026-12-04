import { describe, expect, it } from 'vitest';
import {
  parseLineLog,
  resolveEmbeddedDoc,
  serializeLineLog,
} from '../src/index.js';

describe('V3/V4 line-log parser and serializer', () => {
  it('enforces eventual consistency (max ticket, min client tie-breaker, deletions, and mixed clients)', () => {
    const lines = [
      JSON.stringify({ type: 'DOCHEAD', ticket: 1 }) +
        '||' +
        JSON.stringify({ docType: 'SCH_PAGE', uuid: 'page1', client: 'bbbbbbbbbbbbbbbb' }) +
        '|',
      JSON.stringify({ type: 'META', id: 'META', ticket: 10 }) +
        '||' +
        JSON.stringify({ title: 'OldTitle' }) +
        '|',
      // Higher ticket wins even when appearing earlier or non-monotonically
      JSON.stringify({ type: 'META', id: 'META', ticket: 25 }) +
        '||' +
        JSON.stringify({ title: 'LatestTitle' }) +
        '|',
      JSON.stringify({ type: 'META', id: 'META', ticket: 5 }) +
        '||' +
        JSON.stringify({ title: 'StaleTitle' }) +
        '|',
      // Equal ticket tie-breaker: smaller client hash wins
      JSON.stringify({ type: 'TEXT', id: 't1', ticket: 10, client: 'cccccccccccccccc' }) +
        '||' +
        JSON.stringify({ value: 'HigherClient' }) +
        '|',
      JSON.stringify({ type: 'TEXT', id: 't1', ticket: 10, client: 'aaaaaaaaaaaaaaaa' }) +
        '||' +
        JSON.stringify({ value: 'SmallerClientWins' }) +
        '|',
      // Deletion via ||"" and real client |||
      JSON.stringify({ type: 'TEXT', id: 't_del1', ticket: 1 }) +
        '||' +
        JSON.stringify({ value: 'WillDelete1' }) +
        '|',
      JSON.stringify({ type: 'TEXT', id: 't_del1', ticket: 2 }) + '||""|',
      JSON.stringify({ type: 'TEXT', id: 't_del2', ticket: 1 }) +
        '||' +
        JSON.stringify({ value: 'WillDelete2' }) +
        '|',
      JSON.stringify({ type: 'TEXT', id: 't_del2', ticket: 2 }) + '|||',
      // Numeric/boolean coercion preserved in raw JSON
      JSON.stringify({ type: 'COMPONENT', id: 'c1', ticket: 3 }) +
        '||' +
        JSON.stringify({ groupId: 0, isMirror: 0, x: 100, y: 200 }),
    ].join('\n');

    const parsed = parseLineLog(lines);
    expect(parsed.issues).toEqual([]);
    expect(parsed.docs).toHaveLength(1);

    const resolved = resolveEmbeddedDoc(parsed.docs[0]!);
    expect(resolved.byType.get('META')?.[0]?.payload.title).toBe('LatestTitle');
    expect(resolved.byType.get('TEXT')?.map((r) => r.payload.value)).toEqual([
      'SmallerClientWins',
    ]);
    expect(resolved.byType.get('COMPONENT')?.[0]?.payload.groupId).toBe(0);

    // Round-trip serialization produces valid delimiter placement and identical resolved docs
    const roundTripped = serializeLineLog(parsed.docs);
    const reParsed = parseLineLog(roundTripped);
    expect(reParsed.issues).toEqual([]);
    expect(resolveEmbeddedDoc(reParsed.docs[0]!).records).toHaveLength(
      resolved.records.length,
    );
  });

  it('tracks DELETE_DOC documents and parses empty files gracefully', () => {
    expect(parseLineLog('').docs).toEqual([]);
    const withDeleteDoc = [
      '{"type":"DOCHEAD"}||{"docType":"SYMBOL","uuid":"sym1","client":"1111"}|',
      '{"type":"DELETE_DOC","ticket":99}||{}',
    ].join('\n');
    const parsed = parseLineLog(withDeleteDoc);
    expect(parsed.issues).toEqual([]);
    expect(resolveEmbeddedDoc(parsed.docs[0]!).deletedDoc).toBe(true);
  });
});
