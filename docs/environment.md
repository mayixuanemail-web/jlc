# 项目环境清单与变更记录 (`Environment Inventory`)

> 本文档是本项目开发、运行与验证环境的**唯一事实来源（Single Source of Truth）**。凡在本机或远端节点 `mayx` 执行任何安装、升级、卸载、系统包变更、脚本/包装器修改或配置调整，均须同步更新本文档清单与文末变更记录。

---

## 1. 主机与存储拓扑

| 节点 | 角色定位 | 硬件 / 系统规格 | 磁盘现状 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| **本机** | 控制与编辑节点 | 2 vCPU / ~1.9 GiB RAM（+ 2 GiB Swap） | `/` 49 GB（已用 38 GB / 剩余 9.4 GB，80%） | 仅做代码编辑、读取搜索、Git、GitHub 发布与轻量检查；**严禁运行重负载** |
| **远端 `mayx`** | 主力算力与 EDA 节点 | Ubuntu 26.04.1 LTS (Resolute Raccoon) x86_64；AMD Ryzen 7 6800H（16 线程 / Radeon 680M）；14 GiB RAM（无 Swap） | ext4 `/` 22 GB（已用 15 GB / 剩余 6.1 GB，71%） | 通过 `~/.ssh/config`（`Host mayx`）以**系统 sshd** 免密连接（Tailscale 网络通道，Tailscale SSH 已关闭，无需浏览器授权）；承担所有依赖安装、构建、测试与 `lceda-pro` 运行 |

- **源码真值与同步策略**：本地仓库根目录为 Git 与源码真值，GitHub 公开仓库为 `https://github.com/mayixuanemail-web/jlc`（分支 `main`）；通过 [`scripts/mayx.sh`](../scripts/mayx.sh) 的 `rsync --delete --exclude-from=.mayxignore` 同步至 `mayx:~/jlc`，重依赖（`node_modules/`、`.venv/` 等）仅保留在 `mayx`。

---

## 2. 本机环境清单

| 组件 | 版本 / 状态 | 路径与配置说明 |
| :--- | :--- | :--- |
| `git` | `2.53.0` | `/usr/bin/git`；仓库本地配置提交身份，全局不存放明文凭据 |
| `gh` | `2.106.1` | `~/.local/bin/gh`；已通过设备授权登录 `mayixuanemail-web` 并配置 `gh auth setup-git` |
| `rsync` | `3.4.1` | `/usr/bin/rsync` |
| `python3` | `3.14.4` | `/usr/bin/python3`（仅用于轻量脚本，重环境统一放 `mayx`） |
| `node` | `v24.22.3` | `/usr/bin/node`（仅用于轻量工具，禁止本机 `npm install` / 构建） |
| **SSH 复用** | Key Auth + ControlMaster | `~/.ssh/config` 定义 `Host mayx`，`ControlMaster auto`（`ControlPersist 10m`）；连接直达 `mayx` 系统 sshd（Tailscale SSH 已在 `mayx` 侧关闭，免浏览器授权） |

---

## 3. 远端 `mayx` 环境清单

### 3.1 嘉立创EDA专业版及内置 CLI (`lceda-pro`)

| 项目 | 当前值 / 配置详情 |
| :--- | :--- |
| **版本与内核** | **`v4.1.126`**（`4.1.126.e878aa07`），高于推荐使用基线 `v4.1.118+` |
| **安装目录** | `/opt/apps/lceda-pro/lceda-pro`（系统级安装二进制；共享库全部满足） |
| **CLI 启动包装** | `~/.local/bin/lceda-pro`：指向 `/opt/apps/lceda-pro/lceda-pro`，自动设置 `ELECTRON_DISABLE_SANDBOX=1` 适配 Ubuntu 26.04 userns 限制；当 SSH 会话未设置 `DISPLAY` / `WAYLAND_DISPLAY` 时，自动通过 `xvfb-run -a -s "-screen 0 1280x800x24"` 提供虚拟 X11 并原样透传全部参数 |
| **桌面入口** | `~/.local/share/applications/lceda-pro.desktop` |
| **运行模式** | `HALF_OFFLINE` |
| **已验证能力** | 离线命令（`--help`、`doctor`、`mode query`、`doc api`、`doc format`、`--mcp --help`）；无头桥接全链路（`Xvfb :99` + `lceda-pro --owner --disable-gpu --gtk-version=3` → `open --headless true` → `invoke` → `session close --destroy` → `stop`） |

