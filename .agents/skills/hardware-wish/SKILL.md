---
name: hardware-wish
description: >-
  End-to-end playbook for Coding Agents driving natural-language hardware wishes
  through the jlc-wish-mcp MCP tools (15 tools: BOM consultation, schema discovery,
  reference blocks, spec guardrails, LCSC BOM locking, 3-gate signoff,
  schematic/PCB compilation, SHA-256 invalidation, remote offloading).
  jlc-wish CLI notes included.
---

# Hardware Wish-Driven Workflow Playbook

Drive natural-language PCB module wishes to verified JLCPCB manufacturing outputs (`Gerber.zip`, `BOM.csv`, `CPL.csv`, `.eprj3`, PNGs, `delivery-report.md`) via **`jlc-wish-mcp`** (MCP, 15 tools — primary) or **`jlc-wish`** (CLI).

> [!CAUTION]
> **Compute Offloading (`AGENTS.md`)**: NEVER run `pnpm`, `tsc`, `vitest`, `jlc-wish` stages invoking `lceda-pro`, or `lceda-pro` itself on the local 2v/2G host. Offload all builds, tests, and headless `lceda-pro` runs to the remote workstation (see the remote-operations runbook skill); pull PNGs / packages back locally.

---

## The 15 MCP Tools (`jlc-wish-mcp`)

### Core workflow & schema discovery

| # | Tool | Key inputs | Purpose |
| :--- | :--- | :--- | :--- |
| 1 | `wish_get_schema` | `target?`, `includeExamples?`, `includeParts?` | **DEF-08** read-only schema discovery — exact Zod field docs for wish / spec / BOM preferences / circuit / pcb IRs plus live Golden Catalog statistics; pass `includeParts: true` with `target: "bomCatalog"` for the compact part index. **Always call before authoring IRs.** |
| 2 | `wish_get_reference_blocks` | `query?`, `tags?`, `category?`, `maxResults?` (max 16) | Curated 16-block V1 reference circuit library (power / MCU / bus / sensor / actuator / audio / indicator / connector) with mandatory & companion LCSC slots (`recommendedLcscId` + alternatives) and design rules. |
| 3 | `wish_init` | `projectDir`, `wish?` | Initialize `<dir>`; inline `wish` required only when `wish.yaml` is absent. |
| 4 | `wish_validate_spec` | `projectDir` | Validate `spec.yaml` + V1 guardrails `G001`–`G008`; advances `INIT -> SPEC_DRAFT`. |
| 5 | `wish_status` | `projectDir` | Inspect state, IR SHA-256 locks, gate approvals, invalidations. |
| 6 | `wish_approve_gate` | `projectDir`, `gate` (`gate1\|gate2\|gate3`), `approvedBy?` | Record human approval after SHA-256 integrity verification. |
| 7 | `wish_compile_sch` | `projectDir` | Compile `circuit.ir.json` + `bom.lock.json` into a verified `.eprj3` schematic + PNG (needs Gate 1). |
| 8 | `wish_compile_pcb` | `projectDir` | Compile, route, pour, verify, export Gerber/BOM/CPL/PNGs for `pcb.ir.json` (needs Gate 2). |
| 9 | `wish_audit_eprj3` | `eprj3Dir`, `circuitIrPath?` | Offline `@jlc/eprj3` G1–G5 gates + netlist parity audit. |
| 10 | `wish_run` | `projectDir`, `auto?` | Run/resume the workflow; pauses at unapproved gates unless `auto=true`. |

### BOM consultation & resolution

