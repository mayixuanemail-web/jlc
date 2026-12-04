# 最终交付结果测试方案（Final Delivery Acceptance Test Plan）

> 本文档面向本项目的**最终交付结果**（可打样制造交付包 + 全套工具链 + 工作流状态机）设计验收测试方案。
> 编制依据：[开发计划](./development-plan.md)（10 项核心边界决策、M0–M5 硬性退出标准）、[里程碑验收记录](./milestones/)（M0–M5 实测证据）、`bench-01-usbc-ldo` 基准夹具、五类 IR Schema、V1 安全围栏、`@jlc/eprj3` 五道离线门禁规则、`jlc-wish` CLI 与 `jlc-wish-mcp` MCP 接口契约。
> 测试原则：**只验证最终交付结果的对外可观察行为**（CLI/MCP 输出、落盘产物、门禁结果、状态机流转、进程卫生），不深入内部实现细节，不做代码重构或功能开发。

---

## 1. 测试目标与范围

### 1.1 项目目标（验收要求的来源）

本项目交付一套确定性"硬件许愿式开发工作流"：自然语言许愿 → 需求规格与 BOM 选型（实库锁定）→ 原理图生成与门禁验证 → PCB 布局布线/铺铜/DRC → 可打样交付包（`.eprj3` + Gerber + BOM + CPL + 审核报告 + 正反面与原理图截图），全程三关卡人工签收 + 上游 SHA-256 关卡锁。V1 以 `bench-01-usbc-ldo`（USB-C 5V→3.3V LDO 电源模块，2 层 35×22 mm，11 颗器件）为唯一端到端验收基准。

### 1.2 最终交付物清单（测试对象）

| # | 交付物 | 位置/形态 |
|---|---|---|
| D1 | `jlc-wish` CLI（9 个子命令 + `--json`/`--auto`） | `packages/cli`，bin `jlc-wish` |
| D2 | `jlc-wish-mcp` MCP 服务器（8 个 `wish_*` 工具，stdio） | `packages/mcp`，bin `jlc-wish-mcp` |
| D3 | 工作流状态机（11 态 × 3 关卡 + SHA-256 锁） | `packages/workflow` |
| D4 | 五类声明式 IR 契约 + V1 安全围栏 + 跨阶段校验器 | `packages/ir` + `benchmarks/bench-01-usbc-ldo/` 五件套 |
| D5 | 五道离线门禁（G1 格式 / G2 ERC / G3 版面 / G4 离线 PCB DRC / G5 设计意图，共 53 条规则）+ 三方网表对账 + 语义 Diff | `packages/eprj3` |
| D6 | 原理图编译器（两阶段正交布线 + PNG 导出） | `packages/compiler` |
| D7 | PCB 编译器（约束布局 + ULTRA_FAST 布线 + 铺铜 + 自愈）+ 制造包导出 | `packages/compiler` |
| D8 | 黄金库目录 + 立创实库引脚几何锁定器 | `packages/catalog` |
| D9 | 制造交付包：`Gerber.zip`、`BOM.csv`、`CPL.csv`、顶/底 PCB PNG、原理图 PNG、`delivery-report.md`、`delivery-report.json`、`.eprj3` 工程目录 | `<dir>/out/` |
| D10 | 无头桥接（Xvfb + `lceda-pro --owner` 守护、stdout/stderr 分离、进程零残留） | `packages/bridge` |
| D11 | Agent Skill 操作手册 | `.agents/skills/hardware-wish/SKILL.md` |

### 1.3 测试范围

**纳入**：功能正确性（全链路、各阶段、双入口）、边界情况（阈值恰好等于/越过）、异常处理（非法输入、护栏拦截、哈希失效、乱序审批、资源释放）、兼容性（真实客户端导出样本、编码差异、双层信封）、性能（门禁时延、E2E 时延、IPC 聚合）、进程与磁盘卫生。

**排除（明确不做）**：内部函数实现细节、代码覆盖率指标、重构/功能开发、SPICE/电磁/热仿真（开发计划已列为 V1 非目标）、>2 层/>40 器件/强电/射频/BGA/高速总线场景（围栏硬拦截域，只测"被拦截"不测"被支持"）、本地 2v2G 机器上的任何重负载执行（算力红线，只验证"已卸载到 mayx"这一事实）。

### 1.4 优先级定义

| 优先级 | 含义 | 验收权重 |
|---|---|---|
| **P0（关键）** | 直接决定"能否打样交付"的硬指标：0 飞线、0 DRC 错误、三方网表一致、制造包非空有效、护栏拦截、哈希锁、进程零残留 | 任一 P0 失败 → 整体验收**不通过** |
| **P1（重要）** | 影响交付质量与可维护性：边界值、产物内容级校验、错误码完整性、真实样本兼容 | 累计 ≥3 项失败 → 整体验收**不通过** |
| **P2（一般）** | 锦上添花：性能余量、帮助文本、次要错误分支 | 失败需记录，不单独否决 |

### 1.5 测试环境与执行方式

- **唯一执行节点**：远端 `mayx`（Node v22.23.5 / pnpm 12.26.0 / Vitest 3.2.7 / `lceda-pro v4.1.123` HALF_OFFLINE / Xvfb）。所有命令经 `./scripts/mayx.sh run "..."`（同步+执行）或 `./scripts/mayx.sh exec "..."` 执行；**禁止本地执行任何构建/测试/`lceda-pro` 进程**（TC-K-01 同时验证该红线）。
- **证据留存**：每条用例执行后留存命令原文、退出码、关键输出片段；E2E 类用例留存 metrics JSON 与产物文件清单（大小 + SHA-256）。
- **用例编号**：`TC-<组>-<序号>`；组别 A 全链路 / B CLI / C MCP / D IR 契约 / E 门禁 / F 编译与交付包 / G BOM 锁定 / H 异常边界 / I 兼容性 / J 性能 / K 卫生。

---

## 2. 测试用例清单

### A 组：全链路端到端（最终结果的核心闭环）

#### TC-A-01 `--auto` 全自动闭环跑通 bench-01（P0）
- **目的**：验证自然语言许愿到最终签收的全链路在无人干预下一次跑通，产出全部验证产物。
- **前置条件**：`mayx` 在线；`benchmarks/bench-01-usbc-ldo/` 五件套 IR 在盘；工作区为全新空目录。
- **操作步骤**：
  1. `./scripts/mayx.sh run "pnpm test:e2e:bench01"`（含 `workflow.e2e.test.ts` 的 `--auto` 用例）；
  2. 或手工链：`jlc-wish init <dir> --title ... --prompt ...` → `spec` → `bom resolve` → `run <dir> --auto`。
- **预期结果**：状态机遍历 `INIT→SPEC_DRAFT→BOM_LOCKED→GATE1_APPROVED→SCH_COMPILED→SCH_VERIFIED→GATE2_APPROVED→PCB_COMPILED→PCB_VERIFIED→DELIVERED→GATE3_APPROVED` 全部 11 态；`pausedAtGate: null`；`out/` 落盘 7 件制造产物。
- **判定标准**：① 11 态全覆盖且终态为 `GATE3_APPROVED`；② `roundsUsed=1`、`unroutedRatlines=0`；③ 7 件产物文件存在且非空；④ 退出码 0。

