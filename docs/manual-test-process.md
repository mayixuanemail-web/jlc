# 手动测试流程手册（Manual Test Playbook）

> 本手册面向**手动测试**：测试人员手工敲命令、逐条核对输出、填写执行记录、提交与跟踪缺陷。
> 手册自包含：任何测试人员拿到本文档即可直接执行，**不需要**再向设计者追问细节。
> 编制依据：[开发计划](./development-plan.md)、[项目环境清单](./environment.md)、[最终交付测试方案](./final-delivery-test-plan.md)、`jlc-wish` CLI 与 `jlc-wish-mcp` MCP 实际命令面（已对照源码核对）。

---

## 0. 假设与说明（必读）

### 0.1 假设声明

由于输入资料中未提供独立的"需求文档/原型/设计稿"，本手册基于以下**假设**编写，测试人员按此假设执行即可：

1. **项目是什么**：本项目是一套确定性"硬件许愿式开发工作流"——用户以自然语言提出硬件想法（许愿），经结构化澄清、实库 BOM 选型锁定、声明式原理图与 PCB 编译、离线/客户端双重门禁自愈，最终交付可上传嘉立创打样的完整工程包。对外接口为 `jlc-wish` 命令行（9 个子命令）与 `jlc-wish-mcp` MCP 服务器（8 个 `wish_*` 工具），底层由三关卡工作流状态机驱动。
2. **测什么**：只测**最终交付结果的对外可观察行为**——命令输出信封、落盘产物文件、五道离线门禁结果、状态机流转、进程与磁盘卫生。不测内部函数实现、不写代码、不做接口压测。
3. **边界在哪**：V1 范围限定 **2 层板、≤40 器件、≤48V 直流**；被测基准板为 `bench-01-usbc-ldo`（USB-C 5V→3.3V LDO 电源模块，2 层 35×22 mm，11 颗器件）。>2 层、>40 器件、强电、射频、BGA、高速总线属于**围栏硬拦截域**，只验证"被拦截"，不验证"被支持"。所有重负载（构建、测试、`lceda-pro` 运行）**只允许在远端 `mayx` 执行**，本机（2 vCPU/2 GB）严禁执行。

### 0.2 "按钮"在本项目中的映射

本项目是 CLI/MCP 工具，没有图形界面按钮。本手册中的"操作步骤"统一映射为：

| 手册表述 | 实际动作 |
| :--- | :--- |
| "执行命令 X" | 在终端敲入命令 X 并回车 |
| "输入参数 Y" | 命令行中给出参数 Y（或在 MCP 客户端输入框中填写） |
| "观察输出 Z" | 核对终端输出中是否出现 Z |
| "点击确认" | MCP 场景：在 MCP Inspector 页面点击 Call 按钮 |

### 0.3 术语速查

| 术语 | 含义 |
| :--- | :--- |
| `mayx` | 远端算力节点（16 线程），所有重负载在此执行；经 `./scripts/mayx.sh` 访问 |
| `jlc-wish` | CLI 入口（构建后为 `packages/cli/dist/bin.js`，bin 名 `jlc-wish`） |
| `jlc-wish-mcp` | MCP 服务器入口（`packages/mcp/dist/bin.js`，stdio 传输） |
| Gate 1/2/3 | 三道人类审批关卡：规格与 BOM / 原理图 / PCB 制造包 |
| G1–G5 | 五道离线门禁：格式 / ERC / 版面 / 离线 PCB DRC / 设计意图 |
| `bench-01-usbc-ldo` | V1 唯一黄金验收基准板 |
| `--auto` | 全自动模式：跳过人工审批直跑全链路 |

---

## 1. 测试目标与范围

### 1.1 测试目标

验证 V1 交付物在**手动执行**下满足以下目标：

1. **全链路可用**：从 `init` 到 `GATE3_APPROVED` 的 11 态状态机可手工走通，产出 7 件制造交付物；
2. **三关卡可控**：人工审批模式在三个关卡正确暂停、乱序审批被拒、`--auto` 模式直达终态；
3. **安全围栏有效**：越界设计（>2 层、>40 器件、>48V、AC 市电、禁类标签、板框/工艺越界、无地网络）被硬拦截；
4. **一致性可信**：上游 IR 被篡改时下游关卡锁自动失效并回滚，杜绝"旧快照制造包"；
5. **制造包可上厂**：0 飞线、0 DRC 错误、三方网表 32=32=32 一致、七件产物非空且内容正确；
6. **资源合规**：`mayx` 零残留 `lceda-pro`/`Xvfb` 进程、本机零 EDA 进程、磁盘无垃圾。

### 1.2 被测对象清单

| # | 交付物 | 形态 |
|---|---|---|
| D1 | `jlc-wish` CLI（9 子命令 + `--json`/`--auto`） | `packages/cli`，bin `jlc-wish` |
| D2 | `jlc-wish-mcp` MCP 服务器（8 个 `wish_*` 工具） | `packages/mcp`，bin `jlc-wish-mcp` |
| D3 | 工作流状态机（11 态 × 3 关卡 + SHA-256 锁） | `packages/workflow` |
| D4 | 五类 IR 契约 + V1 安全围栏 + 跨阶段校验器 | `packages/ir` + `benchmarks/` |
| D5 | 五道离线门禁（53 条规则）+ 三方网表对账 | `packages/eprj3` |
| D6 | 原理图编译器 + PNG 导出 | `packages/compiler` |
| D7 | PCB 编译器 + 制造包导出 | `packages/compiler` |
| D8 | 黄金库 + 立创实库引脚锁定器 | `packages/catalog` |
| D9 | 无头桥接（Xvfb + `lceda-pro --owner` 守护） | `packages/bridge` |
| D10 | 制造交付包（Gerber/BOM/CPL/PNG/报告/.eprj3） | 测试工作区 `out/` |

### 1.3 范围

**纳入**：CLI 九命令功能、边界值、异常输入、乱序/越权审批、上游篡改回滚、MCP 八工具、真实客户端样本兼容、编码兼容、既有自动化测试套件的手工执行（作为回归与难构造场景的验证手段——**执行**现成命令不算编写自动化脚本）、进程与磁盘卫生。

**排除**：内部函数实现细节、代码覆盖率、重构/功能开发、SPICE/电磁/热仿真、>2 层/>40 器件/强电/射频/BGA/高速总线（只测拦截不测支持）、本机重负载执行（只验证"已卸载到 mayx"）。

### 1.4 优先级定义

| 优先级 | 含义 | 判定权重 |
| :--- | :--- | :--- |
| **P0** | 直接决定"能否打样交付"：全链路、0 飞线、0 DRC、护栏拦截、哈希锁、零残留进程 | 任一失败 → 整体不通过 |
| **P1** | 影响交付质量：边界值、产物内容级校验、错误码完整性、真实样本兼容 | 累计 ≥3 项失败 → 整体不通过 |
| **P2** | 锦上添花：帮助文本、性能余量、次要错误分支 | 失败需记录，不单独否决 |

---

## 2. 测试环境准备清单

