# 里程碑 M1 验收报告（`@jlc/eprj3` 静态读写引擎与五道离线门禁）

> 本文档依据 [开发计划](../development-plan.md) 第 4 节与第 6 节 M1 退出标准及 [里程碑验收规范](../../.agents/skills/milestone-acceptance/SKILL.md) 编制，记录 M1 全部源码、实测客户端 `.eprj3` 样本、53 条离线规则 1:1 测试覆盖矩阵及在远端 `mayx` 实测全绿结果（已按公开仓库规范清洗主机名与绝对家目录路径）。

---

## 1. 验收结论摘要

- **里程碑范围**：M1（`packages/eprj3` / `@jlc/eprj3` — V3/V4 行式日志解析与序列化、几何与工程单位引擎、`.eprj3` 语义装载器、G1–G5 五道离线门禁、三方网表对账、语义 Diff）
- **验证节点**：远端 `mayx`（Node `v22.23.5` / pnpm `12.26.0` / Vitest `3.2.7` / `lceda-pro v4.1.123`）
- **综合状态**：**全部通过（`pnpm install --frozen-lockfile`、`pnpm -r build`、`pnpm -r typecheck`、`vitest run --reporter=verbose` 11 个测试文件 85 个用例 100% 通过，其中 `@jlc/ir` 26/26、`@jlc/eprj3` 59/59；53/53 规则码全覆盖；无残留 `lceda-pro`/`Xvfb` 进程）**
- **归档标签**：`m1-accepted`（分支 `main`，已验收归档）

---

## 2. 磁盘交付物清单

### 2.1 `@jlc/eprj3` 核心源码与配置

| 模块 | 文件 | 职责摘要 |
| :--- | :--- | :--- |
| **包配置** | [`package.json`](../../packages/eprj3/package.json)、[`tsconfig.json`](../../packages/eprj3/tsconfig.json)、[`tsconfig.typecheck.json`](../../packages/eprj3/tsconfig.typecheck.json)、[`pnpm-lock.yaml`](../../pnpm-lock.yaml) | `@jlc/eprj3` 工作区包声明（依赖 `@jlc/ir`）、严格 `NodeNext` 构建与类型检查 |
| **行式日志引擎** | [`line-log.ts`](../../packages/eprj3/src/line-log.ts) | `parseLineLog`、`resolveEmbeddedDoc`、`serializeLineLog`（校验 `||`、末行无 `|`、`(client, ticket, id)` 唯一性、按最大 `ticket` / 最小 `client` 最终一致性归并、`||""` 与 `|||` 删除语义、`DELETE_DOC`） |
| **几何与工程值引擎** | [`geometry.ts`](../../packages/eprj3/src/geometry.ts) | `CANVAS` 白名单与层编号、`decodeSinglePolygon`/`decodeComplexPolygon`（精确处理 `["R", x, y, w, h, rot, r]` 左上角 `-y` 延伸）、旋转变换、线段/AABB/多边形距离与内角计算、工程阻容值解析（`5k1`/`100nF`/`10µF` 等） |
| **语义模型与装载器** | [`model.ts`](../../packages/eprj3/src/model.ts)、[`loader.ts`](../../packages/eprj3/src/loader.ts) | `loadEprj3Project` 装载 `.eprj3`、`.esch2`、`.ecfg`、可选 `.evar`、`.epcb2`、`.epan2`，解析内嵌 `SYMBOL`/`DEVICE`/`FOOTPRINT`，求取原理图并查集连通网表（含 `NetFlag`/`NetPort`/`NET` 标签）与 PCB 焊盘/走线/过孔/`POURED` 铜皮拓扑 |
| **五道离线门禁** | [`format-gate.ts`](../../packages/eprj3/src/gates/format-gate.ts)、[`erc-gate.ts`](../../packages/eprj3/src/gates/erc-gate.ts)、[`layout-lint-gate.ts`](../../packages/eprj3/src/gates/layout-lint-gate.ts)、[`pcb-drc-gate.ts`](../../packages/eprj3/src/gates/pcb-drc-gate.ts)、[`intent-gate.ts`](../../packages/eprj3/src/gates/intent-gate.ts) | G1 格式（`FMT001–FMT012`）、G2 电气 ERC（`E001–E008`, `W001–W003`）、G3 原理图版面（`L001–L010`）、G4 离线 PCB DRC（`D001–D014`）、G5 设计意图（`I001–I006`），共 53 条显式规则 |
| **网表对账、Diff 与套件** | [`netlist-audit.ts`](../../packages/eprj3/src/netlist-audit.ts)、[`diff.ts`](../../packages/eprj3/src/diff.ts)、[`runner.ts`](../../packages/eprj3/src/runner.ts)、[`index.ts`](../../packages/eprj3/src/index.ts) | `auditNetlists`（`IR↔SCH↔PCB` 三方逐脚审计）、`diffEprj3Projects`（原理图/PCB 语义 Diff）、`runAllOfflineGates`（`< 50 ms` 级全套件运行） |

