---
name: lceda-pro-runtime
description: >-
  Empirical runtime patterns, IPC batching templates, and format/DRC invariants
  for driving headless lceda-pro v4.1.123 (HALF_OFFLINE) and parsing .eprj3
  projects cleanly. Activate when modifying @jlc/bridge, @jlc/catalog, @jlc/eprj3,
  or @jlc/compiler, or debugging headless E2E builds, DRC, or schematic/PCB layout.
---

# `lceda-pro` v4.1.123 Runtime & `.eprj3` Implementation Playbook

Apply these verified behaviors alongside the baseline reference doc (`docs/jlceda-cli-eprj3-reference.md`) whenever writing bridge APIs, file parsers, compilers, or E2E fixtures.

## 1. IPC Batching & Process Budgets

- **Batch renderer operations into single `session.invoke()` calls**: Each `session.invoke()` spawns a CLI subprocess (`~0.85s` overhead on `mayx`). Looping per component/wire/pad (~118 calls) exceeds Vitest's `90_000`ms timeout.
- **Standard batch script pattern**:
  - Tag inline renderer code with a searchable marker (e.g. `/*batch:pass1*/`, `/*batch:pinGeometry*/`, `/*batch:connections*/`) so unit tests can intercept reliably, and set explicit `timeoutMs: 60_000`.
  - Inside the script loop, validate each inner `eda.*` result (`if (!res || res.ok !== true) return { ok: false, stage, index, error: res };`) and throw a contextual `BridgeError('API_OPERATION_FAILED', ...)` on the host side.
- **Chunk binary exports in renderer memory**: Convert `File` / `ArrayBuffer` outputs (`getPngFile`, `getGerberFile`, `getDsnFile`) to Base64 in `8192`-byte chunks (`String.fromCharCode(...buf.subarray(i, i + 8192))`) to avoid V8 argument-stack limits.

## 2. Headless `HALF_OFFLINE` Project & Library Quirks

- **Project open settle window**: After `DMT_Project.createProject` + `openProject(projectUuid)` + `waitForReady()`, pause `~1500ms` before checking `getAllBoardsInfo()` / `getAllSchematicsInfo()`, and call no-arg `createBoard()` only when empty (prevents duplicate blank `Schematic1` / orphan `PCB2`).
- **Folder `.eprj3` cleanup**: `DMT_Project.deleteProject` returns `false` on local folder projects in `HALF_OFFLINE`. Destroy/close the CLI session in `finally` first, then remove `created.projectDir` from disk via `rmSync(..., { recursive: true, force: true })`.
- **Anonymous catalog search**: `LIB_Device.batchSearchDevices` fails in `HALF_OFFLINE` with `"result.lists" is not an array`. Fall back to `LIB_Device.search` and retry cold-start `DOCUMENT_NOT_READY` errors.

## 3. `SCH_Source*`, `.esch2` Inheritance & Pin Routing Invariants

- **`addNetFlag` option schema**: Pass `type` (`'Power' | 'Ground' | 'AnalogGround' | 'ProtectGround'`), never `identification`. Reserve clearances matching actual symbol extents (`Power`: upward `[x-12..x+12, y..y+18]`; `Ground`: downward `[x-14..x+14, y-22..y]`).
- **Avoid `ATTRMATCHCODE` without breaking passive values**:
  - Do **not** pass `properties.Value` to `SCH_SourcePrimitiveComponent.add` for LCSC catalog parts.
  - Because `lceda-pro` writes `"value": null` in instance `ATTR` rows for un-overridden fields, `.esch2` loaders must **treat `null`/`undefined` as "inherit from embedded `DEVICE.attributes`"** (do not overwrite `parentAttrs` with `""`, and ignore `"={...}"` formula strings like `Name: "={Value}"`). Keep explicit empty string `""` distinct so `W002` checks still trigger when intended.
- **Wire endpoints & labels**: Omit `net` on `SCH_SourcePrimitiveWire.add` and place a `NetFlag` or `NetLabel` at the exact stub endpoint coordinate (`getNetLabelBox` extends rightward `[x, x + max(8, len * 4)]`, avoiding dangling-end `L009`).
- **Half-grid LCSC pins & neighbor corridor protection**:
  - Multi-pin symbols (`usbc-16p`, `ldo-ams1117-3v3`, `hdr-1x4-254`) expose 5-unit offsets (`±35`, `±45`, `±55`). Start stub wires at exact `Math.round(pin.x/y)` (valid on 1-unit integer schematic grid `L008`).
  - Before routing each pin, build exit-ray obstacle boxes for remaining **unwired** same-side sibling pins so perpendicular wires or overhanging flags never trap neighbors; flip upper-half `Ground` stubs upward (`yOff > 0`) and lower-half `Power` stubs downward (`yOff < 0`) when sibling pins lie across their body extension.

## 4. DRC Checking & Test Mock Fidelity

- **Strict client DRC filtering**: Call `SCH_Drc.check(strict, false, true)` and classify `type !== 'warn'` (`fatalError` / `error`) as failures (`check(..., false)` fails on benign warnings). For PCB checks, treat `PCB_Drc.checkDetailed()` `INCOMPLETE_RESULT` as a hard `DRC_INCOMPLETE_RESULT` failure.
- **BOM-grounded unit mocks**: Scripted `sch-layout` / `compileSchematic` mocks should derive per-component pins from `BomLock.parts` (`offsetSchUnits`) rather than modulo formulas (`idx % N`) that collapse distinct pins onto identical `(x, y)` coordinates.
