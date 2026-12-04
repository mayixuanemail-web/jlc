# 里程碑 M3 验收报告（`@jlc/compiler` 原理图编译器与 PNG 导出 — Gate 1–2 闭环）

> 本文档依据 [开发计划](../development-plan.md) 第 4 节与第 6 节 M3 退出标准及 [里程碑验收规范](../../.agents/skills/milestone-acceptance/SKILL.md) 编制，记录 M3 全部源码与测试交付物、`10/10` 错误码全覆盖矩阵、基于真实立创实库固化的 `bench-01-usbc-ldo` 基准链、对 `lceda-pro v4.1.123` 实机行为的适配结论，以及远端 `mayx` Gate 1–2 全绿实测证据（已按公开仓库规范清洗主机名与绝对家目录路径）。

---

## 1. 验收结论摘要

- **里程碑范围**：M3（`packages/compiler` / `@jlc/compiler` 原理图编译器 + 两阶段精确热点正交布线 + 425 KB PNG 导出与 Gate 1–2 自愈闭环；同步落地真库锁定的 `bench-01-usbc-ldo` 全链基准件、[`@jlc/bridge`](../../packages/bridge/src/api/sch.ts) 批量 IPC 与原理图 DRC/PNG 接口、以及 [`@jlc/eprj3`](../../packages/eprj3/src/runner.ts) `schematic` 分阶段门禁与 `.esch2` 继承属性解析修复）
- **验证节点**：远端 `mayx`（Node `v22.23.5` / pnpm `12.26.0` / Vitest `3.2.7` / `lceda-pro v4.1.123` `HALF_OFFLINE`）
- **综合状态**：**全部通过（`pnpm install --frozen-lockfile`、`pnpm -r build`、`pnpm -r typecheck`、`vitest run --reporter=verbose` 18 文件 107/107 用例 100% 通过；`pnpm test:unit` 15/15 104/104 通过；`pnpm test:e2e:bench01` 3/3 实机端到端通过；`10/10` 编译器错误码全覆盖；无任何残留 `lceda-pro`/`Xvfb` 进程）**
- **归档标签**：`m3-accepted`（分支 `main`，已验收归档）

---

## 2. 磁盘交付物清单

### 2.1 `@jlc/compiler`（`packages/compiler`）

