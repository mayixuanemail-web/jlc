# jlc-hardware-workflow

> 面向嘉立创 EDA 专业版的**确定性"硬件许愿式开发工作流"引擎**：用自然语言描述一块小板子的想法，经结构化澄清、实库 BOM 选型锁定、声明式原理图与 PCB 编译、离线/客户端双重门禁自愈，最终交付可直接上传嘉立创打样的完整工程包。

对外有三个入口：

- **CLI**：`jlc-wish` —— 9 个子命令覆盖从许愿到交付的全流程；
- **MCP**：`jlc-wish-mcp` —— 8 个 `wish_*` 工具，供 Coding Agent（Claude Code / Codex / Antigravity 等）直接调用；
- **Web 控制台**：`jlc-api`（`@jlc/api` HTTP 服务 + `@jlc/web` Vite/React SPA）—— 浏览器里完成同样的全流程：项目注册、状态时间线、三关卡签收、交付物查看与下载。

底层由**三关卡状态机**（11 态）驱动，任何阶段都可以被 Agent 或人逐步推进，也支持 `--auto` 全自动批跑评测。

---

## 目录

- [快速开始](#快速开始)
- [核心概念](#核心概念)
- [CLI 应用指南（`jlc-wish`）](#cli-应用指南jlc-wish)
- [MCP 应用指南（`jlc-wish-mcp`）](#mcp-应用指南jlc-wish-mcp)
- [Web 控制台（`jlc-api`）](#web-控制台jlc-api)
- [三关卡状态机](#三关卡状态机)
- [V1 安全围栏](#v1-安全围栏)
- [黄金验收基准 `bench-01-usbc-ldo`](#黄金验收基准-bench-01-usbc-ldo)
- [Monorepo 结构](#monorepo-结构)
- [文档导航](#文档导航)

---

## 快速开始

### 前置要求

| 依赖 | 版本 | 说明 |
| :--- | :--- | :--- |
| Node.js | `>= 22` | 引擎运行时 |
| pnpm | `12`（`packageManager: pnpm@12.26.0`） | Monorepo 管理器 |
| 嘉立创 EDA 专业版 CLI（`lceda-pro`） | `>= v4.1.118`，实测 `v4.1.123` | 动态编译引擎（原理图/PCB 落盘、布线、DRC、制造导出） |

### 跑通第一个项目

以下命令在已构建好的环境中执行（`bench-01-usbc-ldo` 基准夹具已内置在 `benchmarks/` 下，可直接复制一份工作区）：

```bash
# 1) 初始化项目（把基准夹具拷成工作区）
cp -r benchmarks/bench-01-usbc-ldo ~/ws/my-board
jlc-wish init ~/ws/my-board

# 2) 校验规格书 + V1 安全围栏 → SPEC_DRAFT
jlc-wish spec ~/ws/my-board

# 3) 解析 BOM：黄金库优先，目录外器件实时检索立创实库并冻结真实引脚
jlc-wish bom resolve ~/ws/my-board

# 4) 人工签收 Gate 1（规格与 BOM）
jlc-wish gate approve 1 ~/ws/my-board --by "me"

# 5) 编译并验证原理图（离线门禁 + SCH_Drc + IR↔SCH 对账 + PNG）
jlc-wish sch compile ~/ws/my-board

# 6) 人工签收 Gate 2（原理图）
jlc-wish gate approve 2 ~/ws/my-board --by "me"

# 7) 编译 PCB：布局 + ULTRA_FAST 布线 + 铺铜 + DRC 自愈 → 制造包
jlc-wish pcb compile ~/ws/my-board

# 8) 人工签收 Gate 3（PCB 与打样包）
jlc-wish gate approve 3 ~/ws/my-board --by "me"
```

嫌一步一步太慢？一条命令全自动跑完（跳过人工审批，用于评测/回归）：

```bash
jlc-wish run ~/ws/my-board --auto
```

交付物落在工作区 `out/` 下：`.eprj3` 工程目录、`Gerber.zip`、`BOM.csv`、`CPL.csv`、顶/底层 PNG、原理图 PNG 与 `delivery-report.md`。

---

## 核心概念

| 术语 | 含义 |
| :--- | :--- |
| **许愿（Wish）** | 用户的自然语言硬件想法，落盘为 `wish.yaml` |
| **声明式 IR** | Agent 只读写强类型中间产物：`spec.yaml`、`bom.lock.json`、`circuit.ir.json`、`pcb.ir.json`；引擎负责编译 |
| **双引擎底座** | **动态引擎**（`lceda-pro` CLI）负责实库检索、编译落盘、布线、铺铜、DRC、截图与制造导出；**静态 `.eprj3` 引擎**负责高速解析、五道离线门禁与三方网表对账 |
| **Gate 1/2/3** | 三道人类审批关卡：规格与 BOM / 原理图 / PCB 制造包 |
| **G1–G5** | 五道离线门禁：格式 / ERC / 版面 / 离线 PCB DRC / 设计意图 |
| **上游 SHA-256 关卡锁** | 每次签收记录上游 IR 的规范化哈希；上游产物一旦被改动，下游关卡锁自动失效并回滚，杜绝"图纸已改、制造包还是旧快照" |
| **`--auto`** | 全自动模式：三道关卡验证通过后自动签收，用于批跑评测 |

---

## CLI 应用指南（`jlc-wish`）

### 命令总览

```
jlc-wish init <dir> [--title <title>] [--prompt <prompt>] [--name <projectName>]
jlc-wish spec <dir>
jlc-wish bom resolve <dir>
jlc-wish gate status <dir>
jlc-wish gate approve <1|2|3> <dir> [--by <name>]
jlc-wish sch compile <dir>
jlc-wish pcb compile <dir>
jlc-wish run <dir> [--auto]
jlc-wish audit <eprj3Dir> [--circuit <circuit.ir.json>]
```

全局选项：`--json` 输出机器可读 JSON 信封；`-h, --help` 查看帮助。

### 分步指南

#### 1. `init` —— 初始化项目

```bash
jlc-wish init ~/ws/my-board
```

- 目录中已有 `wish.yaml` 时直接装载（幂等，重复执行不破坏状态）；
- 空目录时可用 `--title` + `--prompt`（两者必须同时非空）现场生成 `wish.yaml`，`--name` 可选（缺省由目录名推导）。

```
Initialized project "bench-01-usbc-ldo" at /home/you/ws/my-board (state=INIT)
```

#### 2. `spec` —— 校验规格与安全围栏

```bash
jlc-wish spec ~/ws/my-board
```

对照 `spec.yaml` 做 Schema 校验 + V1 安全围栏（G001–G008），通过后状态推进到 `SPEC_DRAFT`。围栏拦截示例：

```bash
$ sed -i 's/layers: 2/layers: 4/' ~/ws/my-board/spec.yaml
$ jlc-wish spec ~/ws/my-board
[GUARDRAIL_FAILED] V1 guardrail G001 failed: board layers must be <= 2
```

#### 3. `bom resolve` —— 实库选型锁定

```bash
jlc-wish bom resolve ~/ws/my-board
```

- **黄金常用库优先**：内置实测验证的立创 SMT 基础库目录（USB-C 母座、LDO、0603 阻容、LED、排针等）直接命中；
- **实库兜底**：目录外器件经 `lceda-pro` 实时检索立创 C 编号，回读**真实引脚号与包围盒**冻结进 `bom.lock.json`——**严禁编造引脚或占位封装**；
- 冻结后写 `specSha256`，下游编译以哈希链校验，杜绝幻觉引脚。

```
Locked 11 BOM part(s) for "bench-01-usbc-ldo" (state=BOM_LOCKED)
```

#### 4. `gate status` / `gate approve` —— 关卡签收

```bash
jlc-wish gate status ~/ws/my-board          # 查看状态 + 被上游篡改失效的关卡
jlc-wish gate approve 1 ~/ws/my-board --by "me"
```

- gate 编号接受 `1|2|3` 或 `gate1|gate2|gate3` 两种写法；
- `--by` 记录签收人（缺省为 `human`），审批记录含时间、模式（`human`/`auto`）与上游哈希；
- **乱序审批被强拦截**：未过 Gate 1 不能 approve Gate 2，未过 Gate 2 不能 `pcb compile`。

#### 5. `sch compile` —— 原理图编译（Gate 1 之后）

```bash
jlc-wish sch compile ~/ws/my-board
```

两阶段精确热点连线：Pass 1 放置器件 → Pass 2 读取真实引脚热点坐标生成正交短引出线与网络标识 → 等待落盘屏障 → `format validate` + `SCH_Drc.check` + 离线五道门禁 + IR↔SCH 网表对账 → 导出原理图 PNG。门禁失败自动修复循环（≤3 轮）。

```
Compiled & verified schematic for "bench-01-usbc-ldo" (state=SCH_VERIFIED, rounds=1)
```

#### 6. `pcb compile` —— PCB 编译与制造包（Gate 2 之后）

```bash
jlc-wish pcb compile ~/ws/my-board
```

`importChanges` 同步网表 → 绘制板框 → 事务性约束布局（冲突自动回滚微调）→ `ULTRA_FAST` 自动布线 → 底层 GND 铺铜 → ≤3 轮飞线/DRC 自愈 → 导出 `Gerber.zip` / `BOM.csv` / `CPL.csv` / 顶底层 PNG / `delivery-report.md`。交付报告明确区分"本地已检 / 客户端已检 / 仍需人工确认（3D 与热评估）"。

```
Compiled & delivered PCB for "bench-01-usbc-ldo" (state=DELIVERED, rounds=1)
```

#### 7. `run` —— 一键全流程

```bash
jlc-wish run ~/ws/my-board           # 交互模式：在每道关卡暂停等人工签收
jlc-wish run ~/ws/my-board --auto    # 全自动：三关验证后自动签收直达终态
```

交互模式停在 `GATE1_APPROVED` 等你 approve；`--auto` 全程约 2–7 分钟（视器件数），中途请勿中断。

#### 8. `audit` —— 离线审计任意 `.eprj3`

```bash
jlc-wish audit <path>/xxx.eprj3                          # 五道门禁 + 三方网表对账
jlc-wish audit <path>/xxx.eprj3 --circuit circuit.ir.json
```

对真实客户端导出的工程跑全量离线门禁（G1–G5），`--circuit` 附加 IR↔SCH↔PCB 三方网表对账（引脚数必须 32=32=32 零差异）。原理图阶段工程自动按 `stage: 'schematic'` 收窄门禁。

### 退出码与结构化错误

- 退出码 `0` 成功、`1` 失败；`--json` 模式输出 `{ ok, ... }` 信封，失败时 stderr 输出 `{ ok: false, error: { code, message, details } }`。
- 常见错误码：

| 错误码 | 含义 |
| :--- | :--- |
| `INVALID_USAGE` | 参数/子命令用法错误 |
| `WORKSPACE_NOT_INITIALIZED` | 工作区未 `init` |
| `INVALID_IR_FILE` | IR 文件缺失或 Schema 非法（含哈希链断裂） |
| `GUARDRAIL_FAILED` | V1 安全围栏拦截（details.errors 含 G001–G008） |
| `UPSTREAM_HASH_INVALIDATED` | 上游 IR 被改动，下游关卡锁失效 |
| `GATE_TRANSITION_DENIED` | 关卡顺序/前置条件不满足 |
| `STAGE_EXECUTION_FAILED` | 编译/门禁阶段执行失败 |
| `AUDIT_FAILED` | 离线审计存在失败门禁 |

---

## MCP 应用指南（`jlc-wish-mcp`）

`jlc-wish-mcp` 是 stdio 传输的 MCP 服务器，把上述 CLI 能力暴露为 8 个 `wish_*` 工具，专为 Coding Agent 编排设计。

### 工具清单

| 工具 | 参数 | 作用 |
| :--- | :--- | :--- |
| `wish_status` | `projectDir` | 查看当前状态、IR 哈希锁、审批记录与失效关卡 |
| `wish_validate_spec` | `projectDir` | 校验 `spec.yaml` + V1 围栏 → `SPEC_DRAFT` |
| `wish_resolve_bom` | `projectDir` | 黄金库 + 立创实库解析锁定 `bom.lock.json` |
| `wish_approve_gate` | `projectDir`, `gate`, `approvedBy?` | 签收入工审批关卡（校验上游哈希） |
| `wish_compile_sch` | `projectDir` | 编译验证原理图 + PNG（需 Gate 1） |
| `wish_compile_pcb` | `projectDir` | 布局布线铺铜自愈 + 制造包导出（需 Gate 2） |
| `wish_run` | `projectDir`, `auto?` | 从当前状态续跑全流程，`auto=true` 全自动 |
| `wish_audit_eprj3` | `projectDir`, `circuit?` | 对 `.eprj3` 工程跑 G1–G5 离线审计 + 网表对账 |

### Agent 典型编排（伪代码）

```
1. wish_status(projectDir)                  # 确认工作区已 init
2. wish_validate_spec(projectDir)           # 规格 + 围栏
3. wish_resolve_bom(projectDir)             # 实库锁定
4. wish_approve_gate(projectDir, "gate1")   # Gate 1 签收
5. wish_compile_sch(projectDir)             # 原理图编译验证
6. wish_approve_gate(projectDir, "gate2")   # Gate 2 签收
7. wish_compile_pcb(projectDir)             # PCB + 制造包
8. wish_approve_gate(projectDir, "gate3")   # Gate 3 签收
# 或一步到位：wish_run(projectDir, auto=true)
```

### 接入方式

构建后以 stdio 启动（`packages/mcp/dist/bin.js`，bin 名 `jlc-wish-mcp`），在 MCP 客户端配置：

```json
{
  "mcpServers": {
    "jlc-wish": {
      "command": "node",
      "args": ["/path/to/packages/mcp/dist/bin.js"]
    }
  }
}
```

- 无需任何账号或网络凭据：本地 stdio 服务器；
- 服务器绝不向 stdout 写非协议字节（`StdioServerTransport` 独占 stdout）；
- 失败时工具返回 `isError: true` + JSON 错误信封（含 `code`），Agent 可据此自愈重试。

---

## Web 控制台（`jlc-api`）

浏览器里的第三入口，与 CLI/MCP 同级：HTTP API 层**进程内直连 `WorkflowManager`**（零子进程、零 MCP 桥接），前端为 Vite + React SPA 五视图（项目列表 / 状态时间线 / Gate 1–3 签收视图 / 交付物下载）。声明式 IR 仍由 Agent 编写，Web 控制台**只读 + 触发 + 签收**。

### 启动

```bash
# 1) 构建（mayx 上执行）
pnpm -r build

# 2) 启动（前端产物 + API 单进程单端口）
pnpm --filter @jlc/web build
node packages/api/dist/bin.js --port 4173 \
  --web-dist packages/web/dist
# → jlc-api listening on http://0.0.0.0:4173
```

浏览器打开 `http://<mayx>:4173` 即可：注册项目目录（以含 `wish.yaml` 的目录为工作区）→ 校验规格 → 解析 BOM → 三关卡人工签收 → 编译原理与 PCB → 下载 Gerber/BOM/CPL/截图。

### API 一览

| 方法 & 路径 | 作用 |
| :--- | :--- |
| `POST /api/projects` | 注册并初始化项目（`dir` + 可选 wish 覆盖） |
| `GET /api/projects` | 项目列表（状态摘要） |
| `GET /api/projects/{id}/status` | 状态 + 失效关卡 |
| `POST /api/projects/{id}/spec/validate` | 校验规格 + V1 围栏 |
| `POST /api/projects/{id}/bom/resolve` | 黄金库 + 实库锁定 BOM |
| `POST /api/projects/{id}/gates/{gate}/approve` | 三关卡签收 |
| `POST /api/projects/{id}/jobs` | 提交作业：`sch_compile` / `pcb_compile` / `run`（`auto`）→ `202 { jobId }` |
| `GET /api/projects/{id}/jobs/{jobId}/events` | SSE 进度流（缓冲回放 + 实时追加） |
| `GET /api/projects/{id}/spec` · `/bom` · `/circuit` · `/pcb` | IR 只读 JSON |
| `GET /api/projects/{id}/artifacts/{kind}` | 产物下载（路径白名单防穿越） |
| `POST /api/audit` | 对任意 `.eprj3` 跑 G1–G5 离线审计 |

错误统一信封 `{ ok: false, error: { code, message, details } }`，`code` 复用引擎错误码；同项目同阶段作业串行（重复提交 `409 JOB_CONFLICT`）。

---

## 三关卡状态机

```
INIT → SPEC_DRAFT → BOM_LOCKED → GATE1_APPROVED → SCH_COMPILED
     → SCH_VERIFIED → GATE2_APPROVED → PCB_COMPILED
     → PCB_VERIFIED → DELIVERED → GATE3_APPROVED → [*]
```

| Gate | 签收内容 | 签收前自动完成 |
| :--- | :--- | :--- |
| **Gate 1** | 规格书与 BOM 锁定 | 安全围栏、实库引脚冻结、哈希记录 |
| **Gate 2** | 原理图门禁 + 截图签收 | 编译、`format validate`、SCH_Drc、离线五道门禁、IR↔SCH 对账、PNG 导出 |
| **Gate 3** | PCB 布局布线与打样包验收 | 0 飞线、离线/客户端 DRC 全绿、三方网表一致、Gerber/BOM/CPL/截图导出 |

- 关卡内全自动闭环修复（≤3 轮）；关卡外必须人工签收（或 `--auto`）。
- **上游 SHA-256 关卡锁**：改 `spec.yaml` → 全部关卡失效；改 `bom.lock.json` → Gate 1/2/3 失效；改 `circuit.ir.json` → Gate 2/3 失效；改 `pcb.ir.json` → Gate 3 失效。状态自动回滚到受影响关卡之前，旧产物被清理。

---

## V1 安全围栏

V1 定位**极简功能模块板**，越界设计在规格门禁阶段硬拦截（围栏码 G001–G008）：

| 围栏 | 规则 |
| :--- | :--- |
| G001 | 层数必须 ≤ 2 |
| G002 | 器件数 ≤ 40 |
| G003 | 禁止 AC 市电（`isAcMains`） |
| G004 | 电压 ≤ 48V 直流 |
| G005 | 禁类标签拦截（射频天线 / 强电高压 / 细间距 BGA / 高速等长总线等） |
| G006–G008 | 板框/工艺越界、无地网络等其余 V1 约束 |

**V1 非目标**：SPICE/电磁/热仿真、3D 光追渲染、>2 层板、>40 器件复杂主板、强电/射频/BGA/高速总线。

---

## 黄金验收基准 `bench-01-usbc-ldo`

V1 唯一端到端验收基准：**USB-C 5V → 3.3V LDO 稳压电源模块**。

- 2 层板 `35 mm × 22 mm`；USB-C 16P 母座锚定西边，2.54mm 排针锚定东边；底层整面 GND 铺铜；
- 11 颗器件（优先立创 SMT 基础库）：USB-C 母座、5.1kΩ×2 CC 下拉、AMS1117-3.3 LDO、输入/输出去容、LED + 限流电阻、1×4P 排针；
- 验收硬指标：**0 飞线、0 离线 DRC 错误、0 客户端 DRC 错误（非 `INCOMPLETE_RESULT`）、三方网表 32=32=32 零差异**、七件交付物非空。

夹具四件套（`benchmarks/bench-01-usbc-ldo/`）：`wish.yaml` / `spec.yaml` / `circuit.ir.json` / `pcb.ir.json`，另有 M3 阶段实库锁定的 `bom.lock.json`。

---

## Monorepo 结构

```text
jlc/
├── package.json               # 根脚本（build/typecheck/test/test:unit/test:e2e:bench01）
├── pnpm-workspace.yaml        # packages/* 工作区
├── tsconfig.base.json         # 严格 TS 基线（ESM / NodeNext）
├── vitest.config.ts           # 单测与集成测试
├── scripts/mayx.sh            # 远端算力封装（sync/run/exec/pull/df/clean/check）
├── packages/
│   ├── ir/        # @jlc/ir       — IR Schema、单位换算、规范序列化、SHA-256、V1 围栏
│   ├── eprj3/     # @jlc/eprj3    — .eprj3 静态引擎：行日志读写、G1–G5 门禁、三方网表对账、Diff
│   ├── bridge/    # @jlc/bridge   — lceda-pro 无头桥接：Xvfb 守护、stdout/stderr 分离、类型化 API
│   ├── catalog/   # @jlc/catalog  — 黄金 SMT 目录 + 立创实库引脚锁定器
│   ├── compiler/  # @jlc/compiler — 原理图/PCB 声明式编译器 + IRouterBackend
│   ├── workflow/  # @jlc/workflow — 11 态三关卡状态机、SHA-256 失效检测、交付报告
│   ├── cli/       # @jlc/cli      — jlc-wish 命令行（bin: jlc-wish）
│   ├── mcp/       # @jlc/mcp      — jlc-wish-mcp（bin: jlc-wish-mcp，stdio MCP 服务器）
│   ├── api/       # @jlc/api      — jlc-api HTTP 服务层（bin: jlc-api，作业模型 + SSE + SPA 托管）
│   └── web/       # @jlc/web      — Vite + React 五视图 SPA（产物由 @jlc/api 托管）
├── benchmarks/
│   └── bench-01-usbc-ldo/     # V1 黄金验收基准夹具
└── docs/                      # 开发计划、环境清单、里程碑验收、技术基线
```

---

## 测试

单元测试覆盖全部规则码：IR 围栏与跨阶段校验器、`.eprj3` 53 条门禁规则、桥接错误码、黄金目录、编译器、工作流 11 态/6 错误码、CLI 9 子命令、MCP 8 工具；端到端覆盖 `bench-01-usbc-ldo` 全链路（首次编译直过、`--auto` 直达终态、三关卡人工审批流、上游篡改回滚、`audit` 审计），每次 E2E 后以 `pgrep` 校验零残留 `lceda-pro` / `Xvfb` 进程。测试执行细节见 [docs/final-delivery-test-plan.md](./docs/final-delivery-test-plan.md) 与 [docs/manual-test-process.md](./docs/manual-test-process.md)。

---

## 文档导航

| 文档 | 内容 |
| :--- | :--- |
| [docs/development-plan.md](./docs/development-plan.md) | 架构蓝图、10 项边界决策、里程碑 M0–M5 退出标准 |
| [docs/environment.md](./docs/environment.md) | 主机/软件环境清单与变更记录（唯一事实来源） |
| [docs/jlceda-cli-eprj3-reference.md](./docs/jlceda-cli-eprj3-reference.md) | `JLCEDACli` 与 `.eprj3` 技术基线 |
| [docs/milestones/](./docs/milestones) | M0–M5 独立验收记录 |
| [docs/final-delivery-test-plan.md](./docs/final-delivery-test-plan.md) / [docs/final-delivery-test-execution.md](./docs/final-delivery-test-execution.md) | 最终交付测试方案与执行记录 |
| [docs/manual-test-process.md](./docs/manual-test-process.md) | 手动测试流程手册（自包含，可照抄执行） |
| [AGENTS.md](./AGENTS.md) | 工作区规则（算力红线、环境文档同步、里程碑归档） |

---

## License

内部项目，暂未发布开源许可。