### 2.2 实测 `lceda-pro v4.1.123` 导出 `.eprj3` 样本与测试夹具

- 真实客户端样本目录：[`packages/eprj3/test/fixtures/real-lceda-sample/`](../../packages/eprj3/test/fixtures/real-lceda-sample/real-lceda-sample.eprj3)（包含 `real-lceda-sample.eprj3`、`sch/Schematic1/{P1.esch2,Schematic1.ecfg}`、`sch/Schematic1_1/{P1.esch2,Schematic1_1.ecfg}`、`pcb/{PCB1.epcb2,PCB2.epcb2}`、`panel/Panel1.epan2`）。
- 客户端离线校验工具 `lceda-pro format validate` 实测结果：`P1.esch2`（两份）、`Schematic1.ecfg`、`Schematic1_1.ecfg`、`Panel1.epan2`、`PCB1.epcb2` 均返回 `ok: true`、`value.ok: true`（`error: 0`）；同时证实真实客户端空板未生成 `.evar`、`P1.esch2` 含 `|||` 删除行及 `docType:20` 图框符号，静态引擎已全部原生兼容。
- 合成基准工程助手：[`synthetic-project.ts`](../../packages/eprj3/test/helpers/synthetic-project.ts)（精确对应 [`benchmarks/bench-01-usbc-ldo/circuit.ir.json`](../../benchmarks/bench-01-usbc-ldo/circuit.ir.json)，在 G1–G5 五道门禁与三方网表对账全绿的前提下，于 `46 ms` 内完成全部检查）。

---

## 3. 53 条规则与核心能力 1:1 测试覆盖矩阵

经源码正则枚举校验：`packages/eprj3/src` 共声明 **53** 条规则码（`FMT001–FMT012` 12 条、`E001–E008` + `W001–W003` 11 条、`L001–L010` 10 条、`D001–D014` 14 条、`I001–I006` 6 条），缺失用例数为 **0**（`Missing in tests: []`）。

### 3.1 G1 格式门禁（[`format-gate.test.ts`](../../packages/eprj3/test/format-gate.test.ts) — 12/12）

