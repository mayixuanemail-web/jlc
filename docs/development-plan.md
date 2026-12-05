# 硬件许愿式开发工作流（Hardware Wish-Driven Workflow）开发计划

> 本文档基于已对齐的 10 项核心边界决策，结合 [JLCEDACli 与 `.eprj3` 基线参考](./jlceda-cli-eprj3-reference.md)、[项目环境清单](./environment.md) 以及对远端 `mayx` 实装 `lceda-pro v4.1.123` 的只读运行时探测结论编写，作为本项目从零落地的架构蓝图与实施路线图。

---

## 1. 目标概述与已对齐边界

本项目旨在以 **`JLCEDACli`（动态执行引擎）** 与 **`.eprj3`（静态数据引擎）** 为双底座，构建一套面向 2 层极简功能模块板的**确定性“硬件许愿式开发工作流”**：用户以自然语言提出硬件想法，经由结构化澄清、实库选型锁定、声明式原理图与 PCB 编译、离线与客户端双重门禁自愈，最终交付可直接上传嘉立创打样贴片的完整工程包。

### 已对齐的 10 项核心边界决策

| 维度 | 最终锁定边界 |
| :--- | :--- |
| **1. 端到端交付边界** | 全链路分阶段闭环：自然语言许愿 → 需求规格与 BOM 选型 → 原理图生成与门禁验证 → PCB 布局布线/铺铜/DRC → 可打样交付包（`.eprj3` + Gerber + BOM + CPL + 审核报告 + 正反面与原理图截图）；按里程碑先打通原理图再攻克 PCB |
| **2. 产品形态** | 确定性硬件引擎（CLI + MCP）+ 文件化声明式工作流状态机 + Agent Skills（由 Antigravity / Claude Code / Codex 等 Coding Agent 驱动），架构预留独立 Runner 与 Web 查看器扩展口 |
| **3. 人机审批关卡** | 三道强人类审批关卡：**Gate 1**（规格与 BOM 锁定）→ **Gate 2**（原理图门禁+截图签收）→ **Gate 3**（PCB 布局布线与打样包验收）；关卡内全自动闭环修复，同时支持 `--auto` 批跑评测模式 |
| **4. 复杂度与安全围栏** | **V1 极简功能模块板起步**：严格限定 **2 层、≤40 器件、低压直流（≤48V）**（电源模块、USB 转串口、单路传感器/驱动小板等）；涉及强电高压（>48V / AC 隔离）、射频天线调谐、细间距 BGA、高速等长总线（DDR/HDMI/MIPI）在规格门禁阶段硬拦截 |
| **5. 双引擎与 IR 分工** | Agent 只读写强类型声明式 IR（`spec.yaml` / `bom.lock.json` / `circuit.ir.json` / `pcb.ir.json`）；**动态引擎（`lceda-pro`）**负责实库检索、`SCH_Source*` 编译落盘、`importChanges` 同步、布线、铺铜、客户端 DRC、截图与制造导出；**静态 `.eprj3` 引擎**负责高速解析、五道离线门禁、三方网表对账（IR ↔ SCH ↔ PCB）与语义 Diff |
| **6. 元器件选型策略** | **黄金常用库优先 + 立创实库实时检索兜底**：内置实测验证的立创 SMT 基础库常用料目录，目录外器件经 `lceda-pro` 实时检索立创 C 编号并拉取真实引脚几何冻结至 `bom.lock.json`，**严禁编造引脚或占位封装** |
| **7. PCB 布局与布线** | 声明式约束布局（`pcb.ir.json` 板框、边缘接口锚点、功能分区防重叠）+ `lceda-pro` 异步极速自动布线（`startAutoRouting(ULTRA_FAST)`）+ 铺铜重建（`rebuildAllCopperRegions`）+ 离线/客户端 DRC 闭环修补；预留外置布线器（Specctra DSN/SES / FreeRouting）插件槽位 |
| **8. 主力技术栈** | **全栈 TypeScript（Node.js 22 + pnpm Monorepo）**，与 `lceda-pro invoke` JS API、JSON Schema / Zod 及 MCP SDK 完全同构 |
| **9. 桥接运行拓扑** | 引擎面向同机 `lceda-pro` 直连设计，内置无头桥接管理器（按需托管 `Xvfb` + `lceda-pro --owner` 守护与空闲回收，CLI 会话强制 `--destroy`，绝不触碰 `origin: "user"` 会话）；本仓库开发测试统一经 [`scripts/mayx.sh`](../scripts/mayx.sh) 在 `mayx` 执行，核心引擎零 SSH 耦合 |
| **10. V1 黄金验收基准** | **单板先行打穿**：以 `bench-01-usbc-ldo`（USB-C 5V→3.3V LDO 稳压电源模块，约 11 器件）作为 V1 唯一端到端验收基准，先把全链路一次成功率打磨到极高，验收后再扩充串口、传感器与驱动基准集 |

