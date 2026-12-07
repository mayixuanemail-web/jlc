# Project Workspace Rules (`jlc`)

## Compute & Storage Topology

- **Local host**: 2 vCPU / ~2 GiB RAM / ~9.6 GB free disk — **code editing, reading, searching, Git, and lightweight checks ONLY**.
- **Remote workstation (SSH alias `mayx` via `~/.ssh/config`, workspace `~/jlc`)**: AMD Ryzen 7 6800H (16 threads) / 14 GiB RAM / ext4 ~9 GB free (2026-12-05 实测) — **ALL heavy compute, dependency management, builds, tests, and servers**.
- **Source of Truth**: The local repo root holds the canonical source code and `.git`. Remote `mayx:~/jlc` receives synced source via `rsync` and keeps heavy dependency trees (`node_modules/`, `.venv/`).

## Hard Resource Red-Lines

1. **NEVER run heavy workloads locally**:
   - Prohibited on the local 2v2G machine: `uv sync`, `pip install`, `npm install`, `npm ci`, `pnpm install`, frontend/backend builds (`vite`, `next`, `tsc`, `webpack`, C/C++/Rust compilation), full test suites, large-tree linters, or dev servers.
   - Always offload them to `mayx` via `./scripts/mayx.sh run ...` (sync + exec) or `./scripts/mayx.sh exec ...`.
2. **Fail-fast offline policy**:
   - `mayx` is a dual-boot personal workstation and may sleep or switch OS.
   - If `./scripts/mayx.sh` fails to reach `mayx` after automatic SSH socket recovery, **STOP immediately and inform the user**. **NEVER** fall back to running heavy dependencies, builds, or tests locally.

## Permissions & Disk Hygiene

- **Passwordless `apt` on `mayx`**: `mayx` grants passwordless `sudo apt` / `sudo apt-get` (and ONLY `apt`/`apt-get`) via a restricted sudoers policy. Install required system packages on `mayx` via `./scripts/mayx.sh exec "sudo apt-get update && sudo apt-get install -y <pkg>"` without prompting the user.
- **Tight disk budgets on both hosts** (local ~9.6 GB free, `mayx` ~9 GB free as of 2026-12-05):
  - Never pull `node_modules/`, `.venv/`, `venv/`, or `.git/` back to local.
  - Check `./scripts/mayx.sh df` before installing large dependencies.
  - Run `./scripts/mayx.sh clean` (or `--all` to also wipe remote `.venv`/`node_modules`) when `mayx` free space drops low.
- **User GUI & Session Isolation on `mayx`**: When `mayx` runs an active desktop `lceda-pro` session (`origin: "user"`), never execute blanket `pkill lceda-pro` or `lceda-pro stop`. Check `pgrep -fa "Xvfb" || echo NO_XVFB` **before** running `lceda-pro session list --json` (as the CLI wrapper spawns a transient `xvfb-run` under headless SSH), and close only orphaned `origin: "cli"` sessions by explicit `--session <id> --destroy`.

## Security

- **Zero plaintext secrets in repo**: Never store SSH passwords, tokens, or private keys in project files or scripts. SSH authentication uses `~/.ssh/config` (`Host mayx`) key auth.

## Environment Documentation Sync (Mandatory)

- **Sync [`docs/environment.md`](./docs/environment.md) after EVERY environment change**: Whenever installing, upgrading, or removing packages (`apt`, `uv`, `npm`, `pnpm`, or desktop/CLI binaries), modifying wrapper scripts/configs, or changing toolchains on either host, immediately update the inventory tables and append a timestamped entry to the Environment Change Log in [`docs/environment.md`](./docs/environment.md).
- **Public-repo privacy audit**: Keep all committed docs free of internal IPs, local hostnames, absolute home paths, private key filenames, sudoers filenames, or secrets, then sync the workspace via `./scripts/mayx.sh sync`.

## Milestone Acceptance & Archival (Mandatory)

- **No partial milestone claims**: Before submitting any milestone (`M0`–`M5`) for acceptance, verify every planned file in [`docs/development-plan.md`](./docs/development-plan.md) exists on disk (never leave planned benchmark/IR fixtures inline in tests), enumerate every rule/error code in source to confirm 100% direct test coverage, and write a standalone privacy-sanitized acceptance record at `docs/milestones/m<N>-acceptance.md` with verbatim `mayx` command and verbose test evidence.
- **Standardized delivery & Git archival**: Load and follow [`.agents/skills/milestone-acceptance/SKILL.md`](./.agents/skills/milestone-acceptance/SKILL.md) when preparing milestone acceptance reports or archiving accepted milestones to Git (`m<N>-accepted` annotated tag).

## Remote Operations & Baseline References

- Load and follow [`.agents/skills/mayx-remote/SKILL.md`](./.agents/skills/mayx-remote/SKILL.md) whenever executing remote commands, syncing changes, pulling build artifacts, installing system dependencies, or troubleshooting `mayx` connectivity.
- Load and follow [`.agents/skills/lceda-pro-runtime/SKILL.md`](./.agents/skills/lceda-pro-runtime/SKILL.md) whenever modifying `lceda-pro` bridge/catalog calls, `.eprj3`/`.esch2`/`.epcb2` parsers, schematic/PCB compilers, or live headless E2E tests.
- Load and follow [`.agents/skills/agent-e2e-testing/SKILL.md`](./.agents/skills/agent-e2e-testing/SKILL.md) whenever orchestrating external `dsh` agents on `mayx` to run black-box E2E tests of `jlc-wish-mcp` / `jlc-wish` / `hardware-wish`.
- Load and follow [`.agents/skills/dsh-dev-delegation/SKILL.md`](./.agents/skills/dsh-dev-delegation/SKILL.md) whenever orchestrating local `dsh` (`xing`) headless coding WPs, prompt fencing, or `mayx` closed-loop verification.
- Development roadmap & milestone exit criteria: [`docs/development-plan.md`](./docs/development-plan.md).
- Current host/software inventory & change log: [`docs/environment.md`](./docs/environment.md).
- `JLCEDACli` & `.eprj3` technical baseline: [`docs/jlceda-cli-eprj3-reference.md`](./docs/jlceda-cli-eprj3-reference.md).
