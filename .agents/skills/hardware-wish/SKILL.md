---
name: hardware-wish
description: >-
  End-to-end playbook for Coding Agents driving natural-language hardware wishes
  through the jlc-wish CLI and jlc-wish-mcp MCP tools (spec guardrails, real
  LCSC BOM locking, 3-gate human signoff, schematic/PCB compilation, manufacturing
  package inspection, upstream SHA-256 invalidation, and mayx compute offloading).
---

# Hardware Wish-Driven Workflow Playbook

Drive natural-language PCB module wishes from initial specification through verified JLCPCB manufacturing outputs (`Gerber.zip`, `BOM.csv`, `CPL.csv`, `.eprj3`, PNGs, and `delivery-report.md`) using the deterministic `@jlc/workflow` engine via **`jlc-wish`** (CLI) or **`jlc-wish-mcp`** (MCP).

> [!CAUTION]
> **Compute Offloading (`AGENTS.md`)**: NEVER run `pnpm`, `tsc`, `vitest`, `jlc-wish` stages that invoke `lceda-pro`, or `lceda-pro` itself on the local 2v2G host. Offload all builds, tests, and live headless `lceda-pro` workflow runs to `mayx` via `./scripts/mayx.sh run "..."` or `./scripts/mayx.sh exec "..."` (refer to `.agents/skills/mayx-remote/SKILL.md`). Pull generated PNGs or manufacturing packages back locally with `./scripts/mayx.sh pull <remote-path> <local-path>` when needed for inspection.

---

## Interface Quick Reference

| Stage / Action | CLI (`jlc-wish`) | MCP Tool (`jlc-wish-mcp`) |
| :--- | :--- | :--- |
| Check state & hashes | `jlc-wish gate status <dir> [--json]` | `wish_status` (`{ projectDir }`) |
| Initialize workspace | `jlc-wish init <dir> [--title ...] [--prompt ...] [--name ...]` | *(author `wish.yaml`, then `wish_status` / `wish_validate_spec`)* |
| Validate spec & V1 guardrails | `jlc-wish spec <dir>` | `wish_validate_spec` (`{ projectDir }`) |
| Lock real LCSC BOM | `jlc-wish bom resolve <dir>` | `wish_resolve_bom` (`{ projectDir }`) |
| Approve Gate 1 / 2 / 3 | `jlc-wish gate approve <1\|2\|3> <dir> [--by <name>]` | `wish_approve_gate` (`{ projectDir, gate: "gate1"\|"gate2"\|"gate3", approvedBy? }`) |
| Compile & verify schematic | `jlc-wish sch compile <dir>` | `wish_compile_sch` (`{ projectDir }`) |
| Compile PCB & export package | `jlc-wish pcb compile <dir>` | `wish_compile_pcb` (`{ projectDir }`) |
| Resume / batch run workflow | `jlc-wish run <dir> [--auto]` | `wish_run` (`{ projectDir, auto? }`) |
| Offline `.eprj3` audit | `jlc-wish audit <eprj3Dir> [--circuit <circuit.ir.json>]` | `wish_audit_eprj3` (`{ eprj3Dir, circuitIrPath? }`) |

**Workspace Artifacts (`<dir>`)**:
- Authoring IRs: `wish.yaml` -> `spec.yaml` -> `bom.lock.json` -> `circuit.ir.json` -> `pcb.ir.json`
- State lockfile: `state.json` (11 states: `INIT` -> `SPEC_DRAFT` -> `BOM_LOCKED` -> `GATE1_APPROVED` -> `SCH_COMPILED` -> `SCH_VERIFIED` -> `GATE2_APPROVED` -> `PCB_COMPILED` -> `PCB_VERIFIED` -> `DELIVERED` -> `GATE3_APPROVED`)
- Outputs: `out/<projectName>.eprj3/`, schematic PNG, top/bottom PCB PNGs, `Gerber.zip`, `BOM.csv`, `CPL.csv`, `delivery-report.md`, `delivery-report.json`.

---

## Step-by-Step Agent Playbook