> [!IMPORTANT]
> **明确的非目标（Out of Scope for V1）**：
> - 不支持 SPICE 仿真、电磁/热仿真、3D 光追渲染（`lceda-pro` CLI 均不提供）。
> - 不做 >2 层板、>40 器件复杂 MCU 主板、强电/射频/BGA/高速等长总线。
> - 严格遵守 [`AGENTS.md`](../AGENTS.md) 算力红线：禁止在本地 2v2G 机器运行任何依赖安装、编译、测试或 `lceda-pro` 进程，全部重负载卸载至 `mayx`。

---

## 2. 系统总体架构与状态机设计

### 2.1 分层架构与数据流

```mermaid
flowchart TD
    User["用户自然语言许愿"] --> Skill["Agent Skill (hardware-wish)"]
    Skill --> Entry["统一入口: CLI (jlc-wish) / MCP (jlc-wish-mcp)"]

    subgraph Workflow["工作流状态机与门控层 (@jlc/workflow)"]
        SM["StateMachine (state.json + 上游 SHA256 关卡锁)"]
        Guard["V1 复杂度与安全围栏检查器"]
        SM --> Guard
    end

    Entry --> Workflow
    Entry --> Catalog["黄金库 + 立创实库解析器 (@jlc/catalog)"]
    Entry --> Compiler["声明式硬件编译器 (@jlc/compiler)"]
    Entry --> Static["静态 .eprj3 引擎与五道门禁 (@jlc/eprj3)"]

    subgraph IR["声明式强类型中间产物 (@jlc/ir)"]
        Spec["spec.yaml"]
        Bom["bom.lock.json"]
        SchIR["circuit.ir.json"]
        PcbIR["pcb.ir.json"]
    end

    Workflow --> IR
    Catalog --> Bom
    IR --> Compiler

    subgraph DualEngine["双引擎底座"]
        Bridge["动态桥接层 (@jlc/bridge) - lceda-pro v4.1.123 + Xvfb 守护"]
        FS[".eprj3 文件夹工程 (.eprj3 / .esch2 / .epcb2 / .ecfg)"]
    end

    Compiler --> Bridge
    Catalog --> Bridge
    Bridge <-->|"双向落盘同步 + 四大等待屏障"| FS
    Static <-->|"零 Electron 高速读写/审计/Diff"| FS

    Bridge --> Deliver["可打样交付包: Gerber + BOM + CPL + PNG + 审核报告"]
    Static --> Deliver
```

### 2.2 三关卡状态机流转

```mermaid
stateDiagram-v2
    [*] --> INIT
    INIT --> SPEC_DRAFT: 澄清需求生成 spec.yaml
    SPEC_DRAFT --> BOM_LOCKED: 通过安全围栏 + bom resolve 冻结实库引脚
    BOM_LOCKED --> GATE1_APPROVED: 人类签收 Gate 1 (或 --auto)

    GATE1_APPROVED --> SCH_COMPILED: sch compile (SCH_Source* + 双等待屏障)
    SCH_COMPILED --> SCH_VERIFIED: 离线门禁 + SCH_Drc + IR↔SCH对账 + PNG 通过
    SCH_COMPILED --> SCH_COMPILED: 门禁失败 → 自动修复循环 (<=3轮)
    SCH_VERIFIED --> GATE2_APPROVED: 人类签收 Gate 2 (或 --auto)

    GATE2_APPROVED --> PCB_COMPILED: importChanges + 约束布局 + ULTRA_FAST 布线 + 铺铜
    PCB_COMPILED --> PCB_VERIFIED: 0 飞线 + 离线/客户端 DRC 全绿 + 三方网表一致
    PCB_COMPILED --> PCB_COMPILED: 飞线/DRC 失败 → 自动修补循环 (<=3轮)
    PCB_VERIFIED --> DELIVERED: 导出 Gerber / BOM / CPL / 正反面 PNG / 审核报告
    DELIVERED --> GATE3_APPROVED: 人类最终签收 Gate 3 (或 --auto)
    GATE3_APPROVED --> [*]
```