### 3.2 Node.js / JS 工具链

| 工具 | 版本 | 路径 / 安装方式 |
| :--- | :--- | :--- |
| `node` | `v24.22.3` | `/usr/bin/node` |
| `npm` | `10.9.9` | `/usr/bin/npm` |
| `corepack` | `0.36.0` | `/usr/bin/corepack` |
| `pnpm` | `12.26.0` | `~/.local/bin/pnpm`（经 `corepack enable --install-directory ~/.local/bin pnpm` 启用） |
| `@modelcontextprotocol/sdk` | `1.32.2` | `packages/mcp` 依赖（经 `pnpm --filter @jlc/mcp add @modelcontextprotocol/sdk` 安装于 `mayx`，锁入 `pnpm-lock.yaml`） |
| `vite` / `@vitejs/plugin-react` | `^6.0.5` / `^4.3.4` | `packages/web` 前端构建链（经 `pnpm install` 安装于 `mayx`，锁入 `pnpm-lock.yaml`；SPA 产物由 `@jlc/api` 静态托管） |
| `react` / `react-dom` | `^18.3.1` | `packages/web` 运行时依赖（同上，锁入 `pnpm-lock.yaml`） |
| `vitest` + `jsdom` + `@testing-library/react` | `^3.1.0` / `^25.0.1` / `^16.1.0` | 根 devDependencies 与 `packages/web` DOM 冒烟测试（同上，锁入 `pnpm-lock.yaml`） |

### 3.3 Python 工具链

| 工具 | 版本 | 路径 / 说明 |
| :--- | :--- | :--- |
| `python3` | `3.14.4` | `/usr/bin/python3` |
| `uv` / `uvx` | `0.13.12` | `~/.local/bin/uv`、`~/.local/bin/uvx` |
| `python3.12` | `3.12.16` | `~/.local/bin/python3.12`（由 `uv` 托管） |

### 3.4 系统包与基础工具

| 工具 / 包 | 版本 | 路径 / 安装来源 |
| :--- | :--- | :--- |
| `xvfb` (`xvfb-run`) | `2:21.1.22-1ubuntu1.3` | `/usr/bin/xvfb-run`（`apt` 安装，提供无头 X11 显示） |
| `libxss1` | `1:1.2.3-1build4` | `apt` 安装（Electron 运行时依赖） |
| `tmux` | `3.6` | `/usr/bin/tmux`（`apt` 安装） |
| `ripgrep` (`rg`) | `15.1.0` | `/usr/bin/rg`（`apt` 安装） |
| `sqlite3` | `3.46.1` | `/usr/bin/sqlite3`（`apt` 安装，用于检查 `.eprj` / `.eprj2`） |
| `git` / `rsync` / `jq` | `2.53.0` / `3.5.2` / 系统自带 | `/usr/bin/{git,rsync,jq}` |
| 其他基础工具 | — | `gcc`、`g++`、`make`、`screen`、`curl`、`wget`、`unzip` |
| **sudo 边界** | 受限免密 | 仅允许无密码执行 `sudo apt` / `sudo apt-get`（其余 `sudo` 命令仍需交互密码） |

### 3.5 DeepSeek Harness CLI（`dsh`）

