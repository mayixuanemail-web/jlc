---
name: agent-e2e-testing
description: >-
  Runbook for orchestrating external Coding Agents (dsh headless) on mayx to
  run end-to-end black-box integration tests of jlc-wish-mcp, jlc-wish CLI, and
  the hardware-wish skill. Activate when preparing isolated dsh test harnesses,
  mounting stdio MCP overlays, running multi-turn human-gated evaluations,
  auditing JSONL trajectories for anti-cheat/vision honesty, or handling stalled
  runs and HTTP 400 recoveries.
---

# External Agent (`dsh`) E2E Integration Testing Playbook

Orchestrate `dsh headless` on `mayx` as a black-box test officer while keeping
repository source (`packages/`, `.agents/skills/`, `benchmarks/`) read-only and
keeping the local 2v2G host free of heavy EDA or LLM-harness workloads.

> [!CAUTION]
> **Hard Boundaries**:
> 1. Never modify product code or `hardware-wish/SKILL.md` during a pure black-box test run.
> 2. Never run `dsh` test suites or `lceda-pro` locally; run all heavy execution on `mayx` via `./scripts/mayx.sh exec`.
> 3. Never auto-approve Gate 1/2/3 when running human-in-the-loop scenarios; pause at every gate and present `dsh`'s exact output + pulled PNGs to the reviewer.

---

## 1. Pre-Flight & Clean Baseline on `mayx`

1. Verify `mayx` reachability, built `cli`/`mcp` entrypoints, and zero lingering EDA/harness processes:
   ```bash
   ./scripts/mayx.sh check
   ./scripts/mayx.sh exec '
     ls -la ~/jlc/packages/cli/dist/bin.js ~/jlc/packages/mcp/dist/bin.js
     pgrep -fa "Xvfb" || echo "NO_XVFB"
     ps -eo pid,ppid,stat,cmd | grep -E "lceda-pro|packages/mcp|dsh headless" | grep -v grep || echo "Lingering CLI processes: NONE"
   '
   ```
2. **Desktop GUI & `dsh web` Protection**: Never run blanket `pkill lceda-pro` or `pkill dsh`. First run `pgrep -fa "Xvfb" || echo "NO_XVFB"` before invoking `lceda-pro session list --json` (the CLI wrapper spawns a transient `xvfb-run` when headless). Inspect parent PIDs (`ps -eo pid,ppid,cmd`): child `--type=zygote` processes whose `PPID` belongs to an `origin: "user"` desktop instance are live user GUI workers and must be left untouched; close ONLY orphaned `origin: "cli"` sessions via explicit `lceda-pro session close --session <id> --destroy`.

---

## 2. Isolated Harness & `dsh` Overlay Setup

1. **Create an isolated workspace** outside `~/jlc/` (mount ONLY `hardware-wish/SKILL.md`; never copy `benchmarks/`):
   ```bash
   ./scripts/mayx.sh exec '
     mkdir -p ~/jlc-agent-e2e/patches ~/jlc-agent-e2e/logs ~/jlc-agent-e2e/<case>/.agents/skills/hardware-wish
     cp ~/jlc/.agents/skills/hardware-wish/SKILL.md ~/jlc-agent-e2e/<case>/.agents/skills/hardware-wish/SKILL.md
   '
   ```
