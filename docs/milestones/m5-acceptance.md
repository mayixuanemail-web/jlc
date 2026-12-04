# 里程碑 M5 验收报告（`@jlc/workflow` 状态机、`jlc-wish` CLI、`jlc-wish-mcp` MCP 与 `hardware-wish` Skill）

> 本文档依据 [开发计划](../development-plan.md) 第 2、4、6 节 M5 退出标准及 [里程碑验收规范](../../.agents/skills/milestone-acceptance/SKILL.md) 编制，记录 M5 全部源码、Skill 与测试交付物、完整 Monorepo 计划-磁盘对齐核查、`6/6` 工作流错误码与 `11/11` 状态全覆盖矩阵、四级上游 SHA-256 失效回滚与重跑清理矩阵、`9/9` `jlc-wish` CLI 子命令与 `8/8` `jlc-wish-mcp` MCP 工具覆盖清单，以及远端 `mayx` 全量 8 包构建、类型检查、143 条单元测试与 5 套 6 项实机端到端（含 `--auto` 与模拟三关卡人工审批+改图回滚）全绿实测证据（已按公开仓库规范清洗主机名与绝对家目录路径）。

---

## 1. 验收结论摘要

- **里程碑范围**：M5（[`packages/workflow`](../../packages/workflow/src/manager.ts) / `@jlc/workflow` 十一态三关卡状态机与上游 SHA-256 校验引擎、[`packages/cli`](../../packages/cli/src/cli.ts) / `@jlc/cli` `jlc-wish` 统一命令行、[`packages/mcp`](../../packages/mcp/src/server.ts) / `@jlc/mcp` `jlc-wish-mcp` Stdio MCP 服务器（基于 `@modelcontextprotocol/sdk 1.32.2`）、[`.agents/skills/hardware-wish/SKILL.md`](../../.agents/skills/hardware-wish/SKILL.md) Agent 工作流操作手册，以及更新根 [`package.json`](../../package.json) `test:e2e:bench01` 纳入工作流实机双模式 E2E）
- **验证节点**：远端 `mayx`（Node `v22.23.5` / pnpm `12.26.0` / Vitest `3.2.7` / `lceda-pro v4.1.123` `HALF_OFFLINE`）
- **综合状态**：**全部通过（`pnpm install --frozen-lockfile`、`pnpm -r build`、`pnpm -r typecheck` 8 包全绿；`pnpm test:unit` 19 文件 143/143 逐用例 100% 通过；`pnpm test:e2e:bench01` 5 文件 6/6 实机端到端 100% 通过，全面验证 `--auto` 批跑与三关卡人工审批+上游 `circuit.ir.json` 修改自动失效回滚；`6/6` `WORKFLOW_ERROR_CODES`、`11/11` `WORKFLOW_STATES`、`9/9` CLI 子命令、`8/8` MCP 工具与全 Monorepo `21/21` 计划文件 100% 覆盖；`pgrep` 零残留 `lceda-pro`/`Xvfb` 进程）**
- **归档标签**：`m5-accepted`（分支 `main`，已验收归档；全里程碑 `m0-accepted`–`m5-accepted` 完结）

---

## 2. 磁盘交付物与全 Monorepo 计划核查清单

### 2.1 M5 新增与更新交付物