### 2.1 硬件与网络

| 项 | 要求 | 验证方法 |
| :--- | :--- | :--- |
| 本机（控制端） | 2 vCPU / 2 GB RAM，仅编辑与轻量检查 | 无需验证，红线见 MT-04 |
| 远端 `mayx` | 可 SSH（Tailscale 免密），AMD 16 线程 / 14 GB RAM | `./scripts/mayx.sh check`（MT-01） |
| 网络 | `mayx` 可访问立创实库（HALF_OFFLINE 模式下 `getByLcscIds` 冷启动可用） | MT-15 `bom resolve` 成功即证 |

### 2.2 软件环境（`mayx`，唯一事实来源见 [environment.md](./environment.md)）

| 组件 | 要求版本 | 备注 |
| :--- | :--- | :--- |
| `node` | v22.23.5（`/usr/bin/node`） | ≥22 |
| `pnpm` | 12.26.0 | `~/.local/bin/pnpm` |
| `lceda-pro` | v4.1.123（HALF_OFFLINE） | `~/.local/opt/lceda-pro`，包装脚本自动走 `xvfb-run` |
| `Xvfb` | 2:21.1.22 | 无头显示 |
| `jq` / `unzip` / `sha256sum` / `sed` / `python3` | 系统自带 | 产物校验用 |

### 2.3 工具清单（测试人员需具备）

| 工具 | 用途 | 获取方式 |
| :--- | :--- | :--- |
| 终端（SSH 到本机或 mayx） | 敲命令 | 任意 |
| MCP 客户端（任选其一） | MT-46~MT-49 手工调用 MCP | ① `npx --yes @modelcontextprotocol/inspector`（浏览器 UI）；② Claude Code / Cursor 等任意支持 stdio MCP 的客户端 |
| 文本编辑器 | 手工构造违规 IR（MT-10~MT-14、MT-17、MT-35） | 任意（手册同时给出 `sed` 命令可复制） |
| 截图工具 | 留存 PNG 产物证据 | 任意 |

### 2.4 测试数据准备（一次性）

以下命令在**本机**执行（轻量 rsync/cp，不违反算力红线）：

```bash
# 1) 同步源码到 mayx（仓库根目录执行）
./scripts/mayx.sh sync

# 2) 在 mayx 上建立测试工作区（基准夹具五件套）
./scripts/mayx.sh exec "mkdir -p ~/mt-ws && cp -r ~/jlc/benchmarks/bench-01-usbc-ldo ~/mt-ws/bench01 && ls ~/mt-ws/bench01"
# 预期输出：wish.yaml  spec.yaml  circuit.ir.json  pcb.ir.json  bom.lock.json 五行
```

### 2.5 账号与权限

| 项 | 说明 |
| :--- | :--- |
| Git 身份 | 本机仓库已配置本地提交身份；测试人员**不需要**任何 Git 写权限（本手册不涉及提交代码） |
| `mayx` sudo | 仅 `sudo apt/apt-get` 免密；本手册**不需要**安装任何系统包 |
| 立创账号 | **不需要**：HALF_OFFLINE 模式下 BOM 解析走本地实库缓存，无需登录 |
| MCP 客户端 | 无需账号：`jlc-wish-mcp` 为本地 stdio 服务器 |

### 2.6 环境自检用例（进入任何功能测试前必须全绿）

| 用例编号 | 所属模块 | 优先级 | 前置条件 | 操作步骤 | 预期结果 | 追溯功能点 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MT-01 | 环境 | P0 | 本机仓库根目录 | ① 执行 `./scripts/mayx.sh check` | 输出含 `mayx` 连通、工具链（node/pnpm/lceda-pro/jq 等）版本全项通过；退出码 0 | 环境准备 |
| MT-02 | 环境 | P1 | 同上 | ① 执行 `./scripts/mayx.sh df` | 输出双端磁盘余量；`mayx` 可用空间 ≥ 10 GB（红线 12 GB 以下须先 `./scripts/mayx.sh clean`） | 环境准备 |
| MT-03 | 环境 | P0 | MT-01/02 通过 | ① 执行 `./scripts/mayx.sh run "pnpm install --frozen-lockfile && pnpm -r build && pnpm -r typecheck"` | 构建 8 个包全部成功、typecheck 0 错；输出含 `Done` 且无 `error TS`；总耗时记录于执行记录 | D1–D9 构建基座 |
| MT-04 | 环境 | P0 | MT-03 通过 | ① 本机执行 `pgrep -fa "lceda-pro\|Xvfb"`；② `mayx` 执行 `./scripts/mayx.sh exec "pgrep -fa 'lceda-pro\|Xvfb'"` | 两端均为空输出（无任何匹配进程）——算力红线验证 | D9 无头桥接卫生 |

> **入口条件**：MT-01~MT-04 全部通过后，方可开始第 3 节的用例执行。任一失败 → 停止测试，按第 6 节提缺陷。

---

## 3. 测试类型与策略

### 3.1 类型划分与执行顺序总表

| 顺序 | 测试类型 | 用例区间 | 入口条件 | 执行要点 |
| :--- | :--- | :--- | :--- | :--- |
| ① | 功能测试（主链路冒烟） | MT-05~MT-09 | MT-01~04 全绿 | 按状态机顺序串行执行：init → spec → bom → gate1 → sch → gate2 → pcb → gate3；每步核对状态推进 |
| ② | 功能测试（分命令深测） | MT-10~MT-36 | ① 通过 | 按命令分组执行；允许并行准备数据，但 CLI 执行串行（同一工作区） |
| ③ | 边界测试 | MT-37~MT-38 | ② 通过 | 恰好等于阈值放行 / 越过阈值拦截，正反对照 |
| ④ | 异常测试 | MT-39~MT-42 | ② 通过 | 手工构造非法输入；对难构造场景（并发锁、自愈上限）执行仓库既有测试命令验证 |
| ⑤ | 兼容性测试 | MT-43~MT-45 | ② 通过 | 真实客户端样本、编码差异、双层信封 |
| ⑥ | MCP 测试 | MT-46~MT-49 | MT-03 通过（独立工作区） | MCP 与 CLI 分开工作区，避免状态污染 |
| ⑦ | 回归测试 | MT-50~MT-53 | 全部类型执行完 | 缺陷修复后按 6.5 规则重跑；收口前全量复跑 |
| ⑧ | 卫生测试 | MT-54~MT-55 | 全部执行完 | 最后执行，验证测试全程无资源泄漏 |

### 3.2 各类型执行细则

- **功能测试**：每条用例独立工作区（`cp -r ~/mt-ws/bench01 ~/mt-ws/t<MT编号>`），避免状态串扰；预期结果中每个可观察断言（退出码、JSON 字段、文件存在）逐一勾对。
- **边界测试**：只改一个维度，其余字段保持 bench-01 原值；正反用例成对执行（放行侧 + 拦截侧）。
- **异常测试**：违规数据用 `sed` 或编辑器在**副本**上构造；构造后先 `cat` 确认改动生效再执行命令。
- **回归测试**：仓库既有自动化套件由测试人员**执行**（`pnpm test:unit` / `pnpm test:e2e:bench01`），核对输出摘要；这不是编写自动化脚本。
- **卫生测试**：必须放在全部用例之后执行（验证测试全程的累计效果）。