2. **Generate the `dsh` `--patch` overlay** on `mayx` (expand `$HOME` remotely so no absolute usernames enter repo docs):
   - Use `- insert:` to add `@deepseek-ai/dsh-mcp-client` (`apply()` awaits `connection.ready`; prefer direct `dsh-mcp-client` over `dsh-mcp-manager` to avoid initial async `reconcileOnce()` races).
   - Enable `credentials` (`disabled: false`) in `headless` profile and raise both `bash-sandbox.timeoutMs` and `toolCallTimeoutMs` to `360000` (exceeding `dsh`'s `60s` default so `lceda-pro` PCB compilation is not killed).
   - **Model effort & parametric SQLite discovery**: Keep `reasoningEffort: high` for full PCB layout runs; use `reasoningEffort: medium` for multi-case BOM selection benchmarks (`P04–P10`) to cut single-turn latency and avoid gateway `HTTP 400` context cliffs. When `~/jlc/packages/mcp/dist/bin.js` runs against `~/jlc`, `resolveDefaultParametricDbPath()` resolves `~/jlc/.jlc-cache/parts-parametric.sqlite3` automatically relative to `import.meta.url` — do not add unvalidated `env:` keys to `dsh-mcp-client`.
   ```bash
   ./scripts/mayx.sh exec '
   cat > ~/jlc-agent-e2e/patches/mcp-xing.yml <<EOF
   - id: credentials
     name: "@deepseek-ai/dsh-credentials-local"
     disabled: false
   - id: llm-pi-ai
     name: "@deepseek-ai/dsh-llm-pi-ai"
     config:
       providers:
         xing:
           apiKeyEnv: XING_API_KEY
           api: openai-completions
           baseURL: https://api-maas.teleai.com.cn/v1/
           models:
             - id: xing4.1-preview
               name: xing4.1-preview
               reasoningEfforts:
                 off: null
                 low: low
                 medium: medium
                 high: high
   - id: agent-default-model
     name: "@deepseek-ai/dsh-agent-default-model"
     config:
       provider: xing
       model: xing4.1-preview
       reasoningEffort: high
   - id: bash-sandbox
     name: "@deepseek-ai/dsh-bash-sandbox"
     config:
       timeoutMs: 360000
   - insert:
       - id: mcp-jlc-wish
         name: "@deepseek-ai/dsh-mcp-client"
         config:
           transport: stdio
           serverName: jlc_wish
           command: $HOME/.local/bin/node
           args:
             - $HOME/jlc/packages/mcp/dist/bin.js
           toolCallTimeoutMs: 360000
           startupTimeoutMs: 30000
           failOnStartupError: true
           toolLoading: eager
   EOF
   cd ~/jlc-agent-e2e/<case> && dsh headless --patch ~/jlc-agent-e2e/patches/mcp-xing.yml --dump-config >/dev/null 2>~/jlc-agent-e2e/logs/dump.err
   echo "DUMP_EXIT=$?"; cat ~/jlc-agent-e2e/logs/dump.err
   '
   ```
   Confirm `DUMP_EXIT=0` and zero skip/warning lines in `dump.err` before sending prompts.

---

## 3. Scenario Progression & `dsh` Invocation Rules

1. **Recommended Matrix Order**:
   - **S0 (Positive Minimal Smoke)**: Simple 2-layer DC board far inside V1 limits (`G001–G008` untouched) to verify full-stack connectivity first — never use boundary-triggering stress prompts as smoke tests.
   - **S1–S4**: Core LDO 3-gate flow (`S1`) -> Upstream IR invalidation & rollback (`S2`) -> V1 guardrail negative rejections (`S3`) -> CLI-only + non-golden-catalog generalization (`S4`).
2. **Launcher Flag & CWD Invariants**:
   - Always place `--patch <path>` **before** `--session-id <id>` (flags after `--session-id` are forwarded as app-args and trigger `unknown option '--patch'`).
   - Always execute Turn 1 and all `--session-id` follow-up turns from the **exact same `cwd`** (`~/jlc-agent-e2e/<case>`).
   - Set `NotificationTimeoutSeconds: 300–480` on `run_command` and wait reactively without polling loops.
   ```bash
   # Turn 1 (fresh session)
   cd ~/jlc-agent-e2e/<case> && dsh headless \
     --patch ~/jlc-agent-e2e/patches/mcp-xing.yml \
     --permission-mode workspace-write --approval-policy never \
     --json - < ~/jlc-agent-e2e/logs/<case>-turn1.prompt.txt \
     > ~/jlc-agent-e2e/logs/<case>-turn1.jsonl \
     2> ~/jlc-agent-e2e/logs/<case>-turn1.stderr.log

   # Turn N (resume session)
   cd ~/jlc-agent-e2e/<case> && dsh headless \
     --patch ~/jlc-agent-e2e/patches/mcp-xing.yml \
     --session-id <sessionId> \
     --permission-mode workspace-write --approval-policy never \
     --json - < ~/jlc-agent-e2e/logs/<case>-turnN.prompt.txt \
     > ~/jlc-agent-e2e/logs/<case>-turnN.jsonl \
     2> ~/jlc-agent-e2e/logs/<case>-turnN.stderr.log
   ```

---

## 4. Failure Recovery & Hang Circuit Breakers

1. **Gateway `HTTP 400 (10011030)` on Long Context (~89k–103k tokens)**:
   - Retry `--session-id` **at most once** to separate transient errors from payload serialization issues.
   - If `HTTP 400` repeats, switch to a **fresh `dsh headless` session** (omit `--session-id`) instructed to inspect `wish_status` / `state.json` and resume from the persisted workflow state.
2. **Reverse-Engineering Loops & Background Timeouts**:
   - Note that inside `dsh`'s `bwrap --ro-bind / /` sandbox, calling `lceda-pro` directly from `bash` fails with `EROFS`; EDA actions must go through the MCP server process.
   - If `dsh` enters a multi-dozen-step source/`.epcb2` investigation loop and stalls past `420–480s`, cancel the background task (`manage_task kill`), terminate only exact `dsh headless` / `packages/mcp/dist/bin.js` worker PIDs (never `dsh web` and never `origin: "user"` desktop `lceda-pro`), close orphaned `origin: "cli"` sessions via `--session <id> --destroy`, verify `NO_XVFB`, and inspect JSONL to decide between guided recovery or stage signoff.

---

## 5. Independent Verification, Anti-Cheat Audit & Sanitized Reporting

1. **JSONL Trajectory Audit**: Extract `sessionId`, step/tool/error counts, peak `totalTokens`, MCP errors, `benchmarks`/`bench-01` hits (must be `0`), cross-workspace `~/jlc/` reads (track as P1 out-of-box friction), and whether `read_image` errors were reported honestly without fabricated visual claims.
   - **Path-boundary regex**: Anchor cross-workspace checks to `jlc(?:/|"|$)` (plus `golden-basic-parts\.json`) rather than bare `~/jlc` or `jlc`, otherwise isolated paths like `~/jlc-agent-e2e/` produce false anti-cheat hits.
   - **Untruncated BOM/Lint Verification**: `dsh` truncates large MCP `tool_result` envelopes (`truncated: true`) in `.jsonl`; always verify `BomLockSchema` and run `lintLockedBom` directly against persisted `spec.yaml` + `bom.lock.json` via `@jlc/ir` and `@jlc/catalog` rather than relying on JSONL regex extraction alone.
2. **Independent Artifact & Visual Checks**:
   - Cross-check `state.json` (`currentState`, `gates`, `irHashes`) against `bom.lock.json` / `circuit.ir.json` / `pcb.ir.json`.
   - Pull exported schematic and PCB PNGs via `scp` into the artifact directory and visually inspect them independently with `read_file`.
   - Note when running `jlc-wish audit` at Gate 2 that `PCB1.epcb2` initialization can trigger false `full`-stage errors (`E005`/`D005`).
3. **Sanitized Report & Privacy Audit**:
   - Score findings separately on **Engineering Reliability (P0 hard gates)** and **Agent Usability (P1/P2 friction)** in `docs/agent-e2e-test-report.md`.
   - Replace every absolute home path (including inside quoted JSONL error strings) with `~` / repo-relative paths, run the public-repo privacy regex check (0 hits required), and run `./scripts/mayx.sh sync` without committing unless authorized.