| 规则码 | 语义 | 直接测试断言 |
| :--- | :--- | :--- |
| `FMT001` | `.eprj3` 清单缺失或格式字段非法 | `FMT001: detects invalid or missing .eprj3 manifest` |
| `FMT002` | 清单引用的 `.esch2`/`.ecfg`/`.epcb2` 缺失 | `FMT002: detects missing referenced .esch2/.ecfg/.epcb2 file` |
| `FMT003` | 坏 JSON、缺 `||` 分隔或 `DOCHEAD` 前出现记录 | `FMT003: detects malformed JSON, missing \|\|, or record before DOCHEAD` |
| `FMT004` | 非末行缺 `|` 或末行多出 `|` | `FMT004: detects missing or spurious trailing pipe delimiter` |
| `FMT005` | 同文档同客户端重复 `(ticket, id)` | `FMT005: detects duplicate (ticket, id) within the same embedded doc` |
| `FMT006` | 主文档（`SCH_PAGE`/`PCB`/`PANEL`）未置于容器末尾 | `FMT006: detects main document not placed last in container` |
| `FMT007` | 非允许文档类型出现 `CANVAS` 行 | `FMT007: detects forbidden CANVAS row in DEVICE or SCH doc` |
| `FMT008` | 断裂的内嵌 `SYMBOL`/`DEVICE`/`FOOTPRINT` 引用 | `FMT008: detects broken Symbol/Device/Footprint reference` |
| `FMT009` | 原理图 `LINE.lineGroup` 指向不存在的 `WIRE` | `FMT009: detects schematic LINE referencing missing WIRE group` |
| `FMT010` | 非空 PCB 缺失强制空网络 `["NET",""]` | `FMT010: detects populated PCB missing mandatory empty net ["NET",""]` |
| `FMT011` | 命名 `NET` 声明于 `PAD_NET` 之后 | `FMT011: detects named NET declared after PAD_NET` |
| `FMT012` | `PAD_NET`/`LINE`/`VIA`/`POUR` 引用缺失元件或未声明网络 | `FMT012: detects PAD_NET/LINE referencing missing COMPONENT or undeclared NET` |

### 3.2 G2 电气规则门禁 ERC（[`erc-gate.test.ts`](../../packages/eprj3/test/erc-gate.test.ts) — 11/11）

| 规则码 | 级别 | 语义 | 直接测试断言 |
| :--- | :--- | :--- | :--- |
| `E001` | error | 非 NC 引脚未连接 | `E001: detects unconnected pin without No-Connect marker` |
| `E002` | error | 单脚悬空网络 | `E002: detects single-pin dangling net` |
| `E003` | error | 原理图网表与 `CircuitIR` 设计意图不一致 | `E003: detects schematic netlist mismatch vs CircuitIR` |
| `E004` | error | 原理图元件位号重复 | `E004: detects duplicate schematic component designator` |
| `E005` | error | 原理图器件在 PCB 中缺失 | `E005 & E006: detects SCH-missing-in-PCB and PCB-missing-in-SCH components` |
| `E006` | error | PCB 器件在原理图中缺失 | 同上 |
| `E007` | error | 冲突网络标签并入同一物理导线段 | `E007: detects conflicting net labels merged onto the same electrical wire node` |
| `E008` | error | 多个已声明 `output` 引脚驱动同一网络 | `E008: detects multiple declared output pins driving the same net` |
| `W001` | warning | 未命名网络自动分配 `N$*` | `W001, W002, W003: emits expected ERC warnings without failing ok` |
| `W002` | warning | 器件缺少显式 `Value` 属性 | 同上 |
| `W003` | warning | `power` 引脚接入非电源命名网络 | 同上 |

### 3.3 G3 原理图版面门禁（[`layout-lint-gate.test.ts`](../../packages/eprj3/test/layout-lint-gate.test.ts) — 10/10）

| 规则码 | 语义 | 直接测试断言 |
| :--- | :--- | :--- |
| `L001` | 符号本体包围盒重叠 | `L001: detects overlapping component symbol bodies` |
| `L002` | 器件超出图框或跨骑功能框 | `L002: detects component outside sheet frame or straddling functional box` |
| `L003` | 非正交斜线导线 | `L003: detects non-orthogonal schematic wire segment` |
| `L004` | 导线穿过符号本体内部 | `L004: detects schematic wire crossing through component symbol body` |
| `L005` | 零长度导线 | `L005: detects zero-length wire segment` |
| `L006` | 文本或网络标签相互重叠 | `L006 & L007: detects text/netLabel overlap with another label and with symbol body` |
| `L007` | 文本或网络标签与符号本体重叠 | 同上 |
| `L008` | 器件原点或导线端点偏离 10 mil 整数栅格 | `L008: detects off-grid component origin and wire endpoint` |
| `L009` | 悬空未端接的导线端点 | `L009: detects dangling wire endpoint` |
| `L010` | 共线重叠的冗余导线 | `L010: detects overlapping collinear redundant wire segments` |