| 项目 | 当前值 / 配置详情 |
| :--- | :--- |
| **版本与安装** | **`@deepseek-ai/dsh@0.2.3-alpha.3`**（npm 全局安装，2026-12-05 实测可用） |
| **安装位置** | `~/.local/lib/node_modules/@deepseek-ai/dsh`；CLI 入口 `~/.local/bin/dsh`（npm 全局 bin 链接生成） |
| **运行形态** | CLI 工具（profile 启动 / 插件管理 / 配置巡检）；当前无常驻 `dsh` 进程、系统服务或监听端口 |
| **配置目录** | `~/.dsh`（含 `profiles/`、`storages/`，已初始化） |
| **已验证能力** | `dsh --version` 输出 `0.2.3-alpha.3`；`dsh --help` 正常展示 profile 启动与 `dsh plugin --profile <name>` 插件管理用法 |
| **星辰 API 集成** | 已接入天翼 AI「星辰语义大模型」Chat Completions API（`https://api-maas.teleai.com.cn/v1/`，OpenAI 兼容）：profile patch 层注册 `llm-pi-ai` 路由 `xing`（`api: openai-completions`）共 5 个模型（`telechat3-438b-a24b`、`xing-vl2.0`、`xing4.0-29b-a4b`、`xing4.0-29b-intent`、`xing4.1-preview`），默认模型 `xing4.1-preview`（`reasoningEffort: high`）；API Key 以凭证引用 `XING_API_KEY` 存于 `~/.dsh/.credentials.yaml`（密钥不进配置文件） |

---

## 4. 常用环境巡检、清理与无头桥接命令

```bash
# 1. 远端连通性、工具链、sudo apt 与磁盘全检
./scripts/mayx.sh check

# 2. 仅查看双端磁盘占用
./scripts/mayx.sh df

# 3. 清理远端 uv/npm 缓存（加 --all 连同清理 ~/jlc/.venv 与 ~/jlc/node_modules）
./scripts/mayx.sh clean

# 4. 离线查询 lceda-pro 内置 API 与格式文档（由包装脚本自动走 xvfb-run）
./scripts/mayx.sh exec 'lceda-pro doc api --class-name SCH_SourceDocument'
./scripts/mayx.sh exec 'lceda-pro doc format --class-name TMSchComponent'

# 5. 持久无头桥接会话模式（需在同一 Xvfb 显示编号下启动 --owner，用完务必关闭会话并 stop）
./scripts/mayx.sh exec '
  Xvfb :99 -screen 0 1280x800x24 >/tmp/xvfb99.log 2>&1 &
  DISPLAY=:99 ELECTRON_DISABLE_SANDBOX=1 "/opt/apps/lceda-pro/lceda-pro" --owner --disable-gpu --gtk-version=3 >/tmp/lceda-owner.log 2>&1 &
  # 随后使用 DISPLAY=:99 lceda-pro doctor / open --headless true / invoke / session close --destroy / stop
'
```

---

## 5. 环境文档同步规范（强制）

1. **何时更新**：每次在本机或 `mayx` 执行软件安装、升级、卸载、`apt` 装包、脚本或包装器修改、运行模式/目录变更后，**必须立即同步更新本文档**。
2. **更新内容**：
   - 更新第 1–3 节中受影响的磁盘余量、组件版本、路径或启动参数。
   - 在第 6 节变更记录表格中追加一条按时间顺序的记录（注明时间、操作节点、变更内容与验证状态）。
3. **脱敏与同步**：由于本仓库为公开仓库，严禁写入内网 IP、本机主机名、绝对家目录用户名路径、私钥文件名、sudoers 文件名或任何明文凭据；确认无误后执行 `./scripts/mayx.sh sync`。

---

## 6. 环境变更记录（Environment Change Log）

