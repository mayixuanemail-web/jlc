import { existsSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import {
  loadEprj3Project,
  runAllOfflineGates,
  type OfflineSuiteResult,
} from '@jlc/eprj3';
import {
  CircuitIRSchema,
  parseJsonFile,
  type CircuitIR,
  type WishInput,
} from '@jlc/ir';
import {
  WorkflowManager,
  type GateName,
} from '@jlc/workflow';

export interface CliIO {
  stdout: (msg: string) => void;
  stderr: (msg: string) => void;
}

export interface CliDeps {
  workflowManager?: WorkflowManager;
}

export const CLI_HELP_TEXT = `jlc-wish - JLCPCB/EasyEDA Pro Hardware Wish Workflow CLI

Usage:
  jlc-wish init <dir> [--title <title>] [--prompt <prompt>] [--name <projectName>]
  jlc-wish spec <dir>
  jlc-wish bom resolve <dir>
  jlc-wish gate status <dir>
  jlc-wish gate approve <1|2|3> <dir> [--by <name>]
  jlc-wish sch compile <dir>
  jlc-wish pcb compile <dir>
  jlc-wish run <dir> [--auto]
  jlc-wish audit <eprj3Dir> [--circuit <circuit.ir.json>]

Global Options:
  --json       Emit machine-readable JSON envelopes on stdout/stderr
  -h, --help   Show this help message
`;

class CliStructuredError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CliStructuredError';
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

interface ParsedArgs {
  json: boolean;
  help: boolean;
  auto: boolean;
  title?: string;
  prompt?: string;
  name?: string;
  by?: string;
  circuit?: string;
  positionals: string[];
  usedFlags: Set<string>;
}

const VALUE_FLAGS = new Set(['title', 'prompt', 'name', 'by', 'circuit']);

function parseArgv(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    json: false,
    help: false,
    auto: false,
    positionals: [],
    usedFlags: new Set<string>(),
  };

  let stopFlags = false;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (stopFlags) {
      parsed.positionals.push(token);
      continue;
    }
    if (token === '--') {
      stopFlags = true;
      continue;
    }
    if (token === '-h' || token === '--help') {
      parsed.help = true;
      continue;
    }
    if (token === '--json') {
      parsed.json = true;
      continue;
    }
    if (token === '--auto') {
      parsed.auto = true;
      parsed.usedFlags.add('auto');
      continue;
    }
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      const rawName = eqIdx >= 0 ? token.slice(2, eqIdx) : token.slice(2);
      if (!VALUE_FLAGS.has(rawName)) {
        throw new CliStructuredError(
          'INVALID_USAGE',
          `Unknown option: --${rawName}`,
          { option: `--${rawName}` },
        );
      }
      let value: string;
      if (eqIdx >= 0) {
        value = token.slice(eqIdx + 1);
      } else {
        const next = argv[i + 1];
        if (next === undefined) {
          throw new CliStructuredError(
            'INVALID_USAGE',
            `Option --${rawName} requires a value`,
            { option: `--${rawName}` },
          );
        }
        value = next;
        i++;
      }
      parsed.usedFlags.add(rawName);
      if (rawName === 'title') parsed.title = value;
      else if (rawName === 'prompt') parsed.prompt = value;
      else if (rawName === 'name') parsed.name = value;
      else if (rawName === 'by') parsed.by = value;
      else if (rawName === 'circuit') parsed.circuit = value;
      continue;
    }
    if (token.startsWith('-') && token.length > 1) {
      throw new CliStructuredError(
        'INVALID_USAGE',
        `Unknown option: ${token}`,
        { option: token },
      );
    }
    parsed.positionals.push(token);
  }

  return parsed;
}

function assertAllowedFlags(
  usedFlags: Set<string>,
  allowed: readonly string[],
  commandLabel: string,
): void {
  const allowedSet = new Set(allowed);
  for (const flag of usedFlags) {
    if (!allowedSet.has(flag)) {
      throw new CliStructuredError(
        'INVALID_USAGE',
        `Option --${flag} is not supported for '${commandLabel}'`,
        { command: commandLabel, option: `--${flag}` },
      );
    }
  }
}