---

## 4. 测试用例表

> 通用约定：① 命令均在 `mayx` 的 `~/jlc` 目录下执行；② CLI 统一写作 `jlc-wish`，实际敲 `node packages/cli/dist/bin.js`（下文同）；③ `--json` 信封核对以 stdout 为准，错误信封在 stderr；④ 每条用例执行前复制干净工作区 `cp -r ~/mt-ws/bench01 ~/mt-ws/t<MT-xx>`。

### 4.1 功能测试——工作区初始化（MT-05~MT-08）

| 用例编号 | 所属模块 | 优先级 | 前置条件 | 操作步骤 | 预期结果 | 追溯功能点 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MT-05 | CLI init | P0 | MT-03 通过；`~/mt-ws/t05` 为基准夹具副本 | ① `jlc-wish init ~/mt-ws/t05`；② `cat ~/mt-ws/t05/state.json` | ① 退出码 0，stdout 含 `Initialized project "bench-01-usbc-ldo"`；② `state.json` 存在且 `currentState:"INIT"`、`projectName:"bench-01-usbc-ldo"`、`irHashes.wish` 为 64 位十六进制 | D1 init / D3 状态机 INIT |
| MT-06 | CLI init | P1 | 空目录 `~/mt-ws/t06`（无 wish.yaml） | ① `jlc-wish init ~/mt-ws/t06 --title "USB-C LDO 电源模块" --prompt "做一个 USB-C 5V 转 3.3V 的 LDO 电源模块" --name t06-board`；② `cat ~/mt-ws/t06/wish.yaml` | ① 退出码 0，stdout 含 `Initialized project "t06-board"`；② `wish.yaml` 生成且 `projectName:"t06-board"`、`title` 与 `--title` 一致 | D1 init 覆盖分支 / D4 wish.yaml 契约 |
| MT-07 | CLI init | P1 | 三个空目录 t07a/t07b/t07c | ① `jlc-wish init ~/mt-ws/t07a --name x`（仅 --name）；② `jlc-wish init ~/mt-ws/t07b --title "T"`（仅 --title）；③ `jlc-wish init ~/mt-ws/t07c --title "  " --prompt "P"`（空 title） | 三次均退出码 1，stderr 分别为 `[INVALID_USAGE] --name requires --title and --prompt`、`[INVALID_USAGE] Both --title and --prompt must be non-empty`、`[INVALID_USAGE] Both --title and --prompt must be non-empty`；三个目录均无 `state.json` 落盘 | D1 init 参数校验 |
| MT-08 | CLI init | P2 | t05 工作区 | ① `jlc-wish init ~/mt-ws/t05 --json`（对已初始化目录再跑一次） | 退出码 0；stdout JSON 含 `"ok":true,"command":"init"`；重复 init 不破坏既有状态（`currentState` 保持 INIT） | D1 init 幂等 / D3 状态持久化 |

### 4.2 功能测试——规格校验与安全围栏（MT-09~MT-14）

| 用例编号 | 所属模块 | 优先级 | 前置条件 | 操作步骤 | 预期结果 | 追溯功能点 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MT-09 | CLI spec | P0 | t05 工作区（state=INIT） | ① `jlc-wish spec ~/mt-ws/t05`；② `jq .currentState ~/mt-ws/t05/state.json` | ① 退出码 0，stdout 含 `Validated spec.yaml`；② 输出 `SPEC_DRAFT`；`spec.yaml` 合法（bench-01 原值：2 层/35×22mm/5.5V） | D1 spec / D4 spec.yaml 契约 |
| MT-10 | 安全围栏 | P0 | t10 工作区；`sed -i 's/layers: 2/layers: 4/' spec.yaml` | ① `jlc-wish spec ~/mt-ws/t10` | 退出码 1；stderr 含 `[GUARDRAIL_FAILED]` 且 details.errors 含 `G001`（层数越界）；`state.json` 的 `currentState` 仍为 INIT（状态不推进） | D4 围栏 G001 |
| MT-11 | 安全围栏 | P0 | t11 工作区；`sed -i 's/estimatedComponentCount: 11/estimatedComponentCount: 41/' spec.yaml` | ① `jlc-wish spec ~/mt-ws/t11` | 退出码 1；`[GUARDRAIL_FAILED]`，errors 含 `G002`（器件数越界）；状态不推进 | D4 围栏 G002 |
| MT-12 | 安全围栏 | P0 | t12 工作区；`sed -i 's/isAcMains: false/isAcMains: true/' spec.yaml` | ① `jlc-wish spec ~/mt-ws/t12` | 退出码 1；`[GUARDRAIL_FAILED]`，errors 含 `G003`（AC 市电拦截） | D4 围栏 G003 |
| MT-13 | 安全围栏 | P0 | t13 工作区；`sed -i 's/maxVoltageV: 5.5/maxVoltageV: 49/' spec.yaml` | ① `jlc-wish spec ~/mt-ws/t13` | 退出码 1；`[GUARDRAIL_FAILED]`，errors 含 `G004`（电压越界，注意同时检查 `powerRails[].maxVoltageV` 入口） | D4 围栏 G004 |
| MT-14 | 安全围栏 | P0 | t14 工作区；`sed -i 's/- "power_module"/- "rf_antenna"/' spec.yaml`（替换任一 featureTag 为禁类标签；禁类标签含 `rf_antenna`/`high_voltage_ac`/`fine_pitch_bga`/`high_speed_bus` 等 6 类，可逐一替换各跑一次） | ① `jlc-wish spec ~/mt-ws/t14` | 退出码 1；`[GUARDRAIL_FAILED]`，errors 含 `G005`（禁类标签拦截）；6 个禁类标签逐一替换均触发 | D4 围栏 G005 |

### 4.3 功能测试——BOM 实库锁定（MT-15~MT-18）