| 日期时间 (+08:00) | 节点 | 变更内容 | 验证状态 |
| :--- | :--- | :--- | :--- |
| `2026-12-04 06:46` | 本机 & `mayx` | 建立专用 SSH 免密密钥与 `ControlMaster` 复用；在 `mayx` 配置受限免密 `sudo apt/apt-get`；初始化仓库并创建 `AGENTS.md`、`.agents/skills/mayx-remote/SKILL.md`、`scripts/mayx.sh`、`.gitignore`、`.mayxignore` | 通过（`mayx.sh check`/`sync`/`run`/`pull`/`df` 与隐私审计全过） |
| `2026-12-04 08:47` | 本机 | 脱敏仓库配置；在本机 `~/.local/bin/gh` 安装 `gh 2.106.1` 并授权 `mayixuanemail-web`；创建并推送公开 GitHub 仓库 `mayixuanemail-web/jlc`（`main`） | 通过（初始提交 `582084b` 已推送且隐私审计通过） |
| `2026-12-04 08:54` | 本机 & `mayx` | 整理 `JLCEDACli` 与 `.eprj3` 官方特性形成基线文档 `docs/jlceda-cli-eprj3-reference.md` 并同步至 `mayx` | 通过（隐私审计与 `mayx.sh sync` 通过） |
| `2026-12-04 09:11` | `mayx` | 通过 `apt` 安装 `xvfb`、`libxss1`、`tmux`、`ripgrep`、`sqlite3`；经 Corepack 启用 `pnpm 12.26.0`；下载校验并安装 `lceda-pro v4.1.123` 至 `~/.local/opt/lceda-pro`，配置 `~/.local/bin/lceda-pro` 无头启动包装与 `.desktop` 入口 | 通过（离线 CLI、`doc api/format`、`Xvfb :99` 无头桥接 `open`/`invoke`/`close`/`stop` 全链路通过，无残留进程） |
| `2026-12-04 09:24` | 本机 & `mayx` | 新建 `docs/environment.md`；在 `AGENTS.md` 与 `mayx-remote/SKILL.md` 中固化“变更后强制同步环境文档”规则，并扩展 `scripts/mayx.sh check` 工具链巡检清单 | 通过（`mayx.sh check`/`sync` 与隐私审计全过） |
| `2026-12-04 11:18` | 本机 & `mayx` | 落盘 `docs/development-plan.md`；初始化 pnpm Monorepo（`pnpm-workspace.yaml`、`package.json`、`tsconfig.base.json`、`vitest.config.ts`）、`@jlc/ir` 与 `bench-01-usbc-ldo` 基准夹具；在 `mayx` 安装依赖（`typescript`、`vitest`、`tsx`、`@types/node`、`zod`、`yaml` 及 `esbuild` `allowBuilds`）并同步 `pnpm-lock.yaml` 与 `.mayxignore`（`*.tsbuildinfo`） | 通过（`--frozen-lockfile`、`pnpm -r build`、`pnpm -r typecheck`、`vitest` 25/25 全绿） |
| `2026-12-04 11:38` | 本机 & `mayx` | 完成 M0 整改：补齐 `benchmarks/bench-01-usbc-ldo/{circuit.ir.json,pcb.ir.json}` 构成完整 4 文件基准链；将 `packages/ir/test/` 扩充至 32/32 规则码与 5/5 意图类型全覆盖；落盘独立验收报告 `docs/milestones/m0-acceptance.md` | 通过（`--frozen-lockfile`、`pnpm -r build`、`pnpm -r typecheck`、`vitest --reporter=verbose` 26/26 全绿） |
| `2026-12-04 12:08` | 本机 & `mayx` | 固化 `/learn` 经验：更新 `AGENTS.md`（里程碑完整交付与验收红线）与 `.agents/skills/mayx-remote/SKILL.md`（`pnpm 12` `allowBuilds`、回拉 `pnpm-lock.yaml`、Vitest 逐用例输出及无头 `lceda-pro` `stdout`/`stderr` 分离）；新增 `.agents/skills/milestone-acceptance/SKILL.md` | 通过（隐私审计零命中、预算检查通过并同步至 `mayx`） |
| `2026-12-04 12:30` | 本机 & `mayx` | 完成 M1（`packages/eprj3` `@jlc/eprj3`）：捕获脱敏 `lceda-pro v4.1.123` 真实 `.eprj3` 样本至 `packages/eprj3/test/fixtures/real-lceda-sample/`；实现行式日志读写、几何与装载器、G1–G5 五道离线门禁（53 条规则）、三方网表对账与语义 Diff；更新 `pnpm-lock.yaml` 并落盘 `docs/milestones/m1-acceptance.md`（后归档为 `m1-accepted`） | 通过（`--frozen-lockfile`、`pnpm -r build`、`pnpm -r typecheck`、`vitest` 11 文件 85/85 全绿，53/53 规则全覆盖，无残留进程） |
| `2026-12-04 13:33` | 本机 & `mayx` | 完成 M2 开发与自测（`packages/bridge` `@jlc/bridge` + `packages/catalog` `@jlc/catalog`）：实现 `lceda-pro` 探测、`Xvfb` + `--owner` 无头守护（文件锁与零残留清理）、会话 `--destroy` 保护、`DMT/LIB/SCH_Source/PCB` 类型化封装、`golden-basic-parts.json`（20 条仅含 LCSC 编号无静态引脚的黄金目录）与实库几何锁定器；更新根脚本（`test:unit`、`test:e2e:bench01`）与 `pnpm-lock.yaml`，落盘 `docs/milestones/m2-acceptance.md` | 通过（`--frozen-lockfile`、`pnpm -r build`、`pnpm -r typecheck`、`vitest` 16 文件 103/103 全绿、`test:e2e:bench01` 锁定 `bench-01` 全部 11 颗器件真实引脚与包围盒、20/20 错误码全覆盖、`pgrep` 零残留进程；后归档为 `m2-accepted`） |
| `2026-12-04 14:35` | 本机 & `mayx` | 完成 M3 开发与自测（`packages/compiler` `@jlc/compiler` 原理图编译器 + PNG 导出）：落地实库锁定的 `benchmarks/bench-01-usbc-ldo/bom.lock.json` 与同步后的 `circuit.ir.json`/`pcb.ir.json`；扩展 `@jlc/bridge` 批量 `SCH_Source*` IPC/原理图 DRC/PNG 导出与 `@jlc/eprj3` `stage: 'schematic'` 门禁及 `.esch2` `value: null` 继承回落；更新根 `test:e2e:bench01` 与 `pnpm-lock.yaml`，落盘 `docs/milestones/m3-acceptance.md`（后归档为 `m3-accepted`） | 通过（`--frozen-lockfile`、`pnpm -r build`、`pnpm -r typecheck`、`vitest --reporter=verbose` 18 文件 107/107 全绿、`test:unit` 15/15 104/104、`test:e2e:bench01` 3/3；`bench-01` 第 1 轮直过 Gate 2 全项门禁、`IR↔SCH` 32/32 零差异、`SCH_Drc` 0 错并导出 `425,349` B 校验 PNG；`10/10` 错误码全覆盖；`pgrep` 零残留进程） |
| `2026-12-04 14:53` | 本机 & `mayx` | 固化 M2–M3 `/learn` 经验：新建 `.agents/skills/lceda-pro-runtime/SKILL.md`（批量 IPC 聚合、`HALF_OFFLINE` 开/删库与 `ATTR(value=null)` 继承、`addNetFlag.type` 与半格点出线避让、DRC 分级与 BOM 驱动 mock）；更新 `.agents/skills/milestone-acceptance/SKILL.md`、`.agents/skills/mayx-remote/SKILL.md` 与 `AGENTS.md` 索引指针 | 通过（字节预算检查、隐私审计零命中与 `mayx.sh sync` 同步全过） |
| `2026-12-04 17:47` | 本机 & `mayx` | 完成 M4 验收与归档（`@jlc/compiler` PCB 编译器、`ULTRA_FAST` 自动布线、铺铜与制造包导出）：新增 `pcb-layout.ts` / `pcb-compiler.ts` / `router-backend.ts` 完整实现；扩展 `@jlc/bridge` M4 PCB/制造导出封装与 `@jlc/eprj3` 离线 DRC（`D001`/`D003`/`D004`/`D009`/`D010`/`D012`）；锚定 `bench-01-usbc-ldo/pcb.ir.json`（`J1=270°` / `H1=90°`）并更新根 `test:e2e:bench01`；落盘 `docs/milestones/m4-acceptance.md` 并归档 `m4-accepted` | 通过（`--frozen-lockfile`、`pnpm -r build`、`pnpm -r typecheck`、`vitest --exclude '**/*.e2e.test.ts' --reporter=verbose` 16 文件 123/123 全绿、`test:e2e:bench01` 4/4 全绿；`bench-01` 第 1 轮直过 `0` 飞线、`0` 客户端/离线 DRC 错、`IR↔SCH↔PCB` 32/32 零差异，导出 `Gerber.zip`/`BOM.csv`/`CPL.csv`/顶底层 PNG/`delivery-report.{json,md}`；人工目视验收顶底层 PNG 通过；`17/17` 错误码全覆盖；`pgrep` 零残留进程） |
| `2026-12-04 18:04` | 本机 & `mayx` | M5 `@jlc/mcp` 依赖与实现：新增 `packages/mcp`（`jlc-wish-mcp`），在 `mayx` 安装 `@modelcontextprotocol/sdk 1.32.2`（`pnpm-lock.yaml` 已回拉锁定）并实现 8 个 `wish_*` 工具与 `StdioServerTransport` / `InMemoryTransport` 测试 | 通过（`--frozen-lockfile`、`@jlc/mcp build`、`@jlc/mcp typecheck`、`mcp.test.ts` 与隐私审计验证） |
| `2026-12-04 18:25` | 本机 & `mayx` | 完成 M5 验收与归档（`@jlc/workflow` 十一态三关卡状态机、`@jlc/cli` `jlc-wish`、`@jlc/mcp` `jlc-wish-mcp`、`.agents/skills/hardware-wish/SKILL.md`）：更新根 `test:e2e:bench01` 纳入 `workflow.e2e.test.ts`；校验全 Monorepo 21/21 计划文件在盘；落盘 `docs/milestones/m5-acceptance.md` 并归档 `m5-accepted` | 通过（`--frozen-lockfile`、8 包 `build`/`typecheck`、19 文件 143/143 单测全绿、`test:e2e:bench01` 5 文件 6/6 实机全绿含 `--auto` 与三关卡人工审批+上游改图回滚；`6/6` 错误码、`11/11` 状态、`9/9` CLI、`8/8` MCP 工具全覆盖；`pgrep` 零残留进程；隐私审计零命中） |
| `2026-12-05 07:45` | 本机 & `mayx` | 切换 SSH 连接方式：tailnet 曾启用 Tailscale SSH，导致 `ssh mayx` 每次建连都要求浏览器授权（ControlMaster 到期即失效）；在 `mayx` 本机执行 `sudo tailscale up --ssh=false` 关闭该节点 Tailscale SSH，`ssh mayx` 改为经 Tailscale 网络直达 `mayx` 系统 sshd（密钥认证），从此免浏览器授权；`~/.ssh/config` 的 `Host mayx` 条目保持不变 | 通过（`ssh mayx` 免授权直连、`mayx.sh check` 全绿：16 线程 / 14 GiB / 磁盘 45%、工具链与 `sudo apt-get` 全部就绪） |
| `2026-12-05 08:30` | 本机 & `mayx` | `mayx` 重启后同步实测信息：`mayx.sh check` 复测磁盘 `/` 22 GB（已用 ~12 GB / 剩余 ~9 GB，57%）；更新 `AGENTS.md` 与本文档第 1 节的磁盘余量描述与 SSH 连接方式（系统 sshd 免授权） | 通过（`ssh mayx` 免授权直连、`mayx.sh check` 全绿：16 线程 / 14 GiB（可用 8.9 GiB）/ 磁盘 57%、工具链与 `sudo apt-get` 就绪；重启后 sshd 曾未监听，经本机 `sudo systemctl restart ssh` 恢复） |
| `2026-12-05 10:04` | `mayx` | 检测并登记 `mayx` 上的 DeepSeek Harness CLI（`dsh`）：全局 npm 包 `@deepseek-ai/dsh@0.2.3-alpha.3`（CLI 入口 `~/.local/bin/dsh`）实测 `--version` / `--help` 可用，`~/.dsh` 配置目录已初始化；本文档新增 3.5 节资源条目 | 通过（CLI 版本与帮助实测可用；无运行态进程 / 系统服务 / 端口占用） |
| `2026-12-05 10:14` | `mayx` | 在 mayx 的 dsh web profile（`~/.dsh/profiles/web/cordis.patch.yml`）接入星辰语义大模型 Chat Completions API：注册 `llm-pi-ai` 路由 `xing`（`openai-completions`，`baseURL https://api-maas.teleai.com.cn/v1/`，5 模型）与默认模型 `xing4.1-preview`；API Key 以 `XING_API_KEY` 凭证引用写入 `~/.dsh/.credentials.yaml`（原 records 保留）；配置参照本机已验证的同名集成 | 通过（`--dump-config` 组合校验、`dsh web` 干净启动与监听、5 模型从 mayx 实测 HTTP 200、凭证文件 YAML 解析 OK） |
| `2026-12-05 14:40` | 本机 & `mayx` | Web UI 扩展（M6–M8）：新增 `packages/api`（`@jlc/api`，`node:http` 零依赖 HTTP 服务层：项目注册、作业模型（分钟级编译 → 202+SSE 进度）、IR 只读端点、产物下载防穿越、audit 端点）与 `packages/web`（`@jlc/web`，Vite + React 五视图 SPA）；`docs/development-plan.md` 追加第 8 节边界对齐（B1–B4）与 M6–M8 里程碑；在 `mayx` 经 `pnpm install` 安装前端依赖（`react`/`react-dom`/`vite`/`@vitejs/plugin-react`/`jsdom`/`@testing-library`）并回拉同步 `pnpm-lock.yaml`；无新增系统包（纯 JS 依赖）；验收记录 `docs/milestones/m{6,7,8}-acceptance.md` 落盘并归档 `m{6,7,8}-accepted` 标签推送 origin | 通过（`pnpm install --frozen-lockfile && pnpm -r build && pnpm -r typecheck && pnpm test:unit` 22 文件 157/157 全绿；`test:e2e:api` 2/2 真实引擎全链路（105.7s 直达 GATE3_APPROVED + 409 串行）；`pgrep` 零残留进程；隐私审计零命中） |
| `2026-12-06 15:30` | 本机 & `mayx` | 升级对齐 `mayx` `lceda-pro` 系统级二进制至 `v4.1.126`（`4.1.126.e878aa07`，`/opt/apps/lceda-pro/lceda-pro`）并重建 `~/.local/bin/lceda-pro` 无头包装脚本（`ELECTRON_DISABLE_SANDBOX=1` + 无显示环境自动 `xvfb-run`），同步 Node.js `v24.22.3` 与双端磁盘实测；由本地 `dsh`（`xing4.1-preview`）主导完成 MCP 主力交互式 BOM 选型优化（WP1–WP4：`@jlc/bridge` v4.1.126 兼容与中文冷启动重试、`@jlc/ir` `BomPreferencesSchema`、`@jlc/catalog` 57 颗黄金目录与三级约束仲裁/RF 模组策略、`@jlc/workflow` 协商与 `DEF-06` 诊断透传、`@jlc/mcp` 8→13 工具含 `wish_init`/`wish_get_schema`/`wish_analyze_bom`/`wish_search_parts`/`wish_propose_bom`、以及 `.agents/skills/hardware-wish/SKILL.md`） | 通过（`mayx` 10/10 包 `build` & `typecheck` 全过；24 文件 212/212 单测全绿；`bridge.e2e.test.ts` + `catalog.e2e.test.ts` 2 文件 4/4 实机全绿，含 57/57 黄金目录批量实库几何校验与 `0603`+易焊+国产 BLE MCU 实库锁定；`NO_XVFB`、零存活 `cli` 会话、零残留临时文件；隐私审计零命中） |