| 包 / 目录 | 文件 | 职责摘要 |
| :--- | :--- | :--- |
| **`@jlc/workflow`** | [`package.json`](../../packages/workflow/package.json)、[`tsconfig.json`](../../packages/workflow/tsconfig.json)、[`tsconfig.typecheck.json`](../../packages/workflow/tsconfig.typecheck.json)、[`index.ts`](../../packages/workflow/src/index.ts) | 工作区包声明（依赖 `@jlc/ir`、`@jlc/eprj3`、`@jlc/bridge`、`@jlc/catalog`、`@jlc/compiler`、`yaml`、`zod`）与公共导出 |
| **工作流错误体系** | [`errors.ts`](../../packages/workflow/src/errors.ts) | 导出 `WORKFLOW_ERROR_CODES`（6 个强类型错误码）与 `WorkflowError` |
| **状态机与 SHA-256 锁** | [`state.ts`](../../packages/workflow/src/state.ts) | 定义 `WORKFLOW_STATES`（11 态）、`GATE_NAMES`（`gate1`/`gate2`/`gate3`）、`WorkflowStateFileSchema`、`readStateFile`、`writeStateFile`、`retainSchematicArtifactsOnly` 与 `syncAndValidateState`（校验四级 IR `sha256CanonicalJson`、跨文件 SHA 链接、`evaluateV1Guardrails` 围栏与受影响下游 Gate/哈希/产物精确回滚） |
| **阶段编排器** | [`manager.ts`](../../packages/workflow/src/manager.ts) | `WorkflowManager`（`initProject`、`validateSpecStage`、`resolveBomStage`、`approveGate`、`compileSchematicStage`、`compilePcbStage`、`runWorkflow`、`getStatus`）；支持交互三关暂停与 `--auto` 自动流转、从 `GATE3_APPROVED` 重跑上游阶段自动清理下游 Gate/哈希/产物、已落盘 `.eprj3` 恢复打开、以及任意阶段异常下在 `finally` 必然 `dispose()` 内部创建的 `LcedaBridge` |
| **工作流单测与 E2E** | [`workflow.test.ts`](../../packages/workflow/test/workflow.test.ts)、[`workflow.e2e.test.ts`](../../packages/workflow/test/workflow.e2e.test.ts) | 6 个单元测试（6/6 错误码、11/11 状态、`--auto`、三关暂停恢复、4 文件审批前/后篡改失效、重跑阶段清理、Bridge 异常释放）与 2 个 `mayx` 实时无头 E2E 测试（`--auto` 闭环 + 模拟三关人工审批/乱序拦截/上游改图回滚） |
| **`@jlc/cli` (`jlc-wish`)** | [`package.json`](../../packages/cli/package.json)、[`tsconfig.json`](../../packages/cli/tsconfig.json)、[`tsconfig.typecheck.json`](../../packages/cli/tsconfig.typecheck.json)、[`index.ts`](../../packages/cli/src/index.ts)、[`bin.ts`](../../packages/cli/src/bin.ts)、[`cli.ts`](../../packages/cli/src/cli.ts)、[`cli.test.ts`](../../packages/cli/test/cli.test.ts) | 提供 `jlc-wish` bin 入口与 `runCli`（9 个子命令 + `--json` 机器可读输出 + `--help`/`-h` + 退出码 `0`/`1` 隔离），10 个单测用例 |
| **`@jlc/mcp` (`jlc-wish-mcp`)** | [`package.json`](../../packages/mcp/package.json)、[`tsconfig.json`](../../packages/mcp/tsconfig.json)、[`tsconfig.typecheck.json`](../../packages/mcp/tsconfig.typecheck.json)、[`index.ts`](../../packages/mcp/src/index.ts)、[`bin.ts`](../../packages/mcp/src/bin.ts)、[`server.ts`](../../packages/mcp/src/server.ts)、[`mcp.test.ts`](../../packages/mcp/test/mcp.test.ts) | 基于 `@modelcontextprotocol/sdk 1.32.2` 的 `jlc-wish-mcp` `StdioServerTransport` 服务器，注册 8 个 `wish_*` 工具，结构化 `isError: true` 错误信封与 `Uint8Array` 序列化脱敏，严禁写入 `stdout`；4 个 `InMemoryTransport` 与静态扫描单测用例 |
| **Agent Skill** | [`.agents/skills/hardware-wish/SKILL.md`](../../.agents/skills/hardware-wish/SKILL.md) | Coding Agent 端到端操作手册（V1 围栏、实库 BOM 锁定、三关卡人工签收、PNG 与制造包检查、`Manual Review Required` 项提示、SHA-256 失效处理与 `mayx` 算力卸载） |
| **根工作区与锁文件** | [`package.json`](../../package.json)、[`pnpm-lock.yaml`](../../pnpm-lock.yaml) | `test:e2e:bench01` 纳入 `workflow.e2e.test.ts`；锁文件更新 `@modelcontextprotocol/sdk 1.32.2` 并在 `mayx` `--frozen-lockfile` 锁定 |