**关键一致性不变量（上游 SHA-256 关卡锁）**：
- 每次签收 Gate 1 / Gate 2 / Gate 3 时，状态机记录当前上游 IR（`spec.yaml`、`bom.lock.json`、`circuit.ir.json`、`pcb.ir.json`）的规范化 SHA-256 摘要；若上游产物被修改，下游 Gate 锁自动失效并提示重新编译与验证，杜绝“图纸已修改但制造包仍使用旧快照”。

---

## 3. 实测 `lceda-pro v4.1.123` API 契约与关键坑点

开发计划中的调用契约均已对照 `mayx` 实装 `lceda-pro v4.1.123` 完成只读探测，以下实测结论直接约束各模块实现：

> [!WARNING]
> **已实测确认的 10 项运行时接口差异与坑点（编码阶段必须严格规避）**：
> 1. **Stderr GPU 噪声隔离**：无头 `Xvfb` 环境下，每次运行 `lceda-pro` 均会向 `stderr` 输出 Chromium `Exiting GPU process due to errors during initialization` 日志；CLI Runner 必须**仅解析 `stdout`**，严禁合并 `stderr` 到 JSON 解析流。
> 2. **空工程初始化顺序**：`DMT_Project.createProject(..., EDMT_ProjectFileFormat.EPRJ3)` 创建的新工程**不初始化任何文档**（`getAllBoardsInfo` 等返回空数组）；必须显式依次调用 `DMT_Schematic.createSchematic`、`DMT_Pcb.createPcb`、`DMT_Board.createBoard(schUuid, pcbUuid)`，并在每步之后 `await DMT_Project.waitForReady()`。
> 3. **覆铜重建真实方法名**：实测 `PCB_PrimitivePour` 的公开方法为 **`rebuildAllCopperRegions()`** 与 **`rebuildCopperRegionsByLayer()`**（而非早期资料记载的 `rebuildCopperRegion`）。
> 4. **网表导入去弹窗参数**：`PCB_Document.importChanges(schUuid, true)` 需传 `force = true` 跳过交互确认弹窗并等待同步完成。
> 5. **极速异步自动布线前提**：官方 CLI 强烈推荐 `PCB_Document.startAutoRouting({ optimization: EPCB_AutoRoutingOptimization.ULTRA_FAST, engineConfig })`；调用前**必须先打开并激活目标 PCB 标签页**（否则抛 `DOCUMENT_NOT_ACTIVE`），并轮询 `getAutoJobStatus(jobId)` 至 `completed`（取消或外部超时中断会丢弃全部已算走线）。
> 6. **结构化 PCB DRC 完整性校验**：`PCB_Drc.checkDetailed()` 返回展平的 `IPCB_DrcResult` / `IPCB_DrcViolation`；若任意规则执行失败会抛出 `INCOMPLETE_RESULT`，**绝不可视作检查通过**。
> 7. **双层信封陷阱**：`invoke` 顶层 `ok: true` 仅代表 JS 执行完毕，内部调用 `SCH_Source*` 必须校验内层 `{ ok, value, error }` 并在失败时显式 `throw`；`format validate` 必须校验内层 `value.ok`。
> 8. **冷启动精准拉库**：`LIB_Device.getByLcscIds(lcscId)` 不依赖尚未就绪的系统库列表，冷启动即可调用，适合黄金常用库验证；按关键字批量选型使用 `LIB_Device.batchSearchDevices`。
> 9. **原生外置布线器与事务支持**：`PCB_ManufactureData.getDsnFile()` 与 `PCB_Document.importAutoRouteSesFile()` 在 `v4.1.123` 均原生可用，为后续接入 FreeRouting 预留零改造通道；`PCB_Document.beginCommandGroup()` / `commitCommandGroup()` / `rollbackCommandGroup()` 支持布局冲突原子回滚。
> 10. **`.eprj3` 静态格式陷阱**：除文件最后一行外每行末尾必须带 `|` + LF；SCH 坐标 `1 unit = 10 mil`、PCB 坐标 `1 unit = 1 mil`、Y 轴向上；矩形 `["R", x, y, w, h, rot, r]` 左上角锚点向 `-y` 延伸；焊盘/过孔规则继承字段 `null` 表示继承规则、`0` 表示显式覆盖；`CANVAS` 仅限 7 类白名单文档；兼容实测 `groupId`（`""` 与 `0`）以及布尔 `0/1` 与 `true/false`。

