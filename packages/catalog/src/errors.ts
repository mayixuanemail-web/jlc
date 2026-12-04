export const CATALOG_ERROR_CODES = [
  'CATALOG_INVALID_DATA',
  'PART_NOT_FOUND',
  'PART_MISSING_GEOMETRY',
  'PART_DISCONTINUED',
  'BOM_LOCK_INVALID',
] as const;

export type CatalogErrorCode = (typeof CATALOG_ERROR_CODES)[number];

/** Structured error thrown by `@jlc/catalog` during catalog validation or live BOM resolution. */
export class CatalogError extends Error {
  readonly code: CatalogErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: CatalogErrorCode,
    message: string,
    details?: Record<string, unknown>,
    cause?: unknown,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'CatalogError';
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}
