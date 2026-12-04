---
name: mayx-remote
description: >-
  Operational runbook for offloading heavy workloads from the local 2v2G
  machine to the remote 16-thread mayx workstation via ./scripts/mayx.sh.
  Activate whenever installing dependencies, running builds/tests/linters,
  installing system packages with apt on mayx, pulling build artifacts back
  locally, checking or cleaning disk usage, or diagnosing SSH connectivity
  to mayx.
---

# `mayx` Remote Compute Runbook

All commands in this runbook are executed from the local repo root using [`scripts/mayx.sh`](../../../scripts/mayx.sh).

> [!CAUTION]
> Never fall back to running dependency installs, builds, tests, or dev servers on the local 2v2G machine. If `./scripts/mayx.sh` reports `mayx` is offline or unreachable, stop immediately and ask the user to bring `mayx` (Linux + Tailscale) online.

---

## 1. Pre-Flight Health Check

Before starting a session of heavy work, verify Tailscale/SSH reachability, remote toolchain availability (`uv`, `python3`, `node`, `npm`), disk space, and `sudo apt-get` permissions:

```bash
./scripts/mayx.sh check
```

Expected: exits `0`, prints `mayx` specs, installed tool paths/versions, and `sudo apt-get: OK`.

---

## 2. Standard Sync + Execute (`run`)

Use `run` whenever local source files changed and need to be synced to `mayx:~/jlc` before executing:

```bash
# Python (uv)
./scripts/mayx.sh run "uv sync && uv run pytest"

# Node.js / Frontend
./scripts/mayx.sh run "npm ci && npm run build"

# Multi-argument form (automatically shell-escaped)
./scripts/mayx.sh run uv run pytest -v
```

Notes:
- `run` invokes `rsync -az --delete --exclude-from=.mayxignore`, keeping remote `node_modules/` and `.venv/` intact while mirroring deleted source files.
- Remote commands automatically load `$HOME/.local/bin` (`uv`, `uvx`, `python3.12`) and run inside `~/jlc`.

---

## 3. Execute Without Re-Syncing (`exec`)

When no local files changed (e.g., inspecting logs, rerunning a command, or checking installed packages), skip `rsync` and use `exec`:

```bash
./scripts/mayx.sh exec "uv run pytest -k test_smoke"
./scripts/mayx.sh exec "ls -la dist/"
```

---

## 4. Installing System Packages on `mayx`

`mayx` allows passwordless `sudo apt` and `sudo apt-get` (and only those commands) via a restricted sudoers policy:

```bash
./scripts/mayx.sh exec "sudo apt-get update && sudo apt-get install -y <package>"
```

Do not prompt the user before installing standard build/system dependencies on `mayx` unless disk space on `mayx` is critically low.

---

## 5. Pulling Specific Build Artifacts Back Locally

Only pull specific outputs needed locally (never `node_modules`, `.venv`, or `.git`):

```bash
# Pull a directory (syncs contents into local ./dist/)
./scripts/mayx.sh pull dist/

# Pull a single file to a specific local relative path
./scripts/mayx.sh pull dist/bundle.tar.gz out/bundle.tar.gz
```

Safety guards built into `pull`:
- Rejects absolute paths and `..` path traversal.
- Refuses `.`, `node_modules`, `.venv`, `venv`, `env`, and `.git` unless `--force` is explicitly provided.

---

## 6. Managing `.mayxignore`

`rsync --exclude-from=.mayxignore` uses plain `rsync` exclude syntax (**do not** add `!` negation lines — `rsync --exclude-from` treats `!` literally).

When introducing a new toolchain or build output directory (e.g. `.svelte-kit/`, `target/`, `.parcel-cache/`) that should stay on `mayx` without being deleted during `sync --delete` or uploaded from local, add a new directory pattern (e.g. `target/`) to [`.mayxignore`](../../../.mayxignore) and [`.gitignore`](../../../.gitignore).

Preview what `sync` would transfer or delete before syncing:

```bash
./scripts/mayx.sh sync --dry-run
```

---

## 7. Disk Monitoring & Cache Cleanup

Both machines have modest free space (local ~9.6 GB, `mayx` ~13 GB). Monitor regularly:

```bash
./scripts/mayx.sh df
```

Reclaim space on `mayx`:

```bash
# Safe cleanup: clears uv and npm caches only
./scripts/mayx.sh clean

# Full cleanup: also removes ~/jlc/.venv and ~/jlc/node_modules on mayx
./scripts/mayx.sh clean --all
```

---

## 8. Troubleshooting SSH & Connectivity

`~/.ssh/config` uses `ControlMaster auto` (`ControlPersist 10m`) for fast command reuse. If `mayx` slept or changed network and a multiplexed socket went stale:

1. `./scripts/mayx.sh` automatically clears the stale socket and retries once on connection failure.
2. You can manually clear the socket with:
   ```bash
   ./scripts/mayx.sh reset-ssh
   ./scripts/mayx.sh check
   ```
3. If `check` still fails after resetting the socket, `mayx` is genuinely offline/sleeping/in Windows — stop work immediately and notify the user.