---

## 4. Monorepo 目录结构与模块职责

根目录采用 `pnpm` workspace Monorepo（所有安装、构建与测试均在 `mayx` 执行）：

```text
jlc/
├── package.json                       # 根脚本与 workspace 元数据 (Node >=22, pnpm 12)
├── pnpm-workspace.yaml                # packages/* 工作区配置
├── tsconfig.base.json                 # 严格 TypeScript 基线配置 (ESM / NodeNext)
├── vitest.config.ts                   # 单测与集成测试配置
├── packages/
│   ├── ir/                            # @jlc/ir — 声明式 IR Schema、单位换算、规范化 IO 与 V1 安全围栏
│   ├── eprj3/                         # @jlc/eprj3 — 静态 .eprj3 解析/序列化/五道离线门禁/网表审计/Diff
│   ├── bridge/                        # @jlc/bridge — lceda-pro CLI 探测、无头 Xvfb 守护与类型化 API 封装
│   ├── catalog/                       # @jlc/catalog — 黄金 SMT 基础库目录与立创实库引脚锁定器
│   ├── compiler/                      # @jlc/compiler — 原理图与 PCB 声明式编译器 + IRouterBackend
│   ├── workflow/                      # @jlc/workflow — 三关卡状态机、校验编排与交付报告生成
│   ├── cli/                           # @jlc/cli — jlc-wish 统一命令行入口
│   └── mcp/                           # @jlc/mcp — jlc-wish-mcp (stdio) MCP 服务器
├── benchmarks/
│   └── bench-01-usbc-ldo/             # V1 唯一黄金验收基准板 (USB-C 5V→3.3V LDO 电源模块)
│       ├── wish.yaml                  # 原始自然语言许愿与约束
│       ├── spec.yaml                  # 基准规格书
│       ├── circuit.ir.json            # 基准原理图 IR
│       └── pcb.ir.json                # 基准 PCB 约束布局 IR
└── .agents/
    └── skills/
        ├── mayx-remote/SKILL.md       # [已有] 远端算力规范
        └── hardware-wish/SKILL.md     # [新增] 硬件许愿式开发 Agent 工作流 Skill
```

### 各组件核心设计

- **`@jlc/ir`**：定义 `wish.yaml`、`spec.yaml`、`bom.lock.json`、`circuit.ir.json`、`pcb.ir.json` 及门禁/审计/交付报告的 Zod Schema，提供毫米/mil/原理图单位换算、确定性规范 JSON 序列化与 SHA-256 计算、V1 安全围栏 `evaluateV1Guardrails()`，以及跨阶段校验 `validateCircuitAgainstBom()` 与 `validatePcbAgainstCircuit()`（杜绝幻觉引脚、短接冲突与循环相对布局）。
- **`@jlc/eprj3`**：零 Electron 依赖的高速离线引擎，包含 V3/V4 行式日志解析序列化器（严格维护 `||`、末行无 `|`、`(ticket, id)` 最终一致性）、语义工程装载器、G1–G5 五道离线门禁（格式、`E001–E008`/`W001–W003` ERC、`L001–L010` 版面、`D001–D014` 离线 PCB DRC、`I001–I006` 设计意图含 USB-C CC 5.1kΩ 与 LED 限流/极性）、IR↔SCH↔PCB 三方网表对账器与语义 Diff。
- **`@jlc/bridge`**：只读探测（版本门禁 `>= v4.1.118` + `HALF_OFFLINE` 模式检查）、按需托管 `Xvfb` + `lceda-pro --owner` 无头守护与空闲优雅 `stop`、`stdout`/`stderr` 分离与 `--code-file` 执行器、`withSession`（`finally` 必然 `--destroy` 且绝不触碰 `origin: "user"` 会话），以及工程/库/原理图/PCB/校验全套类型化 API 封装。
- **`@jlc/catalog`**：内置 V1 精选立创 SMT 基础库目录（优先覆盖 USB-C 16P 母座、3.3V LDO、0603 阻容、LED、2.54mm 排针等），未命中器件通过 `LIB_Device.batchSearchDevices` 检索并经 `getByLcscIds` 与符号/封装几何回读真实引脚号与包围盒，冻结至 `bom.lock.json`。
- **`@jlc/compiler`**：
  - **原理图编译器（两阶段精确热点连线）**：Pass 1 放置器件 → Pass 2 调 `SCH_SourcePin.getGeometry` 读取真实引脚热点坐标与朝向，生成正交短引出线与 `NetFlag`/`NetLabel`/`setNoConnect` → 等待 `waitForPersistReady` + `waitForAllDocsConsistent` → 运行 `format validate` + `SCH_Drc.check` + 导出 PNG。
  - **PCB 编译器**：`importChanges(schUuid, true)` → 绘制板框（`layerId: 11`）→ 事务性约束布局求解（冲突自动 `rollbackCommandGroup` 微调）→ `IRouterBackend`（默认 `LcedaUltraFastRouter`，预留 `SpecctraExternalRouter`）→ 底层 GND 铺铜并调 `rebuildAllCopperRegions()` → ≤3 轮飞线/DRC 自愈 → 导出 `Gerber.zip`、`BOM.csv`、`CPL.csv`、顶底层 PNG 与 `delivery-report.md`（明确区分本地已检 / 客户端已检 / 仍需人工确认的 3D 与热评估项）。
