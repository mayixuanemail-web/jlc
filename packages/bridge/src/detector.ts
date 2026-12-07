import { accessSync, constants, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, basename, join } from 'node:path';
import { BridgeError } from './errors.js';
import {
  CliRunner,
  type DoctorStatus,
  type ModeQueryValue,
} from './runner.js';

export const MIN_SUPPORTED_VERSION = '4.1.118';

/** Default system-level owner binary candidates for the JLCEDA Pro edition. */
export const DEFAULT_LCEDA_SYSTEM_OWNER_PATHS = [
  '/opt/lceda-pro/lceda-pro',
  '/opt/apps/lceda-pro/lceda-pro',
] as const;

/** Default system-level owner binary candidates for the EasyEDA Pro edition. */
export const DEFAULT_EASYEDA_SYSTEM_OWNER_PATHS = ['/opt/easyeda-pro/easyeda-pro'] as const;

export type CliEdition = 'lceda' | 'easyeda';
export type SupportedMode = 'HALF_OFFLINE' | 'OFFLINE';

export interface ParsedCliVersion {
  productName: string;
  version: string;
  buildId?: string;
}

export interface DetectedCandidate {
  edition: CliEdition;
  executable: string;
  ownerExecutable?: string;
  productName: string;
  version: string;
  buildId?: string;
  source: 'explicit' | 'path' | 'standard';
}

export interface DetectCliOptions {
  executablePath?: string;
  preferredEdition?: CliEdition;
  minVersion?: string;
  queryDoctor?: boolean;
  queryMode?: boolean;
  allowedModes?: readonly SupportedMode[];
  searchPaths?: readonly string[];
  env?: NodeJS.ProcessEnv;
}

export interface CliDetectionInfo extends DetectedCandidate {
  doctor?: DoctorStatus;
  mode?: SupportedMode;
  allCandidates: DetectedCandidate[];
}

/** Parse version header emitted on `lceda-pro --help` stdout (e.g. `JLCEDA Pro 4.1.123.e61f456f`). */
export function parseCliVersion(helpOutput: string): ParsedCliVersion | null {
  const match = /^\s*(JLCEDA\s+Pro|EasyEDA\s+Pro)\s+v?(\d+\.\d+\.\d+)(?:\.([a-zA-Z0-9_-]+))?/mi.exec(
    helpOutput,
  );
  if (!match) {
    return null;
  }
  const productName = match[1]?.replace(/\s+/g, ' ').trim() ?? '';
  const version = match[2] ?? '';
  const buildId = match[3];
  return buildId ? { productName, version, buildId } : { productName, version };
}

