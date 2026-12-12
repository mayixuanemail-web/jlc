# 申报补充材料：核心功能、EDA 接入方案与交付验证

> **定位**：本文件是对申报表格"场景/痛点"段的**逐项补齐**，回应评审意见指出的三处空缺——核心功能、EDA 接入方案、交付验证。全部内容以本仓库实际源码、里程碑验收记录与测试报告为据（每条均标注证据出处），不引入未实现的能力宣称。
>
> **证据基线**：`README.md`、`docs/development-plan.md`、`docs/milestones/m0–m8-acceptance.md`、`docs/final-delivery-test-plan.md`、`docs/agent-e2e-test-report.md`、`.agents/skills/hardware-wish/SKILL.md`，以及 `packages/{ir,eprj3,bridge,catalog,compiler,workflow,cli,mcp,api}/src` 源码。

---

## 一、核心功能：Agent 任务规划、工具调用与安全门禁实现

### 1.1 Agent 怎么干活：任务规划与工具调用链

系统对外暴露**三个同级入口**，共享同一引擎（`@jlc/workflow` 的 `WorkflowManager`）：

| 入口 | 形态 | 规模 | 证据 |
| :--- | :--- | :--- | :--- |
| `jlc-wish` CLI | 9 个子命令 | `init` / `spec` / `bom resolve` / `gate status` / `gate approve 1\|2\|3` / `sch compile` / `pcb compile` / `run` / `audit` | `packages/cli/src/cli.ts`、`README.md` |
| `jlc-wish-mcp` MCP | **15 个 `wish_*` 工具**（stdio 传输） | 见 1.2 节工具表 | `packages/mcp/src/server.ts`（逐一注册） |
| `jlc-api` Web 控制台 | HTTP API + Vite/React SPA 五视图 | 浏览器内完成全流程 | `packages/api`、`packages/web`（M6–M8 验收） |

Agent 的任务规划由 `.agents/skills/hardware-wish/SKILL.md`（Agent Skill，Antigravity / Claude Code / Codex 等 Coding Agent 自动加载）编排，标准调用链：

```
wish_analyze_bom（需求澄清：角色/特征识别、冲突与追问）
  → wish_get_schema（写 IR 前必查 Schema，防幻觉字段）
  → wish_init（初始化工作区）
  → wish_validate_spec（规格校验 + V1 围栏 G001–G008）
  → wish_get_reference_blocks / wish_search_parts(_batch)（参考电路 + 选型）
  → wish_propose_bom（Top-K 提案预览，只读不落盘）
  → wish_resolve_bom（实库锁定 bom.lock.json）→ 【Gate 1 人工签收】
  → wish_compile_sch（原理图编译 + 五道门禁 + PNG）→ 【Gate 2 人工签收】
  → wish_compile_pcb（布局布线铺铜自愈 + 制造包）→ 【Gate 3 人工签收】
  → wish_audit_eprj3（离线审计复核）/ wish_status（状态与失效关卡）
```

**状态机**：11 态 `INIT → SPEC_DRAFT → BOM_LOCKED → GATE1_APPROVED → SCH_COMPILED → SCH_VERIFIED → GATE2_APPROVED → PCB_COMPILED → PCB_VERIFIED → DELIVERED → GATE3_APPROVED`，任何阶段可断点续跑（`state.json` 持久化，跨会话恢复已实测）。

### 1.2 MCP 工具全集（15 个，`packages/mcp/src/server.ts` 逐一注册）