- **`@jlc/workflow` + `@jlc/cli` + `@jlc/mcp` + `hardware-wish` Skill**：提供状态机持久化、上游 SHA-256 失效检测、`--auto` 模式与完整 CLI/MCP 工具暴露。

---

## 5. V1 黄金验收基准板：`bench-01-usbc-ldo`

- **功能定义**：USB-C 5V 输入转 3.3V 稳压电源模块（支持 Type-C 5V 源端 CC 识别、3.3V 电源绿色指示灯、2.54mm 1×4P 排针引出 `VBUS`/`3V3`/`GND`）。
- **机械与工艺**：2 层板，尺寸 `35 mm × 22 mm`；USB-C 16P 母座锚定西边（`west`），2.54mm 排针锚定东边（`east`）；底层整面 `GND` 铺铜（距板边缩进 ≥12 mil）；电源网络（`VBUS` / `3V3` / `GND`）线宽 `20 mil`，信号网络 `8 mil`；嘉立创标准 2 层板工艺（最小线宽/间距 `6 mil`，最小钻孔 `12 mil`，最小孔环 `4 mil`，铜距板边 `12 mil`）。
- **器件清单（11 颗，优先立创 SMT 基础库）**：
  - `J1`：USB Type-C 16P 母座
  - `R1`, `R2`：5.1kΩ 0603 电阻（CC1/CC2 下拉）
  - `U1`：3.3V LDO 稳压器（如 AMS1117-3.3）
  - `C1`, `C2`：输入 10uF 0805 + 100nF 0603 去耦电容
  - `C3`, `C4`：输出 10uF 0805 + 100nF 0603 去耦电容
  - `D1`, `R3`：0603 绿色 LED + 1kΩ 0603 限流电阻
  - `H1`：2.54mm 1×4P 排针

---

## 6. 分阶段里程碑（M0 – M5）与硬退出标准

所有构建、类型检查、单元测试与 `lceda-pro` 端到端测试均通过 [`scripts/mayx.sh`](../scripts/mayx.sh) 在 `mayx` 执行：