#### TC-A-02 三关卡人工审批模式（P0）
- **目的**：验证交互模式在三个关卡正确暂停、等待显式审批后才推进（不得自动跳关）。
- **前置条件**：同 TC-A-01，交互模式（不带 `--auto`）。
- **操作步骤**：`jlc-wish run <dir>` → 依次在 `BOM_LOCKED`/`SCH_VERIFIED`/`DELIVERED` 处收到 `pausedAtGate: 'gate1'|'gate2'|'gate3'` → `jlc-wish gate approve 1/2/3 <dir> --by "reviewer"` → 继续。
- **预期结果**：每关暂停输出含 `pausedAtGate`；审批后状态推进；`state.json` 的 `gates.gateN` 记录 `approvedAt/approvedBy/mode:'human'` 与上游哈希。
- **判定标准**：① 未审批时状态不越过对应关卡；② 三次审批后达 `GATE3_APPROVED`；③ `approvedBy` 与 `--by` 一致；④ 乱序审批（如 `BOM_LOCKED` 时 approve 2）被拒（见 TC-A-04）。

#### TC-A-03 上游篡改自动失效回滚（P0）
- **目的**：验证"图纸已修改但制造包仍用旧快照"被 SHA-256 关卡锁杜绝。
- **前置条件**：工作区处于 `GATE3_APPROVED`（或任一已签收下游关卡）。
- **操作步骤**：分别修改 `spec.yaml`（改 `maxVoltageV: 60`）、`bom.lock.json`、`circuit.ir.json`、`pcb.ir.json` 任一上游 IR → `jlc-wish gate status <dir>` 或继续推进阶段。
- **预期结果**：抛 `UPSTREAM_HASH_INVALIDATED`；`state.json` 回滚到受影响关卡之前（改 `pcb.ir.json`→回 `GATE2_APPROVED` 且 `invalidatedGates:['gate3']`；改 `circuit.ir.json`→回 `GATE1_APPROVED` 且 `['gate2','gate3']`；改 `bom.lock.json`→回 `BOM_LOCKED` 且 `['gate1','gate2','gate3']`；改 `spec.yaml` 且触发围栏→清全部回 `INIT`）；下游产物被清理。
- **判定标准**：① 每种篡改均产生失效错误而非静默通过；② 回滚目标状态与上表逐一相符；③ 下游 Gate 哈希与产物被精确清除。

#### TC-A-04 乱序/越权审批拦截（P0）
- **目的**：验证状态机对非法流转的强拦截。
- **前置条件**：工作区处于 `INIT` 或 `BOM_LOCKED`。
- **操作步骤**：`jlc-wish gate approve 2 <dir>`（未过 Gate 1）/`gate approve 9 <dir>`（非法编号）/`sch compile`（未过 Gate 1）/`pcb compile`（未过 Gate 2）。
- **预期结果**：前者抛 `GATE_TRANSITION_DENIED`；`9` 抛 `INVALID_USAGE`（details `{gate}`）；阶段命令在状态不足时抛 `GATE_TRANSITION_DENIED`。
- **判定标准**：① 四种操作均被拒且状态不变；② 错误 envelope 的 code 与上表一致。

### B 组：CLI（`jlc-wish`）功能正确性

#### TC-B-01 `init` 初始化（P1）
- **目的**：验证工作区初始化与 `wish.yaml` 生成。
- **前置条件**：空目录；可选 `--title/--prompt/--name`。
- **操作步骤**：`jlc-wish init <dir> --title "T" --prompt "P" --name bench-x`；再测仅 `--title`（无 `--prompt`）、无参数且目录无 `wish.yaml` 三种失败分支。
- **预期结果**：成功写 `wish.yaml` + `state.json`（`currentState:'INIT'`，projectName 派生自目录名或 `--name`）；失败分支退出码 1 且错误码分别为 `INVALID_USAGE` / `INVALID_USAGE` / `INVALID_IR_FILE`。
- **判定标准**：① 成功 envelope `{ok:true, command:'init', projectDir, state}`；② 三种失败分支错误码逐一匹配；③ human 模式输出 `Initialized project "<projectName>"`。

#### TC-B-02 `spec` 校验与 V1 围栏拦截（P0）
- **目的**：验证规格校验推进状态且安全围栏硬拦截越界设计。
- **前置条件**：`<dir>/spec.yaml` 存在。
- **操作步骤**：`jlc-wish spec <dir>`（正常 spec 应通过）；再以 4 层板、41 器件、AC 市电、49V、禁类标签、板框 9mm/151mm、工艺下限越界、无地网络共 8 类违规 spec 各跑一次。
- **预期结果**：正常→`state.currentState:'SPEC_DRAFT'`；违规→`GUARDRAIL_FAILED`（details 含 `errors`/`warnings`），状态不推进。
- **判定标准**：① 8 类违规分别对应 G001–G008 至少各触发一次；② warning（W001）不导致失败。

#### TC-B-03 `bom resolve` 实库锁定（P0）
- **目的**：验证 BOM 解析锁定全流程。
- **前置条件**：`state` 为 `SPEC_DRAFT`。
- **操作步骤**：`jlc-wish bom resolve <dir>`。
- **预期结果**：stdout `{ok:true, command:'bom resolve', partCount:11, state, bomLock}`；`bom.lock.json` 落盘且绑定 `specSha256`。
- **判定标准**：① partCount=11；② 状态推进 `BOM_LOCKED`；③ 解析异常时错误码 `STAGE_EXECUTION_FAILED`。

#### TC-B-04 `gate status` 状态观测（P1）
- **目的**：验证状态观测接口正确报告当前状态与上游失效列表。
- **前置条件**：任意已初始化工作区；含一个被篡改的下游场景。
- **操作步骤**：`jlc-wish gate status <dir>` 与 `jlc-wish gate status <dir> --json`。
- **预期结果**：输出 `state`、`invalidatedGates: string[]`、`reasons: string[]`；human 模式含 `state=<currentState>` 与 `invalidated=[...]`。
- **判定标准**：① 未初始化目录报 `WORKSPACE_NOT_INITIALIZED`；② 篡改场景下 invalidatedGates 与 TC-A-03 回滚表一致。

#### TC-B-05 `gate approve` 归一化与审批（P0）
- **目的**：验证 gate 参数归一化（数字/枚举双写法）与审批推进。
- **前置条件**：对应关卡处于待审状态。
- **操作步骤**：`gate approve 1|gate1|2|gate2|3|gate3 <dir> [--by x]` 共 6 种写法 + 无 `--by` + 非法编号。
- **预期结果**：6 种写法归一化为 `gate1/2/3` 并推进状态；无 `--by` 时 `approvedBy` 缺省；`9` → `INVALID_USAGE`。
- **判定标准**：① 成功 envelope `{ok:true, command:'gate approve', gate, state}`；② 哈希链断裂时 `UPSTREAM_HASH_INVALIDATED`。

#### TC-B-06 `sch compile` 原理图编译（P0）
- **目的**：验证原理图编译落盘与验证闭环。
- **前置条件**：`GATE1_APPROVED`；`circuit.ir.json` 的 `bomSha256` 与 `bom.lock.json` 一致。
- **操作步骤**：`jlc-wish sch compile <dir>`。
- **预期结果**：`{ok:true, command:'sch compile', roundsUsed, manifestPath, schematicPng}`；`out/<project>.eprj3/` 与原理图 PNG 落盘；状态 `SCH_VERIFIED`。
- **判定标准**：① `roundsUsed>=1`；② 两产物文件存在于磁盘；③ `bomSha256` 不匹配时报 `INVALID_IR_FILE`。