### Step 1: Clarify Requirements, Author `wish.yaml` & `spec.yaml`, Enforce V1 Guardrails
1. Clarify ambiguous electrical/mechanical details with the user before writing IRs: input/output power rails, currents, connectors/edges, board dimensions, mounting holes, and indicator/UI needs.
2. Create `<dir>/wish.yaml` (directly or via `jlc-wish init <dir> --title "..." --prompt "..." --name <projectName>`) and author `<dir>/spec.yaml` conforming to `HardwareSpecSchema`.
3. Run `jlc-wish spec <dir>` (or `wish_validate_spec`) on `mayx` to transition `INIT -> SPEC_DRAFT` and enforce V1 Guardrails **`G001–G008`**:
   - **Allowed V1 scope**: **2 layers** (`G001`), **<= 40 components** (`G002`), **low-voltage DC <= 48V** (`G004`), board dimensions **`10–150 mm`** (`G006`), JLCPCB 2-layer minimums (`minTraceMil >= 5`, `minClearanceMil >= 5`, `minDrillMil >= 12`, `minAnnularRingMil >= 4`, `copperToEdgeMil >= 12`, `G007`), and at least one `source: "ground"` power rail (`G008`).
   - **Hard-blocked domains**: AC mains / high-voltage isolation (`isAcMains: true` -> `G003`; tags `ac_mains`, `high_voltage_isolation`), RF antennas (`rf_antenna`), BGA packages (`bga`), and high-speed length-matched / impedance-controlled differential buses such as DDR/HDMI/MIPI (`high_speed_length_match`, `impedance_controlled_diff_pair` -> `G005`).
   - If any guardrail fails, stop and inform the user which rule blocked the design rather than trying to bypass V1 limits.

### Step 2: Real Catalog BOM Resolution (`bom.lock.json`)
1. Run `jlc-wish bom resolve <dir>` (or `wish_resolve_bom`) on `mayx` to transition `SPEC_DRAFT -> BOM_LOCKED`.
2. `@jlc/catalog` prioritizes the built-in JLCPCB SMT basic-parts golden catalog and falls back to live `lceda-pro` LCSC search + `getByLcscIds`, freezing real LCSC `C`-numbers, `deviceUuid`/`symbolUuid`/`footprintUuid`, `footprintBboxMil`, and exact `pins` (`number`, `name`, `electricalType`, `offsetSchUnits`) into `bom.lock.json` (linked to `specSha256`).
3. **Never fabricate pinouts, LCSC `C`-numbers, or footprints.** If a required part fails to resolve cleanly, refine `bomRequirements` in `spec.yaml` (e.g., `preferredLcscId`, package, or specs) and re-run Steps 1–2.

### Step 3: Gate 1 Human Signoff (Spec & BOM Approval)
1. Summarize the validated `spec.yaml` (board size, rails, interfaces, V1 guardrail status) and `bom.lock.json` (every `partKey`, LCSC `C`-number, tier `basic`/`extended`, package, value, and pin count) for the user.
2. **Pause for explicit human approval** in interactive mode. Do not auto-approve Gate 1 unless the user explicitly requested batch `--auto` mode.
3. Once approved, run:
   - CLI: `jlc-wish gate approve 1 <dir> --by "<reviewer>"`
   - MCP: `wish_approve_gate` with `{ projectDir: "<dir>", gate: "gate1", approvedBy: "<reviewer>" }`
   - Transitions state to `GATE1_APPROVED`.

### Step 4: Author `circuit.ir.json`, Compile Schematic, Inspect PNG -> Gate 2 Signoff
1. Author `<dir>/circuit.ir.json` matching `CircuitIRSchema`:
   - Set `bomSha256` to the exact canonical SHA-256 of `bom.lock.json`.
   - Reference only `partKey`s present in `bom.lock.json` and **exact locked pin numbers** from `bom.lock.json` (use `noConnect` for intentionally unused pins and add `intents` such as `usbc_cc_pulldown`, `decoupling`, `polarity`, `led_current_limit`).
2. Run `jlc-wish sch compile <dir>` (or `wish_compile_sch`) on `mayx`:
   - Compiles the schematic inside `lceda-pro`, runs bounded self-healing, verifies offline gates (G1 Format, G2 ERC, G3 Layout Lint, G5 Design Intent, IR-to-SCH netlist parity) + `lceda-pro format validate` + client `SCH_Drc.check`, persists `out/<projectName>.eprj3/`, and exports the schematic PNG.
   - Transitions `GATE1_APPROVED -> SCH_COMPILED -> SCH_VERIFIED`.
3. Pull and visually inspect the exported schematic PNG (confirm readable symbol orientations, no overlapping labels/wires, clean power/ground flags, and accurate net labels).
4. **Pause for Gate 2 Human Signoff**: present the schematic PNG and verification summary to the user, then upon approval run `jlc-wish gate approve 2 <dir>` (or `wish_approve_gate` with `gate: "gate2"`), transitioning to `GATE2_APPROVED`.

