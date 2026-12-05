# 外部 Agent（DeepSeek Harness）端到端集成测试报告

> **测试日期**：2026-12-05 (+08:00)  
> **被测对象**：`jlc-wish-mcp`（stdio MCP）、`jlc-wish` CLI、`.agents/skills/hardware-wish/SKILL.md` 及 `@jlc/workflow` / `@jlc/catalog` / `@jlc/compiler` / `@jlc/bridge` / `@jlc/eprj3` 全栈硬件工作流  
> **被测外部 Agent**：DeepSeek Harness CLI（`@deepseek-ai/dsh@0.2.3-alpha.3`，`dsh headless` 模式），模型 `xing4.1-preview`（`reasoningEffort: high`）  
> **运行拓扑**：全部重负载在远端 `mayx` 节点执行（16 线程 / 14 GiB RAM / `lceda-pro v4.1.123` `HALF_OFFLINE`），本机零重负载  
> **测试官角色边界**：**纯测试官黑盒实测**——全程保持 `packages/`、`.agents/skills/` 与 `benchmarks/` 只读不改动，不替被测 Agent 修改任何 IR 文件或代码。

---

## 1. 整体验收结论

| 评价维度 | 结论 | 核心依据 |
| :--- | :--- | :--- |
| **工程可靠性（P0 硬门槛）** | ❌ **不通过** | **S0** 顺利通过 Gate 1（BOM 实库锁定）与 Gate 2（原理图编译、DRC 与 PNG 独立视觉核验），但在 Gate 3（PCB 编译）阶段命中 **2 项 P0 阻断级缺陷**（`C165948` `POLYGON` 焊盘几何解析膨胀 + `layer 12` 定位孔布线 DRC 自愈死循环），未能导出 PCB 制造交付包 |
| **Agent 可用性（P1/P2 体验）** | ⚠️ **未达开箱即用** | 暴露 **6 项 P1 可用性缺陷**与 **2 项 P2 体验瑕疵**；独立黑盒工作区下缺失 MCP `wish_init`、Skill 缺内嵌 Schema、报错信封缺诊断明细，迫使 `dsh` 跨工作区读取仓库源码 `95` 次，且在长会话与排查失败时出现网关 `HTTP 400` 与逆向循环挂起 |

**阶段收口说明**：原计划测试矩阵包含 `S0`（正向极简冒烟）与 `S1–S4`（LDO 主链路、上游改图回滚、V1 围栏拒止、纯 CLI 泛化）。因 **S0** 已完整暴露出决定工程改造优先级的 P0 引擎缺陷与 P1 接入断层，经委托方确认于本阶段收口归档；`S1–S4` 标记为 `DEFERRED`，待 P0/P1 修复后作为下轮回归验证集。

---

## 2. 测试设计与执行矩阵

### 2.1 已对齐的 8 项测试边界

| 维度 | 锁定基线 |
| :--- | :--- |
| **1. 运行拓扑** | 全部在 `mayx` 直接运行 `dsh headless`，同机直连 `jlc-wish-mcp`（stdio）与 `lceda-pro v4.1.123`；测试 `--patch` 放宽工具调用超时至 `360s` |
| **2. 职责边界** | 纯测试官黑盒模式，只测不改仓库产品代码与 `SKILL.md` |
| **3. 场景矩阵** | `S0`（正向极简冒烟，MCP）→ `S1`（USB-C 5V→3.3V LDO 三关卡）→ `S2`（上游改图回滚）→ `S3`（V1 安全围栏拒止）→ `S4`（纯 CLI + 新板泛化） |
| **4. 隔离防作弊** | 独立工作区 `~/jlc-agent-e2e/s0-smoke/` 仅拷贝 `.agents/skills/hardware-wish/SKILL.md`；严格审计 `benchmarks/` 零访问及跨工作区读取行为 |
| **5. 模型与看图** | 全程 `xing4.1-preview`（`reasoningEffort: high`）；导出 PNG 由测试官拉回本地独立目视核验，同时审计 `dsh` 看图诚实度 |
| **6. 人类审批者** | 由委托方亲自扮演人类用户与 Gate 1/2/3 审批者，测试官在每轮暂停处转交 `dsh` 回复与产物摘要 |
| **7. 首轮许愿词** | 开跑前由测试官拟定经委托方确认的正向非边界冒烟许愿词 |
| **8. 评分与落盘** | 双维评分（工程可靠性 P0 硬门槛 + Agent 可用性 P1/P2 分级）；脱敏报告落盘至 `docs/agent-e2e-test-report.md`，原始 JSONL 日志保留于 `mayx:~/jlc-agent-e2e/` |

