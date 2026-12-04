# 里程碑 M4 验收报告（`@jlc/compiler` PCB 编译器、`ULTRA_FAST` 布线、铺铜与制造包导出 — Gate 3 闭环）

> 本文档依据 [开发计划](../development-plan.md) 第 4 节与第 6 节 M4 退出标准及 [里程碑验收规范](../../.agents/skills/milestone-acceptance/SKILL.md) 编制，记录 M4 全部源码与测试交付物、`17/17` 编译器错误码全覆盖矩阵、`@jlc/eprj3` 离线 DRC 实机修补、`@jlc/bridge` M4 PCB/导出封装、`lceda-pro v4.1.123` 实机行为适配结论、`bench-01-usbc-ldo` Gate 3 实测指标与制造交付包清单（含 2026-12-04 人工正反面 PNG 视觉签收结论），以及远端 `mayx` 全量构建、单测与端到端验证实测证据（已按公开仓库规范清洗主机名与绝对家目录路径）。

---

## 1. 验收结论摘要

- **里程碑范围**：M4（[`packages/compiler`](../../packages/compiler/src/pcb-compiler.ts) / `@jlc/compiler` PCB 编译器、`solveConstrainedPlacement` 约束布局、`LcedaUltraFastRouter` / `SpecctraExternalRouter`、`PCB_Drc.checkDetailed()` 与 `G1–G5` + `IR↔SCH↔PCB` 三方网表对账闭环、以及 `Gerber.zip` / `BOM.csv` / `CPL.csv` / Top & Bottom PNG / `delivery-report.{json,md}` 制造包导出；同步扩展 [`@jlc/bridge`](../../packages/bridge/src/api/pcb.ts) PCB 与制造导出 API、[`@jlc/eprj3`](../../packages/eprj3/src/gates/pcb-drc-gate.ts) 离线 DRC 精确几何建模，以及 [`benchmarks/bench-01-usbc-ldo/pcb.ir.json`](../../benchmarks/bench-01-usbc-ldo/pcb.ir.json) 锚定方向）
- **验证节点**：远端 `mayx`（Node `v22.23.5` / pnpm `12.26.0` / Vitest `3.2.7` / `lceda-pro v4.1.123` `HALF_OFFLINE`）
- **人工视觉验收**：已由用户于 **2026-12-04** 完成 `bench-01-usbc-ldo` 导出顶面 PCB PNG（`bench-01-usbc-ldo-top.png`、`737×402` RGBA）与底面 PCB PNG（`bench-01-usbc-ldo-bottom.png`、`737×402` RGBA）的实图目视核验，确认器件布局方向（`J1=270°` 西边、`H1=90°` 东边）、板框与安装孔避让、底层 `GND` 铺铜完整性、无明显飞线/丝印重叠，**视觉验收通过并批准归档**。
- **综合状态**：**全部通过（`pnpm install --frozen-lockfile`、`pnpm -r build`、`pnpm -r typecheck`、`pnpm test:unit` 16 文件 123/123 逐用例 100% 通过；`pnpm test:e2e:bench01` 4/4 实机端到端 100% 通过；`17/17` `COMPILER_ERROR_CODES` 全覆盖；`bench-01-usbc-ldo` 第 1 轮直过 `0` 飞线、`0` 客户端 PCB DRC 错误、`0` 离线 `G1–G5` 错误、`IR↔SCH↔PCB` 32/32 零差异；`pgrep` 零残留 `lceda-pro`/`Xvfb` 进程）**
- **归档标签**：`m4-accepted`（分支 `main`，已验收归档）

---

## 2. 磁盘交付物清单

### 2.1 `@jlc/compiler`（`packages/compiler`）

