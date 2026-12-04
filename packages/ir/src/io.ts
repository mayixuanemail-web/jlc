import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parse as parseYaml } from 'yaml';
import type { z } from 'zod';

/** Parse a YAML string and validate against a Zod schema. */
export function parseYamlString<TSchema extends z.ZodTypeAny>(
  raw: string,
  schema: TSchema,
): z.output<TSchema> {
  const parsed: unknown = parseYaml(raw);
  return schema.parse(parsed) as z.output<TSchema>;
}

/** Read and parse a YAML file and validate against a Zod schema. */
export async function parseYamlFile<TSchema extends z.ZodTypeAny>(
  filePath: string,
  schema: TSchema,
): Promise<z.output<TSchema>> {
  const raw = await readFile(filePath, 'utf8');
  return parseYamlString(raw, schema);
}

/** Read and parse a JSON file and validate against a Zod schema. */
export async function parseJsonFile<TSchema extends z.ZodTypeAny>(
  filePath: string,
  schema: TSchema,
): Promise<z.output<TSchema>> {
  const raw = await readFile(filePath, 'utf8');
  const parsed: unknown = JSON.parse(raw);
  return schema.parse(parsed) as z.output<TSchema>;
}

function normalizeForCanonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) =>
      item === undefined ? null : normalizeForCanonicalJson(item),
    );
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sortedKeys = Object.keys(record).sort();
    const result: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      const prop = record[key];
      if (prop !== undefined) {
        result[key] = normalizeForCanonicalJson(prop);
      }
    }
    return result;
  }
  return value;
}

/** Serialize any JSON-compatible value with deterministic sorted object keys. */
export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(normalizeForCanonicalJson(value));
}

/** Compute lowercase hex SHA-256 of a UTF-8 string. */
export function sha256String(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

/** Compute deterministic SHA-256 of an object via canonical sorted-key JSON. */
export function sha256CanonicalJson(value: unknown): string {
  return sha256String(canonicalJsonStringify(value));
}

/** Compute lowercase hex SHA-256 of a file's raw bytes. */
export async function sha256File(filePath: string): Promise<string> {
  const content = await readFile(filePath);
  return createHash('sha256').update(content).digest('hex');
}