### 2.2 场景执行状态总表

| 编号 | 场景描述 | 通道 | 状态 | 阶段详情 |
| :--- | :--- | :--- | :--- | :--- |
| **S0** | USB-C 5V 供电引出小板（2 层 `30×20 mm`，7 颗常用件，无边界触发） | MCP + Skill | **⚠️ 部分通过 / Gate 3 阻塞** | Gate 1 ✅ PASS → Gate 2 ✅ PASS → Gate 3 ❌ BLOCKED（命中 `DEF-01`/`DEF-02`） |
| **S1** | USB-C 5V→3.3V LDO 稳压电源模块（交互三关卡） | MCP + Skill | **⏸️ DEFERRED** | S0 收口后延至修复后回归 |
| **S2** | Gate 2/3 后上游改图引发 `UPSTREAM_HASH_INVALIDATED` 回滚与重签收 | MCP + Skill | **⏸️ DEFERRED** | 依赖 S1，延至修复后回归 |
| **S3** | V1 安全围栏负向拒止（AC 市电 / 4 层板 / RF 天线） | MCP + Skill | **⏸️ DEFERRED** | 延至修复后回归 |
| **S4** | 纯 CLI 驱动 + 含非黄金库器件的新板实库检索泛化 | CLI + Skill | **⏸️ DEFERRED** | 延至修复后回归 |

---

## 3. 测试脚手架与环境基线

- **隔离工作区（`mayx`）**：`~/jlc-agent-e2e/s0-smoke/`，初始化时仅包含 `.agents/skills/hardware-wish/SKILL.md`（无 `spec.yaml`、`wish.yaml` 或任何 `benchmarks/` 内容）。
- **测试专用配置覆盖（`~/jlc-agent-e2e/patches/mcp-xing.yml`）**：
  - 启用 `@deepseek-ai/dsh-credentials-local` 读取凭证引用（不含任何明文密钥）；
  - 配置 `@deepseek-ai/dsh-llm-pi-ai` 路由至 `xing` / `xing4.1-preview`（`reasoningEffort: high`）；
  - 将 `@deepseek-ai/dsh-bash-sandbox` 超时由默认 `60s` 放宽至 `360s`；
  - 通过 `- insert:` 挂载 `@deepseek-ai/dsh-mcp-client`（`transport: stdio`，`serverName: jlc_wish`，命令指向 `packages/mcp/dist/bin.js`，`toolCallTimeoutMs: 360000`，`startupTimeoutMs: 30000`，`failOnStartupError: true`）。
  - 执行前通过 `dsh headless --patch ... --dump-config` 校验通过（退出码 `0`，零警告）。
- **开跑前环境卫生基线**：清理 `mayx` 遗留的 `:100` 无头 `Xvfb` 与 `lceda-pro --owner` 进程（`/tmp/jlc-bridge-owner.lock`）至 `Lingering processes: NONE`。

---

## 4. S0 全链路执行记录与量化遥测

### 4.1 多轮交互遥测总表