#### TC-B-07 `pcb compile` PCB 编译与交付（P0）
- **目的**：验证 PCB 编译到制造交付包导出的完整落盘。
- **前置条件**：`GATE2_APPROVED`；持久 `.eprj3` 工作区存在。
- **操作步骤**：`jlc-wish pcb compile <dir>`。
- **预期结果**：`{ok:true, command:'pcb compile', roundsUsed, unroutedRatlines, artifacts}`；`out/` 落盘 Gerber.zip/BOM.csv/CPL.csv/顶底 PNG/delivery-report.{md,json}；状态 `DELIVERED`。
- **判定标准**：① `unroutedRatlines=0`；② 7 件产物全部存在且非空（见 TC-F-06 明细）；③ 状态不足时报 `GATE_TRANSITION_DENIED`。

#### TC-B-08 `run` 交互/自动双模式（P0）
- **目的**：验证单命令驱动全链路的双模式语义。
- **前置条件**：已初始化工作区。
- **操作步骤**：`jlc-wish run <dir>`（交互）与 `jlc-wish run <dir> --auto`。
- **预期结果**：交互在 gate1 暂停（`pausedAtGate:'gate1'`）；`--auto` 直达 `GATE3_APPROVED` 且 `pausedAtGate:null`、`state.mode:'auto'`。
- **判定标准**：① 两种模式行为差异如上；② 从回滚状态恢复继续跑（不重头）。

#### TC-B-09 `audit` 离线审计（P0）
- **目的**：验证对任意磁盘 `.eprj3` 的离线 G1–G5 审计与退出码语义。
- **前置条件**：磁盘上任意 `.eprj3` 目录（含真实样本 `packages/eprj3/test/fixtures/real-lceda-sample` 与失败 fixture）。
- **操作步骤**：`jlc-wish audit <eprj3Dir> [--circuit <circuit.ir.json>]`，覆盖：真实样本通过、缺文件 fixture 失败、网表失配失败、目录不存在。
- **预期结果**：通过→退出码 0 + `{ok:true, stage, gates[], netlistAudit, totalDurationMs}`；失败→退出码 1 + stderr `AUDIT_FAILED` envelope（details 含 failedGates）；目录缺失→`INVALID_IR_FILE`。
- **判定标准**：① `gates[]` 含 G1–G5 五行且字段 `gateId/gateName/ok/issues` 完整；② `--circuit` 失配时 `netlistAudit.ok=false`；③ human 模式输出 `Audit PASSED|FAILED` 摘要。

#### TC-B-10 CLI 全局行为（P1）
- **目的**：验证帮助、JSON 模式、退出码与错误信封统一口径。
- **前置条件**：任意可执行环境（CLI 已构建）。
- **操作步骤**：`jlc-wish --help`/`-h`（human 与 `--json` 两种）；空 argv、未知命令、未知 flag；human 模式触发一次错误。
- **预期结果**：帮助退出码 0（json 模式 `{ok:true, command:'help', help}`）；错误一律退出码 1；human 错误行形如 `[<CODE>] <message>`；json 错误 stderr `{ok:false, error:{code,message,details?}}`。
- **判定标准**：① 成功走 stdout、失败走 stderr，互不污染；② 已知错误码集合：INVALID_USAGE / INVALID_IR_FILE / AUDIT_FAILED / WORKSPACE_NOT_INITIALIZED / GUARDRAIL_FAILED / GATE_TRANSITION_DENIED / UPSTREAM_HASH_INVALIDATED / STAGE_EXECUTION_FAILED。

### C 组：MCP（`jlc-wish-mcp`）功能正确性

#### TC-C-01 `tools/list` 工具发现（P1）
- **目的**：验证 MCP 服务器按契约暴露全部工具与输入 Schema。
- **前置条件**：`jlc-wish-mcp` 可启动（stdio 传输）；MCP 客户端就绪。
- **操作步骤**：启动 `jlc-wish-mcp`（stdio），完成 initialize 握手后 `tools/list`。
- **预期结果**：返回 8 个工具 `wish_status/wish_validate_spec/wish_resolve_bom/wish_approve_gate/wish_compile_sch/wish_compile_pcb/wish_run/wish_audit_eprj3`，各含 `inputSchema`（`projectDir`/`eprj3Dir` 必填；`gate` 枚举 `['gate1','gate2','gate3']`；`auto`/`approvedBy`/`circuitIrPath` 可选）。
- **判定标准**：① 工具名与 schema 逐一匹配；② `required` 数组正确。

#### TC-C-02 八工具端到端调用（P1）
- **目的**：验证 8 个 MCP 工具在真实工作区上的等价语义与返回载荷。
- **前置条件**：真实工作区（已初始化且含 IR）+ 真实 `.eprj3` 样本；MCP 客户端就绪。
- **操作步骤**：经 MCP 依次调用 8 个工具（真实工作区 + 真实 `.eprj3` 样本）。
- **预期结果**：与 CLI 等价语义——`wish_status` 返回 `{state, invalidatedGates, reasons}`；`wish_compile_sch` 返回 `png:{fileName,sizeBytes,bytes}`（bytes 序列化为 `{byteLength}`）；`wish_compile_pcb` 返回 `artifacts[]`（`{kind,fileName,path,sizeBytes,sha256}`）；`wish_audit_eprj3` 对真实样本返回 `manifestValid:true, stage:'full', audit.gates` 五行。
- **判定标准**：① 成功响应统一 `{ok:true,...}` 文本内容；② 失败响应 `isError:true` 且可解析出错误码。

#### TC-C-03 MCP 错误信封（P1）
- **目的**：验证工具级错误的统一结构化错误信封。
- **前置条件**：未初始化目录、已签收工作区（可篡改）、不存在的目录均可构造。
- **操作步骤**：对未初始化目录调 `wish_status`；对已签收工作区篡改后调 `wish_approve_gate`；对不存在目录调 `wish_audit_eprj3`；传非法 `gate:'gate99'`。
- **预期结果**：分别返回 `WORKSPACE_NOT_INITIALIZED` / `UPSTREAM_HASH_INVALIDATED` / `EPRJ3_NOT_FOUND` / SDK 校验拒绝（`isError:true`）；Zod 校验失败返回 `VALIDATION_ERROR`（details 含 `issues`）。
- **判定标准**：① 四种错误码逐一匹配；② 错误不向 stdout 写非协议字节。

#### TC-C-04 MCP stdout 纪律（P2）
- **目的**：验证 stdio 传输下协议字节纯净（无日志/调试污染）。
- **前置条件**：`packages/mcp/src` 源码可读；服务器可运行。
- **操作步骤**：静态扫描 + 运行期观测：`packages/mcp/src` 全文检索 `console.log/info/debug/warn` 与 `process.stdout`；运行期抓取 stdio 流量。
- **预期结果**：源码零命中；协议流量之外 stdout 无任何多余字节；fatal 错误仅写 stderr 且退出码 1。
- **判定标准**：① 静态扫描零命中；② 运行期 stdout 仅含 JSON-RPC 帧。

### D 组：IR 契约与安全围栏