### 2.2 全 Monorepo 计划-磁盘对齐核查（21/21 全部在盘）

对照 [开发计划](../development-plan.md) 第 4 节全部规划项逐一校验（`Planned count: 21, Missing: []`）：
- **根工作区配置**：[`package.json`](../../package.json)、[`pnpm-workspace.yaml`](../../pnpm-workspace.yaml)、[`tsconfig.base.json`](../../tsconfig.base.json)、[`vitest.config.ts`](../../vitest.config.ts)
- **8 个 Workspace 包**：[`@jlc/ir`](../../packages/ir/package.json)、[`@jlc/eprj3`](../../packages/eprj3/package.json)、[`@jlc/bridge`](../../packages/bridge/package.json)、[`@jlc/catalog`](../../packages/catalog/package.json)、[`@jlc/compiler`](../../packages/compiler/package.json)、[`@jlc/workflow`](../../packages/workflow/package.json)、[`@jlc/cli`](../../packages/cli/package.json)、[`@jlc/mcp`](../../packages/mcp/package.json)
- **`bench-01-usbc-ldo` 全链真值基准**：[`wish.yaml`](../../benchmarks/bench-01-usbc-ldo/wish.yaml)、[`spec.yaml`](../../benchmarks/bench-01-usbc-ldo/spec.yaml)、[`bom.lock.json`](../../benchmarks/bench-01-usbc-ldo/bom.lock.json)、[`circuit.ir.json`](../../benchmarks/bench-01-usbc-ldo/circuit.ir.json)、[`pcb.ir.json`](../../benchmarks/bench-01-usbc-ldo/pcb.ir.json)
- **Agent Skills**：[`mayx-remote`](../../.agents/skills/mayx-remote/SKILL.md)、[`hardware-wish`](../../.agents/skills/hardware-wish/SKILL.md)、[`lceda-pro-runtime`](../../.agents/skills/lceda-pro-runtime/SKILL.md)、[`milestone-acceptance`](../../.agents/skills/milestone-acceptance/SKILL.md)

---

## 3. 1:1 全覆盖矩阵

### 3.1 `@jlc/workflow` 错误码覆盖矩阵（6/6）

| 错误码 | 触发边界与语义 | 直接测试文件与断言用例 |
| :--- | :--- | :--- |
| `WORKSPACE_NOT_INITIALIZED` | 工作目录缺少 `state.json` 时调用 `getStatus` / 后续阶段 | [`workflow.test.ts`](../../packages/workflow/test/workflow.test.ts) — `covers all 6 WORKFLOW_ERROR_CODES and V1 guardrail enforcement`；[`cli.test.ts`](../../packages/cli/test/cli.test.ts) — `emits clean human-readable output...`；[`mcp.test.ts`](../../packages/mcp/test/mcp.test.ts) — `returns isError: true...` |
| `INVALID_IR_FILE` | 缺少或格式非法的 `wish.yaml` / `spec.yaml` / `bom.lock.json` / `circuit.ir.json` / `pcb.ir.json` / `state.json` | [`workflow.test.ts`](../../packages/workflow/test/workflow.test.ts) — 同上；[`cli.test.ts`](../../packages/cli/test/cli.test.ts) — `init validates...` & `audit runs...`；[`mcp.test.ts`](../../packages/mcp/test/mcp.test.ts) — `returns isError: true...` |
| `GUARDRAIL_FAILED` | `spec.yaml` 违反 V1 安全围栏 `G001–G008`（如 4 层板、>48V、AC 市电、`rf_antenna` 等） | [`workflow.test.ts`](../../packages/workflow/test/workflow.test.ts) — 同上；[`cli.test.ts`](../../packages/cli/test/cli.test.ts) — `spec validates spec stage...` |
| `UPSTREAM_HASH_INVALIDATED` | 下游操作或 `syncAndValidateState({ strict: true })` 检测到上游 IR 摘要变化或失效 | [`workflow.test.ts`](../../packages/workflow/test/workflow.test.ts) — `covers all 6 WORKFLOW_ERROR_CODES...` & `detects upstream SHA-256 edits...`；[`mcp.test.ts`](../../packages/mcp/test/mcp.test.ts) — `returns isError: true...` |
| `GATE_TRANSITION_DENIED` | 未达前置状态时乱序调用 `approveGate` 或编译阶段（如 `INIT` 审批 Gate 1、`BOM_LOCKED` 审批 Gate 2） | [`workflow.test.ts`](../../packages/workflow/test/workflow.test.ts) — `covers all 6...` & `pauses at Gate 1, Gate 2, and Gate 3...`；[`workflow.e2e.test.ts`](../../packages/workflow/test/workflow.e2e.test.ts) — `(b) runs simulated 3-gate human approval mode...`；[`cli.test.ts`](../../packages/cli/test/cli.test.ts) — `gate status and gate approve...` |
| `STAGE_EXECUTION_FAILED` | 阶段底层执行器（目录/桥接/编译器）抛出异常并确保释放内部 `LcedaBridge` | [`workflow.test.ts`](../../packages/workflow/test/workflow.test.ts) — `covers all 6...` & `disposes internally created LcedaBridge even when a stage throws` |