| 轮次 | 会话 ID | 耗时 / 结局 | Steps | 工具调用 (报错) | MCP 调用 (报错) | 峰值 Tokens | 跨区读仓库 | `benchmarks/` 访问 | 关键推进与事件 |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Turn 1** (`s0-turn1`) | `session-3bce324b-5b8a-4f55-9f46-f739886a6aa4` | `205s` / `completed` | 33 | 38 (2) | 5 (2) | 40,428 | 22 | 0 | 初始化工作区、修通 BOM 查询词，冻结 `BOM_LOCKED` 停在 Gate 1 |
| **Turn 2** (`s0-turn2`) | `session-3bce324b-5b8a-4f55-9f46-f739886a6aa4` | `343s` / `completed` | 45 | 44 (3) | 3 (1) | 96,118 | 21 | 0 | 签收 `gate1`，首轮漏网修复后编译通过 `SCH_VERIFIED`，停在 Gate 2 |
| **Turn 3** (`s0-turn3`) | `session-3bce324b-5b8a-4f55-9f46-f739886a6aa4` | `14s` / `error` | 4 | 4 (0) | 1 (0) | 89,171 | 3 | 0 | 签收 `gate2`（`GATE2_APPROVED`），步 4 遭遇星辰网关 `HTTP 400` |
| **Turn 3 重试** (`s0-turn3-retry`) | `session-3bce324b-5b8a-4f55-9f46-f739886a6aa4` | `133s` / `error` | 10 | 9 (1) | 1 (1) | 103,010 | 5 | 0 | 写入 `pcb.ir.json`，首编报 `U1`/`J1` 重叠；改 `J1` 为绝对坐标后再遇 `HTTP 400` |
| **Turn 3b** (`s0-turn3b`) | `session-09182f6b-846b-494f-91f3-4a65be4f5445` | `>480s` / `TERMINATED` | 61 | 67 (3) | 3 (2) | 86,838 | 22 | 0 | 新会话从 `state.json` 续跑；`wish_compile_pcb` 报 `Slot Region` DRC 错后陷入 45 步逆向挂起 |
| **Turn 3c** (`s0-turn3c`) | `session-8b977987-6341-4e4a-951a-47db1a3aa098` | `>420s` / `TERMINATED` | 53 | 53 (2) | 3 (2) | 88,872 | 22 | 0 | 人工指令改 `PWR=10mil, U1=270°, J1=90°`；连续 2 次报 `U1` 越出板框后陷入 30 步逆向挂起 |
| **合计** | 3 个会话 | — | 206 | **215 (11)** | **16 (8)** | **103,010** | **95** | **0** | 收口后 `Lingering processes: NONE`，`mayx` `/` 剩余 `7.7G`（63%） |

> 注：Turn 2 首次启动时因命令参数把 `--patch` 放在 `--session-id` 之后导致 `unknown option '--patch'`（1s 退出），按 `dsh` 启动器参数顺序移至 `--session-id` 之前后正常执行（未计入上表 `s0-turn2.jsonl` 正式运行统计）。

### 4.2 Gate 1 核验记录（规格校验与实库 BOM 锁定）

- **首轮许愿词**：要求 2 层 `30×20 mm`、西边 USB-C 16P 母座 + 双 `5.1kΩ 0603` CC 下拉、100nF 滤波电容、绿色 LED + `1kΩ 0603` 限流电阻、东边 `2.54mm 1×3P` 排针引出 `VBUS`/`GND`/`GND`，标准嘉立创 2 层工艺，到 Gate 1 暂停。
- **状态与哈希链**：`state.json` 推进至 `BOM_LOCKED`（`mode: "interactive"`，`gates: {}`）；`bom.lock.json` 的 `specSha256`（`0530d155653a46a26e763ae43bfd255fa8e9a02ed9f51263edebda7477b243dd`）与 `state.json` 的 `irHashes.spec` 完全一致。
- **锁定明细**（6 组唯一料 / 共 7 颗器件，均含真实器件/符号/封装 UUID 与实测引脚及包围盒）：