#### TC-D-01 五件套契约全绿（P0）
- **目的**：验证基准板五类 IR 文件全部满足强类型契约。
- **前置条件**：`benchmarks/bench-01-usbc-ldo/` 五件套在盘。
- **操作步骤**：加载 `benchmarks/bench-01-usbc-ldo/` 的 `wish.yaml/spec.yaml/bom.lock.json/circuit.ir.json/pcb.ir.json`，分别过对应 Zod Schema 与校验器。
- **预期结果**：五件全部通过 Schema 解析；`validateCircuitAgainstBom` 与 `validatePcbAgainstCircuit` 零错误。
- **判定标准**：① 任一文件 Schema 失败即用例失败；② 基准板 11 器件/6 网络/3 功能块/5 意图规则结构完整。

#### TC-D-02 SHA-256 链（P0）
- **目的**：验证四级 IR 的规范化哈希链接口径（键序无关、数组保序）。
- **前置条件**：五件套在盘；哈希计算口径实现可用。
- **操作步骤**：计算 `sha256CanonicalJson(spec)`→比对 `bom.specSha256`；`sha256CanonicalJson(bom)`→比对 `circuit.bomSha256`；`sha256CanonicalJson(circuit)`→比对 `pcb.circuitSha256`；再验证键序无关性（打乱键序重算哈希不变、数组顺序敏感）。
- **预期结果**：三跳全部相等；键序不同哈希相同。
- **判定标准**：① 链上任一跳断裂即失败；② 哈希格式 `^[a-f0-9]{64}$`。

#### TC-D-03 围栏拦截矩阵 G001–G008（P0）
- **目的**：验证 V1 安全围栏对越界设计的硬拦截。
- **前置条件**：可构造任意 spec.yaml 的测试环境。
- **操作步骤**：构造 8 类违规 spec（4 层 / 41 器件 / AC 市电 / 49V 或负 49V 轨 / 6 个禁类标签逐一 / 板框 9.5mm 或 151mm / 工艺 5 项下限逐一 / 无地网络），逐一过 `evaluateV1Guardrails`。
- **预期结果**：每类触发对应错误码（G001–G008），`ok=false`；W001（估算与 BOM 和不一致）仅告警。
- **判定标准**：① 8 码 100% 触发；② G004 覆盖 `maxVoltageV`、轨 nominal（含负值 abs）、轨 maxVoltageV 三种入口；③ G005 覆盖全部 6 个禁类标签。

#### TC-D-04 围栏边界通过值（P1）
- **目的**：验证恰好等于阈值的设计不被误拦截（边界通过侧）。
- **前置条件**：可构造任意 spec.yaml 的测试环境。
- **操作步骤**：构造恰好等于阈值的 spec：2 层、40 器件、48V、板框 10mm×150mm、工艺 5/5/12/4/12 mil、含地网络。
- **预期结果**：全部通过（`ok=true`，无错误）。
- **判定标准**：① 恰好等于阈值不拦截（现有测试仅有违规侧用例，本用例补齐正向边界）；② 41/49V/9mm/151mm/4 mil 仍拦截（对照 TC-D-03）。

#### TC-D-05 `validateCircuitAgainstBom` 15 码（P1）
- **目的**：验证电路 IR 相对锁定 BOM 的跨阶段校验器全覆盖。
- **前置条件**：合法 `bom.lock.json` 与可任意植入违规的 `circuit.ir.json`。
- **操作步骤**：对 `circuit.ir.json` 逐一植入违规：>40 器件、重复 ref、未知 blockId、未知 partKey、重复网名、网引用未知组件、幻觉引脚、同引脚多网（短接）、同端点重复、noConnect 未知组件/幻觉引脚/已连接引脚、意图五类引用/网/引脚错误。
- **预期结果**：15 个错误码（CIRCUIT_TOO_MANY_COMPONENTS、DUPLICATE_REF、UNKNOWN_BLOCK_ID、UNKNOWN_PART_KEY、DUPLICATE_NET_NAME、UNKNOWN_NET_COMPONENT、HALLUCINATED_PIN、PIN_MULTI_NET、DUPLICATE_NET_ENDPOINT、UNKNOWN_NC_COMPONENT、HALLUCINATED_NC_PIN、NC_PIN_CONNECTED、UNKNOWN_INTENT_REF、UNKNOWN_INTENT_NET、HALLUCINATED_INTENT_PIN）逐一触发。
- **判定标准**：① 15/15 全覆盖；② 合法 circuit 零误报。

#### TC-D-06 `validatePcbAgainstCircuit` 8 码（P1）
- **目的**：验证 PCB IR 相对电路 IR 的跨阶段校验器全覆盖。
- **前置条件**：合法 `circuit.ir.json` 与可任意植入违规的 `pcb.ir.json`。
- **操作步骤**：对 `pcb.ir.json` 植入：非 2 层、placement 引用未知组件、重复 placement、near_component 未知锚点、锚点未放置、循环依赖（2 节点/3 节点/自环）、netClass 未知网、pour 未知网。
- **预期结果**：8 码（INVALID_PCB_LAYERS、UNKNOWN_PCB_COMPONENT、DUPLICATE_PLACEMENT、UNKNOWN_ANCHOR_REF、UNPLACED_ANCHOR_REF、PLACEMENT_CYCLE、UNKNOWN_NETCLASS_NET、UNKNOWN_POUR_NET）逐一触发。
- **判定标准**：① 8/8 全覆盖；② 合法 pcb（bench-01 布局 11 条规则）零误报。

#### TC-D-07 单位换算与规范化 IO（P2）
- **目的**：验证单位换算与规范化序列化的数值口径。
- **前置条件**：IR 单位/IO 工具可用。
- **操作步骤**：`mmToMil(25.4)===1000`、`milToMm(1000)===25.4`、`schUnitToMil(10)===100` 往返；`snapToGrid(14,10)===10`、`snapToGrid(-0.2,10)===0`（非 -0）；`gridSize=0/-5` 抛 `RangeError`；`sha256File` 与 `sha256CanonicalJson` 口径一致。
- **预期结果**：换算数值逐一相等；栅格吸附边界正确；非法 gridSize 抛 `RangeError`；文件哈希与规范化哈希口径一致。
- **判定标准**：① 数值断言逐一相等；② 异常分支抛错类型正确。

### E 组：五道离线门禁

> 判定通式：所有门禁 `ok = !issues.some(i => i.severity === 'error')`，warning 不导致失败。每条规则需"违规触发 + clean 基线"双向用例。

#### TC-E-01 G1 格式门禁 FMT001–FMT012（P1）
- **目的**：验证 `.eprj3` 文件夹工程格式门禁的 12 条规则。
- **前置条件**：可构造任意 `.eprj3` 文件夹工程的测试环境；真实客户端样本在盘。
- **操作步骤**：对合成工程逐一植入：清单缺失/非法、引用文件缺失、坏 JSON/缺 `||`/DOCHEAD 前记录、非末行缺 `|` 或末行多 `|`、重复 `(ticket,id)`、主文档非末位、非法文档类型含 CANVAS、断裂 Symbol/Device/Footprint 引用、LINE 引用缺失 WIRE 组、非空 PCB 缺空网 `["NET",""]`、NET 声明晚于 PAD_NET、PAD_NET/LINE 引用缺失元件或未声明网。
- **预期结果**：FMT001–FMT012 逐条触发；合法工程（含真实客户端样本）零错误。
- **判定标准**：① 12/12 规则全覆盖；② clean 基线 `ok=true`。