| # | 工具 | 作用 |
| :--- | :--- | :--- |
| 1 | `wish_get_schema` | 只读 Schema 发现：wish/spec/BOM 偏好/circuit/pcb IR 的精确字段文档 + 黄金目录统计 |
| 2 | `wish_get_reference_blocks` | 16 块精选参考电路库（电源/MCU/总线/传感器/执行器等），含必选与伴随 LCSC 料号 |
| 3 | `wish_init` | 初始化工作区（修复 DEF-03：MCP-only Agent 开局卡死） |
| 4 | `wish_validate_spec` | 规格校验 + V1 围栏 `G001`–`G008` |
| 5 | `wish_status` | 状态、IR SHA-256 锁、审批记录、失效关卡 |
| 6 | `wish_approve_gate` | 签收关卡（签收前校验上游哈希完整性） |
| 7 | `wish_compile_sch` | 原理图编译验证 + PNG（需 Gate 1） |
| 8 | `wish_compile_pcb` | PCB 布局布线铺铜自愈 + 制造包导出（需 Gate 2） |
| 9 | `wish_audit_eprj3` | 对任意 `.eprj3` 跑 G1–G5 离线审计 + 三方网表对账 |
| 10 | `wish_run` | 续跑全流程；`auto=true` 全自动批跑评测 |
| 11 | `wish_analyze_bom` | 交互式 BOM 咨询：客户短语 → 偏好、角色/特征、冲突、追问 |
| 12 | `wish_search_parts` | 黄金目录 / 本地参数化 / 实库检索（结构化过滤 + 满足度评分） |
| 13 | `wish_search_parts_batch` | 一次调用批量 1–20 条结构化查询 |
| 14 | `wish_propose_bom` | 非破坏性 Top-K BOM 提案预览（lint + 成本 + 未决槽位） |
| 15 | `wish_resolve_bom` | 实库解析锁定 `bom.lock.json`，推进 `BOM_LOCKED` |

### 1.3 安全门禁实现（评审重点：确定性门禁）

**① V1 复杂度与安全围栏**（`packages/ir/src/guardrails.ts`，`evaluateV1Guardrails()`，规格门禁阶段硬拦截，错误码 `GUARDRAIL_FAILED`）：

| 围栏 | 规则（源码原文） |
| :--- | :--- |
| G001 | 仅支持 2 层板（`board.layers !== 2` 即拒） |
| G002 | 器件总数 ≤ 40（估算数与 BOM 求和双校验） |
| G003 | 禁止 AC 市电 / 高压隔离设计（`isAcMains`） |
| G004 | 工作电压 ≤ 48V 直流（含每条电源轨） |
| G005 | 禁类标签硬拦截：`ac_mains`、`high_voltage_isolation`、`rf_antenna`（射频天线）、`bga`（细间距 BGA）、`high_speed_length_match` / `impedance_controlled_diff_pair`（DDR/HDMI/MIPI 高速等长总线） |
| G006 | 板框 10–150 mm |
| G007 | 嘉立创 2 层工艺下限（线宽/间距 ≥5 mil、钻孔 ≥12 mil、环径 ≥4 mil、铜距板边 ≥12 mil） |
| G008 | 必须定义至少一条 `source: "ground"` 地网络 |

**② 五道离线门禁**（`packages/eprj3`，共 53 条显式规则，零 Electron 依赖、可对任意 `.eprj3` 离线执行）：G1 格式（`FMT001`–`FMT012`）/ G2 电气 ERC（`E001`–`E008` + `W001`–`W003`）/ G3 版面（`L001`–`L010`）/ G4 离线 PCB DRC（`D001`–`D014`）/ G5 设计意图（`I001`–`I006`：USB-C CC 5.1kΩ 下拉、去耦、LED 限流与极性等）。

**③ 上游 SHA-256 关卡锁**（`packages/workflow/src/manager.ts`）：每次流转对 `spec.yaml` / `bom.lock.json` / `circuit.ir.json` / `pcb.ir.json` 计算规范化 SHA-256（`sha256CanonicalJson`），并校验跨文件哈希链（`bom.specSha256`、`circuit.bomSha256`、`pcb.circuitSha256`）。上游任一 IR 被改动 → 下游关卡锁自动失效、状态回滚、抛 `UPSTREAM_HASH_INVALIDATED`，杜绝"图纸已改、制造包还是旧快照"。

**④ 关卡顺序强拦截**：乱序审批抛 `GATE_TRANSITION_DENIED`（未过 Gate 1 不能 approve Gate 2，未过 Gate 2 不能 `pcb compile`）。