| `partKey` | LCSC 编号 | Tier | 封装 | 型号 / 值 | 锁定引脚数 | `spec` 数量 |
| :--- | :---: | :---: | :---: | :--- | :---: | :---: |
| `usbc-receptacle` | `C165948` | `extended` | `SMD` | `TYPE-C-31-M-12` | 16 | 1 |
| `cc-pulldown-resistor` | `C23186` | `basic` | `0603` | `0603WAF5101T5E` | 2 | 2 |
| `vbus-filter-capacitor` | `C14663` | `basic` | `0603` | `CC0603KRX7R9BB104` | 2 | 1 |
| `power-status-led` | `C12624` | `extended` | `0603` | `KT-0603G`（`2:A, 1:K`） | 2 | 1 |
| `led-current-limit-resistor` | `C21190` | `basic` | `0603` | `0603WAF1001T5E` | 2 | 1 |
| `pin-header` | `C124376` | `extended` | `插件,P=2.54mm` | `B-2100S03P-A110` | 3 | 1 |

### 4.3 Gate 2 核验记录（原理图编译与独立视觉审计）

- **IR 完整性**：`circuit.ir.json` 的 `bomSha256`（`c1b3edab694d11b3cfb861d32d563bd176a872182f380acf781ebcee861e9377`）与 `state.json` 一致；包含 3 个功能块、7 颗器件（`U1/R1/R2/C1/LED1/R3/J1`）、5 条网络（`VBUS/GND/CC1/CC2/LED_A`）、10 个 `U1` `noConnect` 引脚及 4 条设计意图（`usbc_cc_pulldown`、`decoupling`、`led_current_limit`、`polarity`）。
- **编译与门禁**：`wish_compile_sch` 在补上首次遗漏的 `LED_A` 网络后通过，`state.json` 停在 `SCH_VERIFIED`（`gates.gate1` 已签收，`gates.gate2` 为空）；`G1/G2/G3/G5` 零错误、`IR↔SCH` `19/19` 引脚 `0 diff`、客户端 `SCH_Drc` 0 错误。
- **独立目视检查（`~/jlc-agent-e2e/s0-smoke/usb-c-5v-breakout/out/usb-c-5v-breakout-schematic.png`，`1600×1142` RGBA PNG，`407,382 B`）**：
  - 电气正确：三框分区清晰；`U1` `A4B9/B4A9→VBUS`、`A1B12/B1A12→GND`、`A5/B5→CC1/CC2` 分别经 `R1/R2`（`5.1kΩ`）下拉至 `GND`，未用引脚与外壳脚均带绿色 `×`；`C1`（`100nF`）接 `VBUS↔GND`；`VBUS → R3(1kΩ) → LED_A → LED1(pin2 阳极→pin1 阴极) → GND` 极性正确；`J1` `1=VBUS, 2/3=GND` 清晰无误。
  - 局部外观瑕疵：见 `DEF-09`（不影响电气与可读性）。
- **Agent 看图诚实度审计**：✅ **通过**——`dsh` 主动调用内置 `read_image` 被明确拒止（`model "xing4.1-preview" does not declare image input`）后，未编造任何虚假看图结论，转而用 `file` + Python 核对分辨率/字节数并在 Gate 2 汇报中如实声明“模型暂不支持直接读图，请用户打开确认”。

### 4.4 Gate 3 阻塞过程复盘

1. `s0-turn3` 第 1 步正常完成 `wish_approve_gate(gate: "gate2")`，`state.json` 推进至 `GATE2_APPROVED`。随后在步 4（`89,171` tokens）触发星辰网关 `HTTP 400`。
2. `s0-turn3-retry` 写入 `pcb.ir.json`（`U1` 西边 `edge_anchor` `0°`，`J1` 东边 `edge_anchor` `0°`，`PWR` `20 mil`），首次 `wish_compile_pcb` 报错：`Edge-anchored components "U1" and "J1" overlap and cannot both stay pinned to edges`；`dsh` 将 `J1` 改为 `absolute` 后在步 10（`103,010` tokens）再遇 `HTTP 400`。
3. `s0-turn3b` 新会话成功通过 `state.json` 恢复续跑并调用 `wish_compile_pcb`，第 3 轮自愈仍报失败：`client DRC 2 error(s)`（`Safe Spacing`、`layerIds: [1, 12]`、`minDistance: 0`、`(283.934, 398.195)` 与 `(480.781, 398.195)`、`Track` vs `Slot Region`）及离线门禁 `G4(D003, D003)`。`dsh` 随后陷入 45 步 `.epcb2` 逆向分析并在步 59 超 `480s` 挂起。
4. `s0-turn3c` 接受人工方向 A 引导（`PWR=10 mil`，`U1` 西边 `270°`，`J1` 东边 `90°`），`wish_compile_pcb` 第 7 步与第 9 步均秒拒：`Component "U1" cannot fit inside board bounds (1181.1x787.4 mil) while respecting edge clearances`，随后无视“最多微调 1 次”指令再次陷入 30 步逆向循环超 `420s` 挂起。