#### TC-E-02 G2 ERC E001–E008（P0）
- **目的**：验证电气规则检查门禁的错误级规则。
- **前置条件**：可构造任意原理图连通性的测试环境。
- **操作步骤**：植入：悬空引脚无 NC、单引脚悬空网、IR↔SCH 网表失配、重复位号、SCH 有 PCB 无、PCB 有 SCH 无、同节点冲突标签、双 output 驱动同网；另验证 W001–W003 仅告警。
- **预期结果**：E001–E008 逐条触发；W 类不 fail。
- **判定标准**：① 8/8 错误码；② warning 不影响 `ok`。

#### TC-E-03 G3 版面 Lint L001–L010（P1）
- **目的**：验证原理图版面 lint 的 10 条规则。
- **前置条件**：可构造任意原理图图元的测试环境。
- **操作步骤**：植入：符号体重叠、越界/骑跨功能框、非正交线段、穿符号体、零长线段、标签重叠（L006/L007）、离网格（L008）、悬空端点（L009）、共线冗余线段（L010）。
- **预期结果**：L001–L010 逐条触发；bench-01 原理图 clean。
- **判定标准**：① 10/10；② 网格容差 1e-4 内通过。

#### TC-E-04 G4 离线 PCB DRC D001–D014（P0）
- **目的**：验证离线 PCB DRC/DFM 门禁的 14 条规则与豁免路径。
- **前置条件**：可构造任意 PCB 几何（焊盘/走线/过孔/铺铜/板框）的测试环境。
- **操作步骤**：植入：同层异网间距 <6mil（含旋转焊盘包围盒）、线宽 <6mil、铜出界/距边 <12mil（含长焊盘主轴）、多焊盘网断裂（含 POURED 孤岛/超大无辐条镂空/legacy filledPolygons 回退）、板框缺失、内层铜（>2 层限制）、阻焊扩展现式 0、BOTTOM 字符串未镜像、钻孔 <12mil（SLOT 槽孔短轴）、孔环 <4mil（主轴对齐）、丝印压焊盘、锐角 <45°（含焊盘内微 stub 豁免与反例）、庭院重叠、元件出板。
- **预期结果**：D001–D014 逐条触发；bench-01 PCB 实测 0 错 0 警。
- **判定标准**：① 14/14；② 豁免路径（同网焊盘内微 stub、热焊盘 16mil 辐条）不误报；③ 反例（焊盘外 8mil 线借 20mil stub 豁免、>16mil 无辐条挖空）仍报错。

#### TC-E-05 G5 设计意图 I001–I006（P0）
- **目的**：验证设计意图门禁对关键电气意图（CC 下拉、LED 限流、退耦、极性、分压）的断言。
- **前置条件**：合法 `circuit.ir.json`（含 5 条意图规则）+ 可植入违规的原理图。
- **操作步骤**：植入：LED 阳极接 GND（I001，含 allowShunt=true 正例）、缺退耦电容（I002）、CC 下拉电阻缺失/共用/错值（10kΩ ≠ 5.1kΩ±5%，I003）、LED 无限流电阻或拓扑非法（I004，限值 [10Ω,100kΩ]）、阻容值越界（I005，R [1Ω,10MΩ]、C [1pF,10mF]，支持 5k1/100nF 简写）、分压器比例偏离（I006，tolerancePct 默认 5%）。
- **预期结果**：I001–I006 逐条触发；bench-01 五条意图规则全部通过。
- **判定标准**：① 6/6；② bench-01 的 CC 双 5.1kΩ、LED 1kΩ 限流、去耦、极性正向通过。

#### TC-E-06 三方网表对账（P0）
- **目的**：验证 IR↔SCH↔PCB 三方逐脚网表一致性审计。
- **前置条件**：bench-01 编译产物在盘；可构造任意网表差异的工程。
- **操作步骤**：对 bench-01 编译产物跑 `auditNetlists`（3-way）；再构造 5 类差异：IR 期望而 SCH 缺失（missing_in_sch）、SCH 多出（extra_in_sch）、IR/SCH 有而 PCB 缺失（missing_in_pcb）、PCB 多出（extra_in_pcb）、网名不一致（mismatch）。
- **预期结果**：bench-01 `irPinCount=schPinCount=pcbPinCount=32`、`diffs:[]`；5 类差异逐一报告且 `ok=false`。
- **判定标准**：① 一致时 ok=true；② 5 种 diff status 均可触发；③ 端点遍历确定性（字典序）。

#### TC-E-07 真实客户端样本回归（P1）
- **目的**：验证静态引擎对真实客户端导出产物的兼容性。
- **前置条件**：`packages/eprj3/test/fixtures/real-lceda-sample/` 在盘（真实 `lceda-pro v4.1.123` 导出：2 原理图 + 2 PCB + 1 面板）。
- **操作步骤**：加载该样本 → G1 + 全容器往返序列化；`lceda-pro format validate` 逐容器校验。
- **预期结果**：`format validate` 对全部容器 `ok:true, error:0`；G1 通过；往返无分隔/解析缺陷。
- **判定标准**：① 装载零错误；② 序列化再解析与源一致。

### F 组：编译器与制造交付包

#### TC-F-01 原理图编译全绿（P0）
- **目的**：验证原理图编译（Gate 2 全项检查）一次通过。
- **前置条件**：Gate 1 已签收；`circuit.ir.json` 哈希链完整；`mayx` 在线。
- **操作步骤**：`jlc-wish sch compile <dir>`（或 E2E `sch-compiler.e2e.test.ts`）。
- **预期结果**：`formatValidation.ok=true, error=0`；`G1/G2/G3/G5` 全 ok 且 error 级 issues 为 0；`IR↔SCH` 32/32 零差异；客户端 `SCH_Drc.check` `passed:true, errorCount:0`。
- **判定标准**：① 四项全绿；② `roundsUsed>=1`；③ 任一失败进入自愈（≤3 轮）后仍未过则 `SCH_GATE_FAILED`。

#### TC-F-02 原理图 PNG 有效性（P0）
- **目的**：验证原理图导出图是有效可读 PNG。
- **前置条件**：TC-F-01 完成，原理图 PNG 已导出。
- **操作步骤**：检查编译产物 `out/<project>-schematic.png`。
- **预期结果**：PNG 魔数 `89 50 4E 47 0D 0A 1A 0A` 有效、≥64 字节、实测约 423 KB（1600 宽）；`result.png.sha256` 与磁盘文件一致。
- **判定标准**：① 魔数+尺寸+哈希三重校验；② 字节损坏时 `SCH_PNG_EXPORT_FAILED`。

#### TC-F-03 PCB 0 飞线（P0）
- **目的**：验证 PCB 布线的完全连通（0 未连飞线）。
- **前置条件**：Gate 2 已签收；`pcb compile` 已执行。
- **操作步骤**：`jlc-wish pcb compile <dir>` 后查 `getAllRatlines`（游标分页全量统计）。
- **预期结果**：`unroutedRatlines=0`。
- **判定标准**：① 飞线数为 0 才允许进入交付；② >0 时自愈重试（≤3 轮），耗尽报 `PCB_ROUTING_FAILED`。

#### TC-F-04 客户端 PCB DRC 全绿（P0）
- **目的**：验证客户端详细 DRC 零错误且 `INCOMPLETE_RESULT` 不被误判为通过。
- **前置条件**：PCB 已编译落盘。
- **操作步骤**：编译后跑 `PCB_Drc.checkDetailed()`。
- **预期结果**：`passed:true, errorCount:0`（warning 允许）；若返回 `INCOMPLETE_RESULT` 必须判失败（`DRC_INCOMPLETE_RESULT`），绝不当作通过。
- **判定标准**：① errorCount=0；② INCOMPLETE_RESULT 硬拒绝。