| # | Tool | Key inputs | Purpose |
| :--- | :--- | :--- | :--- |
| 11 | `wish_analyze_bom` | `projectDir?`, `prompt?`, `spec?`, `wish?`, `catalogPath?` | Interactive BOM consultation: customer phrases -> `bomPreferences`, detected roles/features, conflicts, clarifying questions. Read-only; one input required. |
| 12 | `wish_search_parts` | `query?`, `role?`, `category?`, `preferredPackage?`, `origin?`, `requiredFeatures?`, `goals?`, `preferModule?`, `allowBareRfChip?`, `limit?` (max 50), `catalogPath?`, `source?` (`"catalog" \| "local" \| "auto" \| "live"`), plus Plane A structured filters: `mounting`, `gender`, `ohms`, `farads`, `henrys`, `minPowerW`, `minVoltageV`, `minCurrentA`, `pinCount`, `pitchMm`, `requiredCapabilities`, `avoidPackages`, `basicOnly`, `inStockOnly` | Golden Catalog / local parametric / live LCSC search; candidates carry `satisfiesHardConstraints`, `unmetConstraints`, `warnings`. |
| 13 | `wish_search_parts_batch` | `queries` (array of 1..20 structured queries), `source?`, `catalogPath?` | Many structured part queries in ONE call sharing one warm read-only session; per-query fields win over shared `source`/`catalogPath`. Returns `{ results, totalQueries, batchElapsedMs }` with the same scored candidates as `wish_search_parts`. |
| 14 | `wish_propose_bom` | `projectDir`, `source?`, `topK?` (max 10), `bomPreferencesOverride?`, `catalogPath?` | Non-mutating Top-K BOM proposal preview (never writes `bom.lock.json` / `state.json`); returns `lintReport`, `costSummary`, `unresolvedSlots`, `conflicts`, `clarificationQuestions`. |
| 15 | `wish_resolve_bom` | `projectDir` | Resolve real LCSC BOM, write `bom.lock.json`, advance to `BOM_LOCKED`; returns `requirementBindings` (1:1 map), `lintReport`, `costSummary`, `resolutions` / `warnings` / `conflicts` (DEF-05/06). |

**Artifacts (`<dir>`)**: IRs `wish.yaml` -> `spec.yaml` -> `bom.lock.json` -> `circuit.ir.json` -> `pcb.ir.json`; `state.json` walks 11 states `INIT` -> `SPEC_DRAFT` -> `BOM_LOCKED` -> `GATE1_APPROVED` -> `SCH_COMPILED` -> `SCH_VERIFIED` -> `GATE2_APPROVED` -> `PCB_COMPILED` -> `PCB_VERIFIED` -> `DELIVERED` -> `GATE3_APPROVED`; outputs `out/<projectName>.eprj3/`, schematic PNG, top/bottom PCB PNGs, `Gerber.zip`, `BOM.csv`, `CPL.csv`, `delivery-report.md/json`.

---

## BOM V2 Playbook (Pre-Gate 1)

### Step 1: Discover subsystem topology via reference blocks
Call `wish_get_reference_blocks` (query e.g. `"RS485"`, `"24V buck"`, or tag/category filters) to learn every subsystem's mandatory companion parts before searching:
- **USB-C 5V sink**: receptacle + **5.1k CC pulldown** + VBUS TVS/ESD + 100nF decoupling + 10µF bulk.
- **24V industrial Buck**: buck controller + input TVS + output Schottky + power inductor + bulk/output caps.
- **RS-485 bus**: transceiver + **120Ω termination** + bus TVS protection + 100nF decoupling.
- **INA219 current monitor**: monitor + **>= 0.25W shunt** + I2C pullups + 100nF decoupling.
- **AHT20 sensor**: sensor + I2C pullups + 100nF decoupling.
- **MCU core**: MCU + per-pin 100nF bypass + bulk cap (+ NRST/boot pullups where required).

### Step 2: Compact catalog overview ONCE
Call `wish_get_schema(target="bomCatalog", includeParts=true)` **once** when a compact overview of the curated verified Golden Catalog (120 parts + DFM metadata) is needed, rather than probing guesswork keywords.

### Step 3: Batch part queries
Call `wish_search_parts_batch(source="auto")` with one structured query per requirement. `source="auto"` queries the zero-Electron local parametric SQLite + FTS5 DB **BEFORE** any live IPC, automatically filtering ohmic / capacitance / power / voltage / gender / mounting / `avoidPackages` constraints. Use `source="local"` for pure-offline exploration while drafting `spec.yaml`.

### Step 4: Draft `spec.yaml` with explicit structured fields
Draft `spec.yaml` using explicit `id`, `mounting`, `gender`, `requiredCapabilities`, `avoidPackages` (for negated user constraints like `"严禁使用 0402"`), and numeric `specs`.
- **Never pin `preferredLcscId` unverified** and never copy unconfirmed MPNs from web search.
- **Never call `web_fetch` when the local catalog / parametric tools already answer cleanly.**

