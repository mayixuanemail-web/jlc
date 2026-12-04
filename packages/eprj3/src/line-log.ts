export const SINGLETON_RECORD_TYPES = new Set([
  'META',
  'CANVAS',
  'BOARD',
  'ACTIVE_LAYER',
  'PREFERENCE',
  'PANELIZE',
  'RULE_TEMPLATE',
  'D3_ATTRIBUTE',
  'UNIVERSAL',
  'NG_SETTING',
]);

export interface LineLogHeader {
  type: string;
  id?: string;
  ticket?: number;
  client?: string;
  [key: string]: unknown;
}

export interface RawLineRecord {
  lineNumber: number;
  header: LineLogHeader;
  payload: unknown;
  rawPayload: string;
  deleted: boolean;
  hasTrailingPipe: boolean;
  rawLine: string;
}

export interface RawEmbeddedDoc {
  docType: string;
  uuid: string;
  client: string;
  head: Record<string, unknown>;
  headTicket?: number;
  headLineNumber: number;
  records: RawLineRecord[];
  deletedDoc: boolean;
}

export interface LineLogIssue {
  code: 'FMT003' | 'FMT004' | 'FMT005';
  message: string;
  lineNumber?: number;
  docUuid?: string;
}

export interface ParsedContainer {
  filePath?: string;
  docs: RawEmbeddedDoc[];
  issues: LineLogIssue[];
  hasTrailingNewline: boolean;
}

export interface ResolvedRecord {
  type: string;
  id: string;
  ticket: number;
  client: string;
  payload: Record<string, unknown>;
  lineNumber: number;
}

export interface ResolvedDoc {
  docType: string;
  uuid: string;
  client: string;
  head: Record<string, unknown>;
  deletedDoc: boolean;
  records: ResolvedRecord[];
  byType: Map<string, ResolvedRecord[]>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Resolve effective element ID for an atom record (falling back to singleton type name). */
export function resolveRecordId(header: LineLogHeader): string {
  if (typeof header.id === 'string') {
    return header.id;
  }
  if (SINGLETON_RECORD_TYPES.has(header.type)) {
    return header.type;
  }
  return '';
}

/**
 * Parse a V3/V4 `.eprj3` container text stream (`.esch2`, `.epcb2`, `.epan2`, `.ecfg`, `.evar`).
 * Strictly validates `||` boundaries, trailing `|` on all lines except the last,
 * and per-document `(ticket, id)` uniqueness.
 */
export function parseLineLog(text: string, filePath?: string): ParsedContainer {
  const issues: LineLogIssue[] = [];
  const docs: RawEmbeddedDoc[] = [];
  const hasTrailingNewline = text.endsWith('\n');

  if (text.trim() === '') {
    return { filePath, docs, issues, hasTrailingNewline };
  }

  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const lastIdx = lines.length - 1;
  let currentDoc: RawEmbeddedDoc | null = null;
  let seenTicketIds = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? '';
    const lineNumber = i + 1;

    if (rawLine.trim() === '') {
      issues.push({
        code: 'FMT003',
        lineNumber,
        message: `Unexpected blank line at line ${lineNumber}`,
      });
      continue;
    }

    const hasTrailingPipe = rawLine.endsWith('|');
    if (i < lastIdx && !hasTrailingPipe) {
      issues.push({
        code: 'FMT004',
        lineNumber,
        docUuid: currentDoc?.uuid,
        message: `Non-final line ${lineNumber} must end with '|' delimiter`,
      });
    } else if (i === lastIdx && hasTrailingPipe) {
      issues.push({
        code: 'FMT004',
        lineNumber,
        docUuid: currentDoc?.uuid,
        message: `Final line ${lineNumber} must not end with '|' delimiter`,
      });
    }

    const body = hasTrailingPipe ? rawLine.slice(0, -1) : rawLine;
    const sepIdx = body.indexOf('||');
    if (sepIdx === -1) {
      issues.push({
        code: 'FMT003',
        lineNumber,
        docUuid: currentDoc?.uuid,
        message: `Missing '||' separator on line ${lineNumber}`,
      });
      continue;
    }

    const headerStr = body.slice(0, sepIdx);
    const rawPayload = body.slice(sepIdx + 2);

    let parsedHeader: unknown;
    try {
      parsedHeader = JSON.parse(headerStr);
    } catch (err) {
      issues.push({
        code: 'FMT003',
        lineNumber,
        docUuid: currentDoc?.uuid,
        message: `Malformed header JSON on line ${lineNumber}: ${String(err)}`,
      });
      continue;
    }

    if (!isPlainObject(parsedHeader) || typeof parsedHeader.type !== 'string') {
      issues.push({
        code: 'FMT003',
        lineNumber,
        docUuid: currentDoc?.uuid,
        message: `Header on line ${lineNumber} must be a JSON object with string 'type'`,
      });
      continue;
    }

    const header = parsedHeader as LineLogHeader;
    const deleted = rawPayload === '' || rawPayload === '""';
    let payload: unknown = null;

    if (!deleted) {
      try {
        payload = JSON.parse(rawPayload);
      } catch (err) {
        issues.push({
          code: 'FMT003',
          lineNumber,
          docUuid: currentDoc?.uuid,
          message: `Malformed payload JSON on line ${lineNumber}: ${String(err)}`,
        });
        continue;
      }
    }

    if (header.type === 'DOCHEAD') {
      if (
        !isPlainObject(payload) ||
        typeof payload.docType !== 'string' ||
        typeof payload.uuid !== 'string'
      ) {
        issues.push({
          code: 'FMT003',
          lineNumber,
          message: `DOCHEAD payload on line ${lineNumber} must include string 'docType' and 'uuid'`,
        });
        currentDoc = null;
        seenTicketIds = new Set<string>();
        continue;
      }

      currentDoc = {
        docType: payload.docType,
        uuid: payload.uuid,
        client: typeof payload.client === 'string' ? payload.client : '',
        head: payload,
        headTicket: typeof header.ticket === 'number' ? header.ticket : undefined,
        headLineNumber: lineNumber,
        records: [],
        deletedDoc: false,
      };
      docs.push(currentDoc);
      seenTicketIds = new Set<string>();
      continue;
    }

    if (!currentDoc) {
      issues.push({
        code: 'FMT003',
        lineNumber,
        message: `Record '${header.type}' on line ${lineNumber} appears before any DOCHEAD`,
      });
      continue;
    }

    const effectiveId = resolveRecordId(header);
    if (typeof header.ticket === 'number' && effectiveId !== '') {
      const recClient =
        typeof header.client === 'string' ? header.client : currentDoc.client;
      const pairKey = `${recClient}\0${header.ticket}\0${effectiveId}`;
      if (seenTicketIds.has(pairKey)) {
        issues.push({
          code: 'FMT005',
          lineNumber,
          docUuid: currentDoc.uuid,
          message: `Duplicate (ticket=${header.ticket}, id=${effectiveId}) in document ${currentDoc.uuid} on line ${lineNumber}`,
        });
      } else {
        seenTicketIds.add(pairKey);
      }
    }

    if (header.type === 'DELETE_DOC') {
      currentDoc.deletedDoc = true;
    }

    currentDoc.records.push({
      lineNumber,
      header,
      payload,
      rawPayload,
      deleted,
      hasTrailingPipe,
      rawLine,
    });
  }