#### TC-F-05 离线门禁 + format validate 全绿（P0）
- **目的**：验证 PCB 落盘后离线五门与 CLI 格式校验全部通过。
- **前置条件**：PCB 已编译落盘（`.epcb2` 可读）。
- **操作步骤**：PCB 落盘后 `loadEprj3Project` + `runAllOfflineGates(stage:'full')` + `format validate --lenient`。
- **预期结果**：G1–G5 全 ok（error=0）；`format validate` `ok:true, error:0`（允许 4 条 `SCHEMA_REQUIRED` warning + 1 条 `REF_UNVERIFIABLE` info 的 lenient 口径）；三方网表 32=32=32。
- **判定标准**：① 五门全绿；② 非 lenient 严格口径在干净产物上也应 error=0（lenient 仅容忍客户端保存结构告警）。

#### TC-F-06 制造包七件产物（P0）
- **目的**：验证制造交付包七件产物齐全且格式合法。
- **前置条件**：`pcb compile` 已执行，`out/` 目录已生成。
- **操作步骤**：`pcb compile` 后枚举 `out/` 产物。
- **预期结果**：`Gerber.zip`、`BOM.csv`、`CPL.csv`、`<project>-top.png`、`<project>-bottom.png`、`delivery-report.md`、`delivery-report.json` 七件全部存在、非空、格式合法（ZIP 魔数 `50 4B 03 04`；PNG 魔数；CSV ≥2 非空行且表头含逗号；JSON 过 `DeliveryReportSchema`）。
- **判定标准**：① 7/7 存在且大小 >0（实测参考：44,832 / 770 / 2,071 / 87,307 / 72,529 / 2,939 / 4,890 字节）；② 任一缺失或损坏报 `PCB_EXPORT_FAILED`。

#### TC-F-07 Gerber 内容级校验（P1）
- **目的**：验证 Gerber 包内图层文件齐全可上厂。
- **前置条件**：TC-F-06 通过的 `Gerber.zip`。
- **操作步骤**：解包 `Gerber.zip`，检查层文件清单（顶层 `.gtl`、底层 `.gbl`、边框 `.gko`、钻孔 `.drr` 等）与非空内容。
- **预期结果**：包含 2 层板所需的完整图层与钻孔文件，各文件非空。
- **判定标准**：① 关键层文件齐全；② 文件内容非空且为 Gerber 文本格式。

#### TC-F-08 BOM/CPL 内容级校验（P0）
- **目的**：验证物料清单与贴片坐标文件的内容正确性（可上厂）。
- **前置条件**：TC-F-06 通过的 `BOM.csv` 与 `CPL.csv`。
- **操作步骤**：解析 `BOM.csv` 与 `CPL.csv`。
- **预期结果**：BOM 覆盖全部 11 颗器件（8 组唯一物料）且含真实立创 C 编号（C15850/C14663/C12624/C124378/C2765186/C23186/C21190/C6186）；CPL 覆盖全部 11 颗（SMD + 插件），含 Mid X/Y（mm）、焊盘中心、层别、旋转角。
- **判定标准**：① 位号集合与 circuit.ir.json 一致；② C 编号与 `bom.lock.json` 一致；③ 编码为 UTF-8 CSV（源为 UTF-16LE BOM TSV 时解码正确）。

#### TC-F-09 delivery-report 三段划分与坐标一致（P1）
- **目的**：验证交付审核报告的三类验证划分诚实可信，且 API 坐标与落盘一致。
- **前置条件**：TC-F-06 通过的 `delivery-report.{md,json}` 与 `.epcb2`。
- **操作步骤**：检查 `delivery-report.md`/`delivery-report.json`；比对 API 组件坐标与 `.epcb2` 落盘坐标。
- **预期结果**：md 含 `## Verified Locally`（G1–G5 + 三方审计）、`## Verified by Client`（客户端 DRC/铺铜重建/飞线/导出）、`## Manual Review Required`（3D 机械、USB-C 板边、丝印、散热、JLCPCB 上传预览五项人工项）；`overallOk:true`；API↔`.epcb2` 坐标 11/11 一致（容差 0.1 mil）；J1 旋转 270°（西边）、H1 旋转 90°（东边）。
- **判定标准**：① 三段标题齐全；② 人工项清单完整（不得自动宣称已验证）；③ 坐标与旋转逐一相符。

### G 组：BOM 实库锁定

#### TC-G-01 11 颗器件真实 C 编号（P0）
- **目的**：验证基准板全部器件锁定真实立创编号与实测引脚几何。
- **前置条件**：`spec.yaml` 有效；`mayx` 在线（实库可检索）。
- **操作步骤**：`bom resolve` 后核对 `bom.lock.json` 每个 part 的 `lcscId/deviceUuid/symbolUuid/footprintUuid/footprintBboxMil/pins`。
- **预期结果**：8 类角色 11 颗全部锁定真实立创编号与实测引脚几何（如 `usbc-16p`→C2765186 14 脚、`ldo-ams1117-3v3`→C6186 4 脚、`res-5k1-0603`→C23186 2 脚等）。
- **判定标准**：① 数量 11、引脚数与 spec 一致；② 包围盒为实测 mil 值。

#### TC-G-02 严禁编造引脚（P0）
- **目的**：验证"严禁编造引脚或占位封装"红线（boundary decision #6）。
- **前置条件**：黄金目录与实库解析器可用。
- **操作步骤**：校验 `bom.lock.json` 的 pins 与 `lceda-pro` 实库回读一致（`getByLcscIds` 冷启动即可用）；故意提交引用不存在 partKey 的 circuit 验证被 `PART_NOT_IN_BOM` 拦截。
- **预期结果**：锁定引脚全部来自实库回读；编造 partKey/引脚号一律拦截。
- **判定标准**：① 零静态引脚表（黄金目录 `golden-basic-parts.json` 不含 `pins`/`footprintBboxMil` 字段，`CATALOG_INVALID_DATA` 拦截违禁字段）；② 幻觉引脚由 `HALLUCINATED_PIN` 拦截。

#### TC-G-03 停产料/社区料过滤（P1）
- **目的**：验证实库解析的候选过滤策略。
- **前置条件**：可构造含停产名/社区编号的候选场景。
- **操作步骤**：构造含 `停产`/`discontinued`/`obsolete` 名称与 `C99xxxxxxx` 社区编号的候选；验证 Basic 优先于 Extended。
- **预期结果**：`PART_DISCONTINUED` 拦截停产料；C99 社区料被过滤；同角色多候选时选 Basic。
- **判定标准**：① 三类过滤行为逐一触发；② bench-01 全部解析成功。

### H 组：异常处理与边界

#### TC-H-01 缺文件/非法 IR（P1）
- **目的**：验证缺失/损坏 IR 文件的统一错误处理。
- **前置条件**：可构造任意缺失/损坏文件的工作区。
- **操作步骤**：分别缺失 `wish.yaml`/`spec.yaml`/`bom.lock.json`/`circuit.ir.json`/`state.json`，以及注入坏 JSON/坏 YAML。
- **预期结果**：统一 `INVALID_IR_FILE`（details 指明缺失文件）；Zod 校验失败信息可定位到字段。
- **判定标准**：① 六类场景错误码一致且 details 正确；② 不产生半成品状态。