### Step 5: Propose & lint before locking
Always call `wish_propose_bom` before locking and inspect `lintReport` (`B001`–`B009`), `costSummary` (`estimatedExtendedFeeUsd`, `lowStockPartKeys`), and `unresolvedSlots`. Fix any `B001`–`B008` errors: avoid `C165948` (layer-12 slot DRC collision risk) for `C2765186` 16P / `C456012` 6P; enforce the `BGA`/`WLCSP` ban; ensure `0.1Ω` shunts are `>= 0.25W` `0805`/`1206`; match female headers vs male pin headers.

### Step 6: Resolve, verify bindings, pause at Gate 1
Run `wish_resolve_bom`, confirm `requirementBindings` covers **100%** of `spec.bomRequirements` (no dropped same-role capacitors/resistors!), review `lintReport` & `costSummary`, and pause at Gate 1 (`BOM_LOCKED`) for human signoff before schematic compilation.

---

## Full Workflow Steps

### Step A: Consult, initialize, validate the spec
1. Run `wish_analyze_bom` on the customer's raw phrases (`"0603"`, `"易于焊接"`, `"高集成度"`, `"国产带蓝牙功能的mcu"`, `"低成本"`, `"JLC基础库优先"`). It returns `effectivePreferences`, `detectedRoles`, `detectedFeatures`, `conflicts`, `clarificationQuestions`, and a `strategySummary` for the 3-tier arbitration plan. **When goals conflict, ASK the returned `clarificationQuestions` before locking.**
2. Call `wish_init` with `{ projectDir, wish }` (or an existing `wish.yaml`); author `<dir>/spec.yaml` using the `wish_get_schema` example as template.
3. Run `wish_validate_spec` on the remote workstation (`INIT -> SPEC_DRAFT`) to enforce V1 Guardrails **`G001`–`G008`**:
   - **Allowed V1 scope**: **2 layers** (`G001`), **<= 40 components** (`G002`), **DC <= 48V** (`G004`), board **`10–150 mm`** (`G006`), JLCPCB minimums (`minTraceMil`/`minClearanceMil` >= 5, `minDrillMil` >= 12, `minAnnularRingMil` >= 4, `copperToEdgeMil` >= 12; `G007`), one `source: "ground"` rail (`G008`).
   - **Hard-blocked domains**: AC mains / high-voltage isolation (`isAcMains: true` -> `G003`; tags `ac_mains`, `high_voltage_isolation`), RF antennas (`rf_antenna`), BGA packages (`bga`), high-speed differential buses (DDR/HDMI/MIPI) (`high_speed_length_match`, `impedance_controlled_diff_pair` -> `G005`).
   - If a guardrail fails, stop and tell the user which rule blocked it; never bypass V1 limits.

### Step B: Gate 1 Human Signoff (Spec & BOM Approval)
1. Summarize the validated `spec.yaml` (board size, rails, interfaces, V1 guardrail status) and `bom.lock.json` (every `partKey`, LCSC `C`-number, tier `basic`/`extended`, package, value, pin count) for the user, including the `requirementBindings` / `lintReport` / `costSummary` / `resolutions` / `warnings` / `conflicts` from `wish_resolve_bom`.
2. **Pause for explicit human approval** in interactive mode; do not auto-approve Gate 1 unless the user requested batch `--auto`. Once approved, call `wish_approve_gate` with `{ projectDir, gate: "gate1", approvedBy: "<reviewer>" }` — transitions to `GATE1_APPROVED`.

### Step C: Schematic compile & Gate 2 PNG review
1. Author `<dir>/circuit.ir.json` (see `wish_get_schema` `target: "circuit"`): set `bomSha256` to the exact canonical SHA-256 of `bom.lock.json`; reference only `partKey`s in `bom.lock.json` with **exact locked pin numbers** (`noConnect` for unused pins; add `intents` such as `usbc_cc_pulldown`, `decoupling`, `polarity`, `led_current_limit`).
2. Run `wish_compile_sch` on the remote workstation: compiles inside `lceda-pro`, runs bounded self-healing, verifies offline gates (G1 Format, G2 ERC, G3 Layout Lint, G5 Design Intent, IR-to-SCH parity) + `lceda-pro format validate` + client `SCH_Drc.check`, persists `out/<projectName>.eprj3/`, exports the schematic PNG (`GATE1_APPROVED -> SCH_COMPILED -> SCH_VERIFIED`).
3. Pull and visually inspect the exported **schematic PNG** (readable symbols, no overlapping labels/wires, clean power/ground flags, accurate net labels). **Pause for Gate 2**: present the PNG and verification summary, then on approval call `wish_approve_gate` for gate2.