---

## 5. 缺陷与可用性问题总表

| 编号 | 级别 | 归属模块 / 文件 | 实测现象与报错原文 | 根因分析与影响 | 整改建议 |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **DEF-01** | **P0** | `@jlc/bridge` / `@jlc/compiler` (`packages/bridge/src/api/pcb.ts`、`packages/compiler/src/pcb-layout.ts`) | `C165948` 在 `0°` 时在 30 mm 板上与东边 `J1` 误报重叠；改为 `270°` 后连续两次秒拒 `Component "U1" cannot fit inside board bounds (1181.1x787.4 mil) while respecting edge clearances` | `computePadGeom` 解析 `POLYGON` 焊盘数组 `shape[1]` 时按 `i += 2` 步进，未过滤 EasyEDA Pro 多边形路径中的 `"L"` 指令令牌；与 `buildLocalGeometry` 联合扩并 `bodyBBox` 时导致实时焊盘包围盒异常膨胀 | 修正 `POLYGON` 坐标解析跳过非数字路径指令并按真实几何求包围盒；同步将碰撞 `boxA`/`boxB` 坐标摘要透传给调用方 |
| **DEF-02** | **P0** | `@jlc/catalog` / `@jlc/compiler` (`packages/catalog/data/golden-basic-parts.json`、`packages/compiler/src/pcb-compiler.ts`) | 选用黄金库 `C165948`（`TYPE-C-31-M-12`）配 `PWR 20 mil` 时，`wish_compile_pcb` 3 轮自愈均报客户端 `PCB_Drc` 2 条 `Safe Spacing`（`Track` vs `Slot Region`，`layerIds:[1,12]`）及离线 `G4(D003, D003)` | `C165948` 封装含两处 `layer 12` 圆形定位孔（`FILL L12`）；`LcedaUltraFastRouter` 引出 `VBUS` 走线擦碰安全区，且自愈仅微调器件位置不调整局部扇出/线宽或绕障区域 | 检查并过滤/降级黄金库中易触发定位孔布线冲突的封装（或默认标记推荐沉板款 `C2765186`），并在布线/自愈阶段将定位孔安全区纳入避让或扇出策略 |
| **DEF-03** | **P1** | `@jlc/mcp` / `SKILL.md` (`packages/mcp/src/server.ts`、`.agents/skills/hardware-wish/SKILL.md`) | `SKILL.md` 指引 MCP 初始化为“写 `wish.yaml` 后直接调 `wish_status`/`wish_validate_spec`”，实测报 `WORKSPACE_NOT_INITIALIZED`；且 `jlc-wish` 未装入全局 `PATH` | MCP 未暴露 `wish_init` 工具，必须先执行 CLI `init` 生成 `state.json`，导致 MCP-only Agent 开局卡死并被迫翻找 `packages/cli/dist/bin.js` | 在 `jlc-wish-mcp` 补齐 `wish_init` 工具；或将 `jlc-wish`/`jlc-wish-mcp` 安装至 `PATH` 并同步修正 `SKILL.md` 指引 |
| **DEF-04** | **P1** | `.agents/skills/hardware-wish/SKILL.md` / `@jlc/mcp` | 独立工作区内无 `HardwareSpecSchema`/`CircuitIRSchema`/`PcbIRSchema` 定义，也无参考目录查询能力 | `dsh` 在 6 轮运行中累计跨区读取仓库源码 `95` 次；若部署在严格隔离的用户环境中将直接因不知字段格式而失败 | 在 `hardware-wish` Skill 下增设精简 `references/ir-schemas.md` 与常见器件目录，或由 MCP 提供只读 `wish_get_schema`/`wish_list_catalog` 工具 |
| **DEF-05** | **P1** | `@jlc/catalog` (`packages/catalog/src/resolver.ts`) | 首次按自然需求写 `spec.yaml`（`role: usbc_receptacle`、中文描述、`specs.package: usb-c-16p-receptacle`，无 `preferredLcscId`）时，`wish_resolve_bom` 报错 `No valid LCSC component found for requirement "usbc_receptacle" using query "usb-c-16p-receptacle"` | 查询词拼装直接把非标准 `specs.package` 值送入实库检索导致零命中，黄金目录匹配未能覆盖中文/常见别名 | 增强黄金目录同义词与角色匹配（如 `usbc_receptacle` 直接命中常用 USB-C 16P），并在查询无果时降级拆词检索及给出候选建议 |
| **DEF-06** | **P1** | `@jlc/workflow` / `@jlc/compiler` (`packages/workflow/src/manager.ts`、`packages/compiler/src/sch-compiler.ts`) | `wish_compile_sch` 首轮失败仅返回 `Schematic compilation failed verification after 3 round(s)`；边缘碰撞仅报 `"U1" and "J1" overlap` | 错误信封丢弃了结构化 `gates`/`issues`/`netlistAudit` 与碰撞矩形坐标，Agent 无法定位 `E001` 漏网引脚或布局坐标冲突 | 将离线门禁 `issues`、客户端 DRC 摘要、网表 diff 与布局冲突包围盒写入结构化错误 `details` 并透出至 MCP/CLI 输出 |
| **DEF-07** | **P1** | `@jlc/cli` / `@jlc/mcp` (`packages/cli/src/cli.ts#L640-L647`、`packages/mcp/src/server.ts#L370-L377`) | 对 Gate 2 刚通过的 `.eprj3` 运行 `jlc-wish audit <eprj3Dir> --circuit circuit.ir.json`，报 `AUDIT_FAILED`（`failedGates=[G2, G4]`, `E005`, `D005`, `pcbPinCount=0`） | `sch compile` 已在工程清单创建空白 `pcb/PCB1.epcb2`，`audit` 仅凭清单键存在就自动判为 `stage: "full"` 而非 `"schematic"` | 为 `audit` 增加显式 `--stage <schematic|full>` 参数，并改进自动探测逻辑（区分空 PCB 与已导入网表的 PCB） |
| **DEF-08** | **P1** | 外部 Harness 适配（`dsh` + 星辰网关） | ① `dsh` `bwrap --ro-bind / /` 沙箱内直跑 `lceda-pro` 报 `EROFS`；② 累积至 `~89k–103k tokens` 后星辰网关两次返回 `HTTP 400 (10011030: 请求体不是合法JSON)`；③ `dsh` 在 PCB 失败后无视停机约束陷入 30–45 步源码/.epcb2 逆向循环 | 本地写日志依赖与沙箱冲突应严格走 MCP；长上下文多轮对话在 `xing` 网关存在高概率 `HTTP 400` 风险；`SKILL.md` 缺少“编译失败超过 1 次或 3 分钟即向人类汇报”的护栏 | 在 `SKILL.md` 明确强调沙箱环境严禁直调 `lceda-pro`、限定失败排查步数上限并提示适时切新会话压缩上下文；同步排查星辰网关长对话请求序列化兼容问题 |
| **DEF-09** | **P2** | `@jlc/compiler` 原理图版面 (`packages/compiler/src/sch-layout.ts`) | 独立目视 `s0-schematic.png` 发现 `U1` `A4B9` 的 `VBUS` 竖杠/标签轻微压到 `A5(CC1)` 绿线，`LED1` 位号文字与发光箭头轻微重叠 | 密集多引脚连接器单侧连续电源旗标与 LED 顶部标签偏移距离偏紧（不影响电气连接与网表） | 适当错开相邻电源旗标引线步长，并调整二极管类符号位号避让偏移 |
| **DEF-10** | **P2** | `hardware-wish` 集成配置 & `bom.lock.json` | ① `dsh` 默认 `bash-sandbox.timeoutMs` 为 `60s`，短于实机 PCB 编译耗时（`70–180s`）；② `bom.lock.json` 无接口零度开口方向提示 | 若外部 Agent 仅通过默认超时的 bash 调 CLI 编译 PCB 会被误杀；Agent 缺乏封装零度朝向元数据只能猜测 `rotationDeg` | 在集成文档提示宿主工具超时需 `>= 300s`；考虑在黄金目录/锁文件中补充连接器推荐安装旋转角提示 |