#### TC-H-02 `INCOMPLETE_RESULT` 硬拒绝（P0）
- **目的**：验证"DRC 规则执行失败绝不视作通过"红线（runtime pitfall #6）。
- **前置条件**：PCB DRC 调用面可用；可模拟 INCOMPLETE 响应。
- **操作步骤**：模拟 `PCB_Drc.checkDetailed()` 返回 `INCOMPLETE_RESULT`（任一规则执行失败）。
- **预期结果**：桥接层抛 `DRC_INCOMPLETE_RESULT`，编译判定失败，绝不视作通过。
- **判定标准**：① 错误码精确匹配；② 不存在"部分通过即放行"路径。

#### TC-H-03 自愈轮数上限（P2）
- **目的**：验证自愈重试的有界性（≤3 轮）与失败收敛。
- **前置条件**：可构造持续失败的编译场景（如布线后仍有飞线）。
- **操作步骤**：构造持续失败场景（如布线后仍有飞线）观察重试行为。
- **预期结果**：布局/导入类错误立即失败不重试；布线/飞线/门禁类错误 ≤3 轮重试（spacing 自适应 + `clearPcbRouting('all')` + extraSpacing），耗尽抛 `PCB_GATE_FAILED`/`SCH_GATE_FAILED`（details 含 round/ratlines/drcErrors）。
- **判定标准**：① 轮数不超过 3；② 每轮 details 可观测。

#### TC-H-04 工作区未初始化（P1）
- **目的**：验证未初始化工作区的统一错误码。
- **前置条件**：无 `state.json` 的空目录。
- **操作步骤**：对无 `state.json` 目录调 `gate status`/`wish_status`。
- **预期结果**：`WORKSPACE_NOT_INITIALIZED`。
- **判定标准**：① CLI 与 MCP 错误码一致。

#### TC-H-05 并发锁与陈旧锁（P2）
- **目的**：验证无头守护的并发安全与用户会话保护。
- **前置条件**：桥接守护可用；可预置锁文件。
- **操作步骤**：并发发起两个桥接会话；预置死 PID 陈旧锁；尝试 close/abort 一个 `origin:"user"` 会话。
- **预期结果**：活进程锁超时报 `DAEMON_LOCK_TIMEOUT`；死 PID 陈旧锁自动回收；`origin:"user"` 会话受 `USER_SESSION_PROTECTED` 保护（close/abort 均拒绝）。
- **判定标准**：① 三种行为逐一触发；② 用户会话零触碰。

#### TC-H-06 阶段异常资源释放（P1）
- **目的**：验证异常路径下资源不泄漏（进程/会话/临时目录）。
- **前置条件**：可在编译阶段注入底层异常的环境（如 API 返回 false）。
- **操作步骤**：在编译阶段注入底层异常（如 API 返回 false），观察 `lceda-pro`/`Xvfb` 进程与工作区。
- **预期结果**：`withSession` 的 `finally` 必然 `--destroy` 会话；`WorkflowManager` 异常路径释放内部 Bridge；临时工程目录清理。
- **判定标准**：① 异常后零残留进程（见 TC-K-01）；② 状态机不留僵尸中间态。

### I 组：兼容性

#### TC-I-01 真实 `.eprj3` 样本装载（P1）
- **目的**：验证静态引擎对真实客户端导出结构的兼容。
- **前置条件**：`packages/eprj3/test/fixtures/real-lceda-sample/` 在盘。
- **操作步骤**：装载真实客户端导出样本（含 `|||` 删除行、`docType:20`、无 `.evar`），跑 G1–G5。
- **预期结果**：全绿；`format validate` 全部容器 `ok:true`。
- **判定标准**：① 零解析缺陷；② 往返序列化一致。

#### TC-I-02 UTF-16LE TSV 解码（P1）
- **目的**：验证制造文件导出的编码差异兼容（UTF-16LE BOM TSV → UTF-8 CSV）。
- **前置条件**：`decodeExportedCsvBytes` 解码面可用；可喂入原始导出字节。
- **操作步骤**：以 `FF FE` BOM + 制表符分隔的 BOM/CPL 导出字节喂给解码器。
- **预期结果**：正确剥离 BOM、解码 UTF-16LE、转 RFC4180 UTF-8 CSV（表头含逗号）。
- **判定标准**：① 中文/特殊字符不乱码；② 空文件与 UTF-8 BOM 两种变体同样正确。

#### TC-I-03 双层信封与 stderr 隔离（P1）
- **目的**：验证 CLI 双层信封陷阱与 GPU 噪声隔离（runtime pitfall #1/#7）。
- **前置条件**：桥接执行器可用；可注入伪造响应。
- **操作步骤**：构造外层 `ok:true` 但内层 `SCH_Source*` 返回 `{ok:false}` 的响应；注入 Chromium GPU stderr 噪声。
- **预期结果**：外层通过不掩盖内层失败（`INNER_SOURCE_ERROR`）；stderr 噪声不污染 stdout JSON 解析（`RUNNER_INVALID_JSON` 仅在 stdout 真异常时触发）。
- **判定标准**：① 内层失败显式抛出；② stdout 仅含纯净 JSON。

### J 组：性能（如适用）

#### TC-J-01 门禁套件时延（P2）
- **目的**：验证离线门禁套件的性能余量。
- **前置条件**：bench-01 合成工程可装载。
- **操作步骤**：对 bench-01 合成工程跑 `runAllOfflineGates` 全量五门 + 三方审计。
- **预期结果**：总时延 < 500 ms（实测参考：G1 0.44ms / G2 0.18ms / G3 1.23ms / G4 20.55ms / G5 0.33ms）。
- **判定标准**：① 总时延 < 500ms；② 单门无 >100ms 异常毛刺。

#### TC-J-02 E2E 阶段时延上限（P2）
- **目的**：验证端到端各阶段时延在可用范围。
- **前置条件**：`mayx` 在线；bench-01 基准可用。
- **操作步骤**：记录 SCH 编译与 PCB 编译单轮端到端耗时。
- **预期结果**：SCH 编译（含校验+PNG）≤ 120s；PCB 编译（含布线+自愈+导出）≤ 300s（Vitest 用例超时 90s/300s 已按此配置）。
- **判定标准**：① 两类阶段不超上限；② 批量 IPC 聚合生效（单轮 IPC 往返 ~3 次而非 ~118 次）。

#### TC-J-03 确定性复跑（P2）
- **目的**：验证全链路的确定性（无随机失败）。
- **前置条件**：bench-01 基准可重复执行。
- **操作步骤**：同一 bench-01 连跑两轮 E2E。
- **预期结果**：两轮均 `roundsUsed=1`、0 飞线、门禁全绿、产物结构一致（PNG 字节可不同，结构字段一致）。
- **判定标准**：① 无随机失败；② 关键指标（飞线/DRC/网表）完全一致。

### K 组：进程与资源卫生

#### TC-K-01 零残留进程（P0）
- **目的**：验证无头桥接的进程洁净度与算力红线（本地零 EDA 进程）。
- **前置条件**：全套 E2E 已执行完毕。
- **操作步骤**：全套 E2E 跑完后 `pgrep -fa "lceda-pro|Xvfb"`（`mayx` 与本机各执行一次）。
- **预期结果**：`mayx` 输出 `Lingering processes: NONE`；本机零 `lceda-pro`/`Xvfb` 进程。
- **判定标准**：① 零残留（`--destroy` + `-pgid` 清理生效）；② 本地机器无 `lceda-pro`/`Xvfb` 进程（算力红线验证）。

