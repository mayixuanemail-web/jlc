---
name: jlc-bom-selection
description: Focused JLCPCB/LCSC BOM selection, cost optimization, and B001-B009 engineering audit workflow using open-source parametric DB + thin curated overlay.
---

# JLCPCB / LCSC BOM Selection Skill

## Scope
Use this skill whenever the user wants to select, optimize, cost-estimate, or audit a BOM for JLCPCB SMT assembly or hand soldering—whether starting from natural language requirements, a `spec.yaml`, a BOM CSV, or an existing `.eprj3` project.

## Core Doctrines (Non-Negotiable)

1. **Confirm Manufacturing Context First**
   - Before finalizing part rankings, ensure **board quantity (`boardQty`)** and **assembly mode (`smt` vs `hand_solder`)** are known (ask once if missing; default to `boardQty=5, smt` only when the user asks for an immediate draft).
   - `hand_solder` prefers `0805`/`SOT-223`/`SOP-8` and penalizes `0402`/QFN/DFN.
   - `smt` prioritizes `Basic > Preferred > Extended` to avoid the $3/SKU extended loading fee.

2. **Open-Source Parametric DB for Facts, Curated Overlay for Engineering Judgment**
   - Never rely on hardcoded passive lists or memorize LCSC IDs.
   - Translate semantic passive roles via `role-rules.json` (`matchRoleRule`) into numeric SQLite filters (resistance ±0.5%–1%, capacitance ±5%–10%, voltage derating ≥1.5× rail voltage).
   - Always check `part-overrides.json` (`getPartOverride`) for DFM warnings (e.g., `C165948` layer-12 slot collision → prefer `C2765186`) and legacy blocklists (`C965790`, `C2856703`).

3. **Explicit Confidence Tagging (`preassigned` / `matched` / `needs_review`)**
   - Only exact parametric passive matches may be marked `matched`.
   - Any text-matched IC, connector, switch, or high-DFM-risk part MUST be flagged `needs_review` with its MPN, package, and datasheet link so the human verifies pinout and footprint before locking Gate 1.

4. **Whole-BOM TCO & SKU Consolidation (Not Per-Part Greedy)**
   - Compute real assembly cost at `boardQty` (deduplicating the $3 extended loading fee per unique LCSC ID) via `estimateAssemblyCost`.
   - Run `consolidateBomHints` to flag split passive packages (e.g., 100nF in both `0603` and `0805`) and voltage-upgrade merge opportunities (e.g., 10µF 10V → 10µF 25V Basic).
   - Always check stock against `5×` total production demand (`jlcAssemblyStock` is authoritative for PCBA; do not confuse with `lcscRetailStock`).

5. **Mandatory B001–B009 Engineering Audit Before Sign-Off**
   - Run `bom-linter` (`B001–B009`) on every BOM proposal and surface all errors/warnings (capacitor voltage derating, resistor power rating, missing USB-C 5.1kΩ CC pulldowns, missing MCU 100nF decoupling / I2C pull-ups / RS-485 120Ω termination / buck inductor, extended JIT fees, and low stock).