  return { filePath, docs, issues, hasTrailingNewline };
}

/**
 * Apply V3/V4 eventual consistency resolution over records in an embedded document:
 * For identical `(type, id)`, keep the largest `ticket`; on equal `ticket`, keep the
 * lexicographically smallest `client`. Deleted winners (`||""` or `|||`) are excluded.
 */
export function resolveEmbeddedDoc(doc: RawEmbeddedDoc): ResolvedDoc {
  const winners = new Map<
    string,
    {
      type: string;
      id: string;
      ticket: number;
      client: string;
      payload: unknown;
      deleted: boolean;
      lineNumber: number;
    }
  >();

  for (const rec of doc.records) {
    if (rec.header.type === 'DELETE_DOC' || rec.header.type === 'EDIT_HEAD') {
      continue;
    }
    const id = resolveRecordId(rec.header);
    const key = `${rec.header.type}\0${id}`;
    const ticket = typeof rec.header.ticket === 'number' ? rec.header.ticket : 0;
    const client =
      typeof rec.header.client === 'string' ? rec.header.client : doc.client;

    const existing = winners.get(key);
    let replace = false;
    if (!existing) {
      replace = true;
    } else if (ticket > existing.ticket) {
      replace = true;
    } else if (ticket === existing.ticket) {
      if (client < existing.client) {
        replace = true;
      } else if (client === existing.client && rec.lineNumber >= existing.lineNumber) {
        replace = true;
      }
    }

    if (replace) {
      winners.set(key, {
        type: rec.header.type,
        id,
        ticket,
        client,
        payload: rec.payload,
        deleted: rec.deleted,
        lineNumber: rec.lineNumber,
      });
    }
  }

  const records: ResolvedRecord[] = [];
  const byType = new Map<string, ResolvedRecord[]>();

  for (const item of winners.values()) {
    if (item.deleted || !isPlainObject(item.payload)) {
      continue;
    }
    const resolved: ResolvedRecord = {
      type: item.type,
      id: item.id,
      ticket: item.ticket,
      client: item.client,
      payload: item.payload,
      lineNumber: item.lineNumber,
    };
    records.push(resolved);
    const list = byType.get(item.type);
    if (list) {
      list.push(resolved);
    } else {
      byType.set(item.type, [resolved]);
    }
  }

  return {
    docType: doc.docType,
    uuid: doc.uuid,
    client: doc.client,
    head: doc.head,
    deletedDoc: doc.deletedDoc,
    records,
    byType,
  };
}

/**
 * Serialize embedded documents back into V3/V4 line-log format with `||`, LF line endings,
 * trailing `|` on every line except the final line, and `""` on deleted rows.
 */
export function serializeLineLog(docs: RawEmbeddedDoc[]): string {
  const lines: string[] = [];

  for (const doc of docs) {
    const headHeader: Record<string, unknown> = { type: 'DOCHEAD' };
    if (doc.headTicket !== undefined) {
      headHeader.ticket = doc.headTicket;
    }
    lines.push(`${JSON.stringify(headHeader)}||${JSON.stringify(doc.head)}`);

    for (const rec of doc.records) {
      const hdr = JSON.stringify(rec.header);
      const body = rec.deleted ? '""' : JSON.stringify(rec.payload);
      lines.push(`${hdr}||${body}`);
    }
  }

  if (lines.length === 0) {
    return '';
  }

  return lines
    .map((line, index) => (index < lines.length - 1 ? `${line}|` : line))
    .join('\n');
}