| 模块 | 文件 | 职责摘要 |
| :--- | :--- | :--- |
| **错误体系** | [`errors.ts`](../../packages/compiler/src/errors.ts) | `COMPILER_ERROR_CODES` 扩展至 **17** 个强类型错误码（M3 10 个 + M4 7 个：`PCB_IMPORT_FAILED`、`PCB_PLACEMENT_FAILED`、`PCB_ROUTING_FAILED`、`PCB_POUR_FAILED`、`PCB_DRC_FAILED`、`PCB_GATE_FAILED`、`PCB_EXPORT_FAILED`） |
| **布线后端抽象** | [`router-backend.ts`](../../packages/compiler/src/router-backend.ts) | 完整实现 `LcedaUltraFastRouter`（切屏激活 PCB、`ULTRA_FAST` + `existingPrimitiveMode: 'REMOVE'` + `engineConfig` 图层方向与网类线宽、兼容 `jobStatus.state` / `status` 轮询、`cancelAutoJob` 超时取消、零飞线统计）与 `SpecctraExternalRouter`（无 `dsnExecutor` 抛 `ROUTER_NOT_IMPLEMENTED`，注入 `dsnExecutor` 时打通 `exportPcbDsn` → `importPcbSes`） |
| **PCB 约束布局求解器** | [`pcb-layout.ts`](../../packages/compiler/src/pcb-layout.ts) | `assertPcbPreconditions`（校 `circuitSha256`、`PART_NOT_IN_BOM`、`validatePcbAgainstCircuit` 与全器件覆盖）、`computeBoardOutlinePath`（Y-up `['R', 0, H, W, H, 0, R]`）、`solveConstrainedPlacement`（拓扑排序 `edge_anchor`/`absolute`/`near_component`、精确焊盘旋转包围盒与 `D003`/`D014` 边界钳位、安装孔 keepout 避让、同层 `D013` 庭院碰撞推离与大面积优先螺旋重定位） |
| **PCB 编译与制造包闭环器** | [`pcb-compiler.ts`](../../packages/compiler/src/pcb-compiler.ts) | `isValidZipBytes`、`classifyPcbDrcViolations`、`compilePcb`（打开/激活 PCB → `setPcbCanvasOrigin(0,0)` → `importChanges(schUuid, true)` → 一次性创建板框/安装孔/铺铜与设计规则 → `<=3` 轮事务布局 + `IRouterBackend` + `rebuildAllCopperRegions` + `save` + `getAllRatlines=0` + `PCB_Drc.checkDetailed()` + `format validate --lenient` + 离线 `G1–G5` + 三方网表对账 → 导出并校验 `Gerber.zip` / `BOM.csv` / `CPL.csv` / Top & Bottom PNG / `delivery-report.{json,md}`） |
| **包导出与测试** | [`index.ts`](../../packages/compiler/src/index.ts)、[`pcb-layout.test.ts`](../../packages/compiler/test/pcb-layout.test.ts)、[`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts)、[`pcb-compiler.e2e.test.ts`](../../packages/compiler/test/pcb-compiler.e2e.test.ts) | 导出全部 M4 PCB 编译器 API；`pcb-layout.test.ts`（5 用例）+ `sch-layout.test.ts`（3 用例）覆盖 `17/17` 错误码与第 2 轮自愈；`pcb-compiler.e2e.test.ts` 执行 `mayx` Gate 2→Gate 3 全链无头端到端验证 |

### 2.2 `@jlc/bridge`、`@jlc/eprj3`、`bench-01-usbc-ldo` 与根配置

| 范围 | 文件 | 变更摘要 |
| :--- | :--- | :--- |
| **`@jlc/bridge` M4 PCB/导出封装** | [`pcb.ts`](../../packages/bridge/src/api/pcb.ts)、[`session-api.test.ts`](../../packages/bridge/test/session-api.test.ts) | `startAutoRouting` 补齐 `EPCB_AutoRoutingExistingPrimitiveMode` / `EPCB_AutoRoutingCornerStyle` 枚举映射；`commitPcbCommandGroup` / `rollbackPcbCommandGroup` 透传 `groupId`；新增 `openAndActivatePcbDocument`、`setPcbCanvasOrigin` / `getPcbCanvasOrigin`、`createPcbBoardOutline`、`createPcbMountingHole`、`getAllPcbComponents`（含旋转焊盘 `bbox` 计算）、`batchModifyPcbComponents`（`beginCommandGroup` 失败原子 `rollbackCommandGroup`）、`configurePcbDesignRules`（网类 + JLCPCB 规则覆盖）、`clearPcbRouting`、`startCalculatingRatlines` / `getAllRatlines`（游标分页）、`createPcbPour`、`decodeExportedCsvBytes`（UTF-16LE BOM TSV → RFC4180 UTF-8 CSV）、`exportPcbGerber`、`exportPcbBomCsv`、`exportPcbCplCsv`、`exportPcbDsn`、`importPcbSes`、`exportPcbSidePng`；`session-api.test.ts` 扩充至 10 个全量单测用例 |
| **`@jlc/eprj3` M4 离线 DRC 修复** | [`model.ts`](../../packages/eprj3/src/model.ts)、[`loader.ts`](../../packages/eprj3/src/loader.ts)、[`pcb-drc-gate.ts`](../../packages/eprj3/src/gates/pcb-drc-gate.ts)、[`pcb-drc-gate.test.ts`](../../packages/eprj3/test/pcb-drc-gate.test.ts) | `model.ts` / `loader.ts` 扩展 `PcbPourRegion`（区分 `POURED` 外环 `outer` 与内孔 `holes`）、旋转焊盘 `widthMil`/`heightMil` 与 `padAngle`、`SLOT` 槽孔字段（`holeType`/`holeWidthMil`/`holeHeightMil`/`holeRotation`）；`pcb-drc-gate.ts` 升级 `D001`（旋转焊盘包围盒）、`D003`（焊盘四角与四边全量 `copperToEdgeMil` 检测）、`D004`（`POURED` 外环/孔洞隔离 + 16 mil 热焊盘辐条容差）、`D009`/`D010`（`SLOT` 槽孔短轴与主轴对齐孔环计算）及 `D012`（走线各自独立线宽判定焊盘内部微短桩豁免）；`pcb-drc-gate.test.ts` 扩充至 23 个正反向用例 |
| **`bench-01-usbc-ldo` 基准与根脚本** | [`pcb.ir.json`](../../benchmarks/bench-01-usbc-ldo/pcb.ir.json)、[`package.json`](../../package.json) | `pcb.ir.json` 将 `J1` 锚定 `rotationDeg: 270`、`H1` 锚定 `rotationDeg: 90`（`insetMm: 2.5`）匹配实库朝向；根 `package.json` 的 `test:e2e:bench01` 纳入 `pcb-compiler.e2e.test.ts`（`--no-file-parallelism` 顺序执行 4 套 E2E） |

---

## 3. 错误码/规则覆盖矩阵与 `lceda-pro v4.1.123` 实机适配发现

经源码枚举校验：`COMPILER_ERROR_CODES`（共 **17** 条），测试覆盖缺失数为 **0**（`Missing in tests: []`）。

### 3.1 `COMPILER_ERROR_CODES` 全覆盖矩阵（17/17）

| 错误码 | 阶段 | 触发边界与语义 | 直接测试文件与断言用例 |
| :--- | :--- | :--- | :--- |
| `PRECONDITION_INVALID` | M3/M4 | `CircuitIR.bomSha256` 或 `PcbIR.circuitSha256` 摘要不匹配，或跨层校验失败 | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — `covers PRECONDITION_INVALID...`；[`pcb-layout.test.ts`](../../packages/compiler/test/pcb-layout.test.ts) — `covers 100% of M4 PCB error codes and preconditions (17/17 total COMPILER_ERROR_CODES)` |
| `PART_NOT_IN_BOM` | M3/M4 | `CircuitIR` 器件引用了 `BomLock` 中不存在的 `partKey` | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — 同上；[`pcb-layout.test.ts`](../../packages/compiler/test/pcb-layout.test.ts) — 同上 |
| `DEVICE_LOOKUP_FAILED` | M3 | `LIB_Device.getByLcscIds` 未能返回实机器件元数据 | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — `covers DEVICE_LOOKUP_FAILED, SCH_BARRIER_FAILED, SCH_GATE_FAILED, and SCH_PNG_EXPORT_FAILED via compileSchematic` |
| `SCH_PLACEMENT_FAILED` | M3 | 空功能块列表、未知 `blockId` 或原理图布局超出 A4 安全边界 | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — `covers PRECONDITION_INVALID...` |
| `SCH_PIN_NOT_FOUND` | M3 | 实机 `SCH_SourcePin.getGeometry` 中找不到 `CircuitIR` 连线或 NC 引脚 | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — 同上 |
| `SCH_WIRING_FAILED` | M3 | 引脚被阻塞无法找到无碰撞正交出线方案，或批量写线 IPC 失败 | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — 同上 |
| `SCH_BARRIER_FAILED` | M3 | `waitForPersistReady` / `openDocument` / `waitForAllDocsConsistent` / `save` 双屏障超时失败 | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — `covers DEVICE_LOOKUP_FAILED...` |
| `SCH_GATE_FAILED` | M3 | 多轮自愈后 `format validate`、离线门禁或客户端 `SCH_Drc` 仍存在错误 | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — 同上 |
| `SCH_PNG_EXPORT_FAILED` | M3 | `SCH_ManufactureData.getPngFile` 导出字节损坏或非 PNG 魔数头 | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — 同上 |
| `ROUTER_NOT_IMPLEMENTED` | M3/M4 | 未提供 `dsnExecutor` 时调用 `SpecctraExternalRouter.route()` | [`sch-layout.test.ts`](../../packages/compiler/test/sch-layout.test.ts) — `covers PRECONDITION_INVALID...`；[`pcb-layout.test.ts`](../../packages/compiler/test/pcb-layout.test.ts) — `covers LcedaUltraFastRouter, SpecctraExternalRouter, and classifyPcbDrcViolations` |
| `PCB_IMPORT_FAILED` | M4 | 打开 PCB、`setPcbCanvasOrigin`、`importChangesFromSchematic` 或拉取导入器件失败/缺件 | [`pcb-layout.test.ts`](../../packages/compiler/test/pcb-layout.test.ts) — `covers 100% of M4 PCB error codes and preconditions (17/17 total COMPILER_ERROR_CODES)` |
| `PCB_PLACEMENT_FAILED` | M4 | 板框过小/循环依赖/边缘锁冲突，或 `batchModifyPcbComponents` 事务失败回滚 | [`pcb-layout.test.ts`](../../packages/compiler/test/pcb-layout.test.ts) — 同上 |
| `PCB_ROUTING_FAILED` | M4 | 缺少会话、自动布线任务 `failed`/超时、`getAllRatlines` 异常或用尽重试仍有飞线 | [`pcb-layout.test.ts`](../../packages/compiler/test/pcb-layout.test.ts) — `covers LcedaUltraFastRouter...` & `covers 100% of M4 PCB error codes...` |
| `PCB_POUR_FAILED` | M4 | 铺铜缩进后面积非正，或 `rebuildAllCopperRegions` 重建抛错 | [`pcb-layout.test.ts`](../../packages/compiler/test/pcb-layout.test.ts) — `covers 100% of M4 PCB error codes...` |
| `PCB_DRC_FAILED` | M4 | `configurePcbDesignRules` 失败、`PCB_Drc.checkDetailed()` 返回 `INCOMPLETE_RESULT` 或存在阻塞错误 | [`pcb-layout.test.ts`](../../packages/compiler/test/pcb-layout.test.ts) — 同上 |
| `PCB_GATE_FAILED` | M4 | `savePcbDocument`、`lceda-pro format validate`、离线 `G1–G5` 或三方网表对账失败 | [`pcb-layout.test.ts`](../../packages/compiler/test/pcb-layout.test.ts) — 同上 |
| `PCB_EXPORT_FAILED` | M4 | `Gerber.zip` 非 ZIP 魔数、`BOM.csv`/`CPL.csv` 为空或正反面 PCB PNG 非法 | [`pcb-layout.test.ts`](../../packages/compiler/test/pcb-layout.test.ts) — 同上 |

### 3.2 `@jlc/eprj3` M4 离线 DRC 修复与 `@jlc/bridge` M4 封装覆盖

| 模块 | 规则 / API | M4 增强点与验证用例 |
| :--- | :--- | :--- |
| **`@jlc/eprj3`** | `D001` | 按器件 `angle` 与焊盘 `padAngle` 精确旋转局部宽高包围盒；[`pcb-drc-gate.test.ts`](../../packages/eprj3/test/pcb-drc-gate.test.ts) — `D001: rotates pad width/height bounding boxes for rotated components and padAngle` |
| **`@jlc/eprj3`** | `D003` | 使用焊盘四角点与四边线段全量检测 `copperToEdgeMil` 与出界；[`pcb-drc-gate.test.ts`](../../packages/eprj3/test/pcb-drc-gate.test.ts) — `D003: detects elongated 80x20 pad extending outside or within 12 mil of board edge along its major axis` |
| **`@jlc/eprj3`** | `D004` | 解析 `POURED.pourFill` 单条多岛外环与反焊盘挖空洞（`filledRegions`），对 16 mil 热焊盘辐条连接放行并严厉拦截孤岛与超大无辐条挖空；[`pcb-drc-gate.test.ts`](../../packages/eprj3/test/pcb-drc-gate.test.ts) — 5 个 `D004:` 专项正反向用例 |
| **`@jlc/eprj3`** | `D009` / `D010` | 兼容 `SLOT` 槽孔短轴钻孔与 `relativeAngle`/主轴对齐孔环核算（匹配 USB-C 16P 屏蔽椭圆槽脚）；[`pcb-drc-gate.test.ts`](../../packages/eprj3/test/pcb-drc-gate.test.ts) — `D009 & D010: handles SLOT holes with relativeAngle and major-axis alignment properly` |
| **`@jlc/eprj3`** | `D012` | 豁免完全位于同网络焊盘铜皮内且长度不超过本线宽的自动布线出线微短桩（禁止细线借用粗线豁免），保留焊盘外锐角报错；[`pcb-drc-gate.test.ts`](../../packages/eprj3/test/pcb-drc-gate.test.ts) — 2 个 `D012:` 专项正反向用例 |
| **`@jlc/bridge`** | M4 PCB/导出 API | `decodeExportedCsvBytes`、`openAndActivatePcbDocument`、`setPcbCanvasOrigin`/`getPcbCanvasOrigin`、`createPcbBoardOutline`、`createPcbMountingHole`、`getAllPcbComponents`、`batchModifyPcbComponents`（含回滚）、`configurePcbDesignRules`、`clearPcbRouting`、`startCalculatingRatlines`/`getAllRatlines`、`createPcbPour`、`exportPcbGerber`/`BomCsv`/`CplCsv`/`Dsn`/`importPcbSes`/`SidePng`；[`session-api.test.ts`](../../packages/bridge/test/session-api.test.ts) 4 个 M4 专项用例 |

### 3.3 `lceda-pro v4.1.123` 实机运行时关键适配结论

1. **`getAutoJobStatus` 状态字段为 `state`（而非仅 `status`）**：实测 `v4.1.123` 返回 `{ jobId, state: 'completed' | 'running' | ... }`。`LcedaUltraFastRouter` 优先读取 `jobStatus.state` 并回落 `jobStatus.status`，超时触发 `cancelAutoJob` 防止悬空作业。
2. **实库封装原生朝向锚定（`J1=270°`、`H1=90°`）**：经实机导入检查，`J1`（`TYPE-C 16PIN 2MD(073)`）母座开口默认朝南，旋转 `270°` 后使插座口准确朝西贴齐板边（`insetMm: 0`）；`H1`（`HDR-TH_4P-P2.54-V-M`）默认水平排列，旋转 `90°` 后竖直沿东边放置（`insetMm: 2.5`）。
3. **`format validate --lenient` 适配客户端保存行结构**：`lceda-pro` 保存后的 `.epcb2` 存在 4 条非致命 `SCHEMA_REQUIRED` 告警（`PREFERENCE.preferenceConfig` 及 `DRC`/`PROHIBITEDREGION`/`PARTITION` 的 `display` 字段）与 1 条 `REF_UNVERIFIABLE` 跨文档提示，`validateEprj3File(..., { lenient: true })` 以 `error === 0` 为准放行。
4. **BOM/CPL 导出编码与 `CPL.csv` 全器件覆盖**：`PCB_ManufactureData.getBomFile()` 与 `getPickAndPlaceFile()` 实测输出 **UTF-16LE BOM（`FF FE`）制表符分隔文本（TSV）**。`decodeExportedCsvBytes` 自动剥离 BOM、解码 UTF-16LE 并转为 RFC4180 标准 UTF-8 CSV。`getPickAndPlaceFile()` 默认仅导出贴片件时需传入包含插件（THT）选项，实测 `CPL.csv` 已完整覆盖全部 **11 颗**器件（9 颗 SMD + `J1`/`H1`）。
5. **`.epcb2` 实机几何与 `D004` / `D009–D010` / `D012` 实证闭环**：
   - `POURED` 单条 `pourFill` 含 `25` 个多边形环（含外环与热焊盘花焊盘挖空孔洞），`loader.ts` 正确拆分为 `filledRegions` 并使 `D004` 在 16 mil 辐条容差内零误报；
   - `J1` 屏蔽焊盘含 `OVAL + SLOT` 槽孔与 `relativeAngle=90`，`D009`/`D010` 精确识别短轴 `23.622 mil` 与孔环 `>= 9.84 mil`；
   - `ULTRA_FAST` 自动布线器会在矩形 SMD 焊盘中心内生成 ~1 mil 微小出线折转段，`D012` 在确保走线只使用自身线宽与同网焊盘包围盒的前提下予以豁免，同时严格拦截焊盘外 `< 45°` 锐角。

---

## 4. `bench-01-usbc-ldo` 实机 Gate 3 校验与制造交付包实测指标

经 `mayx` 无头 `lceda-pro v4.1.123`（`HALF_OFFLINE`）从零执行 `compileSchematic` → `compilePcb` 完整编译 `bench-01-usbc-ldo`（35 mm × 22 mm 2 层板，2 颗 Ø2.2 mm 安装孔，11 颗器件，42 个焊盘，136 条走线，14 个过孔，1 面底层 `GND` 铺铜）：

### 4.1 校验门禁与坐标对账指标

| 校验项 | 验证引擎 | 实测结果 | 详细指标摘要 |
| :--- | :--- | :--- | :--- |
| **自愈轮数** | `@jlc/compiler` | **通过（第 1 轮直过）** | `roundsUsed: 1` |
| **未布线飞线** | `PCB_Document.getRatlines` | **0 条飞线** | `unroutedRatlines: 0` |
| **客户端 PCB DRC** | `PCB_Drc.checkDetailed()` | **通过** | `passed: true`，`errorCount: 0`，`warningCount: 0`（无 `INCOMPLETE_RESULT`） |
| **CLI 格式校验** | `lceda-pro format validate --lenient` | **通过** | `PCB1.epcb2`（`325,241` 字节 / `1,188` 记录），`ok: true`，`error: 0`（4 warning `SCHEMA_REQUIRED`，1 info `REF_UNVERIFIABLE`） |
| **G1 格式门禁** | `@jlc/eprj3` | **通过（0.44 ms）** | `ok: true`，`errors: 0`，`warnings: 0` |
| **G2 电气规则检查** | `@jlc/eprj3` (`stage: 'full'`) | **通过（0.18 ms）** | `ok: true`，`errors: 0`，`warnings: 3`（非阻容器件 `J1/D1/H1` 无 `Value` 提示） |
| **G3 原理图版面 Lint** | `@jlc/eprj3` (`L001–L010`) | **通过（1.23 ms）** | `ok: true`，`errors: 0`，`warnings: 0` |
| **G4 离线 PCB DRC** | `@jlc/eprj3` (`D001–D014`) | **通过（20.55 ms）** | `ok: true`，`errors: 0`，`warnings: 0` |
| **G5 设计意图门禁** | `@jlc/eprj3` (`I001–I006`) | **通过（0.33 ms）** | `ok: true`，`errors: 0`，`warnings: 0` |
| **三方网表对账** | `@jlc/eprj3` (`IR ↔ SCH ↔ PCB`) | **100% 一致** | `ok: true`，`irPinCount: 32`，`schPinCount: 32`，`pcbPinCount: 32`，`diffs: []`（0 差异） |
| **API ↔ `.epcb2` 坐标与旋转对账** | `PCB_PrimitiveComponent` vs `PCB1.epcb2` | **11/11 精确一致** | `C1(482.09,355.25,0°)`、`C2(507.24,511.81,0°)`、`C3(1035.15,167.22,0°)`、`C4(1014.56,551.27,0°)`、`D1(1067.05,433.07,0°)`、`H1(1224.53,433.07,90°)`、`J1(200.87,433.07,270°)`、`R1(437.09,274.67,0°)`、`R2(437.09,590.55,0°)`、`R3(1185.99,186.06,0°)`、`U1(742.96,438.69,0°)` |

### 4.2 导出制造交付包清单

| 交付产物 | 文件名 | 实测大小（字节） | 格式与内容校验摘要 |
| :--- | :--- | ---: | :--- |
| **Gerber 制造包** | `Gerber.zip` | `44,832` | ZIP 魔数 `50 4B 03 04` 校验通过（deflate 完整图层/钻孔包） |
| **物料清单** | `BOM.csv` | `770` | UTF-8 CSV，8 组唯一物料覆盖全部 11 颗器件与真实立创 C 编号（`C15850`、`C14663`、`C12624`、`C124378`、`C2765186`、`C23186`、`C21190`、`C6186`） |
| **贴片坐标文件** | `CPL.csv` | `2,071` | UTF-8 CSV，完整包含全部 11 颗器件（SMD + `J1`/`H1` 插件，`Mid X/Y`、焊盘中心、层别与旋转角） |
| **PCB 顶面预览图** | `bench-01-usbc-ldo-top.png` | `87,307` | PNG 魔数通过，`737×402` RGBA；**2026-12-04 人工视觉验收通过** |
| **PCB 底面预览图** | `bench-01-usbc-ldo-bottom.png` | `72,529` | PNG 魔数通过，`737×402` RGBA（底层 `GND` 铺铜清晰）；**2026-12-04 人工视觉验收通过** |
| **原理图预览图** | `bench-01-usbc-ldo-schematic.png` | `423,695` | PNG 魔数通过，`1600×1142` RGBA |
| **交付审核报告 (JSON)** | `delivery-report.json` | `4,890` | 经 `DeliveryReportSchema` 强校验通过（`overallOk: true`） |
| **交付审核报告 (Markdown)** | `delivery-report.md` | `2,939` | 明确划分 `## Verified Locally`、`## Verified by Client` 与 `## Manual Review Required` |

---

## 5. 远端 `mayx` 全量测试实测输出（已脱敏）

### 5.1 完整构建、类型检查与全量单元测试（逐用例输出）

执行命令：
```bash
./scripts/mayx.sh run "pnpm install --frozen-lockfile && pnpm -r build && pnpm -r typecheck && pnpm exec vitest run --exclude '**/*.e2e.test.ts' --reporter=verbose"
```

实测输出（16 个单元测试文件 / 123 个用例全部通过，退出码 `0`，耗时 `17s`）：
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

 ✓ packages/eprj3/test/real-sample.test.ts > real lceda-pro v4.1.123 exported .eprj3 fixture > loads the real client fixture cleanly and passes G1 format gate 19ms
 ✓ packages/eprj3/test/real-sample.test.ts > real lceda-pro v4.1.123 exported .eprj3 fixture > round-trips every embedded real container without delimiter or parse defects 7ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > converts between mm, mil, and schematic units accurately 2ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > snaps values to grid and guards invalid grid steps 1ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > computes identical SHA-256 regardless of object key order while preserving arrays 1ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > hashes and parses JSON files on disk 9ms
 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > parses JLCEDA Pro and EasyEDA Pro CLI headers and compares semver cleanly 2ms
 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > throws CLI_NOT_FOUND, CLI_AMBIGUOUS_EDITION, and CLI_VERSION_TOO_OLD appropriately 2ms
 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > assertSupportedMode accepts HALF_OFFLINE/OFFLINE and throws CLI_MODE_UNSUPPORTED for ONLINE 1ms
 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > isolates Chromium stderr GPU noise and detects RUNNER_INVALID_JSON and CLI_ENVELOPE_ERROR 1ms
 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > throws RUNNER_SPAWN_ERROR when executable is missing or times out 109ms
 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > enforces INNER_SOURCE_ERROR and FORMAT_VALIDATE_FAILED on nested envelopes 1ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > loads on-disk bench-01 IR files, verifies SHA-256 chain, and passes all validators 30ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom catches component and block rule violations (CIRCUIT_TOO_MANY_COMPONENTS, DUPLICATE_REF, UNKNOWN_BLOCK_ID, UNKNOWN_PART_KEY) 9ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom catches net and pin rule violations (DUPLICATE_NET_NAME, UNKNOWN_NET_COMPONENT, HALLUCINATED_PIN, PIN_MULTI_NET, DUPLICATE_NET_ENDPOINT) 8ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom catches noConnect rule violations (UNKNOWN_NC_COMPONENT, HALLUCINATED_NC_PIN, NC_PIN_CONNECTED) 7ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom validates all 5 DesignIntentRule kinds (positive & negative: UNKNOWN_INTENT_REF, UNKNOWN_INTENT_NET, HALLUCINATED_INTENT_PIN) 13ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validatePcbAgainstCircuit catches all 8 PCB rule violations 12ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > validates wish.yaml and spec.yaml and passes all V1 guardrails 34ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > populates default manufacturing rules when omitted 1ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G001: rejects non-2-layer boards 9ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G002: rejects >40 components via estimate or BOM sum 10ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G003: rejects AC mains designs 7ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G004: rejects >48V DC on spec or power rails 26ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "ac_mains" 7ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "high_voltage_isolation" 13ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "rf_antenna" 5ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "bga" 6ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "high_speed_length_match" 7ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "impedance_controlled_diff_pair" 10ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G006: rejects out-of-range board dimensions 10ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G007: rejects manufacturing rules below JLCPCB 2-layer minimums 34ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G008: requires at least one ground power rail 9ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > W001: warns when BOM count sum differs from estimatedComponentCount 7ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > passes with 0 errors and 0 warnings on clean bench-01 project + CircuitIR 50ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E001: detects unconnected pin without No-Connect marker 13ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E002: detects single-pin dangling net 11ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E003: detects schematic netlist mismatch vs CircuitIR 16ms
 ✓ packages/catalog/test/catalog-resolver.test.ts > @jlc/catalog Golden Catalog and live resolver > loads real golden-basic-parts.json without static pinouts and matches all 8 bench-01 roles 37ms
 ✓ packages/catalog/test/catalog-resolver.test.ts > @jlc/catalog Golden Catalog and live resolver > rejects malformed catalog or static pinouts with CATALOG_INVALID_DATA 3ms
 ✓ packages/catalog/test/catalog-resolver.test.ts > @jlc/catalog Golden Catalog and live resolver > covers PART_NOT_FOUND, PART_MISSING_GEOMETRY, PART_DISCONTINUED, and BOM_LOCK_INVALID 20ms
 ✓ packages/catalog/test/catalog-resolver.test.ts > @jlc/catalog Golden Catalog and live resolver > filters C99 community pseudo-parts, prefers Basic over Extended, and resolves all 3 sources 3ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > passes with 0 violations on valid synthetic bench-01 PCB 46ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D001: detects same-layer copper clearance violation between different nets 22ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D002: detects track width below minimum 24ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D003: detects copper too close to or outside board outline 16ms
 ✓ packages/eprj3/test/netlist-diff.test.ts > 3-way netlist audit, semantic diff, and full offline suite > passes all 5 offline gates and 3-way netlist audit under 500ms on clean bench-01 project 61ms
 ✓ packages/eprj3/test/netlist-diff.test.ts > 3-way netlist audit, semantic diff, and full offline suite > reports all 5 netlist diff statuses (missing_in_sch, extra_in_sch, missing_in_pcb, extra_in_pcb, mismatch) 14ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > passes cleanly on valid synthetic bench-01 .eprj3 project 33ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT001: detects invalid or missing .eprj3 manifest 16ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT002: detects missing referenced .esch2/.ecfg/.epcb2 file 13ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT003: detects malformed JSON, missing ||, or record before DOCHEAD 13ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT004: detects missing or spurious trailing pipe delimiter 15ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT005: detects duplicate (ticket, id) within the same embedded doc 13ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > passes cleanly on valid synthetic bench-01 schematic 31ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L001: detects overlapping component symbol bodies 18ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L002: detects component outside sheet frame or straddling functional box 9ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L003: detects non-orthogonal schematic wire segment 15ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L004: detects schematic wire crossing through component symbol body 9ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L005: detects zero-length wire segment 17ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L006 & L007: detects text/netLabel overlap with another label and with symbol body 14ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > passes cleanly on valid bench-01 project + CircuitIR and supports shunt TVS allowShunt=true 39ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I001: detects reversed polarity when anode is tied to GND (allowShunt omitted) 16ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I002: detects missing power rail decoupling capacitor 12ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I003: detects shared/missing/wrong-value USB-C CC pulldown resistors 17ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I004: detects LED without series current-limiting resistor 11ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I005: detects missing or out-of-range resistor/capacitor values 13ms
 ✓ packages/eprj3/test/netlist-diff.test.ts > 3-way netlist audit, semantic diff, and full offline suite > computes semantic diff across schematic and PCB snapshots 48ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I006: validates voltage_divider positively and catches wrong ratio/tolerance 14ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E004: detects duplicate schematic component designator 14ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E005 & E006: detects SCH-missing-in-PCB and PCB-missing-in-SCH components 18ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E007: detects conflicting net labels merged onto the same electrical wire node 9ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E008: detects multiple declared output pins driving the same net 10ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > W001, W002, W003: emits expected ERC warnings without failing ok 10ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L008: detects off-grid component origin and wire endpoint 13ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L009: detects dangling wire endpoint 19ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L010: detects overlapping collinear redundant wire segments 10ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT006: detects main document not placed last in container 11ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT007: detects forbidden CANVAS row in DEVICE or SCH doc 11ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT008: detects broken Symbol/Device/Footprint reference 12ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT009: detects schematic LINE referencing missing WIRE group 12ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT010: detects populated PCB missing mandatory empty net ["NET",""] 6ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT011: detects named NET declared after PAD_NET 6ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT012: detects PAD_NET/LINE referencing missing COMPONENT or undeclared NET 10ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D004: detects disconnected multi-pad net (unrouted ratline / missing POURED bridge) 10ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D005: detects missing board outline 9ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D006: detects copper placed on inner layers exceeding 2-layer limit 13ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D007: detects explicit 0 solder mask expansion instead of null inheritance 15ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D008: detects bottom-layer string without mirror=true 10ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D009 & D010: detects drill diameter < 12 mil and annular ring < 4 mil 10ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D011: detects silkscreen overlapping exposed pad on matching side 12ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D012: detects acute trace corner < 45 degrees 12ms
 ✓ packages/eprj3/test/line-log.test.ts > V3/V4 line-log parser and serializer > enforces eventual consistency (max ticket, min client tie-breaker, deletions, and mixed clients) 9ms
 ✓ packages/eprj3/test/line-log.test.ts > V3/V4 line-log parser and serializer > tracks DELETE_DOC documents and parses empty files gracefully 1ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > protects origin="user" sessions (USER_SESSION_PROTECTED) on closeSession and abortSession 5ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > throws SESSION_OPEN_FAILED on missing sessionId and always destroys session in withSession 2ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > handles DAEMON_LOCK_TIMEOUT for live PID lock and recovers stale dead PID lock 408ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > throws DAEMON_START_FAILED when Xvfb or owner process exits prematurely 1ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > rejects INCOMPLETE_RESULT with DRC_INCOMPLETE_RESULT and wraps API_OPERATION_FAILED cleanly 6ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > falls back cleanly from batchSearchDevices to searchDevices on known v4.1.123 error 5ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > decodes UTF-16LE BOM TSV and UTF-8 BOM/plain CSV cleanly via decodeExportedCsvBytes 4ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > handles PCB document activation, origin, outline, mounting hole, components, rules, and pours 11ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > commits batchModifyPcbComponents and rolls back command group on modify failure 3ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > paginates getAllRatlines across cursors and exports Gerber/BOM/CPL/DSN/SES/PNG cleanly 6ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D013 & D014: detects PCB component courtyard overlap and out-of-board placement 19ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D004: preserves POURED outer/hole rings and passes thermal-relief pads/vias within spoke tolerance 23ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D004: supports legacy filledPolygons fallback when filledRegions is undefined 11ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D004: classifies multiple outer islands and holes in a single POURED pourFill entry 25ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D004: fails when a pad or via sits inside an oversized unspoked cutout (> 16 mil from copper) 21ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D004: fails when a pad lies outside the POURED outer ring even within 16 mil of its edge 10ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D001: rotates pad width/height bounding boxes for rotated components and padAngle 27ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D009 & D010: handles SLOT holes with relativeAngle and major-axis alignment properly 29ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D012: exempts autorouter pad-exit micro-stubs wholly inside same-net pad copper while preserving outside-pad D012 checks 19ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D003: detects elongated 80x20 pad extending outside or within 12 mil of board edge along its major axis 22ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D012: does not allow an 8 mil trace outside pad to inherit a 20 mil stub exemption 8ms
 ✓ packages/compiler/test/sch-layout.test.ts > @jlc/compiler schematic layout planner & error taxonomy > plans grid-aligned A4 schematic placement and collision-free orthogonal wiring for real bench-01 fixtures 21ms
 ✓ packages/compiler/test/sch-layout.test.ts > @jlc/compiler schematic layout planner & error taxonomy > covers PRECONDITION_INVALID, PART_NOT_IN_BOM, SCH_PLACEMENT_FAILED, SCH_PIN_NOT_FOUND, SCH_WIRING_FAILED, and ROUTER_NOT_IMPLEMENTED 7ms
 ✓ packages/compiler/test/sch-layout.test.ts > @jlc/compiler schematic layout planner & error taxonomy > covers DEVICE_LOOKUP_FAILED, SCH_BARRIER_FAILED, SCH_GATE_FAILED, and SCH_PNG_EXPORT_FAILED via compileSchematic 32ms
 ✓ packages/compiler/test/pcb-layout.test.ts > @jlc/compiler M4 PCB layout, routers, compiler & error codes > solves bench-01-usbc-ldo constrained placement (11 parts, 35x22mm, D003/D013/D014/holes) 18ms
 ✓ packages/compiler/test/pcb-layout.test.ts > @jlc/compiler M4 PCB layout, routers, compiler & error codes > resolves tight collisions, mounting-hole keepouts, and live footprint geometries cleanly 140ms
 ✓ packages/compiler/test/pcb-layout.test.ts > @jlc/compiler M4 PCB layout, routers, compiler & error codes > covers LcedaUltraFastRouter, SpecctraExternalRouter, and classifyPcbDrcViolations 11ms
 ✓ packages/compiler/test/pcb-layout.test.ts > @jlc/compiler M4 PCB layout, routers, compiler & error codes > compiles PCB with self-healing round 2 and exports validated manufacturing package 629ms
 ✓ packages/compiler/test/pcb-layout.test.ts > @jlc/compiler M4 PCB layout, routers, compiler & error codes > covers 100% of M4 PCB error codes and preconditions (17/17 total COMPILER_ERROR_CODES) 3373ms

 Test Files  16 passed (16)
      Tests  123 passed (123)
   Start at  17:44:24
   Duration  5.45s
```

### 5.2 `bench-01-usbc-ldo` 实机端到端（`test:e2e:bench01`）、进程清理与磁盘核查

执行命令：
```bash
./scripts/mayx.sh exec 'pnpm test:e2e:bench01 && (pgrep -fa "lceda-pro|Xvfb" || echo "Lingering processes: NONE")' && ./scripts/mayx.sh df
```

实测输出：
```text
$ vitest run --no-file-parallelism packages/bridge/test/bridge.e2e.test.ts packages/catalog/test/catalog.e2e.test.ts packages/compiler/test/sch-compiler.e2e.test.ts packages/compiler/test/pcb-compiler.e2e.test.ts

 RUN  v3.2.7 <repo-root>

stdout | packages/compiler/test/pcb-compiler.e2e.test.ts > @jlc/compiler live headless E2E PCB compiler on mayx > compiles bench-01-usbc-ldo end-to-end (Gate 2 SCH -> Gate 3 PCB), passes 0 ratlines + client/offline DRC + 3-way parity, and exports manufacturing package
[M4 E2E Gate 3 Metrics] {"roundsUsed":1,"unroutedRatlines":0,"formatValidation":{"ok":true,"input":{"kind":"file","bytes":325241,"records":1188,"bom":false,"crlf":false,"path":"<lceda-projects>/bench-01-usbc-ldo-1796377498367-1/pcb/PCB1.epcb2"},...,"summary":{"error":0,"warning":4,"info":1,"byCode":{"SCHEMA_REQUIRED":4,"REF_UNVERIFIABLE":1}}},"gates":[{"gateId":"G1","ok":true,"errors":0,"warnings":0,"durationMs":0.44},{"gateId":"G2","ok":true,"errors":0,"warnings":3,"durationMs":0.18},{"gateId":"G3","ok":true,"errors":0,"warnings":0,"durationMs":1.23},{"gateId":"G4","ok":true,"errors":0,"warnings":0,"durationMs":20.55},{"gateId":"G5","ok":true,"errors":0,"warnings":0,"durationMs":0.33}],"netlistAudit":{"ok":true,"irPinCount":32,"schPinCount":32,"pcbPinCount":32,"diffs":[]},"clientPcbDrc":{"passed":true,"errorCount":0,"warningCount":0},"epcbStats":{"components":11,"pads":42,"tracks":136,"vias":14,"pours":1,"filledRegions":[{"net":"GND","layer":2,"regions":25,"polys":37}]},"artifacts":[{"kind":"gerber_zip","fileName":"Gerber.zip","sizeBytes":44832},{"kind":"bom_csv","fileName":"BOM.csv","sizeBytes":770},{"kind":"cpl_csv","fileName":"CPL.csv","sizeBytes":2071},{"kind":"pcb_top_png","fileName":"bench-01-usbc-ldo-top.png","sizeBytes":87307},{"kind":"pcb_bottom_png","fileName":"bench-01-usbc-ldo-bottom.png","sizeBytes":72529},{"kind":"delivery_report_json","fileName":"delivery-report.json","sizeBytes":4890},{"kind":"delivery_report_md","fileName":"delivery-report.md","sizeBytes":2939}],...}

 ✓ packages/compiler/test/pcb-compiler.e2e.test.ts (1 test) 72744ms
   ✓ @jlc/compiler live headless E2E PCB compiler on mayx > compiles bench-01-usbc-ldo end-to-end (Gate 2 SCH -> Gate 3 PCB), passes 0 ratlines + client/offline DRC + 3-way parity, and exports manufacturing package  72743ms
stdout | packages/compiler/test/sch-compiler.e2e.test.ts > @jlc/compiler live headless E2E schematic compiler on mayx > compiles bench-01-usbc-ldo to .eprj3, passes format validate + offline G1/G2/G3/G5 + IR↔SCH + client SCH_Drc, and exports valid PNG
[M3 E2E Gate 2 Metrics] {"roundsUsed":1,"formatValidation":{"ok":true,"summary":{"error":0,"warning":1,"info":1,"byCode":{"COMPANION_MISSING":1,"REF_UNVERIFIABLE":1}}},"gates":[{"gateId":"G1","ok":true,"errors":0,"warnings":0},{"gateId":"G2","ok":true,"errors":0,"warnings":3},{"gateId":"G3","ok":true,"errors":0,"warnings":0},{"gateId":"G5","ok":true,"errors":0,"warnings":0}],"netlistAudit":{"ok":true,"irPinCount":32,"schPinCount":32,"diffs":0},"clientSchDrc":{"passed":true,"errorCount":0,"warningCount":1},"png":{"fileName":"bench-01-usbc-ldo.png","sizeBytes":423695,"sha256":"16882c9c163e34e2f644b3f1aa6ac164ca89f771b1ee13326c1fe74bc8f831a7"}}

 ✓ packages/compiler/test/sch-compiler.e2e.test.ts (1 test) 42396ms
   ✓ @jlc/compiler live headless E2E schematic compiler on mayx > compiles bench-01-usbc-ldo to .eprj3, passes format validate + offline G1/G2/G3/G5 + IR↔SCH + client SCH_Drc, and exports valid PNG  42395ms
 ✓ packages/catalog/test/catalog.e2e.test.ts (1 test) 29824ms
   ✓ @jlc/catalog live E2E BOM resolution on mayx > locks all 11 instances (8 unique parts) of bench-01-usbc-ldo with real LCSC IDs and live geometry  29823ms
 ✓ packages/bridge/test/bridge.e2e.test.ts (1 test) 20038ms
   ✓ @jlc/bridge live headless E2E on mayx > starts managed Xvfb+owner daemon, creates blank .eprj3 project, runs format validate, and tears down cleanly  20037ms

 Test Files  4 passed (4)
      Tests  4 passed (4)
   Start at  17:44:40
   Duration  166.33s

Lingering processes: NONE
=== Local (<local-host>) ===
Filesystem      Size  Used Avail Use% Mounted on
/dev/vda3        49G   38G  9.0G  81% /

=== Remote (mayx) ===
Filesystem      Size  Used Avail Use% Mounted on
/dev/nvme0n1p8   22G  9.1G   12G  44% /
--- Directory Sizes ---
62M	<repo-root>
36K	~/.cache/uv
186M	~/.npm
```
