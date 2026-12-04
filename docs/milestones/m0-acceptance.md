# 里程碑 M0 验收报告（Monorepo 基座与 `@jlc/ir` 声明式契约）

> 本文档依据 [开发计划](../development-plan.md) 第 4 节与第 6 节 M0 退出标准编制，记录 M0 全部交付物、32 条规则测试覆盖矩阵及在远端 `mayx` 算力节点实测通过的完整命令输出（已按公开仓库脱敏规范清洗主机名与绝对家目录路径）。

---

## 1. 验收结论与前次驳回项闭环说明

- **里程碑范围**：M0（`pnpm` Monorepo 基座、`@jlc/ir` 声明式契约与 V1 安全围栏、`bench-01-usbc-ldo` 基准夹具）
- **验证节点**：远端 `mayx`（Node `v22.23.5` / pnpm `12.26.0` / Vitest `3.2.7`）
- **综合状态**：**全部通过（`pnpm install --frozen-lockfile`、`pnpm -r build`、`pnpm -r typecheck`、`vitest run --reporter=verbose` 3 个测试文件 26 个用例 100% 通过）**
- **归档标签**：`m0-accepted`（分支 `main`，已验收归档）

| 前次驳回项 | 整改措施 | 验证状态 |
| :--- | :--- | :--- |
| **1. 基准夹具不完整** | 补齐 [`circuit.ir.json`](../../benchmarks/bench-01-usbc-ldo/circuit.ir.json) 与 [`pcb.ir.json`](../../benchmarks/bench-01-usbc-ldo/pcb.ir.json)，与 [`wish.yaml`](../../benchmarks/bench-01-usbc-ldo/wish.yaml) 和 [`spec.yaml`](../../benchmarks/bench-01-usbc-ldo/spec.yaml) 构成完整 4 文件链及 SHA-256 校验闭环 | **已闭环**（`validators.test.ts` 直接读盘加载并校验 SHA-256 链） |
| **2. 校验器测试覆盖缺口** | 补齐 `UNKNOWN_NET_COMPONENT`、`DUPLICATE_NET_NAME`、`UNKNOWN_NC_COMPONENT`、`UNKNOWN_ANCHOR_REF` 与 `voltage_divider` 独立正反向用例，及负压导轨 `G004` 测试，达成 32/32 规则码与 5/5 意图类型全覆盖 | **已闭环**（见第 3 节逐条覆盖矩阵） |
| **3. 验收证据形式薄弱** | 建立本独立验收记录文档，留存 `mayx` 在线复验的完整命令序列、逐用例 verbose 测试输出、磁盘占用及隐私审计结果 | **已闭环**（见第 4 节实测记录） |

---

## 2. 交付物与 `bench-01-usbc-ldo` 基准夹具清单

### 2.1 工作区与 `@jlc/ir` 包文件

| 类别 | 文件 | 职责摘要 |
| :--- | :--- | :--- |
| **工作区基座** | [`package.json`](../../package.json)、[`pnpm-workspace.yaml`](../../pnpm-workspace.yaml)、[`pnpm-lock.yaml`](../../pnpm-lock.yaml)、[`tsconfig.base.json`](../../tsconfig.base.json)、[`vitest.config.ts`](../../vitest.config.ts) | `pnpm 12` Monorepo（含 `esbuild` `allowBuilds` 授权）、严格 `NodeNext` TS 基线与 Vitest 配置 |
| **单位与 IO** | [`units.ts`](../../packages/ir/src/units.ts)、[`io.ts`](../../packages/ir/src/io.ts) | `mm` / `mil` / `SCH` 坐标单位换算、栅格吸附、YAML/JSON 解析、按键序无关 `canonicalJsonStringify` 与 SHA-256 |
| **IR Schema** | [`common.ts`](../../packages/ir/src/schemas/common.ts)、[`wish.ts`](../../packages/ir/src/schemas/wish.ts)、[`spec.ts`](../../packages/ir/src/schemas/spec.ts)、[`bom-lock.ts`](../../packages/ir/src/schemas/bom-lock.ts)、[`circuit-ir.ts`](../../packages/ir/src/schemas/circuit-ir.ts)、[`pcb-ir.ts`](../../packages/ir/src/schemas/pcb-ir.ts)、[`reports.ts`](../../packages/ir/src/schemas/reports.ts) | 4 套声明式 IR、BOM 锁定结构与门禁/审计/交付报告强类型 Zod Schema |
| **围栏与校验器** | [`guardrails.ts`](../../packages/ir/src/guardrails.ts)、[`validators.ts`](../../packages/ir/src/validators.ts)、[`index.ts`](../../packages/ir/src/index.ts) | `evaluateV1Guardrails()`（9 条规则）、`validateCircuitAgainstBom()`（15 条规则）、`validatePcbAgainstCircuit()`（8 条规则） |