### Step D: PCB compile, manufacturing package & Gate 3 review
1. Author `<dir>/pcb.ir.json` (see `wish_get_schema` `target: "pcb"`): set `circuitSha256` to the exact canonical SHA-256 of `circuit.ir.json`; specify `board` (2 layers, `widthMm`, `heightMm`, `cornerRadiusMm`, `mountingHoles`), `placements` (`edge_anchor`, `near_component`, `absolute` with explicit `rotationDeg`/`layer`), `netClasses` (e.g. `PWR` `20 mil`, `SIG` `8 mil`), and `pours` (e.g. bottom `GND` pour, `clearanceFromEdgeMil >= 12`, `thermalRelief: true`).
2. Run `wish_compile_pcb` on the remote workstation: reopens the persisted `.eprj3`, imports netlist changes, solves constrained placement with transactional rollback, routes via `LcedaUltraFastRouter`, rebuilds copper pours, runs bounded DRC/ratline self-healing, verifies **0 unrouted ratlines**, **0 client `PCB_Drc.checkDetailed()` errors** (rejecting `INCOMPLETE_RESULT`), **0 offline G1–G5 errors**, **100% 3-way `IR <-> SCH <-> PCB` parity**, exports all deliverables (`GATE2_APPROVED -> PCB_COMPILED -> PCB_VERIFIED -> DELIVERED`).
3. Present the complete manufacturing package: `Gerber.zip`, `BOM.csv`, `CPL.csv`, `<project>-top.png`, `<project>-bottom.png`, `out/<projectName>.eprj3/`, `delivery-report.md`. **Inspect top and bottom PCB PNGs first.**
4. **Explicitly highlight the `Manual Review Required` checklist** from `delivery-report.md` (NOT verified headlessly):
   - [ ] **3D mechanical interference & enclosure fit** (connector heights, clearances, mounting holes)
   - [ ] **USB-C board-edge overhang & clearance** (receptacle lip seating, solder pad clearance)
   - [ ] **Silkscreen legibility & polarity markings** (ref designators, diode/LED cathode marks, pin-1 labels)
   - [ ] **Thermal dissipation & ampacity / voltage-drop review** (LDO dissipation, trace width vs current)
   - [ ] **JLCPCB upload preview** (upload `Gerber.zip`, `BOM.csv`, `CPL.csv` to the JLCPCB viewer to confirm orientation & solder mask)
5. **Pause for Gate 3**: upon explicit user approval, call `wish_approve_gate` with `gate: "gate3"`. Use `wish_audit_eprj3` (with `circuitIrPath`) for offline verification and `wish_status` for state / invalidations.

---

## BOM Selection Policy

### G005 (`rf_antenna`) & BLE Module vs Bare RF SoC Warning Policy
- `rf_antenna` in `spec.featureTags` is **hard-blocked by G005**: external-antenna / RF matching designs stay out of V1 auto-layout scope.
- When a wish involves BLE/WiFi and `bomPreferences.allowBareRfChip` is **not** `true`, pre-certified **onboard-antenna modules are preferred and score highest**: `ESP32-C3-MINI-1` (C2935306), `ESP32-C3-WROOM-02` (C2980301), `ESP32-S3-WROOM-1` (C2913199).
- Bare BLE SoCs (`ESP32-C3FH4` C2858491, `CH582F` C3001175, `CH592F` C39831287) are only eligible when `allowBareRfChip: true` is explicit; every such candidate carries an **external RF matching / antenna clearance warning** and the G005 fence note. Never present a bare RF SoC as a silent drop-in for a module.

### 3-Tier Constraint Arbitration
1. **Tier 1 — per-requirement hard constraints** (`preferredLcscId`, `catalogId`, `role`, `preferredPackage`, `origin`, `requiredFeatures`, `preferModule`, `strictConstraints`): always win.
2. **Tier 2 — global hard constraints** (`preferredPassivePackage`, `allowedPassivePackages`, `origin`, `avoidPackages`, `preferBasicParts`): strict whenever present.
3. **Tier 3 — soft goals** (`goals`: `easy_solder`, `high_integration`, `low_cost`, `compact`, `jlc_basic_first`, `domestic_first`): scored; ties break toward JLC Basic tier and catalog order.
- Conflict example — `preferredPassivePackage: "0603"` + goal `easy_solder`: the 0603 lock wins for passives while ICs/connectors follow `easy_solder` toward 0805/SOT-223/SOP/TO-92 packages; `wish_analyze_bom` reports the conflict and asks clarifying questions. Similar conflicts: `easy_solder` + `high_integration`, `through_hole` + `compact`, BLE/WiFi without `allowBareRfChip`.