function parseSemverParts(ver: string): [number, number, number] {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(ver.trim());
  if (!match) {
    throw new RangeError(`Invalid semver version string: "${ver}"`);
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Compare two semantic versions (`major.minor.patch`). Returns `-1`, `0`, or `1`. */
export function compareSemver(a: string, b: string): number {
  const [aMaj, aMin, aPat] = parseSemverParts(a);
  const [bMaj, bMin, bPat] = parseSemverParts(b);
  if (aMaj !== bMaj) return aMaj < bMaj ? -1 : 1;
  if (aMin !== bMin) return aMin < bMin ? -1 : 1;
  if (aPat !== bPat) return aPat < bPat ? -1 : 1;
  return 0;
}

/**
 * Evaluate discovered CLI editions, enforcing single-edition disambiguation
 * and minimum version gate (`>= 4.1.118`).
 */
export function evaluateDetectedEditions(
  candidates: readonly DetectedCandidate[],
  options?: { preferredEdition?: CliEdition; minVersion?: string },
): DetectedCandidate {
  if (candidates.length === 0) {
    throw new BridgeError(
      'CLI_NOT_FOUND',
      'Could not locate JLCEDA Pro / EasyEDA Pro CLI executable',
    );
  }

  const distinctEditions = new Set(candidates.map((c) => c.edition));
  let filtered = [...candidates];

  if (distinctEditions.size > 1) {
    if (!options?.preferredEdition) {
      throw new BridgeError(
        'CLI_AMBIGUOUS_EDITION',
        `Both JLCEDA Pro and EasyEDA Pro were detected (${[...distinctEditions].join(', ')}); specify preferredEdition to disambiguate`,
        {
          editions: [...distinctEditions],
          executables: candidates.map((c) => c.executable),
        },
      );
    }
    filtered = candidates.filter((c) => c.edition === options.preferredEdition);
    if (filtered.length === 0) {
      throw new BridgeError(
        'CLI_NOT_FOUND',
        `Preferred edition "${options.preferredEdition}" was not found among detected executables`,
        { preferredEdition: options.preferredEdition },
      );
    }
  } else if (
    options?.preferredEdition &&
    candidates[0] &&
    candidates[0].edition !== options.preferredEdition
  ) {
    throw new BridgeError(
      'CLI_NOT_FOUND',
      `Preferred edition "${options.preferredEdition}" was not found (only "${candidates[0].edition}" exists)`,
      { preferredEdition: options.preferredEdition, foundEdition: candidates[0].edition },
    );
  }

  const selected = filtered[0];
  if (!selected) {
    throw new BridgeError(
      'CLI_NOT_FOUND',
      'No CLI candidate remained after filtering',
    );
  }

  const minVersion = options?.minVersion ?? MIN_SUPPORTED_VERSION;
  if (compareSemver(selected.version, minVersion) < 0) {
    throw new BridgeError(
      'CLI_VERSION_TOO_OLD',
      `${selected.productName} ${selected.version} is below minimum required version ${minVersion}`,
      {
        productName: selected.productName,
        version: selected.version,
        minVersion,
        executable: selected.executable,
      },
    );
  }

  return selected;
}

/** Validate editor run mode (`ONLINE` is unsupported for local `.eprj3` automation). */
export function assertSupportedMode(
  mode: string,
  allowedModes: readonly SupportedMode[] = ['HALF_OFFLINE', 'OFFLINE'],
): SupportedMode {
  const normalized = mode.trim().toUpperCase();
  if (
    (normalized === 'HALF_OFFLINE' || normalized === 'OFFLINE') &&
    allowedModes.includes(normalized)
  ) {
    return normalized;
  }
  throw new BridgeError(
    'CLI_MODE_UNSUPPORTED',
    `Unsupported editor mode "${mode}"; allowed modes: ${allowedModes.join(', ')}`,
    { mode, allowedModes: [...allowedModes] },
  );
}

function isExecutableFile(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function inferEditionFromPathOrProduct(
  execPath: string,
  productName?: string,
): CliEdition {
  if (productName && /easyeda/i.test(productName)) return 'easyeda';
  if (productName && /jlc/i.test(productName)) return 'lceda';
  return basename(execPath).toLowerCase().includes('easyeda')
    ? 'easyeda'
    : 'lceda';
}

export function resolveOwnerBinary(
  edition: CliEdition,
  home: string,
  systemCandidates?: readonly string[],
): string | undefined {
  // Callers (notably unit tests) may inject system candidates to isolate the
  // resolution from the host machine's real /opt installs.
  const systemPaths =
    systemCandidates ??
    (edition === 'lceda'
      ? DEFAULT_LCEDA_SYSTEM_OWNER_PATHS
      : DEFAULT_EASYEDA_SYSTEM_OWNER_PATHS);
  const candidates =
    edition === 'lceda'
      ? [
          join(home, '.local', 'opt', 'lceda-pro', 'lceda-pro'),
          ...systemPaths,
        ]
      : [
          join(home, '.local', 'opt', 'easyeda-pro', 'easyeda-pro'),
          ...systemPaths,
        ];
  for (const p of candidates) {
    if (isExecutableFile(p)) {
      return p;
    }
  }
  return undefined;
}

/**
 * Read-only detection of `lceda-pro` / `easyeda-pro` CLI installation,
 * checking `--help` version gate (`>= 4.1.118`) and optional `doctor` / `mode query`.
 */
export async function detectCli(
  options?: DetectCliOptions,
): Promise<CliDetectionInfo> {
  const env = options?.env ?? process.env;
  const home = env.HOME ?? homedir();
  const exeSuffix = process.platform === 'win32' ? '.exe' : '';

  // v4.1.126 system-level Electron binaries abort with SUID sandbox crashes when
  // probed headlessly; disable the sandbox on Linux unless the caller overrode it.
  const runnerEnv =
    process.platform === 'linux'
      ? { ...env, ELECTRON_DISABLE_SANDBOX: env.ELECTRON_DISABLE_SANDBOX ?? '1' }
      : env;

  const probeTargets: Array<{
    path: string;
    source: 'explicit' | 'path' | 'standard';
  }> = [];

  if (options?.executablePath) {
    probeTargets.push({ path: options.executablePath, source: 'explicit' });
  } else if (options?.searchPaths) {
    for (const p of options.searchPaths) {
      probeTargets.push({ path: p, source: 'standard' });
    }
  } else {
    const pathEntries = (env.PATH ?? '').split(delimiter).filter(Boolean);
    for (const dir of pathEntries) {
      probeTargets.push({
        path: join(dir, `lceda-pro${exeSuffix}`),
        source: 'path',
      });
      probeTargets.push({
        path: join(dir, `easyeda-pro${exeSuffix}`),
        source: 'path',
      });
    }

    const standardDirs =
      process.platform === 'linux'
        ? [
            join(home, '.local', 'bin', 'lceda-pro'),
            join(home, '.local', 'opt', 'lceda-pro', 'lceda-pro'),
            '/usr/local/bin/lceda-pro',
            '/opt/lceda-pro/lceda-pro',
            '/opt/apps/lceda-pro/lceda-pro',
            join(home, '.local', 'bin', 'easyeda-pro'),
            join(home, '.local', 'opt', 'easyeda-pro', 'easyeda-pro'),
            '/usr/local/bin/easyeda-pro',
            '/opt/easyeda-pro/easyeda-pro',
          ]
        : process.platform === 'darwin'
          ? [
              '/Applications/JLCEDA Pro.app/Contents/MacOS/JLCEDA Pro',
              '/Applications/EasyEDA Pro.app/Contents/MacOS/EasyEDA Pro',
            ]
          : [
              'C:/Program Files/JLCEDA-Pro/lceda-pro.exe',
              'C:/Program Files/EasyEDA-Pro/easyeda-pro.exe',
            ];
    for (const p of standardDirs) {
      probeTargets.push({ path: p, source: 'standard' });
    }
  }

  const seenRealPaths = new Set<string>();
  const candidates: DetectedCandidate[] = [];

  for (const target of probeTargets) {
    if (!isExecutableFile(target.path)) {
      continue;
    }
    let resolved = target.path;
    try {
      resolved = realpathSync(target.path);
    } catch {
      resolved = target.path;
    }
    if (seenRealPaths.has(resolved)) {
      continue;
    }
    seenRealPaths.add(resolved);

    const runner = new CliRunner({
      executable: target.path,
      env: runnerEnv,
      defaultTimeoutMs: 15_000,
    });
    let helpStdout = '';
    try {
      const raw = await runner.execRaw(['--help'], { timeoutMs: 15_000 });
      helpStdout = raw.stdout;
    } catch {
      continue;
    }

    const parsed = parseCliVersion(helpStdout);
    if (!parsed) {
      continue;
    }

    const edition = inferEditionFromPathOrProduct(
      target.path,
      parsed.productName,
    );
    const ownerExecutable =
      process.platform === 'linux'
        ? resolveOwnerBinary(edition, home) ?? target.path
        : target.path;

    candidates.push({
      edition,
      executable: target.path,
      ownerExecutable,
      productName: parsed.productName,
      version: parsed.version,
      buildId: parsed.buildId,
      source: target.source,
    });
  }

  const selected = evaluateDetectedEditions(candidates, {
    preferredEdition: options?.preferredEdition,
    minVersion: options?.minVersion,
  });

  const info: CliDetectionInfo = {
    ...selected,
    allCandidates: candidates,
  };

  if (options?.queryDoctor || options?.queryMode) {
    const runner = new CliRunner({
      executable: selected.executable,
      env: runnerEnv,
      defaultTimeoutMs: 15_000,
    });
    if (options.queryDoctor) {
      info.doctor = await runner.doctor();
    }
    if (options.queryMode) {
      const modeVal: ModeQueryValue = await runner.queryMode();
      info.mode = assertSupportedMode(modeVal.mode, options.allowedModes);
    }
  }

  return info;
}