| 模块 | 文件 | 职责摘要 |
| :--- | :--- | :--- |
| **包配置** | [`package.json`](../../packages/compiler/package.json)、[`tsconfig.json`](../../packages/compiler/tsconfig.json)、[`tsconfig.typecheck.json`](../../packages/compiler/tsconfig.typecheck.json) | `@jlc/compiler` 工作区包声明（依赖 `@jlc/ir`、`@jlc/eprj3`、`@jlc/bridge`）、严格 `NodeNext` 构建与类型检查 |
| **错误体系** | [`errors.ts`](../../packages/compiler/src/errors.ts) | 导出 `COMPILER_ERROR_CODES`（10 个强类型错误码）与 `CompilerError` |
| **布线后端抽象** | [`router-backend.ts`](../../packages/compiler/src/router-backend.ts) | 定义 `IRouterBackend`、`RouterBackendRequest`/`RouterBackendResult`，预留 M4 `LcedaUltraFastRouter` 与 `SpecctraExternalRouter`（Specctra DSN/SES）插件槽位 |
| **A4 版面与正交出线求解器** | [`sch-layout.ts`](../../packages/compiler/src/sch-layout.ts) | `SAFE_A4_BOUNDS`（避让标题栏 `[459.5,7]..[1160.5,190.5]`）、`planSchematicPlacement`（功能框列排版 + 分组线框与标题）、`planPinConnections`（按 `SCH_SourcePin.getGeometry` 真实引脚坐标规划不穿符号体、不跨未布邻脚出线走廊的正交引出线与电源/地符号朝向避让） |
| **原理图编译闭环器** | [`sch-compiler.ts`](../../packages/compiler/src/sch-compiler.ts) | `assertSchematicPreconditions`、`classifySchDrcViolations`、`isValidPngBytes`、`compileSchematic`（Pass 1 批量落件 → Pass 2 读取真实热点并批量写线/网标/NC → 双屏障持久化同步 → `format validate` + 离线 `G1/G2/G3/G5` + `IR↔SCH` 审计 + 客户端 `SCH_Drc.check` → ≤3 轮边界自愈 → 导出校验 PNG） |
| **包导出与测试** | [`index.ts`](../../packages/compiler/src/index.ts)、[`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts)、[`sch-compiler.e2e.test.ts`](../../packages/compiler/test/sch-compiler.e2e.test.ts) | 导出 `@jlc/compiler` 公共 API；覆盖 10/10 错误码与 `mayx` 实时无头 E2E 闭环验证 |

### 2.2 真库基准夹具、跨包适配与根配置

| 范围 | 文件 | 变更摘要 |
| :--- | :--- | :--- |
| **`bench-01-usbc-ldo` 基准链** | [`bom.lock.json`](../../benchmarks/bench-01-usbc-ldo/bom.lock.json)、[`circuit.ir.json`](../../benchmarks/bench-01-usbc-ldo/circuit.ir.json)、[`pcb.ir.json`](../../benchmarks/bench-01-usbc-ldo/pcb.ir.json) | 经 `mayx` 实机立创库解析生成完整 `bom.lock.json`（8 种器件/11 颗真实引脚与封装包围盒，绑定 `specSha256`）；同步将 `circuit.ir.json` 的 14 脚 USB-C（`A1B12`/`A4B9`/`B4A9`/`B1A12`/`13`/`14` 等）与 4 脚 LDO 全部锚定实库引脚及 `bomSha256`，更新 `pcb.ir.json` 的 `circuitSha256` 构筑完整 SHA-256 真值链 |
| **`@jlc/bridge` 原理图批量与导出扩展** | [`sch.ts`](../../packages/bridge/src/api/sch.ts)、[`project.ts`](../../packages/bridge/src/api/project.ts) | 修正 `AddSourceNetFlagOptions.type` 字段名；新增 `addSourceRectangle`、`addSourceText`、`runSchDrcDetailed`、`exportSchematicPng` 及三大单次 IPC 批处理辅助（`batchAddSourcePass1`、`batchGetSourcePinGeometry`、`batchAddSourceConnections`），将单轮编译 IPC 往返从 ~118 次降至 3 次批量调用；`openProject` 后增加稳定性等待避免重名空白图纸报错 |
| **`@jlc/eprj3` 原理图阶段与属性继承修复** | [`loader.ts`](../../packages/eprj3/src/loader.ts)、[`erc-gate.ts`](../../packages/eprj3/src/gates/erc-gate.ts)、[`netlist-audit.ts`](../../packages/eprj3/src/netlist-audit.ts)、[`runner.ts`](../../packages/eprj3/src/runner.ts)、[`synthetic-project.ts`](../../packages/eprj3/test/helpers/synthetic-project.ts) | 为 `runAllOfflineGates`、`runErcGate` 与 `auditNetlists` 增加 `stage: 'schematic'` / `checkPcbParity: false` / `includePcb: false` 支持以供 Gate 2 仅审计原理图阶段；修复 `.esch2` 实例 `ATTR(value=null)` 不应覆写为 `""` 从而正确继承嵌入 `DEVICE.attributes.Value`（如 `5.1kΩ`/`10uF`/`100nF`/`1k`），同时过滤 `={Value}` 公式占位符 |
| **IR 测试与工作区配置** | [`validators.test.ts`](../../packages/ir/test/validators.test.ts)、[`package.json`](../../package.json)、[`pnpm-lock.yaml`](../../pnpm-lock.yaml) | `validators.test.ts` 直接加载磁盘 `bom.lock.json` 校全链哈希并更新 `A4B9` 引脚；`test:e2e:bench01` 纳入 `sch-compiler.e2e.test.ts`；锁文件已拉回本地并 `--frozen-lockfile` 冻结通过 |

---

## 3. 错误码覆盖矩阵（10/10）与 `lceda-pro v4.1.123` 实机适配发现

经源码枚举校验：`COMPILER_ERROR_CODES`（共 **10** 条），测试覆盖缺失数为 **0**（`Missing in tests: []`）。

### 3.1 `@jlc/compiler` 错误码（10/10）

| 错误码 | 触发边界与语义 | 直接测试文件与断言用例 |
| :--- | :--- | :--- |
| `PRECONDITION_INVALID` | `CircuitIR.bomSha256` 与 `BomLock` 摘要不匹配，或未通过 `validateCircuitAgainstBom` | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — `covers PRECONDITION_INVALID, PART_NOT_IN_BOM, SCH_PLACEMENT_FAILED, SCH_PIN_NOT_FOUND, SCH_WIRING_FAILED, and ROUTER_NOT_IMPLEMENTED` |
| `PART_NOT_IN_BOM` | `CircuitIR` 器件引用了 `BomLock` 中不存在的 `partKey` | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — 同上 |
| `DEVICE_LOOKUP_FAILED` | `LIB_Device.getByLcscIds` 未能返回实机器件元数据 | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — `covers DEVICE_LOOKUP_FAILED, SCH_BARRIER_FAILED, SCH_GATE_FAILED, and SCH_PNG_EXPORT_FAILED via compileSchematic` |
| `SCH_PLACEMENT_FAILED` | 空功能块列表、未知 `blockId` 或原理图布局超出 A4 安全边界 | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — `covers PRECONDITION_INVALID...` |
| `SCH_PIN_NOT_FOUND` | 实机 `SCH_SourcePin.getGeometry` 中找不到 `CircuitIR` 连线或 NC 引脚 | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — 同上 |
| `SCH_WIRING_FAILED` | 引脚被阻塞无法找到无碰撞正交出线方案，或批量写线 IPC 失败 | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — 同上 |
| `SCH_BARRIER_FAILED` | `waitForPersistReady` / `openDocument` / `waitForAllDocsConsistent` / `save` 双屏障超时失败 | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — `covers DEVICE_LOOKUP_FAILED...` |
| `SCH_GATE_FAILED` | 多轮自愈后 `format validate`、离线门禁或客户端 `SCH_Drc` 仍存在错误 | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — 同上 |
| `SCH_PNG_EXPORT_FAILED` | `SCH_ManufactureData.getPngFile` 导出字节损坏或非 PNG 魔数头 | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — 同上 |
| `ROUTER_NOT_IMPLEMENTED` | M3 阶段调用 `LcedaUltraFastRouter` 或 `SpecctraExternalRouter` 预留槽位 | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — `covers PRECONDITION_INVALID...` |

### 3.2 `lceda-pro v4.1.123` 实机探测关键适配结论

1. **批量 IPC 聚合提速**：单颗元件/导线逐次 `session.invoke`（~118 次 CLI 子进程启动）单轮耗时约 105 秒并触发 Vitest 90 秒默认超时；通过 `batchAddSourcePass1` / `batchGetSourcePinGeometry` / `batchAddSourceConnections` 将同页图元操作聚合为 3 次 IPC 调用，E2E 单轮完整编译 + 校验 + PNG 导出稳定缩短至 **~39 秒**（1 轮即过）。
2. **`.esch2` 继承属性 `value: null` 与 `ATTRMATCHCODE` 规避**：落盘立创系统库器件时不显式传入 `properties.Value`（避免触发客户端 `ATTRMATCHCODE` 告警）；实测发现此时编辑器向 `.esch2` 写入 `{"key":"Value","value":null}` 继承占位。修复 `loader.ts` 在遇到 `null` 时不再写成空串 `""` 截断回落，而是保留向下继承 `DEVICE.attributes.Value`（如 `"5.1kΩ"`、`"10uF"`、`"100nF"`、`"1kΩ"`），使 `G5` `I003/I004/I005` 全量精确识别阻容值。
3. **半格点实库引脚与拥挤焊盘出线走廊保护**：立创实库多脚符号（如 `J1` Type-C 16P 位于中心相对 `x=-35`, `y=±55,±45...`）存在 5 单位偏移。`planPinConnections` 保留 `Math.round(pin.x/y)` 精确热点起点并保护未布线同侧邻脚的出线射线通道，配合高处 `Ground` 旗标上折、低处 `Power` 旗标下折，彻底消除相邻引脚标签与旗标箱体碰撞。
4. **独立 `NetLabel` 终结与正确 `NetFlag` 字段**：导线 `addWire` 不设 `net` 字段、改为终点放置 `addNetLabel`（消除端点悬空 `L009`）；`addNetFlag` 使用真实 API 字段 `type: 'Power' | 'Ground'`（而非文档早期描述的 `identification`）。

---

## 4. `bench-01-usbc-ldo` 实机 Gate 2 校验与 PNG 导出实测指标

经 `mayx` 无头 `lceda-pro v4.1.123`（`HALF_OFFLINE`）运行 `compileSchematic` 编译完整 `bench-01-usbc-ldo`（11 颗器件 / 32 个已接+未接引脚 / 3 个功能块线框 / 6 个 No-Connect 标记 / 6 条网络）：

| 校验项 | 验证引擎 | 实测结果 | 详细指标摘要 |
| :--- | :--- | :--- | :--- |
| **自愈轮数** | `@jlc/compiler` | **通过（第 1 轮直过）** | `roundsUsed: 1` |
| **CLI 格式校验** | `lceda-pro format validate` | **通过** | `ok: true`，`error: 0`（`warning: 1` `COMPANION_MISSING` 缺省 CANVAS 提示；`info: 1` `REF_UNVERIFIABLE` 工程内 `META.schematic` 跨文件引用说明） |
| **G1 格式门禁** | `@jlc/eprj3` | **通过** | `ok: true`，`errors: 0`，`warnings: 0` |
| **G2 电气规则检查** | `@jlc/eprj3` (`stage: 'schematic'`) | **通过** | `ok: true`，`errors: 0`，`warnings: 3`（非 PASSIVE 器件 `J1/D1/H1` 默认无 `Value` 警告；`E001–E008` 全部为 0） |
| **G3 原理图版面 Lint** | `@jlc/eprj3` (`L001–L010`) | **通过** | `ok: true`，`errors: 0`，`warnings: 0`（无重影、无越界跨框、无非正交、无穿符号线、无悬空端点、无文本重叠） |
| **G5 设计意图门禁** | `@jlc/eprj3` (`I001–I006`) | **通过** | `ok: true`，`errors: 0`，`warnings: 0`（CC1/CC2 双 5.1kΩ 下拉、LDO/电容去耦、LED 极性与 1kΩ 限流及阻容值范围全部通过） |
| **IR ↔ SCH 网表对账** | `@jlc/eprj3` (`auditNetlists`) | **100% 一致** | `ok: true`，`irPinCount: 32`，`schPinCount: 32`，`diffs: 0` |
| **客户端原理图 DRC** | `SCH_Drc.check(true, false, true)` | **通过** | `passed: true`，`errorCount: 0`（`warningCount: 1` 非致命告警，0 致命/错误） |
| **原理图 PNG 导出** | `SCH_ManufactureData.getPngFile` | **通过** | `bench-01-usbc-ldo.png`，PNG 魔数校验通过，`sizeBytes: 425349`（`~415 KB`，全量构建回归两次运行实测分别产出 `424298` / `425349` 字节） |

> 注：端到端测试会在 `finally` 阶段同步清除远端 `mayx` 上的临时工程目录与临时 PNG 目录，保证磁盘零垃圾；上述指标由 `sch-compiler.e2e.test.ts` 在断言通过后实时打印输出。

---

## 5. 远端 `mayx` 全量测试实测输出（已脱敏）

### 5.1 完整构建、类型检查与全量 Vitest 逐用例输出

执行命令：
```bash
./scripts/mayx.sh run "pnpm install --frozen-lockfile && pnpm -r build && pnpm -r typecheck && pnpm exec vitest run --reporter=verbose"
```

关键输出摘要（18 个测试文件 / 107 个用例全部通过，退出码 `0`，耗时 `80.39s`）：
```text
✓ Lockfile passes supply-chain policies
· Lockfile is up to date, resolution step is skipped

Done in 29ms using pnpm v12.26.0
packages/ir build$ tsc -p tsconfig.json
packages/ir build: Done
packages/bridge build$ tsc -p tsconfig.json
packages/eprj3 build$ tsc -p tsconfig.json
packages/bridge build: Done
packages/catalog build$ tsc -p tsconfig.json
packages/eprj3 build: Done
packages/compiler build$ tsc -p tsconfig.json
packages/catalog build: Done
packages/compiler build: Done
packages/ir typecheck$ tsc -p tsconfig.typecheck.json
packages/ir typecheck: Done
packages/bridge typecheck$ tsc -p tsconfig.typecheck.json
packages/eprj3 typecheck$ tsc -p tsconfig.typecheck.json
packages/bridge typecheck: Done
packages/catalog typecheck$ tsc -p tsconfig.typecheck.json
packages/eprj3 typecheck: Done
packages/compiler typecheck$ tsc -p tsconfig.typecheck.json
packages/catalog typecheck: Done
packages/compiler typecheck: Done

 RUN  v3.2.7 <repo-root>

 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > parses JLCEDA Pro and EasyEDA Pro CLI headers and compares semver cleanly 2ms
 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > throws CLI_NOT_FOUND, CLI_AMBIGUOUS_EDITION, and CLI_VERSION_TOO_OLD appropriately 3ms
 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > assertSupportedMode accepts HALF_OFFLINE/OFFLINE and throws CLI_MODE_UNSUPPORTED for ONLINE 0ms
 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > isolates Chromium stderr GPU noise and detects RUNNER_INVALID_JSON and CLI_ENVELOPE_ERROR 1ms
 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > throws RUNNER_SPAWN_ERROR when executable is missing or times out 108ms
 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > enforces INNER_SOURCE_ERROR and FORMAT_VALIDATE_FAILED on nested envelopes 1ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > loads on-disk bench-01 IR files, verifies SHA-256 chain, and passes all validators 32ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom catches component and block rule violations (CIRCUIT_TOO_MANY_COMPONENTS, DUPLICATE_REF, UNKNOWN_BLOCK_ID, UNKNOWN_PART_KEY) 12ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom catches net and pin rule violations (DUPLICATE_NET_NAME, UNKNOWN_NET_COMPONENT, HALLUCINATED_PIN, PIN_MULTI_NET, DUPLICATE_NET_ENDPOINT) 18ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom catches noConnect rule violations (UNKNOWN_NC_COMPONENT, HALLUCINATED_NC_PIN, NC_PIN_CONNECTED) 13ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom validates all 5 DesignIntentRule kinds (positive & negative: UNKNOWN_INTENT_REF, UNKNOWN_INTENT_NET, HALLUCINATED_INTENT_PIN) 15ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > validates wish.yaml and spec.yaml and passes all V1 guardrails 26ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > populates default manufacturing rules when omitted 1ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G001: rejects non-2-layer boards 8ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G002: rejects >40 components via estimate or BOM sum 25ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G003: rejects AC mains designs 12ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validatePcbAgainstCircuit catches all 8 PCB rule violations 15ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > passes with 0 violations on valid synthetic bench-01 PCB 44ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D001: detects same-layer copper clearance violation between different nets 20ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D002: detects track width below minimum 20ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D003: detects copper too close to or outside board outline 16ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > passes cleanly on valid synthetic bench-01 .eprj3 project 29ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT001: detects invalid or missing .eprj3 manifest 13ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT002: detects missing referenced .esch2/.ecfg/.epcb2 file 13ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT003: detects malformed JSON, missing ||, or record before DOCHEAD 20ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT004: detects missing or spurious trailing pipe delimiter 12ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT005: detects duplicate (ticket, id) within the same embedded doc 9ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > passes cleanly on valid synthetic bench-01 schematic 36ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L001: detects overlapping component symbol bodies 13ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L002: detects component outside sheet frame or straddling functional box 23ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L003: detects non-orthogonal schematic wire segment 15ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > passes with 0 errors and 0 warnings on clean bench-01 project + CircuitIR 35ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E001: detects unconnected pin without No-Connect marker 10ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E002: detects single-pin dangling net 11ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E003: detects schematic netlist mismatch vs CircuitIR 14ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E004: detects duplicate schematic component designator 14ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E005 & E006: detects SCH-missing-in-PCB and PCB-missing-in-SCH components 13ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E007: detects conflicting net labels merged onto the same electrical wire node 11ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > passes cleanly on valid bench-01 project + CircuitIR and supports shunt TVS allowShunt=true 32ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I001: detects reversed polarity when anode is tied to GND (allowShunt omitted) 15ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I002: detects missing power rail decoupling capacitor 19ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I003: detects shared/missing/wrong-value USB-C CC pulldown resistors 13ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I004: detects LED without series current-limiting resistor 10ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I005: detects missing or out-of-range resistor/capacitor values 8ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I006: validates voltage_divider positively and catches wrong ratio/tolerance 15ms
 ✓ packages/eprj3/test/netlist-diff.test.ts > 3-way netlist audit, semantic diff, and full offline suite > passes all 5 offline gates and 3-way netlist audit under 500ms on clean bench-01 project 70ms
 ✓ packages/eprj3/test/netlist-diff.test.ts > 3-way netlist audit, semantic diff, and full offline suite > reports all 5 netlist diff statuses (missing_in_sch, extra_in_sch, missing_in_pcb, extra_in_pcb, mismatch) 21ms
 ✓ packages/eprj3/test/netlist-diff.test.ts > 3-way netlist audit, semantic diff, and full offline suite > computes semantic diff across schematic and PCB snapshots 33ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G004: rejects >48V DC on spec or power rails 41ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "ac_mains" 11ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "high_voltage_isolation" 7ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "rf_antenna" 6ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "bga" 6ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "high_speed_length_match" 11ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "impedance_controlled_diff_pair" 6ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G006: rejects out-of-range board dimensions 14ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G007: rejects manufacturing rules below JLCPCB 2-layer minimums 27ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G008: requires at least one ground power rail 9ms
 ✓ packages/catalog/test/catalog-resolver.test.ts > @jlc/catalog Golden Catalog and live resolver > loads real golden-basic-parts.json without static pinouts and matches all 8 bench-01 roles 31ms
 ✓ packages/catalog/test/catalog-resolver.test.ts > @jlc/catalog Golden Catalog and live resolver > rejects malformed catalog or static pinouts with CATALOG_INVALID_DATA 3ms
 ✓ packages/catalog/test/catalog-resolver.test.ts > @jlc/catalog Golden Catalog and live resolver > covers PART_NOT_FOUND, PART_MISSING_GEOMETRY, PART_DISCONTINUED, and BOM_LOCK_INVALID 19ms
 ✓ packages/catalog/test/catalog-resolver.test.ts > @jlc/catalog Golden Catalog and live resolver > filters C99 community pseudo-parts, prefers Basic over Extended, and resolves all 3 sources 3ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > W001: warns when BOM count sum differs from estimatedComponentCount 9ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E008: detects multiple declared output pins driving the same net 13ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > W001, W002, W003: emits expected ERC warnings without failing ok 18ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L004: detects schematic wire crossing through component symbol body 17ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L005: detects zero-length wire segment 15ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L006 & L007: detects text/netLabel overlap with another label and with symbol body 15ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L008: detects off-grid component origin and wire endpoint 10ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L009: detects dangling wire endpoint 12ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L010: detects overlapping collinear redundant wire segments 14ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT006: detects main document not placed last in container 16ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT007: detects forbidden CANVAS row in DEVICE or SCH doc 17ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT008: detects broken Symbol/Device/Footprint reference 20ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT009: detects schematic LINE referencing missing WIRE group 13ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT010: detects populated PCB missing mandatory empty net ["NET",""] 10ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT011: detects named NET declared after PAD_NET 20ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT012: detects PAD_NET/LINE referencing missing COMPONENT or undeclared NET 8ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D004: detects disconnected multi-pad net (unrouted ratline / missing POURED bridge) 13ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D005: detects missing board outline 24ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D006: detects copper placed on inner layers exceeding 2-layer limit 16ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D007: detects explicit 0 solder mask expansion instead of null inheritance 12ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D008: detects bottom-layer string without mirror=true 15ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D009 & D010: detects drill diameter < 12 mil and annular ring < 4 mil 15ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D011: detects silkscreen overlapping exposed pad on matching side 25ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D012: detects acute trace corner < 45 degrees 20ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D013 & D014: detects PCB component courtyard overlap and out-of-board placement 25ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > protects origin="user" sessions (USER_SESSION_PROTECTED) on closeSession and abortSession 4ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > throws SESSION_OPEN_FAILED on missing sessionId and always destroys session in withSession 2ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > handles DAEMON_LOCK_TIMEOUT for live PID lock and recovers stale dead PID lock 407ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > throws DAEMON_START_FAILED when Xvfb or owner process exits prematurely 2ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > rejects INCOMPLETE_RESULT with DRC_INCOMPLETE_RESULT and wraps API_OPERATION_FAILED cleanly 3ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > falls back cleanly from batchSearchDevices to searchDevices on known v4.1.123 error 2ms
 ✓ packages/eprj3/test/real-sample.test.ts > real lceda-pro v4.1.123 exported .eprj3 fixture > loads the real client fixture cleanly and passes G1 format gate 33ms
 ✓ packages/eprj3/test/real-sample.test.ts > real lceda-pro v4.1.123 exported .eprj3 fixture > round-trips every embedded real container without delimiter or parse defects 15ms
 ✓ packages/compiler/test/sch-layout.test.ts > @jlc/compiler schematic layout planner & error taxonomy > plans grid-aligned A4 schematic placement and collision-free orthogonal wiring for real bench-01 fixtures 37ms
 ✓ packages/compiler/test/sch-layout.test.ts > @jlc/compiler schematic layout planner & error taxonomy > covers PRECONDITION_INVALID, PART_NOT_IN_BOM, SCH_PLACEMENT_FAILED, SCH_PIN_NOT_FOUND, SCH_WIRING_FAILED, and ROUTER_NOT_IMPLEMENTED 6ms
 ✓ packages/compiler/test/sch-layout.test.ts > @jlc/compiler schematic layout planner & error taxonomy > covers DEVICE_LOOKUP_FAILED, SCH_BARRIER_FAILED, SCH_GATE_FAILED, and SCH_PNG_EXPORT_FAILED via compileSchematic 42ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > converts between mm, mil, and schematic units accurately 2ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > snaps values to grid and guards invalid grid steps 1ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > computes identical SHA-256 regardless of object key order while preserving arrays 2ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > hashes and parses JSON files on disk 8ms
 ✓ packages/eprj3/test/line-log.test.ts > V3/V4 line-log parser and serializer > enforces eventual consistency (max ticket, min client tie-breaker, deletions, and mixed clients) 4ms
 ✓ packages/eprj3/test/line-log.test.ts > V3/V4 line-log parser and serializer > tracks DELETE_DOC documents and parses empty files gracefully 0ms
stdout | packages/compiler/test/sch-compiler.e2e.test.ts > @jlc/compiler live headless E2E schematic compiler on mayx > compiles bench-01-usbc-ldo to .eprj3, passes format validate + offline G1/G2/G3/G5 + IR↔SCH + client SCH_Drc, and exports valid PNG
[M3 E2E Gate 2 Metrics] {"roundsUsed":1,"formatValidation":{"ok":true,"summary":{"error":0,"warning":1,"info":1,"byCode":{"COMPANION_MISSING":1,"REF_UNVERIFIABLE":1}}},"gates":[{"gateId":"G1","ok":true,"errors":0,"warnings":0},{"gateId":"G2","ok":true,"errors":0,"warnings":3},{"gateId":"G3","ok":true,"errors":0,"warnings":0},{"gateId":"G5","ok":true,"errors":0,"warnings":0}],"netlistAudit":{"ok":true,"irPinCount":32,"schPinCount":32,"diffs":0},"clientSchDrc":{"passed":true,"errorCount":0,"warningCount":1},"png":{"fileName":"bench-01-usbc-ldo.png","sizeBytes":424298,"sha256":"db368166d9bf4b37c3526269777bac477a4783b52c2594c9ed3f89e629448251"}}

 ✓ packages/compiler/test/sch-compiler.e2e.test.ts > @jlc/compiler live headless E2E schematic compiler on mayx > compiles bench-01-usbc-ldo to .eprj3, passes format validate + offline G1/G2/G3/G5 + IR↔SCH + client SCH_Drc, and exports valid PNG 39114ms
 ✓ packages/bridge/test/bridge.e2e.test.ts > @jlc/bridge live headless E2E on mayx > starts managed Xvfb+owner daemon, creates blank .eprj3 project, runs format validate, and tears down cleanly 55100ms
 ✓ packages/catalog/test/catalog.e2e.test.ts > @jlc/catalog live E2E BOM resolution on mayx > locks all 11 instances (8 unique parts) of bench-01-usbc-ldo with real LCSC IDs and live geometry 79556ms

 Test Files  18 passed (18)
      Tests  107 passed (107)
   Start at  14:31:09
   Duration  80.39s
```

### 5.2 分层脚本、进程清理与磁盘核查

执行命令：
```bash
./scripts/mayx.sh exec 'pnpm test:unit && pnpm test:e2e:bench01 && (pgrep -fa "lceda-pro|Xvfb" || echo "Lingering processes: NONE")'
./scripts/mayx.sh df
```

实测输出：
```text
$ vitest run --exclude '**/*.e2e.test.ts'
 RUN  v3.2.7 <repo-root>
 ... (15 test files: line-log, real-sample, units-io, detector-runner, validators, guardrails, netlist-diff, intent-gate, catalog-resolver, format-gate, erc-gate, layout-lint-gate, pcb-drc-gate, session-api, sch-layout)
 Test Files  15 passed (15)
      Tests  104 passed (104)
   Duration  1.28s

$ vitest run packages/bridge/test/bridge.e2e.test.ts packages/catalog/test/catalog.e2e.test.ts packages/compiler/test/sch-compiler.e2e.test.ts
 RUN  v3.2.7 <repo-root>
stdout | packages/compiler/test/sch-compiler.e2e.test.ts > @jlc/compiler live headless E2E schematic compiler on mayx > compiles bench-01-usbc-ldo to .eprj3, passes format validate + offline G1/G2/G3/G5 + IR↔SCH + client SCH_Drc, and exports valid PNG
[M3 E2E Gate 2 Metrics] {"roundsUsed":1,"formatValidation":{"ok":true,"summary":{"error":0,"warning":1,"info":1,"byCode":{"COMPANION_MISSING":1,"REF_UNVERIFIABLE":1}}},"gates":[{"gateId":"G1","ok":true,"errors":0,"warnings":0},{"gateId":"G2","ok":true,"errors":0,"warnings":3},{"gateId":"G3","ok":true,"errors":0,"warnings":0},{"gateId":"G5","ok":true,"errors":0,"warnings":0}],"netlistAudit":{"ok":true,"irPinCount":32,"schPinCount":32,"diffs":0},"clientSchDrc":{"passed":true,"errorCount":0,"warningCount":1},"png":{"fileName":"bench-01-usbc-ldo.png","sizeBytes":425349,"sha256":"6be72fc9f985e8995e67bf516fe185152d13f95f3a0a7d5b4d4b9b3d52371f7f"}}

 ✓ packages/compiler/test/sch-compiler.e2e.test.ts (1 test) 39067ms
 ✓ packages/catalog/test/catalog.e2e.test.ts (1 test) 64036ms
 ✓ packages/bridge/test/bridge.e2e.test.ts (1 test) 78523ms

 Test Files  3 passed (3)
      Tests  3 passed (3)
   Duration  78.98s

Lingering processes: NONE

=== Local (<local-host>) ===
/dev/vda3        49G   38G  9.4G  80% /
=== Remote (mayx) ===
/dev/nvme0n1p8   22G  9.1G   12G  44% /
<repo-root>: 61M | <uv-cache>: 36K | <npm-cache>: 186M
```