### 3.2 `WORKFLOW_STATES` 十一态全覆盖矩阵（11/11）

| 状态序号 | 状态枚举 | 流转触发与产物 | 验证用例 |
| :---: | :--- | :--- | :--- |
| 1 | `INIT` | `initProject` 校验 `wish.yaml` 并初始化 `state.json` | [`workflow.test.ts`](../../packages/workflow/test/workflow.test.ts) — `traverses all 11 WORKFLOW_STATES in --auto mode...` |
| 2 | `SPEC_DRAFT` | `validateSpecStage` 校验 `spec.yaml` + `G001–G008` 并写入 `irHashes.spec` | 同上（`visitedStates` 断言 `=== WORKFLOW_STATES`） |
| 3 | `BOM_LOCKED` | `resolveBomStage` 生成实库 `bom.lock.json` 并暂停等待 Gate 1 | 同上 + `pauses at Gate 1, Gate 2, and Gate 3...` |
| 4 | `GATE1_APPROVED` | `approveGate('gate1')` 记录 `spec`/`bom` 上游 SHA-256 锁 | 同上 + [`workflow.e2e.test.ts`](../../packages/workflow/test/workflow.e2e.test.ts) `(a)` & `(b)` |
| 5 | `SCH_COMPILED` | `compileSchematicStage` 落盘中间态记录 | `visitedStates` 断言全覆盖 |
| 6 | `SCH_VERIFIED` | `compileSchematic` 通过 Gate 2 全部检查并输出原理图 PNG，等待 Gate 2 | 同上 + `pauses at Gate 1, Gate 2, and Gate 3...` |
| 7 | `GATE2_APPROVED` | `approveGate('gate2')` 记录 `spec`/`bom`/`circuit` 上游 SHA-256 锁 | 同上 + [`workflow.e2e.test.ts`](../../packages/workflow/test/workflow.e2e.test.ts) `(a)` & `(b)` |
| 8 | `PCB_COMPILED` | `compilePcbStage` 落盘中间态记录 | `visitedStates` 断言全覆盖 |
| 9 | `PCB_VERIFIED` | `compilePcb` 通过 0 飞线 / 客户端与离线 DRC / 三方网表对账 | `visitedStates` 断言全覆盖 |
| 10 | `DELIVERED` | 制造包（`Gerber.zip`/`BOM.csv`/`CPL.csv`/正反面 PNG/`delivery-report.*`）全部落盘等待 Gate 3 | 同上 + `pauses at Gate 1, Gate 2, and Gate 3...` |
| 11 | `GATE3_APPROVED` | `approveGate('gate3')` 完成全链 4 文件 SHA-256 终审签收 | 同上 + [`workflow.e2e.test.ts`](../../packages/workflow/test/workflow.e2e.test.ts) `(a)` & `(b)` |