| 用例编号 | 所属模块 | 优先级 | 前置条件 | 操作步骤 | 预期结果 | 追溯功能点 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MT-15 | CLI bom resolve | P0 | t05 工作区（state=SPEC_DRAFT） | ① `jlc-wish bom resolve ~/mt-ws/t05` | 退出码 0；stdout（human）含 `Locked 11 BOM part(s)`；`state.json` 的 `currentState:"BOM_LOCKED"`；`bom.lock.json` 落盘且含 `specSha256`（64 位 hex） | D1 bom resolve / D8 实库锁定 |
| MT-16 | BOM 内容 | P0 | MT-15 完成 | ① `jq '.parts \| length' ~/mt-ws/t05/bom.lock.json`；② `jq -r '.parts[] \| "\(.role) \(.lcscId) \(.pins \| length)p"' ~/mt-ws/t05/bom.lock.json` | ① 输出 `11`；② 输出 11 行，每行含真实立创 C 编号（如 `usbc_receptacle C2765186`、`ldo_3v3 C6186`、`cc_pulldown_resistor C23186` 等）与实测引脚数（USB-C 16 脚、LDO 4 脚、电阻/电容 2 脚）；`footprintBboxMil` 为实测 mil 值 | D8 黄金库+实库 / D4 bom.lock.json 契约 |
| MT-17 | 编造引脚拦截 | P0 | t17 工作区推进至 BOM_LOCKED 后，编辑 `circuit.ir.json`：把某电阻的 pins 数组加入不存在的引脚号（如 `"99"`） | ① `jlc-wish sch compile ~/mt-ws/t17`（应先 `gate approve 1`） | 编译前跨阶段校验拦截：stderr 含 `HALLUCINATED_PIN`（或 `PART_NOT_IN_BOM`）；不产生任何 `.eprj3` 半成品 | D4 跨阶段校验器 / D8 严禁编造引脚红线 |
| MT-18 | 停产料过滤 | P1 | 仓库 `packages/catalog/test/fixtures/` 含停产/社区料 fixture | ① `./scripts/mayx.sh run "pnpm exec vitest run packages/catalog/test/catalog-resolver.test.ts"` | 输出 `Test Files 1 passed`；其中停产料用例（`PART_DISCONTINUED`）与 C99 社区料过滤用例通过 | D8 候选过滤策略 |

### 4.4 功能测试——三关卡审批（MT-19~MT-23）

| 用例编号 | 所属模块 | 优先级 | 前置条件 | 操作步骤 | 预期结果 | 追溯功能点 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MT-19 | CLI gate status | P1 | t05 工作区（state=BOM_LOCKED） | ① `jlc-wish gate status ~/mt-ws/t05`；② `jlc-wish gate status ~/mt-ws/t05 --json` | ① stdout 含 `state=BOM_LOCKED`；② JSON 含 `"ok":true,"command":"gate status"`、`invalidatedGates:[]`、`reasons:[]` | D1 gate status / D3 状态观测 |
| MT-20 | CLI gate approve | P0 | t05 工作区（state=BOM_LOCKED） | ① `jlc-wish gate approve 1 ~/mt-ws/t05 --by "tester-A"`（数字写法）；② 推进至 SCH_VERIFIED 后 `jlc-wish gate approve gate2 ~/mt-ws/t05 --by "tester-A"`（枚举写法） | ① 退出码 0，stdout 含 `Approved gate1`；② 退出码 0，stdout 含 `Approved gate2`——数字/枚举双写法归一化成功；`jq '.gates.gate1,.gates.gate2' state.json` 两条记录均含 `approvedBy:"tester-A"`、`mode:"human"` 与上游哈希字段 | D1 gate approve 归一化 / D3 Gate 记录 |
| MT-21 | 乱序审批拦截 | P0 | t21 工作区（state=INIT，未过任何关卡） | ① `jlc-wish gate approve 2 ~/mt-ws/t21`；② `jlc-wish sch compile ~/mt-ws/t21`；③ `jlc-wish pcb compile ~/mt-ws/t21` | 三次均退出码 1；stderr 含 `[GATE_TRANSITION_DENIED]`；状态保持 INIT 不变 | D3 状态机强拦截 |
| MT-22 | 非法 gate 编号 | P1 | t22 工作区（state=BOM_LOCKED） | ① `jlc-wish gate approve 9 ~/mt-ws/t22` | 退出码 1；stderr 含 `[INVALID_USAGE]` 且 message 含 `Invalid gate "9"`；JSON 模式 details 含 `gate:"9"` | D1 参数校验 |
| MT-23 | 未审批不得越关 | P0 | t23 工作区推进至 GATE1_APPROVED（未 approve gate2） | ① `jlc-wish pcb compile ~/mt-ws/t23` | 退出码 1；`[GATE_TRANSITION_DENIED]`；无 PCB 产物落盘 | D3 关卡顺序约束 |

### 4.5 功能测试——原理图编译（MT-24~MT-26）

| 用例编号 | 所属模块 | 优先级 | 前置条件 | 操作步骤 | 预期结果 | 追溯功能点 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MT-24 | CLI sch compile | P0 | t24 工作区推进至 GATE1_APPROVED；`circuit.ir.json` 的 `bomSha256` 与 `bom.lock.json` 一致 | ① `jlc-wish sch compile ~/mt-ws/t24`；② `jq '.currentState' ~/mt-ws/t24/state.json` | ① 退出码 0；stdout 含 `Compiled & verified schematic` 与 `rounds=1`；② `SCH_VERIFIED`；`out/` 下出现 `<project>.eprj3/` 工程目录与原理图 PNG | D6 原理图编译器 / D3 SCH 阶段 |
| MT-25 | 原理图 PNG | P0 | MT-24 完成 | ① `ls -la ~/mt-ws/t24/out/`；② `xxd -l 8 <png文件>` 或 `file <png文件>` | PNG 文件存在、≥64 KB 量级、魔数 `89 50 4E 47 0D 0A 1A 0A` 有效；文件名含 `schematic` | D6 PNG 导出 |
| MT-26 | sch compile 失败分支 | P1 | t26 工作区推进至 GATE1_APPROVED；把 `circuit.ir.json` 的 `bomSha256` 改为全 `0` | ① `jlc-wish sch compile ~/mt-ws/t26` | 退出码 1；stderr 含 `[INVALID_IR_FILE]`（哈希链断裂）；不落盘半成品工程 | D4 哈希链 / D3 前置校验 |

### 4.6 功能测试——PCB 编译与制造包（MT-27~MT-31）

| 用例编号 | 所属模块 | 优先级 | 前置条件 | 操作步骤 | 预期结果 | 追溯功能点 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MT-27 | CLI pcb compile | P0 | t27 工作区推进至 GATE2_APPROVED；MT-24 已完成（存在持久 `.eprj3`） | ① `jlc-wish pcb compile ~/mt-ws/t27`；② `jq '.currentState' ~/mt-ws/t27/state.json` | ① 退出码 0；stdout 含 `Compiled & delivered PCB` 与 `rounds=1`；② `DELIVERED`；envelope 中 `unroutedRatlines:0` | D7 PCB 编译器 / D3 PCB 阶段 |
| MT-28 | 七件产物 | P0 | MT-27 完成 | ① `ls -la ~/mt-ws/t27/out/`；② 逐一核对文件 | `Gerber.zip`、`BOM.csv`、`CPL.csv`、`*-top.png`、`*-bottom.png`、`delivery-report.md`、`delivery-report.json` 七件全部存在且大小 >0（实测参考：~44 KB / ~0.8 KB / ~2 KB / ~87 KB / ~61 KB / ~3 KB / ~5 KB）；任一缺失即失败 | D10 制造交付包 |
| MT-29 | Gerber 内容 | P1 | MT-28 通过 | ① `unzip -l ~/mt-ws/t27/out/Gerber.zip` | 包内含顶层 `.gtl`、底层 `.gbl`、边框 `.gko`、钻孔 `.drr` 等 2 层板必需图层文件；各文件条目非空 | D10 Gerber 可上厂 |
| MT-30 | BOM/CPL 内容 | P0 | MT-28 通过 | ① `cat ~/mt-ws/t27/out/BOM.csv`；② `cat ~/mt-ws/t27/out/CPL.csv` | BOM 覆盖 11 颗器件（8 组唯一物料）且每行含真实 C 编号（C2765186/C6186/C23186 等，与 `bom.lock.json` 一致）；CPL 覆盖 C1–C4/D1/H1/J1/R1–R3 共 11 行，含 Mid X/Y（mm）、层别、旋转角（J1=270°、H1=90°） | D10 BOM/CPL 内容级 |
| MT-31 | 交付报告三段 | P1 | MT-28 通过 | ① `cat ~/mt-ws/t27/out/delivery-report.md`；② `jq '.overallOk' ~/mt-ws/t27/out/delivery-report.json` | md 含三段标题：`## Verified Locally`（G1–G5+三方审计）、`## Verified by Client`（客户端 DRC/铺铜/飞线/导出）、`## Manual Review Required`（3D 机械、USB-C 板边、丝印、散热、JLC 上传预览五项）；② 输出 `true`；报告不得自动宣称人工项已验证 | D10 报告诚实性 |