### 2.2 `benchmarks/bench-01-usbc-ldo/` 基准夹具 4 文件完整性

| 文件 | 校验 Schema | SHA-256 关联验证 | 说明 |
| :--- | :--- | :--- | :--- |
| [`wish.yaml`](../../benchmarks/bench-01-usbc-ldo/wish.yaml) | `WishInputSchema` | — | USB-C 5V→3.3V LDO 电源模块自然语言许愿与约束 |
| [`spec.yaml`](../../benchmarks/bench-01-usbc-ldo/spec.yaml) | `HardwareSpecSchema` + `evaluateV1Guardrails` | `specSha256 = 59d5b00b...aa3ab6` | 2 层 `35×22 mm`，11 颗器件，≤5.5V DC，2× M2.2 安装孔 |
| [`circuit.ir.json`](../../benchmarks/bench-01-usbc-ldo/circuit.ir.json) | `CircuitIRSchema` + `validateCircuitAgainstBom` | `bomSha256 = a04f0ce6...bd64e6`（锚定 M0 种子 BOM）；自身 `circuitSha256 = 8beb45f6...21e603` | 3 功能块、11 器件、6 网络、2 NC、5 设计意图（注释：器件引脚为 M0 种子映射，将在 M2 对接 `lceda-pro` 实库回读替换） |
| [`pcb.ir.json`](../../benchmarks/bench-01-usbc-ldo/pcb.ir.json) | `PcbIRSchema` + `validatePcbAgainstCircuit` | `circuitSha256 = 8beb45f6...21e603` | `board` 与 `spec.yaml` 全等，含 11 条布局规则、2 个网络类（`PWR` 20 mil / `SIG` 8 mil）与底层 `GND` 铺铜定义 |

---

## 3. 32 条校验规则与 5 类设计意图覆盖矩阵

### 3.1 V1 安全围栏（`packages/ir/src/guardrails.ts` — 9/9 全覆盖）

