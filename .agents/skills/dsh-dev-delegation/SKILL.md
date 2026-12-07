---
name: dsh-dev-delegation
description: >-
  Playbook for delegating repository development and targeted fixes to local
  dsh headless (xing/xing4.1-preview) while the coordinator plans WPs, audits
  diffs, and runs build/typecheck/tests remotely on mayx. Activate whenever
  driving dsh headless for coding WPs, writing dev prompts for xing, tuning
  dsh-xing overlays, or monitoring long headless coding runs.
---

# Delegating Development to Local `dsh` (`xing`)

Orchestrate local `dsh headless` (`xing4.1-preview`) as the coding developer while preserving `AGENTS.md` compute boundaries (never run builds/tests locally) and maintaining strict diff review and `mayx` verification.

## 1. Role Split & Anti-Ghostwriting Discipline

- **Coordinator (you)**: Decompose work into scoped WPs, write strict single-WP prompts, review `git diff` / `git status --short`, run `build` / `typecheck` / `unit` / `e2e` remotely on `mayx`, and feed exact error diagnostics back to `xing`.
- **Developer (`dsh` + `xing`)**: Author all feature code, unit/E2E test implementations, and fixes cleanly inside the local workspace. Do not silently rewrite core feature WPs yourself unless fixing trivial coordination typos explicitly outside WP code.

## 2. Overlay Setup & `reasoningEffort` Tuning

Store the overlay, prompt `.txt`, and `.jsonl` outputs inside your session's scratch directory (`<scratch>/`) — **never** inside `/tmp` or the Git repository.

Minimal verified dev overlay (`dsh-xing-dev.yml`):

```yaml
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
    reasoningEffort: medium
- id: bash-sandbox
  name: "@deepseek-ai/dsh-bash-sandbox"
  config:
    timeoutMs: 120000
```

- **Default to `reasoningEffort: medium`**: `high` burns 10–25k thinking tokens per step (11–18 min/WP and pushes closer to gateway ~100k+ `HTTP 400` cliffs). Observed `medium` timings: `45s–2.5m` for targeted fixes, `1–5m` for surgical feature/test updates. Reserve `high` only for ambiguous greenfield design WPs.
- **Zero plaintext secrets**: `credentials.disabled: false` reads `XING_API_KEY` from `~/.dsh/.credentials.yaml`.
- **Pre-flight overlay check**: Always verify config composition before launching the first WP:
  ```bash
  dsh headless --patch "<scratch>/dsh-xing-dev.yml" --dump-config >/dev/null
  ```

## 3. Standard Headless Invocation, Fresh Sessions & Reactive Monitoring

- **Launch command** (always keep `--patch <yml>` **before** `--session-id` if ever resuming):
  ```bash
  dsh headless \
    --patch "<scratch>/dsh-xing-dev.yml" \
    --permission-mode workspace-write \
    --approval-policy never \
    --json - < "<scratch>/wp.prompt.txt" \
    > "<scratch>/wp.jsonl" 2>&1 \
    && tail -n 15 "<scratch>/wp.jsonl"
  ```
- **Always use a fresh session per WP and per fix round**: Reusing long coding sessions inflates context past ~90–190k tokens, slows tool calls, and risks gateway `HTTP 400`. Passing exact file/line references + exact compiler errors into a fresh session is faster and cheaper.
- **Reactive waiting (no polling loops)**: Set `NotificationTimeoutSeconds: 180` for small fixes or `300–600` for larger WPs and wait for completion.
- **Stall triage on timeout alert**: If `NotificationTimeoutSeconds` triggers, run a single read-only check before deciding to kill:
  ```bash
  wc -l "<scratch>/wp.jsonl" && tail -n 20 "<scratch>/wp.jsonl" && ps -ef | grep '[d]sh'
  ```
  - If `wp.jsonl` has recent step progress and `dsh` CPU/state is healthy (e.g., WP4 completed cleanly at ~18m / 71 steps after fixing its own tuple type), schedule a conditional timer (`schedule` with `TimerCondition: "<taskId>"`) and keep waiting.
  - Only kill if truly hung (`edit` loop repeating without progress or `HTTP 400` fatal error).

## 4. WP Granularity & Sandbox Prompt Rules

1. **Right-size each WP (`1–3` files, `< 500` LOC)**: Splitting `src` vs `tests+docs` (or splitting catalog data vs preference engine) prevents 15+ minute monolithic runs and multi-file type drift.
2. **Explicitly fence what `xing` may read and edit**:
   - Name exact files to **modify/create** and exact files/line ranges to **read**. Explicitly forbid roaming unrelated packages (`compiler`, `eprj3`, `web`, etc.) so steps stay focused.