**⑤ 结构化错误信封**：`{ ok: false, error: { code, message, details } }`，`code` 覆盖 `WORKSPACE_NOT_INITIALIZED` / `INVALID_IR_FILE` / `GUARDRAIL_FAILED` / `UPSTREAM_HASH_INVALIDATED` / `GATE_TRANSITION_DENIED` / `STAGE_EXECUTION_FAILED` / `AUDIT_FAILED` 等；MCP 侧失败返回 `isError: true`，Agent 读 `details` 自愈重试，绝不盲目重试或编造器件。

---

## 二、EDA 接入方案：CLI / `.eprj3` 真实接入方式

### 2.1 双引擎底座（真实接入，非模拟）

| 引擎 | 职责 | 接入方式 |
| :--- | :--- | :--- |
| **动态引擎**（`lceda-pro` CLI，`@jlc/bridge`） | 实库检索、原理图编译落盘、网表导入、自动布线、铺铜、客户端 DRC、截图、Gerber/BOM/CPL 制造导出 | 无头桥接：按需托管 `Xvfb` + `lceda-pro --owner` 守护进程；`stdout`/`stderr` 严格分离（隔离 Chromium GPU 噪声）；`withSession` 在 `finally` 中强制 `--destroy`，**绝不触碰 `origin: "user"` 的桌面会话** |
| **静态引擎**（`.eprj3`，`@jlc/eprj3`） | V3/V4 行式日志高速解析、五道离线门禁、三方网表对账、语义 Diff | 零 Electron 依赖的纯文件解析器，直接读 `.eprj3` 文件夹工程（`.esch2` / `.epcb2` / `.ecfg`） |

### 2.2 实测 API 契约（对照远端实装 `lceda-pro v4.1.123` 只读探测，`docs/development-plan.md` 第 3 节）

真实调用的关键接口与已规避的坑点：

1. `DMT_Project.createProject(..., EPRJ3)` 创建空工程后**必须**依次 `createSchematic` → `createPcb` → `createBoard(schUuid, pcbUuid)`，每步 `waitForReady()`；
2. 原理图两阶段编译：Pass 1 放器件 → Pass 2 读 `SCH_SourcePin.getGeometry` 真实引脚热点坐标生成正交短引线 → `waitForPersistReady` + `waitForAllDocsConsistent` 双屏障；
3. `PCB_Document.importChanges(schUuid, true)`（`force=true` 跳确认弹窗）；
4. `startAutoRouting({ optimization: ULTRA_FAST })` 前必须激活 PCB 标签页，轮询 `getAutoJobStatus(jobId)` 至 `completed`；
5. 覆铜用实测方法名 `rebuildAllCopperRegions()`；
6. `PCB_Drc.checkDetailed()` 返回 `INCOMPLETE_RESULT` 时**硬拒绝**（绝不当作通过）；
7. `invoke` 双层信封：顶层 `ok:true` 仅代表 JS 执行完毕，内层 `SCH_Source*` 结果必须再校验；
8. `LIB_Device.getByLcscIds` 冷启动可用（黄金库验证）；批量选型 `batchSearchDevices`；
9. 事务性布局：`beginCommandGroup` / `rollbackCommandGroup` 支持冲突原子回滚微调。

### 2.3 器件幻觉的机理级拦截

- 目录外器件经 `lceda-pro` **实时检索立创实库**拉取真实 LCSC C 编号与引脚几何，冻结进 `bom.lock.json`——**严禁编造引脚或占位封装**；
- `bom.lock.json` 零静态引脚表（黄金目录不含 `pins` 字段，违禁字段由 `CATALOG_INVALID_DATA` 拦截）；
- 幻觉引脚由 `HALLUCINATED_PIN` 错误码在跨阶段校验（`validateCircuitAgainstBom` / `validatePcbAgainstCircuit`）中拦截；
- 冻结后写 `specSha256`，下游编译以哈希链校验。

---

## 三、模型不得操作的复杂设计边界

**硬拦截域（围栏 G001–G008，规格门禁阶段拒之门外，模型不得尝试）**：

- **强电高压**：AC 市电、高压隔离（`G003`）、>48V（`G004`）；
- **复杂板**：>2 层板（`G001`）、>40 器件主板（`G002`）；
- **射频与高速**：射频天线调谐（`rf_antenna`）、细间距 BGA（`bga`）、DDR/HDMI/MIPI 高速等长总线与阻抗控制差分对（`G005`）。