function assertExactPositionals(
  positionals: string[],
  expected: number,
  usage: string,
): void {
  if (positionals.length !== expected) {
    throw new CliStructuredError(
      'INVALID_USAGE',
      `Invalid arguments. Expected: ${usage}`,
      { usage, receivedCount: positionals.length },
    );
  }
}

function deriveProjectNameFromDir(dir: string): string {
  const cleaned = basename(resolve(dir))
    .replace(/[^a-zA-Z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'jlc-project';
}

function normalizeGateArg(raw: string): GateName {
  const norm = raw.trim().toLowerCase();
  if (norm === '1' || norm === 'gate1') return 'gate1';
  if (norm === '2' || norm === 'gate2') return 'gate2';
  if (norm === '3' || norm === 'gate3') return 'gate3';
  throw new CliStructuredError(
    'INVALID_USAGE',
    `Invalid gate "${raw}"; expected 1|2|3 or gate1|gate2|gate3`,
    { gate: raw },
  );
}

function defaultIo(): CliIO {
  return {
    stdout: (msg: string) => {
      process.stdout.write(msg.endsWith('\n') ? msg : `${msg}\n`);
    },
    stderr: (msg: string) => {
      process.stderr.write(msg.endsWith('\n') ? msg : `${msg}\n`);
    },
  };
}

function extractErrorEnvelope(err: unknown): {
  code: string;
  message: string;
  details?: Record<string, unknown>;
} {
  if (err !== null && typeof err === 'object') {
    const rec = err as {
      code?: unknown;
      message?: unknown;
      details?: unknown;
    };
    const code =
      typeof rec.code === 'string' && rec.code.length > 0
        ? rec.code
        : 'CLI_ERROR';
    const message =
      typeof rec.message === 'string' && rec.message.length > 0
        ? rec.message
        : String(err);
    const details =
      rec.details !== null &&
      typeof rec.details === 'object' &&
      !Array.isArray(rec.details)
        ? (rec.details as Record<string, unknown>)
        : undefined;
    return details !== undefined ? { code, message, details } : { code, message };
  }
  return {
    code: 'CLI_ERROR',
    message: String(err),
  };
}

function formatAuditSummary(
  eprj3Dir: string,
  audit: OfflineSuiteResult,
): string {
  const lines: string[] = [
    `Audit ${audit.ok ? 'PASSED' : 'FAILED'} for ${eprj3Dir} (${audit.totalDurationMs} ms)`,
  ];
  for (const gate of audit.gates) {
    lines.push(
      `  [${gate.ok ? 'PASS' : 'FAIL'}] ${gate.gateId} ${gate.gateName} (${gate.issues.length} issue(s))`,
    );
    for (const issue of gate.issues) {
      lines.push(`    - (${issue.severity}) ${issue.code}: ${issue.message}`);
    }
  }
  lines.push(
    `  [${audit.netlistAudit.ok ? 'PASS' : 'FAIL'}] Netlist Audit (IR=${audit.netlistAudit.irPinCount}, SCH=${audit.netlistAudit.schPinCount}, PCB=${audit.netlistAudit.pcbPinCount}, diffs=${audit.netlistAudit.diffs.length})`,
  );
  return lines.join('\n');
}

/**
 * Execute the `jlc-wish` CLI with deterministic I/O and optional `WorkflowManager` injection.
 * Returns `0` on success and `1` on any error or invalid usage.
 */
export async function runCli(
  argv: string[],
  io: CliIO = defaultIo(),
  deps: CliDeps = {},
): Promise<number> {
  let jsonMode = argv.includes('--json');

  try {
    const parsed = parseArgv(argv);
    jsonMode = parsed.json;

    if (parsed.help) {
      if (jsonMode) {
        io.stdout(
          JSON.stringify({
            ok: true,
            command: 'help',
            help: CLI_HELP_TEXT,
          }),
        );
      } else {
        io.stdout(CLI_HELP_TEXT);
      }
      return 0;
    }

    if (parsed.positionals.length === 0) {
      throw new CliStructuredError(
        'INVALID_USAGE',
        'No subcommand provided. Run with --help for usage.',
      );
    }

    const ownsManager = deps.workflowManager === undefined;
    const manager = deps.workflowManager ?? new WorkflowManager();
    const cmd = parsed.positionals[0]!;

    try {
      switch (cmd) {
        case 'init': {
          assertAllowedFlags(
            parsed.usedFlags,
            ['title', 'prompt', 'name'],
            'init',
          );
          assertExactPositionals(
            parsed.positionals,
            2,
            'jlc-wish init <dir> [--title <title>] [--prompt <prompt>] [--name <projectName>]',
          );
          const dir = parsed.positionals[1]!;

          let wishOverride: WishInput | undefined;
          if (parsed.title !== undefined || parsed.prompt !== undefined) {
            if (
              parsed.title === undefined ||
              parsed.title.trim().length === 0 ||
              parsed.prompt === undefined ||
              parsed.prompt.trim().length === 0
            ) {
              throw new CliStructuredError(
                'INVALID_USAGE',
                'Both --title and --prompt must be non-empty when creating wish.yaml',
              );
            }
            wishOverride = {
              schemaVersion: '1.0.0',
              projectName: parsed.name ?? deriveProjectNameFromDir(dir),
              title: parsed.title,
              prompt: parsed.prompt,
              constraints: [],
              targetApps: [],
            };
          } else if (parsed.name !== undefined) {
            throw new CliStructuredError(
              'INVALID_USAGE',
              '--name requires --title and --prompt when creating wish.yaml',
            );
          }

          const state = await manager.initProject(dir, wishOverride);
          if (jsonMode) {
            io.stdout(
              JSON.stringify({
                ok: true,
                command: 'init',
                projectDir: state.projectDir,
                state,
              }),
            );
          } else {
            io.stdout(
              `Initialized project "${state.projectName}" at ${state.projectDir} (state=${state.currentState})`,
            );
          }
          return 0;
        }

        case 'spec': {
          assertAllowedFlags(parsed.usedFlags, [], 'spec');
          assertExactPositionals(parsed.positionals, 2, 'jlc-wish spec <dir>');
          const dir = parsed.positionals[1]!;
          const state = await manager.validateSpecStage(dir);
          if (jsonMode) {
            io.stdout(
              JSON.stringify({
                ok: true,
                command: 'spec',
                projectDir: state.projectDir,
                state,
              }),
            );
          } else {
            io.stdout(
              `Validated spec.yaml for "${state.projectName}" (state=${state.currentState})`,
            );
          }
          return 0;
        }

        case 'bom': {
          const sub = parsed.positionals[1];
          if (sub !== 'resolve') {
            throw new CliStructuredError(
              'INVALID_USAGE',
              'Expected "jlc-wish bom resolve <dir>"',
            );
          }
          assertAllowedFlags(parsed.usedFlags, [], 'bom resolve');
          assertExactPositionals(
            parsed.positionals,
            3,
            'jlc-wish bom resolve <dir>',
          );
          const dir = parsed.positionals[2]!;
          const { state, bomLock } = await manager.resolveBomStage(dir);
          if (jsonMode) {
            io.stdout(
              JSON.stringify({
                ok: true,
                command: 'bom resolve',
                projectDir: state.projectDir,
                partCount: bomLock.parts.length,
                state,
                bomLock,
              }),
            );
          } else {
            io.stdout(
              `Locked ${bomLock.parts.length} BOM part(s) for "${state.projectName}" (state=${state.currentState})`,
            );
          }
          return 0;
        }

        case 'gate': {
          const sub = parsed.positionals[1];
          if (sub === 'status') {
            assertAllowedFlags(parsed.usedFlags, [], 'gate status');
            assertExactPositionals(
              parsed.positionals,
              3,
              'jlc-wish gate status <dir>',
            );
            const dir = parsed.positionals[2]!;
            const status = await manager.getStatus(dir);
            if (jsonMode) {
              io.stdout(
                JSON.stringify({
                  ok: true,
                  command: 'gate status',
                  projectDir: status.state.projectDir,
                  state: status.state,
                  invalidatedGates: status.invalidatedGates,
                  reasons: status.reasons,
                }),
              );
            } else {
              const inv =
                status.invalidatedGates.length > 0
                  ? ` invalidated=[${status.invalidatedGates.join(', ')}]`
                  : '';
              io.stdout(
                `Project "${status.state.projectName}" state=${status.state.currentState}${inv}`,
              );
            }
            return 0;
          }

          if (sub === 'approve') {
            assertAllowedFlags(parsed.usedFlags, ['by'], 'gate approve');
            assertExactPositionals(
              parsed.positionals,
              4,
              'jlc-wish gate approve <1|2|3> <dir> [--by <name>]',
            );
            const gate = normalizeGateArg(parsed.positionals[2]!);
            const dir = parsed.positionals[3]!;
            const state = await manager.approveGate(
              dir,
              gate,
              parsed.by !== undefined ? { approvedBy: parsed.by } : undefined,
            );
            if (jsonMode) {
              io.stdout(
                JSON.stringify({
                  ok: true,
                  command: 'gate approve',
                  projectDir: state.projectDir,
                  gate,
                  state,
                }),
              );
            } else {
              io.stdout(
                `Approved ${gate} for "${state.projectName}" (state=${state.currentState})`,
              );
            }
            return 0;
          }

          throw new CliStructuredError(
            'INVALID_USAGE',
            'Expected "jlc-wish gate <status|approve> ..."',
          );
        }

        case 'sch': {
          if (parsed.positionals[1] !== 'compile') {
            throw new CliStructuredError(
              'INVALID_USAGE',
              'Expected "jlc-wish sch compile <dir>"',
            );
          }
          assertAllowedFlags(parsed.usedFlags, [], 'sch compile');
          assertExactPositionals(
            parsed.positionals,
            3,
            'jlc-wish sch compile <dir>',
          );
          const dir = parsed.positionals[2]!;
          const { state, result } = await manager.compileSchematicStage(dir);
          if (jsonMode) {
            io.stdout(
              JSON.stringify({
                ok: true,
                command: 'sch compile',
                projectDir: state.projectDir,
                state,
                manifestPath: state.projectArtifacts?.manifestPath,
                schematicPng: state.projectArtifacts?.schematicPng,
                roundsUsed: result.roundsUsed,
              }),
            );
          } else {
            io.stdout(
              `Compiled & verified schematic for "${state.projectName}" (state=${state.currentState}, rounds=${result.roundsUsed})`,
            );
          }
          return 0;
        }

        case 'pcb': {
          if (parsed.positionals[1] !== 'compile') {
            throw new CliStructuredError(
              'INVALID_USAGE',
              'Expected "jlc-wish pcb compile <dir>"',
            );
          }
          assertAllowedFlags(parsed.usedFlags, [], 'pcb compile');
          assertExactPositionals(
            parsed.positionals,
            3,
            'jlc-wish pcb compile <dir>',
          );
          const dir = parsed.positionals[2]!;
          const { state, result } = await manager.compilePcbStage(dir);
          if (jsonMode) {
            io.stdout(
              JSON.stringify({
                ok: true,
                command: 'pcb compile',
                projectDir: state.projectDir,
                state,
                artifacts: state.projectArtifacts,
                roundsUsed: result.roundsUsed,
                unroutedRatlines: result.unroutedRatlines,
              }),
            );
          } else {
            io.stdout(
              `Compiled & delivered PCB for "${state.projectName}" (state=${state.currentState}, rounds=${result.roundsUsed})`,
            );
          }
          return 0;
        }

        case 'run': {
          assertAllowedFlags(parsed.usedFlags, ['auto'], 'run');
          assertExactPositionals(
            parsed.positionals,
            2,
            'jlc-wish run <dir> [--auto]',
          );
          const dir = parsed.positionals[1]!;
          const res = await manager.runWorkflow(dir, { auto: parsed.auto });
          if (jsonMode) {
            io.stdout(
              JSON.stringify({
                ok: true,
                command: 'run',
                projectDir: res.state.projectDir,
                pausedAtGate: res.pausedAtGate,
                state: res.state,
              }),
            );
          } else {
            const pauseNote = res.pausedAtGate
              ? ` (paused at ${res.pausedAtGate})`
              : '';
            io.stdout(
              `Workflow "${res.state.projectName}" state=${res.state.currentState}${pauseNote}`,
            );
          }
          return 0;
        }

        case 'audit': {
          assertAllowedFlags(parsed.usedFlags, ['circuit'], 'audit');
          assertExactPositionals(
            parsed.positionals,
            2,
            'jlc-wish audit <eprj3Dir> [--circuit <circuit.ir.json>]',
          );
          const eprj3Dir = resolve(parsed.positionals[1]!);
          if (!existsSync(eprj3Dir) || !statSync(eprj3Dir).isDirectory()) {
            throw new CliStructuredError(
              'INVALID_IR_FILE',
              `Missing or non-directory .eprj3 path: ${eprj3Dir}`,
              { eprj3Dir },
            );
          }

          let circuitIR: CircuitIR | undefined;
          if (parsed.circuit !== undefined) {
            const circuitPath = resolve(parsed.circuit);
            if (!existsSync(circuitPath)) {
              throw new CliStructuredError(
                'INVALID_IR_FILE',
                `Missing circuit.ir.json file: ${circuitPath}`,
                { circuitPath },
              );
            }
            try {
              circuitIR = await parseJsonFile(circuitPath, CircuitIRSchema);
            } catch (err) {
              throw new CliStructuredError(
                'INVALID_IR_FILE',
                `Invalid circuit.ir.json (${circuitPath}): ${err instanceof Error ? err.message : String(err)}`,
                { circuitPath },
              );
            }
          }

          const project = await loadEprj3Project(eprj3Dir);
          const hasPcbInManifest =
            Object.keys(project.manifest.profile?.pcbs ?? {}).length > 0;
          const stage: 'schematic' | 'full' =
            project.pcbs.length === 0 &&
            !hasPcbInManifest &&
            project.sheets.length > 0
              ? 'schematic'
              : 'full';
          const audit = runAllOfflineGates(project, {
            ...(circuitIR ? { circuitIR } : {}),
            stage,
          });

          if (!audit.ok) {
            const failedGates = audit.gates
              .filter((g) => !g.ok)
              .map((g) => g.gateId);
            if (jsonMode) {
              io.stderr(
                JSON.stringify({
                  ok: false,
                  error: {
                    code: 'AUDIT_FAILED',
                    message: `Offline audit failed for ${eprj3Dir} (failedGates=[${failedGates.join(', ')}], netlistOk=${audit.netlistAudit.ok})`,
                    details: {
                      eprj3Dir,
                      stage,
                      gates: audit.gates,
                      netlistAudit: audit.netlistAudit,
                      totalDurationMs: audit.totalDurationMs,
                    },
                  },
                }),
              );
            } else {
              io.stderr(formatAuditSummary(eprj3Dir, audit));
            }
            return 1;
          }

          if (jsonMode) {
            io.stdout(
              JSON.stringify({
                ok: true,
                command: 'audit',
                eprj3Dir,
                stage,
                gates: audit.gates,
                netlistAudit: audit.netlistAudit,
                totalDurationMs: audit.totalDurationMs,
              }),
            );
          } else {
            io.stdout(formatAuditSummary(eprj3Dir, audit));
          }
          return 0;
        }

        default:
          throw new CliStructuredError(
            'INVALID_USAGE',
            `Unknown subcommand "${cmd}". Run with --help for usage.`,
            { command: cmd },
          );
      }
    } finally {
      if (ownsManager) {
        await manager.dispose();
      }
    }
  } catch (err) {
    const envelope = extractErrorEnvelope(err);
    if (jsonMode) {
      io.stderr(JSON.stringify({ ok: false, error: envelope }));
    } else {
      io.stderr(`[${envelope.code}] ${envelope.message}`);
    }
    return 1;
  }
}