| 规则码 | 语义 | 对应测试文件与用例 |
| :--- | :--- | :--- |
| `G001` | 非 2 层板拦截 | [`guardrails.test.ts`](../../packages/ir/test/guardrails.test.ts) — `G001: rejects non-2-layer boards` |
| `G002` | 估算或 BOM 总器件数 > 40 拦截 | [`guardrails.test.ts`](../../packages/ir/test/guardrails.test.ts) — `G002: rejects >40 components via estimate or BOM sum` |
| `G003` | AC 市电设计硬拦截 | [`guardrails.test.ts`](../../packages/ir/test/guardrails.test.ts) — `G003: rejects AC mains designs` |
| `G004` | >48V DC（含正/负/峰值电压）拦截 | [`guardrails.test.ts`](../../packages/ir/test/guardrails.test.ts) — `G004: rejects >48V DC on spec or power rails` |
| `G005` | 6 类禁用领域标签全覆盖拦截 | [`guardrails.test.ts`](../../packages/ir/test/guardrails.test.ts) — `G005: rejects forbidden feature tag "..."`（6 个参数化用例） |
| `G006` | 板框尺寸越界（`<10mm` 或 `>150mm`）拦截 | [`guardrails.test.ts`](../../packages/ir/test/guardrails.test.ts) — `G006: rejects out-of-range board dimensions` |
| `G007` | 低于嘉立创 2 层工艺底线拦截（5 项参数全测） | [`guardrails.test.ts`](../../packages/ir/test/guardrails.test.ts) — `G007: rejects manufacturing rules below JLCPCB 2-layer minimums` |
| `G008` | 缺失参考地网络（`source="ground"`）拦截 | [`guardrails.test.ts`](../../packages/ir/test/guardrails.test.ts) — `G008: requires at least one ground power rail` |
| `W001` | BOM 总数与估算器件数不一致告警 | [`guardrails.test.ts`](../../packages/ir/test/guardrails.test.ts) — `W001: warns when BOM count sum differs from estimatedComponentCount` |

### 3.2 `validateCircuitAgainstBom`（`packages/ir/src/validators.ts` — 15/15 全覆盖）

| 规则码 | 语义 | 对应测试用例（[`validators.test.ts`](../../packages/ir/test/validators.test.ts)） |
| :--- | :--- | :--- |
| `CIRCUIT_TOO_MANY_COMPONENTS` | 器件总数 > 40 | `validateCircuitAgainstBom catches component and block rule violations (...)` |
| `DUPLICATE_REF` | 器件位号重复 | 同上 |
| `UNKNOWN_BLOCK_ID` | 引用不存在的功能块 ID | 同上 |
| `UNKNOWN_PART_KEY` | 引用未锁定的 `partKey` | 同上 |
| `DUPLICATE_NET_NAME` | 重名网络 | `validateCircuitAgainstBom catches net and pin rule violations (...)` |
| `UNKNOWN_NET_COMPONENT` | 网络端点引用未知器件 | 同上 |
| `HALLUCINATED_PIN` | 网络端点引用不存在引脚 | 同上 |
| `PIN_MULTI_NET` | 同一引脚接入多个网络 | 同上 |
| `DUPLICATE_NET_ENDPOINT` | 同一引脚在同一网络重复声明 | 同上 |
| `UNKNOWN_NC_COMPONENT` | `noConnect` 引用未知器件 | `validateCircuitAgainstBom catches noConnect rule violations (...)` |
| `HALLUCINATED_NC_PIN` | `noConnect` 引用不存在引脚 | 同上 |
| `NC_PIN_CONNECTED` | `noConnect` 引脚同时接入网络 | 同上 |
| `UNKNOWN_INTENT_REF` | 设计意图引用未知器件 | `validateCircuitAgainstBom validates all 5 DesignIntentRule kinds (...)` |
| `UNKNOWN_INTENT_NET` | 设计意图引用未知网络 | 同上 |
| `HALLUCINATED_INTENT_PIN` | 设计意图引用不存在引脚 | 同上 |

- **5 类 `DesignIntentRule` 全覆盖**：`polarity`、`decoupling`、`usbc_cc_pulldown`、`led_current_limit`（来自真实 [`circuit.ir.json`](../../benchmarks/bench-01-usbc-ldo/circuit.ir.json) 正向通过）与 `voltage_divider`（独立正反向测试），合计 5/5 均有正向与反向断言。

### 3.3 `validatePcbAgainstCircuit`（`packages/ir/src/validators.ts` — 8/8 全覆盖）