### 4.7 功能测试——全链路与审计（MT-32~MT-36）

| 用例编号 | 所属模块 | 优先级 | 前置条件 | 操作步骤 | 预期结果 | 追溯功能点 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MT-32 | CLI run 交互模式 | P0 | t32 工作区（基准夹具副本，state=INIT） | ① `jlc-wish run ~/mt-ws/t32`；② `jq '{state:.currentState,mode:.mode}' ~/mt-ws/t32/state.json` | ① 退出码 0，stdout 含 `paused at gate1`（pausedAtGate 为命令返回值，不在 state.json）；② `state:"GATE1_APPROVED"`、`mode:"interactive"`——交互模式在 Gate 1 暂停等待人工审批，不自动跳关 | D3 run 双模式 / D1 run |
| MT-33 | CLI run --auto | P0 | t33 工作区（干净副本） | ① `jlc-wish run ~/mt-ws/t33 --auto`（全程约 2–7 分钟，测试人员等待，勿中断）；② `jq '{state:.currentState,mode:.mode}' ~/mt-ws/t33/state.json` | ① 退出码 0，stdout **不含** `paused at`（pausedAtGate 为 null）；② `state:"GATE3_APPROVED"`、`mode:"auto"`；`out/` 七件产物齐全 | D3 --auto 全自动 / D10 端到端交付 |
| MT-34 | 上游篡改回滚 | P0 | MT-33 完成（state=GATE3_APPROVED） | ① `sed -i 's/3.3/3.6/' ~/mt-ws/t33/spec.yaml`（改 spec 的 3V3 轨电压）；② `jlc-wish gate status ~/mt-ws/t33`；③ 另三组：改 `bom.lock.json` 任一字节、改 `circuit.ir.json` 任一字节、改 `pcb.ir.json` 任一字节，各跑一次 `gate status` | 每次篡改后：stdout 含 `invalidated=[...]`，列出被失效的下游关卡（改 spec→全部、改 circuit→gate2+gate3、改 pcb→gate3、改 bom→gate1+gate2+gate3）；`state.json` 回滚到受影响关卡之前；下游旧产物被清理 | D3 SHA-256 关卡锁 |
| MT-35 | audit 命令 | P0 | 基准夹具中 `packages/eprj3/test/fixtures/real-lceda-sample/`（真实客户端导出样本） | ① `jlc-wish audit ~/jlc/packages/eprj3/test/fixtures/real-lceda-sample/real-lceda-sample.eprj3`；② 对失败 fixture（`packages/eprj3/test/fixtures/` 下任一失败样本）跑一次；③ 对不存在目录跑一次 | ① 退出码 0，stdout 含 `Audit PASSED`，gates 五行 G1–G5 全 PASS，Netlist Audit 行 PIN 数一致；② 退出码 1，stderr 含 `AUDIT_FAILED` 与 failedGates；③ 退出码 1，`[INVALID_IR_FILE]` | D5 离线审计 CLI 面 |
| MT-36 | audit --circuit 网表对账 | P1 | t36 工作区完成 sch compile（存在 `.eprj3`） | ① `jlc-wish audit ~/mt-ws/t36/out/<project>.eprj3 --circuit ~/mt-ws/t36/circuit.ir.json` | 退出码 0；JSON 含 `"stage"`（full 或 schematic）、`netlistAudit` 对象（irPinCount=schPinCount=pcbPinCount=32、diffs=[]）；篡改 circuit 后重跑则 `netlistAudit.ok:false` | D5 三方网表对账 |

### 4.8 边界测试（MT-37~MT-38）

| 用例编号 | 所属模块 | 优先级 | 前置条件 | 操作步骤 | 预期结果 | 追溯功能点 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MT-37 | 围栏边界放行 | P1 | 手工构造 spec：`layers:2`、`estimatedComponentCount:40`、`maxVoltageV:48`、板框 `10×150mm`、工艺 `minTraceMil:5/minClearanceMil:5/minDrillMil:12/minAnnularRingMil:4/copperToEdgeMil:12`、含 GND 网络、isAcMains:false、无禁类标签 | ① `jlc-wish spec ~/mt-ws/t37` | 退出码 0；`ok:true`，无任何 G0xx 错误（恰好等于阈值不拦截）；状态推进 SPEC_DRAFT | D4 围栏边界通过侧 |
| MT-38 | 围栏边界拦截 | P0 | 在 MT-37 基础上逐一越界：`layers:3` 或器件 `41` 或 `maxVoltageV:49` 或板框 `9mm/151mm` 或 `minTraceMil:4` 或删 GND 网络，每次只改一项 | ① 每项各跑一次 `jlc-wish spec` | 每项均退出码 1 且 `[GUARDRAIL_FAILED]`，对应错误码逐一触发（G001/G002/G004/G006/G007/G008）；与 MT-37 放行侧构成正反对照 | D4 围栏边界拦截侧 |

### 4.9 异常测试（MT-39~MT-42）