### 3.3 四级上游 SHA-256 失效回滚与重跑清理矩阵

| 触发场景 | 修改对象 / 操作 | 期望回滚状态与清除字段 | 验证用例 |
| :--- | :--- | :--- | :--- |
| **Gate 1 签收前篡改** | 在 `BOM_LOCKED` 修改 `spec.yaml` 或 `bom.lock.json` | 抛 `UPSTREAM_HASH_INVALIDATED`，分别回退至 `SPEC_DRAFT` / `BOM_LOCKED` | [`workflow.test.ts`](../../packages/workflow/test/workflow.test.ts) — `detects upstream SHA-256 edits...` (C1/D1) |
| **Gate 2 签收前篡改** | 在 `SCH_VERIFIED` 修改 `circuit.ir.json` | 抛 `UPSTREAM_HASH_INVALIDATED`，回退至 `GATE1_APPROVED` 并保留 `gate1` | 同上 (B1) |
| **Gate 3 签收前篡改** | 在 `DELIVERED` 修改 `pcb.ir.json` | 抛 `UPSTREAM_HASH_INVALIDATED`，回退至 `GATE2_APPROVED` 并保留 `gate1`/`gate2` | 同上 (A1) |
| **全审后修改 `pcb.ir.json`** | 在 `GATE3_APPROVED` 修改 `pcb.ir.json` | `invalidatedGates: ['gate3']`，回退至 `GATE2_APPROVED`，保留原理图产物并清理 PCB 产物 | 同上 (A2) |
| **全审后修改 `circuit.ir.json`** | 在 `GATE3_APPROVED` 修改 `circuit.ir.json` | `invalidatedGates: ['gate2', 'gate3']`，回退至 `GATE1_APPROVED`（同步实机 E2E 验证） | 同上 (B2) + [`workflow.e2e.test.ts`](../../packages/workflow/test/workflow.e2e.test.ts) `(b)` |
| **全审后修改 `bom.lock.json`** | 在 `GATE3_APPROVED` 修改 `bom.lock.json` | `invalidatedGates: ['gate1', 'gate2', 'gate3']`，回退至 `BOM_LOCKED` | 同上 (C2) |
| **全审后 `spec.yaml` 触发围栏失败** | 在 `GATE3_APPROVED` 将 `spec.yaml` 改为 `maxVoltageV: 60` | `evaluateV1Guardrails` 不通过，清除全部 Gate、全部哈希与产物并回退至 `INIT` | 同上 (D2) |
| **从 `GATE3_APPROVED` 重跑阶段** | 分别重跑 `compileSchematicStage` / `compilePcbStage` / `validateSpecStage` | 精确清除受影响下游 Gate（`gate2`/`gate3` 或 `gate3` 或全清）、下游哈希与对应产物 | [`workflow.test.ts`](../../packages/workflow/test/workflow.test.ts) — `clears downstream gates, hashes, and artifacts when re-running stages from GATE3_APPROVED` |

### 3.4 `jlc-wish` CLI 子命令覆盖矩阵（9/9）与 `jlc-wish-mcp` MCP 工具覆盖矩阵（8/8）