3. **Hard sandbox prohibition inside every dev prompt**:
   - Remind `xing`: `bwrap` blocks SSH to `mayx`, and local repo rules forbid heavy commands. Instruct: *"Do NOT load `mayx-remote` and do NOT run `./scripts/mayx.sh`, `pnpm`, `npm`, `tsc`, `vitest`, or `lceda-pro`."* (Only quick pure-Node syntax checks on generated scripts — with immediate deletion of any `.tmp-*` file — or JSON schema checks via `python3` are safe locally.)
   - **Ban custom parser/mirror scripts**: Tell `xing` NOT to write custom ad-hoc `node -e` mirrors or custom Python brace/syntax scanners (verify edits by reading exact line ranges; let remote `tsc` validate syntax).
   - **Size-capped docs (`< N` KB)**: Require `xing` to compute per-section byte budgets and trim bulk prose upfront in one pass instead of iterating tiny 100-byte edits.

## 5. Repo-Specific TypeScript & Runtime Guardrail Checklist (Embed in Prompts)

Because `xing` cannot run `tsc` or `vitest` inside its sandbox, **proactively paste relevant items below into every TypeScript dev prompt** (eliminates >80% of verification retries):

- **`verbatimModuleSyntax: true`**: All type-only imports (interfaces, type aliases, `*Options`, `*Result`, `WishInput`) **must** use inline or header `type` modifiers (prevents `TS1484`).
- **`noUncheckedIndexedAccess: true`**: Guard every array element `arr[i]` and record lookup `map[key]` against `undefined`; avoid `any` (`as any` / `: any`).
- **Strict literal & Zod schema conformance**:
  - Fixture constants passed as typed inputs (e.g., `WishInput`) must be explicitly annotated (`const WISH: WishInput = { schemaVersion: '1.0.0', ... }`) so `schemaVersion` does not widen to `string`.
  - When computing canonical SHA-256 fixtures for tests (`specSha256`, `circuitSha256`), parse through `HardwareSpecSchema.parse(...)` / `CircuitIRSchema.parse(...)` first so schema defaults match runtime workflow hashes.
  - Keep JSON Schema expectations aligned with Zod (e.g., `z.number().int()` serializes to `{ type: 'integer' }`, not `'number'`).
- **Narrow `unknown` JSON test helpers (`TS18046`)**: Provide a small `asRecord(value: unknown): Record<string, unknown>` helper in tests that parse MCP/HTTP JSON responses rather than chaining dot-access on `unknown` fields.
- **Optional array checks (`TS18048`) & indexless interfaces (`TS2322`/`TS2352`)**: Guard optional schema arrays (`arr && arr.length > 0`) before reading `.length`; when structurally mirroring TypeScript interfaces without string index signatures (e.g., `ParsedElectricalSpecs`), type fields as `object` rather than `Record<string, unknown>`.
- **Async self-cleanup (`TS2454`) & Vitest matchers (`TS2693`)**: Declare `let run!: Promise<T>;` before assigning `run = (async () => { try ... finally { set.delete(run); } })();`, and pass capitalized constructors (`expect.any(Boolean)`, `expect.any(Number)`), never TypeScript primitive keywords.
- **Exact field-name verification**: Require `xing` to `grep` the target interface/function (`clarificationQuestions` vs `clarifyingQuestions`, `package` vs `packageName`) instead of typing field names from memory.
- **Package-specific invariants**:
  - `packages/mcp/src/*.ts`: **Zero** `console.log`/`info`/`debug`/`warn` and **zero** `process.stdout` writes (verified by `mcp.test.ts`; stdio carries JSON-RPC).
  - Inline JS passed to `@jlc/bridge` `session.invoke(...)`: Wrap multi-line scripts containing `\n` or regex escapes in `String.raw\`...\`` (without `${...}` interpolations) so TypeScript does not emit raw newlines inside single-quoted runtime JS strings (`SYNTAX_ERROR`).

## 6. Post-`xing` Audit & `mayx` Closed-Loop Acceptance

1. **Local hygiene & static check before syncing**:
   - Check `git status --short` (confirm no stray `.tmp-*` test scripts or out-of-scope edits).
   - Normalize file permissions if `dsh` wrote `0600` files: run `find packages .agents -type f ! -perm -o+r` and `chmod 644` before syncing.
   - Use `grep -rnE` (not `rg`, which is unavailable on the local 2v2G host) for static scans.
   - For `@jlc/mcp` edits: `grep -rn 'console\.\|process\.stdout' packages/mcp/src/ || echo LOG_SCAN_CLEAN`.
   - For docs/skills edits: run the privacy regex check (zero absolute home paths, IPs, hostnames, keys).
2. **Remote verification on `mayx`**:
   - Unit + full monorepo gate: `./scripts/mayx.sh run "pnpm -r build && pnpm -r typecheck && pnpm test:unit"`
   - Live E2E (when bridge/catalog/workflow E2E touched): run serially (`--no-file-parallelism`) via `./scripts/mayx.sh run "pnpm exec vitest run --no-file-parallelism ..."`.
3. **Two-bird-one-stone fix prompts**: When `tsc` fails before `vitest` runs, skim the newly modified test assertions and exports locally before writing the fix prompt so runtime assertion/field-name typos are fixed in the **same** `xing` pass as the compile error.