| 用例编号 | 所属模块 | 优先级 | 前置条件 | 操作步骤 | 预期结果 | 追溯功能点 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MT-39 | 缺文件/非法 IR | P1 | 手工构造：分别删除 wish.yaml / spec.yaml / bom.lock.json / circuit.ir.json / state.json，以及注入坏 JSON（如 `echo '{bad' > circuit.ir.json`） | ① 对每类各跑对应命令（init/spec/bom resolve/sch compile/gate status） | 均退出码 1；错误码统一 `[INVALID_IR_FILE]`，message 指明缺失/损坏文件；状态机不产生半成品状态 | D3/D4 统一错误处理 |
| MT-40 | 未初始化工作区 | P1 | 空目录 `~/mt-ws/t40`（无 state.json） | ① `jlc-wish gate status ~/mt-ws/t40` | 退出码 1；stderr 含 `[WORKSPACE_NOT_INITIALIZED]` | D3 工作区校验 |
| MT-41 | 自愈轮数上限 | P2 | 仓库既有测试 `packages/compiler/test/pcb-layout.test.ts` 含第 2 轮自愈用例 | ① `./scripts/mayx.sh run "pnpm exec vitest run packages/compiler/test/pcb-layout.test.ts"` | 输出 `Test Files 1 passed`；自愈轮数不超过 3，每轮 details（round/ratlines/drcErrors）可观测 | D7 自愈有界性 |
| MT-42 | 并发锁与用户会话保护 | P1 | 仓库既有测试 `packages/bridge/test/session-api.test.ts` 含并发/陈旧锁/`USER_SESSION_PROTECTED` 用例 | ① `./scripts/mayx.sh run "pnpm exec vitest run packages/bridge/test/session-api.test.ts"` | 输出 `Test Files 1 passed`；三种行为逐一触发：活进程锁超时 `DAEMON_LOCK_TIMEOUT`、死 PID 陈旧锁自动回收、`origin:"user"` 会话 close/abort 被 `USER_SESSION_PROTECTED` 拒绝 | D9 桥接并发安全 |

### 4.10 兼容性测试（MT-43~MT-45）

| 用例编号 | 所属模块 | 优先级 | 前置条件 | 操作步骤 | 预期结果 | 追溯功能点 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MT-43 | 真实客户端样本 | P1 | `packages/eprj3/test/fixtures/real-lceda-sample/` 在盘（真实 lceda-pro v4.1.123 导出：2 原理图 + 2 PCB + 1 面板，含 `|||` 删除行、`docType:20`、无 `.evar`） | ① `./scripts/mayx.sh run "pnpm exec vitest run packages/eprj3/test/real-sample.test.ts packages/eprj3/test/line-log.test.ts"` | 输出 `Test Files 2 passed`；真实样本 G1 通过、往返序列化零缺陷；`lceda-pro format validate` 对全部容器 ok:true | D5 真实样本兼容 |
| MT-44 | UTF-16LE 编码 | P1 | 仓库既有测试覆盖 UTF-16LE BOM TSV 解码 | ① `./scripts/mayx.sh run "pnpm exec vitest run packages/compiler/test/export.test.ts"`（或导出解码相关测试文件） | 输出 passed；BOM/CPL 导出字节（UTF-16LE BOM + TSV）正确解码为 RFC4180 UTF-8 CSV，中文不乱码 | D10 编码兼容 |
| MT-45 | 双层信封与 stderr 隔离 | P1 | 仓库既有测试覆盖 `INNER_SOURCE_ERROR` 与 GPU 噪声 | ① `./scripts/mayx.sh run "pnpm exec vitest run packages/bridge/test/runner.test.ts"` | 输出 passed；外层 ok:true 不掩盖内层 SCH_Source 失败（显式抛 `INNER_SOURCE_ERROR`）；Chromium GPU stderr 噪声不污染 stdout JSON | D9 双层信封陷阱 |

### 4.11 MCP 测试（MT-46~MT-49，独立工作区）

> MCP 启动方式（任选其一）：
> - Inspector：`cd ~/jlc && npx --yes @modelcontextprotocol/inspector node packages/mcp/dist/bin.js`，浏览器打开后经 UI 调用工具；
> - 任意 MCP 客户端：配置 stdio server `command=node`，`args=[packages/mcp/dist/bin.js]`（相对 `~/jlc`）。

| 用例编号 | 所属模块 | 优先级 | 前置条件 | 操作步骤 | 预期结果 | 追溯功能点 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MT-46 | MCP tools/list | P1 | MCP 服务器已启动；完成 initialize 握手 | ① 调用 `tools/list` | 返回 8 个工具：`wish_status`/`wish_validate_spec`/`wish_resolve_bom`/`wish_approve_gate`/`wish_compile_sch`/`wish_compile_pcb`/`wish_run`/`wish_audit_eprj3`；各含 `inputSchema`（`projectDir`/`eprj3Dir` 必填；`gate` 枚举 gate1/2/3） | D2 MCP 工具发现 |
| MT-47 | MCP 八工具真实调用 | P1 | `~/mt-ws/t47` 为基准副本并已 `init` | ① 依次调用 `wish_status`（传 projectDir）→ `wish_validate_spec` → `wish_resolve_bom` → `wish_approve_gate`（gate=gate1, approvedBy="tester"）→ `wish_compile_sch` → `wish_approve_gate`（gate2）→ `wish_compile_pcb` → `wish_audit_eprj3`（传 out 下 .eprj3 路径） | 每步成功响应文本含 `"ok":true`；`wish_status` 返回 state/invalidatedGates/reasons；`wish_compile_pcb` 返回 artifacts 数组（kind/fileName/path/sizeBytes/sha256）；`wish_audit_eprj3` 对真实样本返回 `manifestValid:true` 与五门 gates | D2 MCP 端到端语义 |
| MT-48 | MCP 错误信封 | P1 | 三类错误场景可构造 | ① 对未初始化目录调 `wish_status`；② 对已签收工作区篡改上游 IR 后调 `wish_approve_gate`；③ 对不存在目录调 `wish_audit_eprj3`；④ 传 `gate:"gate99"` | 分别返回错误可解析出：`WORKSPACE_NOT_INITIALIZED` / `UPSTREAM_HASH_INVALIDATED` / `EPRJ3_NOT_FOUND` / SDK 校验拒绝（`isError:true`，details 含 issues）；错误不写 stdout 协议流 | D2 MCP 错误契约 |
| MT-49 | MCP stdout 纪律 | P2 | 源码可读 | ① 在 `~/jlc` 执行 `grep -rn "console\.\(log\|info\|debug\|warn\)" packages/mcp/src`；② 运行期抓取 stdio 流量观察 | ① 零命中；② stdout 仅含 JSON-RPC 帧，无日志/调试污染；fatal 仅 stderr 且退出码 1 | D2 协议纯净 |

### 4.12 回归测试（MT-50~MT-53）

| 用例编号 | 所属模块 | 优先级 | 前置条件 | 操作步骤 | 预期结果 | 追溯功能点 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MT-50 | 单测回归 | P0 | 全部用例执行完 | ① `./scripts/mayx.sh run "pnpm test:unit"` | 输出 `Test Files` 全部 passed（基线参考 21 文件 / 149 用例；实际数字以当次输出为准并记录）；无任何 failed | 全交付物回归基线 |
| MT-51 | E2E 回归 | P0 | MT-50 通过 | ① `./scripts/mayx.sh run "pnpm test:e2e:bench01"` | 输出 5 个测试文件全部 passed（基线 6 用例：--auto 闭环 / 三关卡人工审批 / SCH / PCB / BOM / 桥接）；全程约 6–10 分钟；结束后零残留进程 | D1–D10 端到端回归 |
| MT-52 | 确定性复跑 | P1 | MT-51 通过 | ① 同一 bench-01 全新副本连跑两次 `jlc-wish run <dir> --auto`（MT-33 同款） | 两轮均 `roundsUsed=1`、`unroutedRatlines:0`、门禁全绿、七件产物结构一致（PNG 字节可不同，结构字段一致）；无随机失败 | D7 确定性 |
| MT-53 | 修复后回归 | P0 | 存在待回归缺陷（按 6.5 规则） | ① 缺陷修复后重跑：缺陷对应原用例 + 同模块全部用例 + MT-33/MT-50/MT-51 冒烟 | 原用例转绿且无新失败引入（对比修复前后执行记录） | 6.5 回归规则 |