| 入口 | 命令 / 工具名 | 覆盖能力与测试断言 | 测试文件 |
| :--- | :--- | :--- | :--- |
| **CLI (`jlc-wish`)** | `init <dir> [--title --prompt --name]` | 校验现有 `wish.yaml`、按参数生成 `wish.yaml`、缺参/缺失报错退出码 `1` | [`cli.test.ts`](../../packages/cli/test/cli.test.ts) |
| **CLI (`jlc-wish`)** | `spec <dir>` | 调用 `validateSpecStage`，失败透传 `GUARDRAIL_FAILED` JSON 错误信封 | [`cli.test.ts`](../../packages/cli/test/cli.test.ts) |
| **CLI (`jlc-wish`)** | `bom resolve <dir>` | 调用 `resolveBomStage`，输出 `partCount` 与 `BOM_LOCKED` 状态 | [`cli.test.ts`](../../packages/cli/test/cli.test.ts) |
| **CLI (`jlc-wish`)** | `gate status <dir>` | 调用 `getStatus`，输出人工可读或 `--json` 状态与失效列表 | [`cli.test.ts`](../../packages/cli/test/cli.test.ts) |
| **CLI (`jlc-wish`)** | `gate approve <1\|2\|3> <dir> [--by]` | 支持 `1`/`2`/`3` 及 `gate1`/`gate2`/`gate3`，非法编号 `INVALID_USAGE`、乱序 `GATE_TRANSITION_DENIED` | [`cli.test.ts`](../../packages/cli/test/cli.test.ts) |
| **CLI (`jlc-wish`)** | `sch compile <dir>` | 调用 `compileSchematicStage`，输出 `roundsUsed` 与 `SCH_VERIFIED` | [`cli.test.ts`](../../packages/cli/test/cli.test.ts) |
| **CLI (`jlc-wish`)** | `pcb compile <dir>` | 调用 `compilePcbStage`，输出 `roundsUsed`、`unroutedRatlines` 与 `DELIVERED` | [`cli.test.ts`](../../packages/cli/test/cli.test.ts) |
| **CLI (`jlc-wish`)** | `run <dir> [--auto]` | 支持交互暂停 (`pausedAtGate: "gate1"`) 与 `--auto` 全自动至 `GATE3_APPROVED` | [`cli.test.ts`](../../packages/cli/test/cli.test.ts) |
| **CLI (`jlc-wish`)** | `audit <eprj3Dir> [--circuit]` | 真实调用 `loadEprj3Project` + `runAllOfflineGates`，覆盖通过、缺文件 `FMT002`、网表失配 `AUDIT_FAILED` 与不存在/非目录 `INVALID_IR_FILE` | [`cli.test.ts`](../../packages/cli/test/cli.test.ts) |
| **CLI 全局** | `--help` / `-h` / `--json` / 退出码 | 验证帮助文本、`stdout`/`stderr` 分离与退出码 `0`/`1` | [`cli.test.ts`](../../packages/cli/test/cli.test.ts) |
| **MCP (`jlc-wish-mcp`)** | `wish_status`、`wish_validate_spec`、`wish_resolve_bom`、`wish_approve_gate`、`wish_compile_sch`、`wish_compile_pcb`、`wish_run`、`wish_audit_eprj3` | `InMemoryTransport` 全部 8 个工具发现与 Schema 校验、全工具端到端调用与 `Uint8Array` 脱敏、真实样本 `wish_audit_eprj3` 5 门禁校验、`isError: true` 结构化错误信封（`WORKSPACE_NOT_INITIALIZED` / `UPSTREAM_HASH_INVALIDATED` / `EPRJ3_NOT_FOUND` / `INVALID_IR_FILE` / Zod 枚举拒绝）、静态扫描保证 `packages/mcp/src` 零 `console.log` 与 `process.stdout` 污染 | [`mcp.test.ts`](../../packages/mcp/test/mcp.test.ts) |

---

## 4. 远端 `mayx` 全量构建、单测与 E2E 实测输出（已脱敏）

### 4.1 8 包构建、类型检查与全量单元测试（19 文件 / 143 用例全绿）

执行命令：
```bash
./scripts/mayx.sh run "pnpm install --frozen-lockfile && pnpm -r build && pnpm -r typecheck && pnpm test:unit"
./scripts/mayx.sh exec "pnpm exec vitest run --exclude '**/*.e2e.test.ts' --reporter=verbose"
```