#### TC-K-02 磁盘零垃圾（P1）
- **目的**：验证测试过程的磁盘卫生（不污染 mayx 磁盘预算）。
- **前置条件**：E2E 前后磁盘可观测。
- **操作步骤**：E2E 前后检查 `mayx` 临时目录与仓库目录大小。
- **预期结果**：测试 finally 清理临时工程目录与临时 PNG 目录；`mayx` 仓库目录增量可控（实测 ~82 MB 量级）。
- **判定标准**：① 临时目录无残留；② 磁盘可用空间不低于红线（mayx ~12 GB 可用）。

---

## 3. 验收标准与判定规则

### 3.1 用例级判定规则

1. **二元判定**：每条用例只有"通过/失败"，预期结果中的每个可观察断言（退出码、错误码、文件存在、数值指标）必须逐一核对；任一断言不符即用例失败，失败详情须记录实际值 vs 期望值。
2. **禁止模糊预期**：所有预期均为可机检断言（文件存在+大小+魔数、JSON 字段精确值、错误码枚举、进程列表为空）；"大致正确""基本可用"类表述不作为判定依据。
3. **证据留存**：P0 用例必须留存命令原文 + 退出码 + 关键输出；E2E 用例留存 metrics JSON 与产物清单（文件名/大小/SHA-256）。
4. **既有证据复用**：M0–M5 验收记录中已实测通过的指标（如 143/143 单测、5 文件 6/6 E2E、bench-01 各项指标）作为回归基线直接引用；本方案新增用例补齐其记录的覆盖缺口（边界通过值、intents 正向例、产物内容级校验、stage:'schematic' 分支、stdio 握手等）。

### 3.2 整体验收通过/失败判定规则

| 规则 | 内容 |
|---|---|
| **R1 关键项一票否决** | 任一 **P0** 用例失败 → 整体验收**不通过**（无论其余用例结果） |
| **R2 重要项累计否决** | **P1** 用例累计失败 ≥3 项 → 整体验收**不通过** |
| **R3 一般项记录不否决** | **P2** 用例失败须记录于遗留问题清单，不单独否决；但 TC-J-03（确定性复跑）失败须升级为 P1 复核 |
| **R4 覆盖完整性** | 11 项验收要求（§1.2 交付物 D1–D11）每项至少对应 1 条用例且全部执行；53 条门禁规则、6+15+8+17+20 错误码矩阵每项至少 1 条直接断言 |
| **R5 环境合规** | 所有重负载仅在 `mayx` 执行（TC-K-01 同时验证）；若 `mayx` 不可达则**停止测试并报告**，严禁本地回退 |
| **R6 最终结论** | 全部 P0 通过 + P1 失败 <3 + 覆盖完整 + 证据齐全 → **验收通过**；否则**不通过**并给出失败用例清单与整改建议 |

### 3.3 验收通过后的归档要求

验收通过后，按 `.agents/skills/milestone-acceptance/SKILL.md` 将本方案与实测证据归档至 Git（验收记录文档 + 脱敏证据），并同步 `docs/environment.md`（如测试过程引发环境变更）。

---

## 4. 遗留问题清单

以下为编制本方案时识别的**既有材料缺口与待确认项**（测试执行中若证实为缺陷，转入整改；非缺陷则关闭并记录结论）：

| # | 事项 | 现状 | 处理 |
|---|---|---|---|
| L1 | CLI 无 `--version` 输出 | `packages/cli/src` 零 version 匹配，版本不经 CLI 暴露 | 已在 TC-B-10 明确为预期行为；如需版本输出列为后续增强 |
| L2 | MCP 7 个工作流工具仅 mock 测试 | `mcp.test.ts` 未触达真实 `WorkflowManager` | TC-C-02 以真实工作区补齐（本方案新增覆盖） |
| L3 | `wish_audit_eprj3` 的 `circuitIrPath` 成功路径与 `stage:'schematic'` 分支、`manifestError` 分支未测 | 现有测试缺口 | TC-C-02/TC-B-09 覆盖 schematic 分支（仅原理图工程） |
| L4 | IR 边界通过值无正向断言 | 恰好 40/48V/10mm/150mm/5mil 仅有违规侧用例 | TC-D-04 补齐 |
| L5 | intents 四类（decoupling/usbc_cc_pulldown/led_current_limit/polarity）缺正向通过用例 | 仅 voltage_divider 有正例 | TC-E-05 以 bench-01 五条意图规则覆盖正向 |
| L6 | `reports.ts` 五个报告 Schema 无直接单测 | DeliveryReport/GateResult 等仅间接覆盖 | TC-F-06/TC-F-09 以 `DeliveryReportSchema.parse` 直接断言 |
| L7 | CLI 对磁盘产物（out/ 目录、PNG、Gerber.zip）无文件存在性断言 | 仅 JSON envelope 断言 | TC-B-06/TC-B-07 补磁盘断言 |
| L8 | E2E 不断言 `roundsUsed`/自愈路径 | 重试/回滚无正向断言 | TC-A-01/TC-H-03 覆盖 |
| L9 | 顶/底 PNG 无像素级断言（无法区分渲染面） | 仅魔数+尺寸校验 | 接受为 P2 限制，人工 Gate 3 目视补位（开发计划 §7 已安排） |
| L10 | 基准单一性：仅 bench-01 一套基准 | 开发计划明示"验收后再扩充" | V1 范围内接受；扩充基准集列为 V1 后续工作 |
| L11 | `SpecctraExternalRouter` 无 `dsnExecutor` 时抛 `ROUTER_NOT_IMPLEMENTED`（外置布线器为预留槽位） | 未接 executor 时不可用 | 属设计内预留，TC-H-03 仅验证错误码，不作为缺陷 |
| L12 | `deleteProject` 在 HALF_OFFLINE 本地文件夹工程返回 `false` | 实测语义 | 端到端以会话销毁 + 目录清理兜底（TC-K-02），已闭环 |
| L13 | `format validate` lenient 口径容忍 4 warning + 1 info | 客户端保存结构所致 | TC-F-05 区分 lenient/严格双口径验收 |

---

## 附录：验收要求 → 用例覆盖矩阵

| 验收要求（来源） | 对应用例 |
|---|---|
| M0：Monorepo 基座 + IR 契约 + 围栏全绿 | TC-D-01/02/03/04/05/06/07 |
| M1：静态引擎 + 五道门禁 53 规则全量正反 | TC-E-01~07、TC-I-01 |
| M2：无头桥接 + 黄金库 + 11 颗实库锁定 + 零残留 | TC-G-01/02/03、TC-K-01、TC-H-05 |
| M3：原理图编译 Gate 1–2 闭环 + PNG | TC-F-01/02、TC-B-06 |
| M4：PCB 0 飞线 + 0 DRC + 三方一致 + 制造包 | TC-F-03/04/05/06/07/08/09、TC-B-07 |
| M5：状态机 + CLI + MCP + Skill + 哈希失效 | TC-A-01~04、TC-B-01~10、TC-C-01~04、TC-H-01/04 |
| 开发计划 §7 自动化验证（build/typecheck/unit/E2E） | TC-A-01（回归基线引用 M5 实测） |
| 开发计划 §7 人工验收（Gate 2/3 目视） | TC-F-09（Manual Review Required 清单）+ 人工签收记录 |
| 算力红线（AGENTS.md） | TC-K-01/02、TC-J-02 |