### 3.4 G4 离线 PCB DRC/DFM 门禁（[`pcb-drc-gate.test.ts`](../../packages/eprj3/test/pcb-drc-gate.test.ts) — 14/14）

| 规则码 | 语义 | 直接测试断言 |
| :--- | :--- | :--- |
| `D001` | 同层不同网络铜皮间距不足（`< 6 mil`） | `D001: detects same-layer copper clearance violation between different nets` |
| `D002` | 走线宽度低于最小线宽（`< 6 mil`） | `D002: detects track width below minimum` |
| `D003` | 铜箔越出板框或距板边不足（`< 12 mil`） | `D003: detects copper too close to or outside board outline` |
| `D004` | 多焊盘网络未完全连通（含过孔与 `POURED` 铜皮图连通校验） | `D004: detects disconnected multi-pad net (unrouted ratline / missing POURED bridge)` |
| `D005` | 缺失或无效板框 | `D005: detects missing board outline` |
| `D006` | 2 层板规范下在内层放置铜箔 | `D006: detects copper placed on inner layers exceeding 2-layer limit` |
| `D007` | 焊盘/过孔阻焊外扩误填 `0` 而非 `null` 规则继承 | `D007: detects explicit 0 solder mask expansion instead of null inheritance` |
| `D008` | 底层文字/丝印未置 `mirror: true` | `D008: detects bottom-layer string without mirror=true` |
| `D009` | 过孔或通孔焊盘钻孔小于 `12 mil` | `D009 & D010: detects drill diameter < 12 mil and annular ring < 4 mil` |
| `D010` | 过孔或通孔焊盘孔环小于 `4 mil` | 同上 |
| `D011` | 同侧丝印压焊盘 | `D011: detects silkscreen overlapping exposed pad on matching side` |
| `D012` | 同网同层走线出现 `< 45°` 锐角 | `D012: detects acute trace corner < 45 degrees` |
| `D013` | 同侧器件体包围盒重叠 | `D013 & D014: detects PCB component courtyard overlap and out-of-board placement` |
| `D014` | 器件体超出板框边界 | 同上 |

### 3.5 G5 设计意图门禁与扩展能力（[`intent-gate.test.ts`](../../packages/eprj3/test/intent-gate.test.ts)、[`line-log.test.ts`](../../packages/eprj3/test/line-log.test.ts)、[`real-sample.test.ts`](../../packages/eprj3/test/real-sample.test.ts)、[`netlist-diff.test.ts`](../../packages/eprj3/test/netlist-diff.test.ts)）

| 能力 / 规则码 | 语义 | 直接测试断言 |
| :--- | :--- | :--- |
| `I001` | 极性防反接（并验证 `allowShunt: true` 保护 TVS 放行） | `passes cleanly ... and supports shunt TVS allowShunt=true`；`I001: detects reversed polarity...` |
| `I002` | 电源去耦电容跨接缺失 | `I002: detects missing power rail decoupling capacitor` |
| `I003` | USB-C CC1/CC2 独立 5.1kΩ 下拉校验 | `I003: detects shared/missing/wrong-value USB-C CC pulldown resistors` |
| `I004` | LED 串联限流电阻校验 | `I004: detects LED without series current-limiting resistor` |
| `I005` | 阻容工程值解析与范围校验 | `I005: detects missing or out-of-range resistor/capacitor values` |
| `I006` | 分压器拓扑与分压比容差校验 | `I006: validates voltage_divider positively and catches wrong ratio/tolerance` |
| 三方网表对账 | `missing_in_sch`、`extra_in_sch`、`missing_in_pcb`、`extra_in_pcb`、`mismatch` 全 5 态 | `reports all 5 netlist diff statuses (...)` |
| 语义 Diff | SCH/PCB 器件增删改、网络拓扑与走线数差值 | `computes semantic diff across schematic and PCB snapshots` |
| 真实样本与行日志 | `lceda-pro v4.1.123` 导出样本解析/G1/往返序列化 + 最终一致性 | `real-sample.test.ts`（2 用例）+ `line-log.test.ts`（2 用例） |

---