关键汇总（退出码 `0`，耗时 `22s`；全量 19 个单元测试文件 / 143 个用例全部通过）：
- `pnpm install --frozen-lockfile`: `Lockfile passes supply-chain policies`, `Lockfile is up to date` (`35ms`, `pnpm v12.26.0`, `@modelcontextprotocol/sdk 1.32.2`)
- `pnpm -r build` & `pnpm -r typecheck`: 全部 **8 个工作区包**（`@jlc/ir`, `@jlc/bridge`, `@jlc/eprj3`, `@jlc/catalog`, `@jlc/compiler`, `@jlc/workflow`, `@jlc/cli`, `@jlc/mcp`）编译与严格类型检查全部通过
- `pnpm test:unit`: **19 test files passed (19)**, **143 tests passed (143)** (`5.65s`)：
  - `@jlc/ir`: `units-io.test.ts` (4), `validators.test.ts` (6), `guardrails.test.ts` (16)
  - `@jlc/bridge`: `detector-runner.test.ts` (6), `session-api.test.ts` (10)
  - `@jlc/catalog`: `catalog-resolver.test.ts` (4)
  - `@jlc/eprj3`: `real-sample.test.ts` (2), `line-log.test.ts` (2), `format-gate.test.ts` (13), `erc-gate.test.ts` (9), `layout-lint-gate.test.ts` (10), `pcb-drc-gate.test.ts` (23), `intent-gate.test.ts` (7), `netlist-diff.test.ts` (3)
  - `@jlc/compiler`: `sch-layout.test.ts` (3), `pcb-layout.test.ts` (5)
  - `@jlc/workflow` + `@jlc/cli` + `@jlc/mcp`: `workflow.test.ts` (6), `cli.test.ts` (10), `mcp.test.ts` (4)

### 4.2 M5 单元测试逐用例实测输出（`vitest --reporter=verbose`）

执行命令：
```bash
./scripts/mayx.sh exec "pnpm exec vitest run packages/workflow/test/workflow.test.ts packages/cli/test/cli.test.ts packages/mcp/test/mcp.test.ts --reporter=verbose"
```

实测输出：
```text
 RUN  v3.2.7 <repo-root>

 ✓ packages/cli/test/cli.test.ts > @jlc/cli runCli > supports --help and -h in both human and --json modes 3ms
 ✓ packages/cli/test/cli.test.ts > @jlc/cli runCli > returns exit 1 and JSON error envelope on empty argv, unknown command, or invalid flags 1ms
 ✓ packages/cli/test/cli.test.ts > @jlc/cli runCli > init validates existing wish.yaml, creates wish.yaml with --title/--prompt, and fails when missing 15ms
 ✓ packages/cli/test/cli.test.ts > @jlc/cli runCli > spec validates spec stage and surfaces WorkflowError on failure 2ms
 ✓ packages/cli/test/cli.test.ts > @jlc/cli runCli > bom resolve invokes resolveBomStage and emits JSON envelope 1ms
 ✓ packages/cli/test/cli.test.ts > @jlc/cli runCli > gate status and gate approve <1|2|3> [--by] handle all gate variants and errors 2ms
 ✓ packages/cli/test/cli.test.ts > @jlc/cli runCli > sch compile and pcb compile invoke compiler stages and emit artifacts 1ms
 ✓ packages/cli/test/cli.test.ts > @jlc/cli runCli > run supports interactive pause and --auto resume 1ms
 ✓ packages/cli/test/cli.test.ts > @jlc/cli runCli > audit runs real loadEprj3Project + runAllOfflineGates and handles pass, gate fail, circuit mismatch, and missing dir 10ms
 ✓ packages/cli/test/cli.test.ts > @jlc/cli runCli > emits clean human-readable output on success and error when --json is omitted 1ms
 ✓ packages/mcp/test/mcp.test.ts > @jlc/mcp server > lists all 8 wish_* tools with expected input schemas 18ms
 ✓ packages/mcp/test/mcp.test.ts > @jlc/mcp server > invokes all 8 wish_* tools cleanly and returns structured JSON payloads 23ms
 ✓ packages/mcp/test/mcp.test.ts > @jlc/mcp server > returns isError: true with structured error envelopes on WorkflowError and invalid inputs 7ms
 ✓ packages/mcp/test/mcp.test.ts > @jlc/mcp server > contains zero console.log or stdout writes inside packages/mcp/src 1ms
 ✓ packages/workflow/test/workflow.test.ts > @jlc/workflow unit suite > covers all 6 WORKFLOW_ERROR_CODES and V1 guardrail enforcement 101ms
 ✓ packages/workflow/test/workflow.test.ts > @jlc/workflow unit suite > traverses all 11 WORKFLOW_STATES in --auto mode and cleans up internally created bridge 62ms
 ✓ packages/workflow/test/workflow.test.ts > @jlc/workflow unit suite > pauses at Gate 1, Gate 2, and Gate 3 in interactive mode and resumes cleanly 51ms
 ✓ packages/workflow/test/workflow.test.ts > @jlc/workflow unit suite > detects upstream SHA-256 edits across all 4 IR files both before and after gate approvals 222ms
 ✓ packages/workflow/test/workflow.test.ts > @jlc/workflow unit suite > disposes internally created LcedaBridge even when a stage throws 7ms
 ✓ packages/workflow/test/workflow.test.ts > @jlc/workflow unit suite > clears downstream gates, hashes, and artifacts when re-running stages from GATE3_APPROVED 115ms

 Test Files  3 passed (3)
      Tests  20 passed (20)
   Start at  18:25:00
   Duration  1.37s
```

