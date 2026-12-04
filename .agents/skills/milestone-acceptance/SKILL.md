---
name: milestone-acceptance
description: >-
  Runbook for preparing milestone acceptance packages (M0-M5) and archiving
  accepted milestones to Git. Use whenever completing a milestone, addressing
  acceptance audit findings, writing docs/milestones/m<N>-acceptance.md, or
  committing, tagging, and pushing an accepted milestone to origin.
---

# Milestone Acceptance & Git Archival Runbook

Follow this procedure before submitting any milestone (`M0`–`M5`) for user
acceptance and again after explicit acceptance to archive it in Git.

## Phase A: Pre-Submission Acceptance Package

1. **Plan-vs-Disk Artifact Audit**:
   - Compare every file and benchmark fixture listed for the milestone in
     [`docs/development-plan.md`](../../../docs/development-plan.md) (Sections 4
     and 6) against actual files on disk (`ls` / `find`).
   - Planned benchmark fixtures must live on disk and be loaded directly by
     tests (with SHA-256 hash-chain assertions where applicable), never replaced
     by inline-only test builders.
2. **100% Rule & Variant Coverage Check**:
   - Enumerate every emitted rule/error code and discriminated-union variant in
     the milestone's source files (`rg` for error codes/switch cases) and verify
     each one has a direct automated test (both positive and negative paths
     where applicable).
   - On the local host (where `rg` is not installed), use `grep -rnE` or a
     lightweight `node -e` script over the source and test files.
3. **Remote Verification on `mayx`**:
   - Never run builds or tests locally. Execute on `mayx` via
     [`scripts/mayx.sh`](../../../scripts/mayx.sh):
     ```bash
     ./scripts/mayx.sh run "pnpm install --frozen-lockfile && pnpm -r build && pnpm -r typecheck"
     ./scripts/mayx.sh exec "pnpm exec vitest run --reporter=verbose"
     ./scripts/mayx.sh df
     ```
   - For milestones with E2E `lceda-pro` tests (`M2`+), also run the milestone's
     E2E suite (give multi-round compiler E2E `it(...)` blocks explicit timeouts
     `>= 180_000` ms, verify `pnpm test:unit && pnpm test:e2e:bench01`, and
     confirm zero leftover temp projects and
     `pgrep -fa "lceda-pro|Xvfb" || echo "Lingering processes: NONE"`).
4. **Write Standalone Acceptance Record (`docs/milestones/m<N>-acceptance.md`)**:
   - Include: scope & verdict, artifact checklist with relative markdown links,
     1:1 rule/gate coverage matrix mapping every code to its exact test file and
     test name, and sanitized command transcripts + per-test verbose output +
     disk summary.
   - **Sanitize before writing**: replace any absolute home paths
     (`<abs-home-path>/jlc` -> `~/jlc`) and local hostnames (`<local-host>`).
   - Update [`docs/environment.md`](../../../docs/environment.md) Change Log and
     disk figures if dependencies or environment changed.
5. **Privacy Audit & Sync**:
   - Verify zero matches across tracked/new files for absolute home path
     prefixes, 4-octet private RFC1918 / Tailscale CGNAT IPs, local/cloud
     hostnames, private key headers, or sudoers paths (use 4-octet regexes so
     semver versions like `10.9.9` do not false-match), then run
     `./scripts/mayx.sh sync`:
     ```bash
     ! grep -rnE '/home/[a-zA-Z0-9_-]+|/Users/[a-zA-Z0-9_-]+|\b(10|172\.(1[6-9]|2[0-9]|3[01])|192\.168|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7]))\.[0-9]+\.[0-9]+\.[0-9]+\b|VM-[0-9]+-[0-9]+-ubuntu|BEGIN [A-Z ]*PRIVATE KEY' docs/ packages/ benchmarks/ scripts/ AGENTS.md .agents/
     ```

## Phase B: Post-Acceptance Git Archival

Execute only after explicit user acceptance:

1. Record the archive tag (`m<N>-accepted`, branch `main`) in
   `docs/milestones/m<N>-acceptance.md`.
2. Re-run the public-repo privacy audit (must return 0 matches).
3. Stage and create clean conventional commit(s) on `main`, confirming
   `git status -s` is completely clean.
4. Create an annotated milestone archive tag and push both branch and tag:
   ```bash
   git tag -a m<N>-accepted -m "Milestone M<N> accepted and archived: <concise summary>"
   git push origin main m<N>-accepted
   ```
5. Run `./scripts/mayx.sh sync` and verify with
   `git log --oneline --decorate -n 3` and `git tag -n1 m<N>-accepted`.