### 4.13 卫生测试（MT-54~MT-55，最后执行）

| 用例编号 | 所属模块 | 优先级 | 前置条件 | 操作步骤 | 预期结果 | 追溯功能点 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MT-54 | 零残留进程 | P0 | 全部用例执行完 | ① `mayx` 执行 `./scripts/mayx.sh exec "pgrep -fa 'lceda-pro\|Xvfb'"`；② 本机执行 `pgrep -fa "lceda-pro\|Xvfb"` | 两端输出均为空（`Lingering processes: NONE`）；`--destroy` 与进程组清理生效 | D9 进程卫生 / 算力红线 |
| MT-55 | 磁盘零垃圾 | P1 | MT-54 完成 | ① `./scripts/mayx.sh df`；② `./scripts/mayx.sh exec "ls /tmp \| grep -c jlc\|mt-ws"`；③ `du -sh ~/mt-ws` | mayx 可用空间不低于 10 GB；`/tmp` 无 jlc/mt-ws 残留；测试工作区总量可控（记录实际值）；测试 finally 清理临时工程目录 | D9 磁盘卫生 |

---

## 5. 执行记录模板

### 5.1 单条用例执行记录（每条用例一张，复制填写）

```markdown
## 执行记录：MT-XX <用例名>

| 字段 | 内容 |
| :--- | :--- |
| 用例编号 | MT-XX |
| 所属模块 / 追溯功能点 | （手册 §4 表格中已给出，照抄） |
| 优先级 | P0 / P1 / P2 |
| 执行人 | |
| 执行日期 | YYYY-MM-DD HH:mm (+08:00) |
| 工作区 | ~/mt-ws/t<MT编号> |
| 执行环境 | mayx（记录 node/pnpm 版本） |

### 步骤与断言核对
| 步骤 | 操作（命令原文） | 断言 | 实际观察 | 判定 |
| :--- | :--- | :--- | :--- | :--- |
| 1 | （粘贴命令原文） | （手册预期中的一条断言） | （粘贴关键输出片段） | ✅/❌ |
| 2 | ... | ... | ... | ✅/❌ |

### 结论
- 用例结果：通过 / 失败
- 失败详情（实际值 vs 期望值）：无 / （逐条列出）
- 证据留存：截图/文件路径清单（命令原文已含于上表）
- 关联缺陷单：BUG-XXXX（无则填"无"）
```

### 5.2 测试轮次汇总表（每轮测试一张）

| 用例编号 | 模块 | 优先级 | 结果 | 执行人 | 日期 | 关联缺陷 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| MT-01 | 环境 | P0 | 通过 | | | |
| …（逐条填写，无执行填"未执行"并注明原因） | | | | | | |

### 5.3 证据留存规范

1. 每条用例的命令**原文**（含参数）必须粘贴进执行记录，不得只写"执行了 spec 命令"；
2. P0 用例留存关键输出片段（stdout/stderr 各截取关键行）与产物文件清单（文件名 + 大小 + SHA-256）；
3. PNG 产物留存截图（原理图 PNG 用于 Gate 2 目视、顶/底 PCB PNG 用于 Gate 3 目视）；
4. 违规数据构造命令（`sed` 原文）与构造后文件 diff 一并留存。

---

## 6. 缺陷管理流程

### 6.1 缺陷提交格式（提交到缺陷跟踪表，每缺陷一条）

```markdown
### BUG-XXXX（编号自增，格式 BUG-0001 起）

| 字段 | 内容 |
| :--- | :--- |
| 标题 | 一句话描述（如"spec 命令对 4 层板未触发 G001 拦截"） |
| 发现用例 | MT-XX（必填，追溯到手册用例） |
| 所属模块 | CLI / MCP / 状态机 / 围栏 / 门禁 / 编译器 / 桥接 / 卫生 |
| 严重程度 | S0 / S1 / S2 / S3（分级标准见 6.2） |
| 优先级 | 立即修复 / 高 / 中 / 低（分级标准见 6.3） |
| 环境 | mayx + node/pnpm/lceda-pro 版本 + 工作区路径 |
| 复现步骤 | ① …② …③ …（命令原文，可被他人复现） |
| 预期结果 | （手册中该用例的预期） |
| 实际结果 | （实际输出原文 + 截图/文件证据路径） |
| 影响 | 对交付/测试进度的具体影响 |
```

### 6.2 严重程度分级标准

| 级别 | 定义 | 典型例子 |
| :--- | :--- | :--- |
| **S0 致命** | 数据损坏、安全红线破坏、流程完全瘫痪、测试无法继续 | 上游篡改未被拦截（旧快照可交付）；本机出现 `lceda-pro` 进程（算力红线破坏）；`mayx` 不可达且无替代路径 |
| **S1 严重** | P0 级功能不可用或判定失真：主链路断、关键拦截失效、关键产物错误 | `--auto` 无法到达 GATE3_APPROVED；0 飞线指标失真；护栏漏拦 49V；制造包缺件；乱序审批可越过关卡 |
| **S2 一般** | P1 级功能缺陷：错误码错误、边界误判、内容级校验偏差、兼容性缺陷 | 恰好等于阈值被误拦；错误码张冠李戴；真实客户端样本装载失败；BOM 少一颗器件 |
| **S3 轻微** | P2 级：帮助文本、性能余量、次要错误分支、文案问题 | `--help` 缺某项说明；门禁时延超阈值但功能正常 |

### 6.3 优先级分级标准

| 优先级 | 判定条件 |
| :--- | :--- |
| **立即修复** | S0，或 S1 且阻塞主链路用例（MT-05~09/MT-24/MT-27/MT-33/MT-50/MT-51） |
| **高** | S1 非阻塞，或 S2 且影响 ≥3 条用例 |
| **中** | S2 单条用例，或 S3 且影响 MCP/CLI 契约一致性 |
| **低** | S3 纯文案/文档类 |

### 6.4 状态流转

```
新建 → 已确认 → 修复中 → 待回归 → 已关闭
                    ↘（拒绝/非缺陷）→ 已关闭（注明"非缺陷"结论）
已关闭 →（回归复现失败）→ 重新打开 → 修复中
```

| 状态 | 进入条件 | 责任人 |
| :--- | :--- | :--- |
| 新建 | 按 6.1 格式提交 | 测试人员 |
| 已确认 | 设计者/开发确认可复现、非用例误用 | 开发 |
| 修复中 | 已分配修复 | 开发 |
| 待回归 | 修复完成，通知测试回归 | 开发 |
| 已关闭 | 回归验证通过（按 6.5） | 测试人员 |
| 重新打开 | 回归失败或同症状再现 | 测试人员 |