### Step 5: Author `pcb.ir.json`, Compile PCB, Present Manufacturing Package -> Gate 3 Signoff
1. Author `<dir>/pcb.ir.json` matching `PcbIRSchema`:
   - Set `circuitSha256` to the exact canonical SHA-256 of `circuit.ir.json`.
   - Specify `board` (2 layers, `widthMm`, `heightMm`, `cornerRadiusMm`, `mountingHoles`), `placements` (`edge_anchor`, `near_component`, `absolute`, with explicit `rotationDeg` and `layer`), `netClasses` (e.g., `PWR` `20 mil`, `SIG` `8 mil`), and `pours` (e.g., bottom `GND` pour with `clearanceFromEdgeMil >= 12` and `thermalRelief: true`).
2. Run `jlc-wish pcb compile <dir>` (or `wish_compile_pcb`) on `mayx`:
   - Reopens the persisted `.eprj3`, imports netlist changes (`importChanges`), solves constrained placement with transactional rollback, routes via `LcedaUltraFastRouter`, rebuilds copper pours (`rebuildAllCopperRegions`), runs bounded DRC/ratline self-healing, verifies **0 unrouted ratlines**, **0 client `PCB_Drc.checkDetailed()` errors** (rejecting `INCOMPLETE_RESULT`), **0 offline G1–G5 errors**, and **100% 3-way `IR <-> SCH <-> PCB` netlist parity**, and exports all deliverables.
   - Transitions `GATE2_APPROVED -> PCB_COMPILED -> PCB_VERIFIED -> DELIVERED`.
3. Present the complete manufacturing package to the user:
   - `Gerber.zip`, `BOM.csv`, `CPL.csv`, `<project>-top.png`, `<project>-bottom.png`, `out/<projectName>.eprj3/`, and `delivery-report.md`.
   - Visually inspect top and bottom PCB PNGs first.
   - **Explicitly highlight the `Manual Review Required` checklist from `delivery-report.md`** (these items are NOT verified automatically by `lceda-pro` headless checks):
     - [ ] **3D mechanical interference & enclosure fit** (connector heights, component clearances, mounting hole alignment)
     - [ ] **USB-C connector board-edge overhang & clearance** (receptacle lip seating and solder pad clearance)
     - [ ] **Silkscreen legibility & polarity markings** (reference designators, diode/LED cathode marks, header pin-1 labels)
     - [ ] **Thermal dissipation & copper ampacity / voltage-drop review** (LDO power dissipation, trace width vs current)
     - [ ] **JLCPCB upload preview** (upload `Gerber.zip`, `BOM.csv`, `CPL.csv` to JLCPCB Gerber/PCBA viewer to confirm part orientation & solder mask)
4. **Pause for Gate 3 Human Signoff**: upon explicit user approval, run `jlc-wish gate approve 3 <dir>` (or `wish_approve_gate` with `gate: "gate3"`), transitioning to `GATE3_APPROVED`.

---

## Operational Invariants

### 1. Upstream SHA-256 Invalidation (`UPSTREAM_HASH_INVALIDATED`)
- Every workflow transition and gate approval runs `syncAndValidateState()`, computing canonical SHA-256 digests (`sha256CanonicalJson`) of `spec.yaml`, `bom.lock.json`, `circuit.ir.json`, and `pcb.ir.json` and verifying cross-file SHA links (`bom.specSha256`, `circuit.bomSha256`, `pcb.circuitSha256`).
- **Editing any upstream IR automatically invalidates downstream Gate locks and rolls back `state.json`** (both when downstream gates are already approved and when stages are awaiting gate approval). Attempting to advance or approve out of sync throws `UPSTREAM_HASH_INVALIDATED` until the affected stages are re-compiled, re-verified, and re-approved.
- Never manually edit `state.json` hashes to bypass invalidation; instead run `jlc-wish gate status <dir>` (or `wish_status`) to inspect the current rolled-back state and re-run from that stage.

### 2. Interactive 3-Gate Mode vs `--auto` Batch Evaluation Mode
- **Interactive mode (default)**: Always pause at `BOM_LOCKED` (Gate 1), `SCH_VERIFIED` (Gate 2), and `DELIVERED` (Gate 3) for human review and explicit `gate approve` / `wish_approve_gate`.
- **Batch evaluation mode (`--auto`)**: `jlc-wish run <dir> --auto` (or `wish_run` with `{ projectDir, auto: true }`) automatically resumes from the current/rolled-back state and auto-approves Gates 1–3 as each verification stage passes. Use `--auto` only for automated benchmarks or when the user explicitly requests non-interactive evaluation.

### 3. Remote `mayx` Execution & Process Hygiene
- Execute CLI/e2e runs via `./scripts/mayx.sh run ...` after editing IR files locally so `rsync` mirrors them to `mayx:~/jlc` cleanly.
- If a remote `lceda-pro` run aborts unexpectedly, check for stray processes on `mayx` (`pgrep -fa "lceda-pro|Xvfb"`) using the cleanup command in `.agents/skills/mayx-remote/SKILL.md`.