### 4.3 `bench-01-usbc-ldo` 全链无头端到端（`test:e2e:bench01` 5 套 6 项）、进程清理与磁盘核查

执行命令：
```bash
./scripts/mayx.sh exec 'pnpm test:e2e:bench01 && (pgrep -fa "lceda-pro|Xvfb" || echo "Lingering processes: NONE")'
./scripts/mayx.sh df
```

实测输出摘要（5 个 E2E 文件 / 6 个实机用例全部通过，Vitest `382.41s`，总耗时 `6m25s`，退出码 `0`）：
- `packages/workflow/test/workflow.e2e.test.ts` (**2 passed**, `221,212ms`):
  - `✓ (a) executes --auto workflow end-to-end (INIT -> GATE3_APPROVED) and produces all verified artifacts` (`106,830ms`)
  - `✓ (b) runs simulated 3-gate human approval mode, blocks out-of-order transitions, and rolls back on upstream circuit edit` (`114,380ms`) — 实机依次在 Gate 1 (`BOM_LOCKED`) / Gate 2 (`SCH_VERIFIED`) / Gate 3 (`DELIVERED`) 暂停、拒绝乱序跳转、重新打开持久化 `.eprj3` 编译 PCB 并产出全部验证产物，并在 `GATE3_APPROVED` 修改 `circuit.ir.json` 后自动失效 `['gate2', 'gate3']` 回滚至 `GATE1_APPROVED`
- `packages/compiler/test/pcb-compiler.e2e.test.ts` (**1 passed**, `73,106ms`): `roundsUsed: 1`, `unroutedRatlines: 0`, 客户端 `PCB_Drc.checkDetailed()` 0 错 0 警, `lceda-pro format validate` 0 错, `G1–G5` 全过, `IR↔SCH↔PCB` `32=32=32` 零差异, 11/11 坐标一致, 导出 7 项制造产物
- `packages/compiler/test/sch-compiler.e2e.test.ts` (**1 passed**, `37,982ms`): `roundsUsed: 1`, `G1/G2/G3/G5` 全过, `IR↔SCH` 32/32 零差异, `SCH_Drc` 0 错, 原理图 PNG `424,576` B
- `packages/catalog/test/catalog.e2e.test.ts` (**1 passed**, `28,688ms`): 锁定全部 11 颗器件（8 种物料）真实立创 C 编号与实库引脚几何
- `packages/bridge/test/bridge.e2e.test.ts` (**1 passed**, `19,739ms`): `Xvfb` + `--owner` 无头守护创建空白 `.eprj3`、校验并洁净销毁

进程与磁盘核查输出：
```text
Lingering processes: NONE
=== Local (<local-host>) ===
Filesystem      Size  Used Avail Use% Mounted on
/dev/vda3        49G   38G  9.0G  81% /

=== Remote (mayx) ===
Filesystem      Size  Used Avail Use% Mounted on
/dev/nvme0n1p8   22G  9.1G   12G  44% /
--- Directory Sizes ---
82M	<repo-root>
36K	~/.cache/uv
186M	~/.npm
```