| 规则码 | 语义 | 对应测试用例（[`validators.test.ts`](../../packages/ir/test/validators.test.ts)） |
| :--- | :--- | :--- |
| `INVALID_PCB_LAYERS` | 非 2 层 PCB | `validatePcbAgainstCircuit catches all 8 PCB rule violations` |
| `UNKNOWN_PCB_COMPONENT` | 布局引用未知电路器件 | 同上 |
| `DUPLICATE_PLACEMENT` | 重复布局规则 | 同上 |
| `UNKNOWN_ANCHOR_REF` | 相对布局锚点不在电路中 | 同上 |
| `UNPLACED_ANCHOR_REF` | 锚点在电路中但未配置布局 | 同上 |
| `PLACEMENT_CYCLE` | 相对布局循环依赖（自环、二元环、三元环） | 同上 |
| `UNKNOWN_NETCLASS_NET` | 网络类引用未知网络 | 同上 |
| `UNKNOWN_POUR_NET` | 铺铜引用未知网络 | 同上 |

---

## 4. `mayx` 复验命令与实测输出留存

执行命令 1（同步 + 锁定依赖检查 + 全量编译 + 类型检查 + 测试）：
```bash
./scripts/mayx.sh run "pnpm install --frozen-lockfile && pnpm -r build && pnpm -r typecheck && pnpm test -- --reporter=verbose"
```
退出码：`0`。关键输出：
```text
✓ Lockfile passes supply-chain policies
· Lockfile is up to date, resolution step is skipped

Done in 29ms using pnpm v12.26.0
$ tsc -p tsconfig.json
$ tsc -p tsconfig.typecheck.json
```

执行命令 2（逐用例 verbose 输出）：
```bash
./scripts/mayx.sh exec "pnpm exec vitest run --reporter=verbose"
```
退出码：`0`。完整测试结果：
```text
 RUN  v3.2.7 ~/jlc

 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > converts between mm, mil, and schematic units accurately 1ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > snaps values to grid and guards invalid grid steps 1ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > computes identical SHA-256 regardless of object key order while preserving arrays 1ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > hashes and parses JSON files on disk 4ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > loads on-disk bench-01 IR files, verifies SHA-256 chain, and passes all validators 21ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom catches component and block rule violations (CIRCUIT_TOO_MANY_COMPONENTS, DUPLICATE_REF, UNKNOWN_BLOCK_ID, UNKNOWN_PART_KEY) 7ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom catches net and pin rule violations (DUPLICATE_NET_NAME, UNKNOWN_NET_COMPONENT, HALLUCINATED_PIN, PIN_MULTI_NET, DUPLICATE_NET_ENDPOINT) 7ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom catches noConnect rule violations (UNKNOWN_NC_COMPONENT, HALLUCINATED_NC_PIN, NC_PIN_CONNECTED) 7ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom validates all 5 DesignIntentRule kinds (positive & negative: UNKNOWN_INTENT_REF, UNKNOWN_INTENT_NET, HALLUCINATED_INTENT_PIN) 8ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validatePcbAgainstCircuit catches all 8 PCB rule violations 7ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > validates wish.yaml and spec.yaml and passes all V1 guardrails 18ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > populates default manufacturing rules when omitted 1ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G001: rejects non-2-layer boards 6ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G002: rejects >40 components via estimate or BOM sum 9ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G003: rejects AC mains designs 5ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G004: rejects >48V DC on spec or power rails 16ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "ac_mains" 4ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "high_voltage_isolation" 3ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "rf_antenna" 3ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "bga" 3ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "high_speed_length_match" 4ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "impedance_controlled_diff_pair" 3ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G006: rejects out-of-range board dimensions 6ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G007: rejects manufacturing rules below JLCPCB 2-layer minimums 12ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G008: requires at least one ground power rail 2ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > W001: warns when BOM count sum differs from estimatedComponentCount 2ms

 Test Files  3 passed (3)
      Tests  26 passed (26)
   Start at  11:38:50
   Duration  609ms
```

执行命令 3（双端磁盘巡检）：
```bash
./scripts/mayx.sh df
```
输出摘要：本机 `/` 49G（可用 `9.5G`，80%）；`mayx` `/` 22G（可用 `12G`，44%；`~/jlc` `59M`）。