| 里程碑 | 交付内容 | 硬退出验收标准 |
| :--- | :--- | :--- |
| **M0：Monorepo 基座与 IR 契约** | `pnpm` 工作区、TS/Vitest 基座、`packages/ir`（4 套 IR Schema + V1 围栏 + 跨层校验器）、`bench-01-usbc-ldo` 初始基准 | `mayx.sh run "pnpm install --frozen-lockfile && pnpm -r build && pnpm -r typecheck && pnpm test"` 全绿；围栏与校验器测试覆盖全部规则 |
| **M1：静态 `.eprj3` 引擎与五道门禁** | `packages/eprj3`（行日志读写、语义装载、G1–G5 离线门禁、三方网表审计、语义 Diff） | 针对真实客户端导出 `.eprj3` 样本及覆盖 `E001–E008`/`L001–L010`/`D001–D014`/`I001–I006` 的全量正反测试全绿 |
| **M2：`lceda-pro` 无头桥接与黄金库** | `packages/bridge` + `packages/catalog` | `mayx` 集成测试：无头创建空白 `.eprj3` 工程、锁定 `bench-01-usbc-ldo` 全部 11 颗器件真实立创 C 编号与引脚几何、退出后零残留 `lceda-pro`/`Xvfb` 进程 |
| **M3：原理图编译器（Gate 1–2 闭环）** | `packages/compiler` 原理图编译器 + PNG 导出 | `bench-01-usbc-ldo` 编译通过 `lceda-pro format validate`、离线格式/ERC/版面/意图/IR↔SCH 网表对账、客户端 `SCH_Drc.check`，产出清晰原理图 PNG |
| **M4：PCB 编译器与制造包（Gate 3 闭环）** | `packages/compiler` PCB 编译器 + 铺铜/自愈 + 制造包导出 | `bench-01-usbc-ldo` 达成 **0 飞线**、**0 离线 PCB DRC 错误**、**0 客户端 `PCB_Drc.checkDetailed()` 错误（非 `INCOMPLETE_RESULT`）**、**IR↔SCH↔PCB 三方网表 100% 一致**，导出非空 `Gerber.zip`/`BOM`/`CPL`/顶底层 PNG/`delivery-report.md` |
| **M5：状态机、CLI/MCP 与 Agent Skill** | `packages/workflow`、`packages/cli`、`packages/mcp`、`.agents/skills/hardware-wish/SKILL.md` | 分别以 `--auto` 模式与模拟三关卡人工审批流端到端跑通 `bench-01-usbc-ldo`；验证上游改 IR 自动失效下游 Gate；同步 [`docs/environment.md`](./environment.md) 与通过公开仓库隐私审计 |

---

## 7. 验证与质量保障策略

### 自动化验证（统一在 `mayx` 执行）
- **快速静态与单元测试**（无 Electron 依赖）：
  ```bash
  ./scripts/mayx.sh run "pnpm -r build && pnpm -r typecheck && pnpm test:unit"
  ```
- **端到端无头桥接测试**（M2 起纳入，`mayx` `Xvfb` + `lceda-pro v4.1.123`）：
  ```bash
  ./scripts/mayx.sh run "pnpm test:e2e:bench01"
  ```
- **环境同步与隐私审计**：每次新增依赖、系统包或脚本配置，必须同步更新 [`docs/environment.md`](./environment.md)，确认无内网 IP、本机名、绝对家目录路径或凭据后执行 `./scripts/mayx.sh sync`。

### 人工验收核对
- **Gate 2**：查看原理图导出 PNG，确认符号方向清晰、无穿线、电源标识与网络标签可读。
- **Gate 3**：查看 PCB 正反面 PNG 并在桌面客户端打开 `.eprj3` 复核 3D 机械干涉、USB-C 伸出板边尺寸、丝印可读性与下单预览。

---

## 8. Web UI 扩展（M6 – M8）：边界对齐与实施

> 2026-12-05 边界对齐结论：在 CLI（`jlc-wish`）与 MCP（`jlc-wish-mcp`）之外新增**第三个人类入口——Web UI**，把命令行交互升级为浏览器控制台；引擎能力零扩张，UI 只是 `WorkflowManager` 的又一个薄封装。

### 8.1 已对齐的 UI 边界（B1–B4）

| 边界 | 锁定结论 |
| :--- | :--- |
| **B1 宿主形态** | monorepo 新增 `packages/api`（`@jlc/api`，HTTP 服务层）与 `packages/web`（`@jlc/web`，Vite + React SPA），全栈 TypeScript 与现有 8 包同构；构建/测试统一走 `mayx.sh` |
| **B2 引擎契约** | HTTP API 层**进程内直连 `WorkflowManager`**（与 CLI/MCP 同级），复用 `WorkflowError` 结构化错误码信封；UI 不 spawn CLI 子进程、不桥 MCP stdio |
| **B3 读写边界** | UI 对声明式 IR（`spec.yaml` / `bom.lock.json` / `circuit.ir.json` / `pcb.ir.json`）**只读** + 触发阶段 + 三关卡签收；IR 写入仍归 Agent Skill（保住核心决策 #5「Agent 只读写 IR」） |
| **B4 运行拓扑** | Web 服务端与 `lceda-pro` 引擎同在 `mayx` 同机部署，浏览器远程访问；保住「核心引擎零 SSH 耦合」；本地 2v2G 机器零负载 |

### 8.2 包结构与 API 契约