**Skill 层操作纪律**（`.agents/skills/hardware-wish/SKILL.md` 操作不变量，模型必须遵守）：

- 三道关卡在交互模式下**必须暂停等人工签收**，除非用户明确要求 `--auto` 批跑；
- 不得手改 `state.json`、不得手改哈希、不得绕过围栏、不得中途杀 `lceda-pro`；
- 不得未验证就钉 `preferredLcscId`，不得从网页搜索复制未确认型号；
- `rf_antenna` 涉及时仅推荐板载天线模组（`ESP32-C3-MINI-1` 等），裸 BLE SoC 仅在 `allowBareRfChip: true` 时可选且必带射频匹配警示。

**仍需人工确认项（引擎明确声明"非无头可验证"，`delivery-report.md` 单列清单）**：3D 机械干涉与外壳适配、USB-C 板边伸出与焊盘间隙、丝印可读性与极性标识、热耗散与载流量/压降、嘉立创上传预览。

---

## 四、版本不一致如何检测

`packages/bridge/src/detector.ts`（只读探测，实测于部署机）：

| 检测项 | 机制 | 失败错误码 |
| :--- | :--- | :--- |
| CLI 版本 | 解析 `--help` stdout 的 `JLCEDA Pro v4.1.123.e61f456f` 头（`parseCliVersion`），`compareSemver` 与最低支持版本 **`4.1.118`** 比较 | `CLI_VERSION_TOO_OLD`（低于门禁即拒） |
| 发行版歧义 | 同机同时探测到 JLCEDA Pro 与 EasyEDA Pro 时，须显式指定 `preferredEdition` 消歧 | `CLI_AMBIGUOUS_EDITION` |
| 运行模式 | `mode query` 校验，仅允许 `HALF_OFFLINE` / `OFFLINE`（`ONLINE` 不支持本地 `.eprj3` 自动化） | `CLI_MODE_UNSUPPORTED` |
| CLI 缺失 | PATH + 标准目录探测（`~/.local/bin`、`/opt/lceda-pro` 等）无候选 | `CLI_NOT_FOUND` |
| IR 内容版本 | 四份 IR 规范化 SHA-256 哈希链 + 跨文件链接校验（见 1.3③） | `UPSTREAM_HASH_INVALIDATED` |
| 客户端 DRC 完整性 | `checkDetailed` 抛 `INCOMPLETE_RESULT` 时硬拒绝 | 阶段失败信封 |

---

## 五、可运行交付物与正常/异常测试案例

### 5.1 可运行交付物

构建后在远端算力节点执行（本地 2v2G 机器零负载，符合算力红线）：

```bash
# 全自动批跑评测（跳过人工审批）
jlc-wish run <工作区> --auto
# 或 MCP 接入（stdio，Agent 编排）
node packages/mcp/dist/bin.js
# 或 Web 控制台
node packages/api/dist/bin.js --port 4173 --web-dist packages/web/dist
```

交付物落盘 `out/`：`.eprj3` 工程目录、`Gerber.zip`、`BOM.csv`、`CPL.csv`、顶/底层 PNG、原理图 PNG、`delivery-report.md`（明确区分"本地已检 / 客户端已检 / 仍需人工确认"）。

### 5.2 正常案例（已实测全绿，证据：`docs/milestones/`）

| 案例 | 结果 |
| :--- | :--- |
| `bench-01-usbc-ldo`（USB-C 5V→3.3V LDO，2 层 35×22mm，11 器件）`--auto` 全自动 | 直达 `GATE3_APPROVED`（M5 验收 6/6 实机端到端） |
| 三关卡人工审批流 + 上游 `circuit.ir.json` 篡改回滚 | 哈希失效精确回滚、重签收通过 |
| Web 控制台浏览器全流程（API 驱动） | 105.7s 直达 `GATE3_APPROVED`（M8 验收） |
| 确定性复跑 | 两轮均 `roundsUsed=1`、0 飞线、门禁全绿、产物结构一致 |
| 黄金硬指标 | **0 飞线、0 离线 DRC 错误、0 客户端 DRC 错误（非 `INCOMPLETE_RESULT`）、三方网表 32=32=32 零差异**、七件交付物非空 |