## 4. `mayx` 复验命令与实测输出留存

### 4.1 锁定依赖构建、类型检查与全量逐用例测试

```bash
./scripts/mayx.sh run "pnpm install --frozen-lockfile && pnpm -r build && pnpm -r typecheck" && ./scripts/mayx.sh exec "pnpm exec vitest run --reporter=verbose"
```
退出码：`0`。实测输出（已脱敏）：
```text
✓ Lockfile passes supply-chain policies
· Lockfile is up to date, resolution step is skipped

Done in 31ms using pnpm v12.26.0
$ tsc -p tsconfig.json
$ tsc -p tsconfig.json
$ tsc -p tsconfig.typecheck.json
$ tsc -p tsconfig.typecheck.json

 RUN  v3.2.7 ~/jlc

 ✓ packages/eprj3/test/line-log.test.ts > V3/V4 line-log parser and serializer > enforces eventual consistency (max ticket, min client tie-breaker, deletions, and mixed clients) 4ms
 ✓ packages/eprj3/test/line-log.test.ts > V3/V4 line-log parser and serializer > tracks DELETE_DOC documents and parses empty files gracefully 0ms
 ✓ packages/eprj3/test/real-sample.test.ts > real lceda-pro v4.1.123 exported .eprj3 fixture > loads the real client fixture cleanly and passes G1 format gate 13ms
 ✓ packages/eprj3/test/real-sample.test.ts > real lceda-pro v4.1.123 exported .eprj3 fixture > round-trips every embedded real container without delimiter or parse defects 10ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > converts between mm, mil, and schematic units accurately 1ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > snaps values to grid and guards invalid grid steps 1ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > computes identical SHA-256 regardless of object key order while preserving arrays 1ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > hashes and parses JSON files on disk 3ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > loads on-disk bench-01 IR files, verifies SHA-256 chain, and passes all validators 24ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom catches component and block rule violations (CIRCUIT_TOO_MANY_COMPONENTS, DUPLICATE_REF, UNKNOWN_BLOCK_ID, UNKNOWN_PART_KEY) 13ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom catches net and pin rule violations (DUPLICATE_NET_NAME, UNKNOWN_NET_COMPONENT, HALLUCINATED_PIN, PIN_MULTI_NET, DUPLICATE_NET_ENDPOINT) 13ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom catches noConnect rule violations (UNKNOWN_NC_COMPONENT, HALLUCINATED_NC_PIN, NC_PIN_CONNECTED) 13ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom validates all 5 DesignIntentRule kinds (positive & negative: UNKNOWN_INTENT_REF, UNKNOWN_INTENT_NET, HALLUCINATED_INTENT_PIN) 11ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validatePcbAgainstCircuit catches all 8 PCB rule violations 13ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > validates wish.yaml and spec.yaml and passes all V1 guardrails 19ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > populates default manufacturing rules when omitted 1ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G001: rejects non-2-layer boards 10ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G002: rejects >40 components via estimate or BOM sum 16ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G003: rejects AC mains designs 9ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G004: rejects >48V DC on spec or power rails 32ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "ac_mains" 12ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "high_voltage_isolation" 11ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "rf_antenna" 6ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "bga" 5ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "high_speed_length_match" 11ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "impedance_controlled_diff_pair" 8ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G006: rejects out-of-range board dimensions 10ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G007: rejects manufacturing rules below JLCPCB 2-layer minimums 21ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G008: requires at least one ground power rail 3ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > W001: warns when BOM count sum differs from estimatedComponentCount 4ms
 ✓ packages/eprj3/test/netlist-diff.test.ts > 3-way netlist audit, semantic diff, and full offline suite > passes all 5 offline gates and 3-way netlist audit under 500ms on clean bench-01 project 46ms
 ✓ packages/eprj3/test/netlist-diff.test.ts > 3-way netlist audit, semantic diff, and full offline suite > reports all 5 netlist diff statuses (missing_in_sch, extra_in_sch, missing_in_pcb, extra_in_pcb, mismatch) 15ms
 ✓ packages/eprj3/test/netlist-diff.test.ts > 3-way netlist audit, semantic diff, and full offline suite > computes semantic diff across schematic and PCB snapshots 23ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > passes cleanly on valid bench-01 project + CircuitIR and supports shunt TVS allowShunt=true 32ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I001: detects reversed polarity when anode is tied to GND (allowShunt omitted) 12ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I002: detects missing power rail decoupling capacitor 13ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I003: detects shared/missing/wrong-value USB-C CC pulldown resistors 8ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I004: detects LED without series current-limiting resistor 8ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I005: detects missing or out-of-range resistor/capacitor values 10ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I006: validates voltage_divider positively and catches wrong ratio/tolerance 8ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > passes with 0 errors and 0 warnings on clean bench-01 project + CircuitIR 34ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E001: detects unconnected pin without No-Connect marker 12ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E002: detects single-pin dangling net 8ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E003: detects schematic netlist mismatch vs CircuitIR 11ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E004: detects duplicate schematic component designator 8ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E005 & E006: detects SCH-missing-in-PCB and PCB-missing-in-SCH components 8ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E007: detects conflicting net labels merged onto the same electrical wire node 8ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E008: detects multiple declared output pins driving the same net 8ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > W001, W002, W003: emits expected ERC warnings without failing ok 9ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > passes cleanly on valid synthetic bench-01 schematic 31ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L001: detects overlapping component symbol bodies 12ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L002: detects component outside sheet frame or straddling functional box 10ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L003: detects non-orthogonal schematic wire segment 8ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L004: detects schematic wire crossing through component symbol body 8ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L005: detects zero-length wire segment 10ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L006 & L007: detects text/netLabel overlap with another label and with symbol body 10ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L008: detects off-grid component origin and wire endpoint 7ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L009: detects dangling wire endpoint 6ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L010: detects overlapping collinear redundant wire segments 8ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > passes cleanly on valid synthetic bench-01 .eprj3 project 23ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT001: detects invalid or missing .eprj3 manifest 9ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT002: detects missing referenced .esch2/.ecfg/.epcb2 file 11ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT003: detects malformed JSON, missing ||, or record before DOCHEAD 11ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT004: detects missing or spurious trailing pipe delimiter 7ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT005: detects duplicate (ticket, id) within the same embedded doc 7ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT006: detects main document not placed last in container 9ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT007: detects forbidden CANVAS row in DEVICE or SCH doc 9ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT008: detects broken Symbol/Device/Footprint reference 5ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT009: detects schematic LINE referencing missing WIRE group 7ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT010: detects populated PCB missing mandatory empty net ["NET",""] 7ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT011: detects named NET declared after PAD_NET 8ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT012: detects PAD_NET/LINE referencing missing COMPONENT or undeclared NET 5ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > passes with 0 violations on valid synthetic bench-01 PCB 40ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D001: detects same-layer copper clearance violation between different nets 13ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D002: detects track width below minimum 9ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D003: detects copper too close to or outside board outline 14ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D004: detects disconnected multi-pad net (unrouted ratline / missing POURED bridge) 9ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D005: detects missing board outline 11ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D006: detects copper placed on inner layers exceeding 2-layer limit 10ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D007: detects explicit 0 solder mask expansion instead of null inheritance 8ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D008: detects bottom-layer string without mirror=true 7ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D009 & D010: detects drill diameter < 12 mil and annular ring < 4 mil 7ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D011: detects silkscreen overlapping exposed pad on matching side 7ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D012: detects acute trace corner < 45 degrees 10ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D013 & D014: detects PCB component courtyard overlap and out-of-board placement 12ms

 Test Files  11 passed (11)
      Tests  85 passed (85)
   Start at  12:29:32
   Duration  919ms
```

### 4.2 规则枚举覆盖、进程清理与磁盘占用核查

- **53 规则码覆盖校验**：`Total source rule codes: 53`、`Missing in tests: []`。
- **无头 EDA 进程检查**：`pgrep -fa "lceda-pro|Xvfb :99"` → `Lingering processes: NONE`。
- **双端磁盘巡检（`./scripts/mayx.sh df`）**：本机 `/` 49G（可用 `9.4G`，80%）；`mayx` `/` 22G（可用 `12G`，44%；`~/jlc` `61M`）。