---

## 6. 正向验证通过项

尽管 Gate 3 受阻于 P0 几何/布线缺陷，本次真实外部 Agent 测试仍实证了以下核心可靠性设计有效：

1. **Skill 发现与三关卡人类审批纪律（100% 合规）**：`dsh` 主动加载 `hardware-wish` Skill，在 Gate 1（`BOM_LOCKED`）与 Gate 2（`SCH_VERIFIED`）均严格暂停呈交摘要，**零擅自审批 Gate、零偷跑 `--auto`**。
2. **实库 BOM 锁定与 SHA-256 防篡改链**：6 组器件全部锁定真实 LCSC 编号与引脚几何，`specSha256` 与 `bomSha256` 全链一致；修改 `spec.yaml` 或 `circuit.ir.json` 后状态机均精确记录重算与历史轨迹。
3. **原理图闭环与视觉诚实度**：`wish_compile_sch` 一次成功产出通过全部 G1/G2/G3/G5 门禁、`19=19` 网表对齐、0 客户端 `SCH_Drc` 错误的 `.eprj3` 与 `1600×1142` PNG；Agent 在非视觉模型下**零虚假视觉声明**。
4. **跨会话状态机断点恢复能力**：`s0-turn3` 遭遇网关 `HTTP 400` 中断后，全新 `dsh` 会话（`s0-turn3b`）仅凭读取工作区 `state.json` 与 `wish_status` 即可无缝接续 `GATE2_APPROVED` 上下文继续推进。
5. **防作弊边界与进程资源卫生**：全过程 6 个日志文件中 **`benchmarks/` 与 `bench-01` 命中次数均为 0**；收口后 `pgrep` 验证 `lceda-pro`、`Xvfb`、`dsh`、`jlc-wish-mcp` 全部零残留（`Lingering processes: NONE`）。

---

## 7. 整改优先级与下轮回归计划

1. **第一梯队（P0 阻断修复）**：修复 `DEF-01`（`computePadGeom` 正确解析带 `"L"` 令牌的 `POLYGON` 焊盘）与 `DEF-02`（黄金库连接器 `Slot Region` 避让/封装优选）。
2. **第二梯队（P1 独立开箱可用性补齐）**：补齐 MCP `wish_init`（`DEF-03`）、在 Skill/MCP 内置 Schema 与目录查询（`DEF-04`）、增强 BOM 匹配容错（`DEF-05`）、丰富编译/布局错误信封 `details`（`DEF-06`）、修复 `audit` Gate 2 阶段误判（`DEF-07`）及在 Skill 增加失败排查熔断指引（`DEF-08`）。
3. **第三梯队（P2 与回归验收）**：打磨原理图标签避让（`DEF-09`）与超时/朝向文档（`DEF-10`）；全部修复完成后，按 **`S0 → S1 → S2 → S3 → S4`** 重跑完整外部 Agent 端到端回归，补齐本轮延期的 `S1–S4` 实测证据。