### 5.3 异常案例（负向拦截已逐条实测）

| 异常场景 | 期望行为（已验证） |
| :--- | :--- |
| 未初始化目录调 `wish_status` | `WORKSPACE_NOT_INITIALIZED` |
| 篡改上游 IR 后调 `wish_approve_gate` | `UPSTREAM_HASH_INVALIDATED`，状态回滚 |
| `spec.yaml` 改 `layers: 4` / `maxVoltageV: 60` / AC 市电 / RF 天线标签 | `GUARDRAIL_FAILED`，details 含 G001/G004/G003/G005 |
| 乱序审批（未过 Gate 1 签 Gate 2） | `GATE_TRANSITION_DENIED` |
| IR 植入幻觉引脚 / 重复位号 / 网引用未知组件 | `INVALID_IR_FILE` / `HALLUCINATED_PIN` 拦截，不产半成品 |
| CLI 版本低于 4.1.118 / 双发行版歧义 / `ONLINE` 模式 | `CLI_VERSION_TOO_OLD` / `CLI_AMBIGUOUS_EDITION` / `CLI_MODE_UNSUPPORTED` |
| 对不存在目录 `audit` | `EPRJ3_NOT_FOUND`；审计失败门禁 `AUDIT_FAILED` |
| 持续失败编译（如布线后仍有飞线） | ≤3 轮自愈，耗尽抛 `PCB_GATE_FAILED`（details 含轮次/飞线/DRC） |
| 进程卫生 | 每次 E2E 后 `pgrep` 验证零残留 `lceda-pro` / `Xvfb` |

### 5.4 外部 Agent 黑盒实测（如实披露）

`docs/agent-e2e-test-report.md`（2026-12-05，DeepSeek Harness headless + `xing4.1-preview` 真实外部 Agent 黑盒）：

- **通过项**：Gate 1（实库 BOM 锁定，6 组器件真实 LCSC 编号与引脚几何）与 Gate 2（原理图编译、五道门禁全绿、`19/19` 网表对齐、0 客户端 DRC、PNG 独立目视核验）实证有效；Agent 零擅自审批、零 `--auto` 偷跑、零虚假看图声明；跨会话断点恢复、防作弊隔离（`benchmarks/` 访问 0 次）、进程零残留均通过；
- **如实披露**：Gate 3（PCB 编译）命中 2 项 P0 引擎缺陷（`C165948` POLYGON 焊盘几何解析膨胀、定位孔安全区布线自愈死循环），S1–S4 场景标记 DEFERRED，修复后回归。该报告同时驱动了 DEF-01–DEF-10 整改项（如 MCP 补齐 `wish_init`、Skill 内嵌 Schema、错误信封透出诊断明细），整改已在本补充材料描述的 15 工具体系中体现。

### 5.5 测试体系规模

- 单元测试 157/157 全绿（19→22 文件，覆盖全部规则码：53 条门禁规则、G001–G008 围栏、11 态状态机、6 工作流错误码、9 CLI 子命令、15 MCP 工具）；
- 实机端到端：`test:e2e:bench01` 6/6、`test:e2e:api` 2/2（真实 `lceda-pro v4.1.123` 无头桥接）；
- 手动测试手册 `docs/manual-test-process.md`（自包含可照抄执行）、最终交付测试方案 `docs/final-delivery-test-plan.md`（TC-A~TC-K 十一组用例）。

---

## 六、竞品对照说明

申报表所列 GPT/OpenAI、Gemini/Google、Claude/Anthropic、DeepSeek 计 4 家通用大模型厂商。本项目与其差异：**不依赖任何通用模型做设计决策**——通用模型仅消费自然语言许愿，输出被约束为强类型声明式 IR（`spec.yaml` / `bom.lock.json` / `circuit.ir.json` / `pcb.ir.json`），所有几何、电气、工艺决策由确定性引擎（`lceda-pro` 实测 API + 53 条离线门禁 + SHA-256 哈希链）执行并可被规则级复现审计。
