#!/usr/bin/env node
/**
 * WP-C1 Plane A: sync the CDFER basic-parts CSV + Golden Catalog into a local
 * parametric SQLite (FTS5) database and report build/search statistics.
 *
 * Usage:
 *   node scripts/sync-parts-db.mjs [--fetch] [--force-fetch] [--csv <path>] [--golden <path>] [--out <path>]
 *
 * - `--fetch`      download the CDFER CSV when it is missing locally.
 * - `--force-fetch` re-download the CDFER CSV even when it exists.
 * - `--csv <path>`  CDFER CSV input (default: .jlc-cache/jlcpcb-components-basic-preferred.csv).
 * - `--golden <path>` Golden Catalog JSON (default: packages/catalog/data/golden-basic-parts.json).
 * - `--out <path>`  SQLite output (default: .jlc-cache/parts-parametric.sqlite3).
 *
 * Requires the compiled catalog package (packages/catalog/dist/index.js);
 * run `pnpm --filter @jlc/catalog build` first when it is missing.
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');

const CDFER_CSV_URL =
  'https://cdfer.github.io/jlcpcb-parts-database/jlcpcb-components-basic-preferred.csv';
const DEFAULT_CSV_PATH = join(repoRoot, '.jlc-cache', 'jlcpcb-components-basic-preferred.csv');
const DEFAULT_GOLDEN_PATH = join(repoRoot, 'packages', 'catalog', 'data', 'golden-basic-parts.json');
const DEFAULT_OUT_PATH = join(repoRoot, '.jlc-cache', 'parts-parametric.sqlite3');
const DIST_ENTRY = join(repoRoot, 'packages', 'catalog', 'dist', 'index.js');

function parseFlags(argv) {
  const flags = {
    fetch: false,
    forceFetch: false,
    csv: null,
    golden: null,
    out: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--fetch') {
      flags.fetch = true;
    } else if (arg === '--force-fetch') {
      flags.forceFetch = true;
    } else if (arg === '--csv') {
      flags.csv = argv[i + 1] ?? null;
      i += 1;
    } else if (arg === '--golden') {
      flags.golden = argv[i + 1] ?? null;
      i += 1;
    } else if (arg === '--out') {
      flags.out = argv[i + 1] ?? null;
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      flags.help = true;
    } else {
      console.error(`[sync-parts-db] unknown flag: ${arg}`);
      process.exit(2);
    }
  }
  return flags;
}

async function downloadCsv(csvPath) {
  mkdirSync(dirname(csvPath), { recursive: true });
  console.log(`[sync-parts-db] downloading ${CDFER_CSV_URL}`);
  const res = await fetch(CDFER_CSV_URL);
  if (!res.ok) {
    throw new Error(`download failed: HTTP ${res.status} ${res.statusText}`);
  }
  const text = await res.text();
  writeFileSync(csvPath, text, 'utf8');
  console.log(`[sync-parts-db] wrote ${csvPath} (${text.length} chars)`);
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  if (flags.help) {
    console.log('Usage: node scripts/sync-parts-db.mjs [--fetch] [--force-fetch] [--csv <path>] [--golden <path>] [--out <path>]');
    return;
  }

  const csvPath = flags.csv ?? DEFAULT_CSV_PATH;
  const goldenPath = flags.golden ?? DEFAULT_GOLDEN_PATH;
  const outPath = flags.out ?? DEFAULT_OUT_PATH;

  if (!existsSync(DIST_ENTRY)) {
    console.error(`[sync-parts-db] missing ${DIST_ENTRY}`);
    console.error('[sync-parts-db] build the catalog package first: pnpm --filter @jlc/catalog build');
    process.exit(1);
  }
  const { ParametricPartsDb } = await import('../packages/catalog/dist/index.js');

  const csvMissing = !existsSync(csvPath);
  if (flags.forceFetch || (flags.fetch && csvMissing)) {
    await downloadCsv(csvPath);
  } else if (csvMissing) {
    console.log('[sync-parts-db] no CDFER CSV and no --fetch given; building golden-only database');
  }

  console.log(`[sync-parts-db] building ${outPath}`);
  const buildStartedAt = performance.now();
  const db = ParametricPartsDb.buildFromSources({
    dbPath: outPath,
    cdferCsvPath: csvPath,
    goldenCatalogPath: goldenPath,
  });
  const buildMs = performance.now() - buildStartedAt;
  const stats = db.getStats();

  const samples = [
    { label: '0.1Ω', query: { query: '0.1Ω' } },
    { label: 'TYPE-C-16P', query: { query: 'TYPE-C-16P' } },
  ];
  const latencies = [];
  for (const sample of samples) {
    const startedAt = performance.now();
    const hits = db.search(sample.query);
    const elapsedMs = performance.now() - startedAt;
    latencies.push({ label: sample.label, hits: hits.length, ms: elapsedMs });
  }
  const maxLatencyMs = latencies.reduce((m, l) => Math.max(m, l.ms), 0);

  let sizeMb = 0;
  if (existsSync(outPath)) {
    sizeMb = statSync(outPath).size / (1024 * 1024);
  }

  console.log(`[sync-parts-db] build complete in ${buildMs.toFixed(1)} ms`);
  console.log('[sync-parts-db] stats: %o', {
    totalParts: stats.totalParts,
    basicParts: stats.basicParts,
    preferredParts: stats.preferredParts,
    goldenParts: stats.goldenParts,
    builtAt: stats.builtAt,
    dbPath: stats.dbPath,
  });
  for (const latency of latencies) {
    console.log(
      `[sync-parts-db] search "${latency.label}": ${latency.hits} hits in ${latency.ms.toFixed(2)} ms`,
    );
  }
  console.log(
    `[sync-parts-db] database size: ${sizeMb.toFixed(2)} MB (max query latency ${maxLatencyMs.toFixed(2)} ms)`,
  );
  db.close();
}

main().catch((err) => {
  console.error(`[sync-parts-db] failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