---

## Operational Invariants

### 1. Upstream SHA-256 Invalidation (`UPSTREAM_HASH_INVALIDATED`)
Every workflow transition and gate approval runs `syncAndValidateState()`, computing canonical SHA-256 digests (`sha256CanonicalJson`) of `spec.yaml`, `bom.lock.json`, `circuit.ir.json`, `pcb.ir.json` and verifying cross-file SHA links (`bom.specSha256`, `circuit.bomSha256`, `pcb.circuitSha256`). **Editing any upstream IR invalidates downstream Gate locks and rolls back `state.json`**; advancing out of sync throws `UPSTREAM_HASH_INVALIDATED` until stages are re-compiled and re-approved. Never hand-edit hashes; run `wish_status` for the rolled-back state.

### 2. DEF-06 Structured Error Handling (`causeCode` / `causeDetails`)
Stage failures surface as `{ ok: false, error: { code, message, details } }` where `details` preserves `causeCode` (e.g. `PART_NOT_FOUND`, `SCH_COMPILE_FAILED`, `PCB_COMPILE_FAILED`), `causeDetails` (`triedQueries`, `unmetConstraints`, `closestCandidates`, DRC issues), plus `conflicts` / `warnings`. **Read `error.details` before retrying** — a `PART_NOT_FOUND` with `triedQueries` / `unmetConstraints` tells you which constraint to relax. Never blindly retry or fabricate parts.

### 3. DEF-08 Schema & Sandbox Guardrails
**Always call `wish_get_schema` instead of guessing schema fields** — IR authoring from memory is the top source of invalid `spec.yaml` / `circuit.ir.json` / `pcb.ir.json` files; the guide is read-only, always available. **Never circumvent timeouts or sandboxes**: do not kill `lceda-pro` mid-stage, hand-edit `state.json`, bypass V1 guardrails, or auto-approve gates unless `--auto` was requested.

### 4. Interactive 3-Gate Mode vs `--auto` Batch Evaluation Mode
- **Interactive mode (default)**: always pause at `BOM_LOCKED` (Gate 1), `SCH_VERIFIED` (Gate 2), and `DELIVERED` (Gate 3) for human review and explicit `wish_approve_gate`.
- **Batch mode (`--auto`)**: `wish_run` with `{ projectDir, auto: true }` resumes from the current/rolled-back state and auto-approves Gates 1–3 as each verification stage passes. Use only for benchmarks or when the user explicitly requests non-interactive evaluation.

## `jlc-wish` CLI Equivalents (secondary interface)

| Stage / Action | CLI (`jlc-wish`) | MCP Tool (`jlc-wish-mcp`) |
| :--- | :--- | :--- |
| Schemas / catalog stats | *(n/a — MCP-only)* | `wish_get_schema` |
| Reference blocks | *(n/a — MCP-only)* | `wish_get_reference_blocks` |
| Initialize | `jlc-wish init <dir> [--title ...] [--prompt ...] [--name ...]` | `wish_init` |
| Analyze BOM needs / search / propose / batch | *(n/a — MCP-only)* | `wish_analyze_bom` / `wish_search_parts` / `wish_search_parts_batch` / `wish_propose_bom` |
| State & hashes | `jlc-wish gate status <dir> [--json]` | `wish_status` |
| Validate spec (V1 guardrails) | `jlc-wish spec <dir>` | `wish_validate_spec` |
| Lock LCSC BOM | `jlc-wish bom resolve <dir>` | `wish_resolve_bom` |
| Approve Gate 1 / 2 / 3 | `jlc-wish gate approve <1\|2\|3> <dir> [--by <name>]` | `wish_approve_gate` |
| Compile & verify schematic | `jlc-wish sch compile <dir>` | `wish_compile_sch` |
| Compile PCB & export package | `jlc-wish pcb compile <dir>` | `wish_compile_pcb` |
| Resume / batch run workflow | `jlc-wish run <dir> [--auto]` | `wish_run` |
| Offline `.eprj3` audit | `jlc-wish audit <eprj3Dir> [--circuit <circuit.ir.json>]` | `wish_audit_eprj3` |