```text
packages/
  api/   # @jlc/api — node:http 零依赖 HTTP 服务层：项目注册、作业模型（分钟级编译 → 202 + job）、
         #           SSE 进度流、IR 只读端点、静态产物下载、audit 端点
  web/   # @jlc/web — Vite + React SPA 五视图：项目列表 / 状态时间线 / Gate1（spec+BOM）/ Gate2（原理图 PNG）/ Gate3（PCB+交付包）
```

| 方法 & 路径 | 作用 | 对应引擎调用 |
| :--- | :--- | :--- |
| `POST /api/projects` | 注册并初始化项目（`dir` + 可选 wish 覆盖） | `initProject` |
| `GET /api/projects` | 项目列表（服务端注册表 → 状态摘要） | `getStatus` |
| `GET /api/projects/{id}/status` | 当前状态 + 失效关卡 | `getStatus` |
| `POST /api/projects/{id}/spec/validate` | 校验规格 + V1 围栏 | `validateSpecStage` |
| `POST /api/projects/{id}/bom/resolve` | 黄金库 + 实库锁定 BOM | `resolveBomStage` |
| `POST /api/projects/{id}/gates/{gate}/approve` | 三关卡签收（`approvedBy`） | `approveGate` |
| `POST /api/projects/{id}/jobs` | 提交作业：`sch_compile` / `pcb_compile` / `run`（`auto`）→ `202 { jobId }` | `compileSchematicStage` / `compilePcbStage` / `runWorkflow` |
| `GET /api/projects/{id}/jobs` · `GET /api/jobs/{jobId}` | 作业列表 / 单作业状态 | — |
| `GET /api/projects/{id}/jobs/{jobId}/events` | SSE 进度流（缓冲回放 + 实时追加） | — |
| `GET /api/projects/{id}/spec` · `/bom` · `/circuit` · `/pcb` | IR 只读 JSON（服务端按 Schema 解析校验） | 磁盘 IR |
| `GET /api/projects/{id}/artifacts/{kind}` | 产物下载（`schematic_png` / `pcb_top_png` / `pcb_bottom_png` / `gerber_zip` / `bom_csv` / `cpl_csv` / `delivery_report_md` / `delivery_report_json`），路径白名单防穿越 | `state.projectArtifacts` |
| `POST /api/audit` | 对任意 `.eprj3` 跑 G1–G5 离线审计 + 三方网表对账 | `runAllOfflineGates` |

- 错误统一信封 `{ ok: false, error: { code, message, details } }`，`code` 复用引擎错误码（`INVALID_IR_FILE` / `GUARDRAIL_FAILED` / `UPSTREAM_HASH_INVALIDATED` / `GATE_TRANSITION_DENIED` / `STAGE_EXECUTION_FAILED` / `AUDIT_FAILED` 等）；
- 作业模型：同项目同阶段串行（重复提交返回 `409`）；`sch/pcb compile` 分钟级 → 提交即返回 `202`，进度经 SSE 推送；bridge 生命周期仍由 `WorkflowManager` 内部托管，API 层退出零残留；
- 前端构建产物由 `@jlc/api` 静态托管（单进程单端口）。

### 8.3 里程碑 M6 – M8

| 里程碑 | 交付内容 | 硬退出验收标准 |
| :--- | :--- | :--- |
| **M6：HTTP API 层与作业模型** | `packages/api`（零依赖 `node:http` 服务、项目注册表、作业模型 + SSE、IR 只读、产物下载、audit） | `mayx.sh run "pnpm install --frozen-lockfile && pnpm -r build && pnpm -r typecheck && pnpm test:unit"` 全绿；API 单测覆盖全部端点、错误信封、作业串行 409、SSE 回放、产物防穿越 |
| **M7：Web 前端五视图** | `packages/web`（Vite + React：项目列表 / 状态时间线 / Gate1 / Gate2 / Gate3 签收视图 + 一键 run） | `mayx` 构建通过；前端对 M6 API 契约的视图级冒烟（vitest DOM 测试）全绿 |
| **M8：mayx 全链路 UI 驱动 E2E 与验收归档** | mayx 上 `bench-01-usbc-ldo` 经浏览器（API 驱动）完成三关卡人工签收全流程；`docs/environment.md` 同步 + 公开仓库隐私审计；`docs/milestones/m6–m8-acceptance.md` 归档 | 浏览器内三关卡签收直达 `GATE3_APPROVED`，七件交付物非空，零残留 `lceda-pro`/`Xvfb` 进程；验收记录 + Git 归档（`m<N>-accepted` tag） |