### 6.5 回归验证规则

1. **原用例复跑**：缺陷修复后，测试人员按手册原步骤重跑该用例，预期结果须完全满足；
2. **同模块扩散检查**：重跑同模块全部用例（如围栏缺陷须重跑 MT-09~MT-14、MT-37、MT-38）；
3. **冒烟复跑**：S0/S1 缺陷修复后必须追加 MT-33（--auto 全链路）+ MT-50（单测）+ MT-51（E2E）冒烟；
4. **无新失败**：对比修复前后执行记录，确认未引入新失败（用例总数不减少）；
5. **记录留痕**：回归结果写入缺陷单"回归验证"栏（复跑日期 + 结果 + 证据路径），通过后方可置"已关闭"。

---

## 7. 判定标准

### 7.1 用例级判定

1. **二元判定**：每条用例只有"通过/失败"。预期结果中的每个可观察断言（退出码、错误码、JSON 字段、文件存在+大小+魔数、进程列表为空）逐一勾对；**任一断言不符即用例失败**，失败详情记录"实际值 vs 期望值"；
2. **禁止模糊判定**："大致正确""基本可用"不作为通过依据；所有预期均为可客观核对项；
3. **环境不合规即失败**：若发现重负载在本机执行（MT-04 类违规），相关用例结果无效，须在 `mayx` 恢复后重跑。

### 7.2 轮次/整体验收判定

| 规则 | 内容 |
| :--- | :--- |
| **R1 关键项一票否决** | 任一 **P0** 用例失败 → 本轮测试**不通过**（无论其余用例结果） |
| **R2 重要项累计否决** | **P1** 用例累计失败 ≥3 项 → 本轮测试**不通过** |
| **R3 一般项记录不否决** | **P2** 用例失败记入遗留问题清单，不单独否决；但 MT-52（确定性复跑）失败须升级为 P1 复核 |
| **R4 覆盖完整性** | 手册 §4 全部用例（MT-01~MT-55）每项至少执行一次；未执行项须注明原因并经测试负责人确认 |
| **R5 环境合规** | 全部重负载仅 `mayx` 执行；`mayx` 不可达时**停止测试并报告**，严禁本地回退 |
| **R6 最终结论** | 全部 P0 通过 + P1 失败 <3 + 覆盖完整 + 证据齐全 → **通过**；否则**不通过**并附失败用例清单与整改建议 |

### 7.3 遗留问题处理

- 测试中发现的非缺陷项（如手册与实际行为不符但行为正确）：记录于报告遗留问题清单，注明结论；
- 手册未覆盖但测试中发现的风险点：追加用例（编号顺延）并纳入下一轮。

---

## 8. 测试报告模板

```markdown
# 测试报告：<项目名> 手动测试（第 N 轮）

> 报告日期：YYYY-MM-DD
> 测试版本：Git commit <sha>（mayx 同步状态）
> 测试人员：<姓名>
> 测试依据：《手动测试流程手册》（docs/manual-test-process.md）

## 1. 测试概要
| 项 | 内容 |
| :--- | :--- |
| 测试目标 | （照抄手册 §1.1 六条目标） |
| 测试范围 | （照抄手册 §1.3 纳入/排除） |
| 测试周期 | YYYY-MM-DD HH:mm ~ YYYY-MM-DD HHmm |
| 测试环境 | mayx（node/pnpm/lceda-pro 版本）+ 本机 |
| 用例总数 | 55（MT-01~MT-55）；执行 X 条，未执行 Y 条（列明） |

## 2. 执行统计
| 优先级 | 总数 | 通过 | 失败 | 未执行 |
| :--- | :--- | :--- | :--- | :--- |
| P0 | | | | |
| P1 | | | | |
| P2 | | | | |
| 合计 | 55 | | | |

## 3. 关键指标实测 vs 基准
| 指标 | 验收基准 | 本轮实测 | 结论 |
| :--- | :--- | :--- | :--- |
| 全链路终态 | GATE3_APPROVED | | |
| 未布线飞线 | 0 | | |
| 客户端 PCB DRC 错误 | 0 | | |
| 离线 G1–G5 错误 | 0 | | |
| 三方网表 | 32=32=32, diffs=0 | | |
| 自愈轮数 | ≤3（期望 1） | | |
| 制造包七件产物 | 7/7 非空 | | |
| 坐标一致（API↔.epcb2） | 11/11 | | |
| mayx 残留进程 | 0 | | |

## 4. 缺陷清单
| 缺陷编号 | 标题 | 严重程度 | 优先级 | 状态 | 关联用例 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| BUG-0001 | | S? | | | MT-XX |

## 5. 遗留问题清单
| # | 事项 | 现状 | 处理结论 |
| :--- | :--- | :--- | :--- |

## 6. 回归记录（每轮修复后追加）
| 缺陷编号 | 回归日期 | 复跑用例 | 结果 | 回归人 |
| :--- | :--- | :--- | :--- | :--- |

## 7. 测试结论
- 判定规则引用：手册 §7.2（R1~R6）
- 本轮结论：✅ 通过 / ❌ 不通过
- 结论依据：P0 失败 X 项、P1 失败 X 项、覆盖 X/55、证据齐全性（是/否）
- 不通过时的整改建议：（逐条对应失败用例）
- 下轮测试建议：（重点回归项 + 新增用例建议）
```

---

## 附录：用例 → 功能点追溯矩阵

| 功能点（交付物） | 对应用例 |
| :--- | :--- |
| D1 CLI init/spec/bom/gate/sch/pcb/run/audit 九命令 | MT-05~MT-08、MT-09、MT-15、MT-19~MT-23、MT-24、MT-26、MT-27、MT-32、MT-33、MT-35 |
| D2 MCP 八工具 | MT-46~MT-49 |
| D3 状态机（11 态/三关卡/哈希锁/乱序拦截） | MT-05、MT-19~MT-23、MT-24、MT-26、MT-27、MT-32、MT-33、MT-34、MT-39、MT-40 |
| D4 IR 契约 + V1 围栏 + 跨阶段校验 + 哈希链 | MT-06、MT-09~MT-14、MT-16、MT-17、MT-26、MT-34、MT-37、MT-38 |
| D5 五道门禁 53 规则 + 三方对账 | MT-16、MT-35、MT-36、MT-43 |
| D6 原理图编译 + PNG | MT-24、MT-25、MT-26 |
| D7 PCB 编译 + 自愈 + 确定性 | MT-27、MT-31、MT-41、MT-52 |
| D8 黄金库 + 实库锁定 + 过滤 | MT-15、MT-16、MT-17、MT-18 |
| D9 无头桥接 + 进程卫生 | MT-04、MT-42、MT-45、MT-54、MT-55 |
| D10 制造交付包 | MT-27、MT-28~MT-31、MT-33、MT-44 |
| 回归与冒烟 | MT-50、MT-51、MT-53 |
| 环境准备 | MT-01~MT-03 |
