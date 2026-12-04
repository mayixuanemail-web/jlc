# JLCEDACli 与 `.eprj3` 核心特性技术汇总（项目开发基线）

> 本文档整理自嘉立创EDA / EasyEDA 官方开源仓库群（基于运行期帮助、Schema 规范与真实客户端实测结论），作为本项目后续架构设计与开发的统一基线参考。

## 目录

- [1. 生态定位与权威参考源](#1-生态定位与权威参考源)
  - [1.1 官方仓库图谱](#11-官方仓库图谱)
  - [1.2 “运行时为准”第一原则](#12-运行时为准第一原则)
- [2. `JLCEDACli`（桌面端命令行与桥接能力）全特性汇总](#2-jlcedacli桌面端命令行与桥接能力全特性汇总)
  - [2.1 发行版、运行前提与版本门禁](#21-发行版运行前提与版本门禁)
  - [2.2 核心架构：本地桥接、运行模式、会话与信封](#22-核心架构本地桥接运行模式会话与信封)
  - [2.3 命令家族全览](#23-命令家族全览)
  - [2.4 编辑器 API 双路径（Source API vs Canvas API）与异步屏障](#24-编辑器-api-双路径source-api-vs-canvas-api与异步屏障)
  - [2.5 跨平台坑点与能力边界](#25-跨平台坑点与能力边界)
- [3. `.eprj3`（文件夹化离线工程格式）全特性汇总](#3-eprj3文件夹化离线工程格式全特性汇总)
  - [3.1 工程格式演进对比](#31-工程格式演进对比)
  - [3.2 目录结构与 `.eprj3` 索引清单](#32-目录结构与-eprj3-索引清单)
  - [3.3 V3/V4 行式日志文法与最终一致性](#33-v3v4-行式日志文法与最终一致性)
  - [3.4 容器文件组织与核心图元记录](#34-容器文件组织与核心图元记录)
  - [3.5 坐标、单位、路径编码、层 ID 与高频工程陷阱](#35-坐标单位路径编码层-id-与高频工程陷阱)
  - [3.6 离线五道校验门禁与客户端复核边界](#36-离线五道校验门禁与客户端复核边界)
- [4. 项目开发起点：双引擎融合架构与下一步建议](#4-项目开发起点双引擎融合架构与下一步建议)
  - [4.1 动态执行层与静态数据层互补矩阵](#41-动态执行层与静态数据层互补矩阵)
  - [4.2 推荐分层架构与本仓库算力适配](#42-推荐分层架构与本仓库算力适配)
  - [4.3 下一步立项决策清单](#43-下一步立项决策清单)

---

## 1. 生态定位与权威参考源

### 1.1 官方仓库图谱

| 类别 | 官方仓库 | 核心角色与能力 |
| :--- | :--- | :--- |
| **CLI 与 AI 驱动** | `easyeda/easyeda-client-cli` | 客户端内置 CLI 文档，涵盖概念、自发现规则、MCP 模式与 V3 数据约定 |
| | `easyeda/easyeda-cli-skill` | 跨平台客户端探测器（`detect-easyeda-cli.sh`/`.ps1`）、`Source` API 与等待屏障全流程规范 |
| | `easyeda/using-easyeda-cli-to-design-pcb-with-ai` | AI 驱动 CLI 从零完成 4 层 PCB（含参考工程与验证清单）的完整端到端案例 |
| | `easyeda/jlc-mcli` | `@jlceda/mcli`：单命令树同时服务 Shell 执行 + MCP 协议 + `ajv` Schema 校验的命令框架 |
| **格式与静态工程** | `easyeda/easyeda-eprj3-format` | `.eprj3` 目录结构与官方样例工程（`example/eprj3-example` 真值基准） |
| | `easyeda/easyeda-file-format` | V2.2 / V3 文件格式中英文结构说明 |
| | `easyeda/easyeda-format-skill` | 最新 V3/V4 图元与文档 JSON Schema（`schemas/`）及本地校验器 `validate.js` |
| | `easyeda/easyeda-eprj3-skill` | `.eprj3` 构建/增量编辑/五道本地门禁（格式/ERC/版面/DRC/Intent）与 CLI 2.x 桥接脚本集 |
| **扩展与周边生态** | `easyeda/easyeda-api-skill` / `eext-run-api-gateway` | 扩展 API 与 WebSocket 网关桥接，供编辑器内 JS 扩展或外部 Agent 通信 |
| | `easyeda/easyeda-viewer` | 浏览器端可嵌入的 `.epro2` 与 `.eprj3` 工程查看器 |
| | `easyeda/kicad-to-easyeda-eprj3` | KiCad 工程批量转换为 `.eprj3` 工程工具 |

### 1.2 “运行时为准”第一原则

1. **CLI 与扩展 API 处于快速演进中**：命令名称、选项、方法签名及设计文件字段会随客户端版本变化。永远以当前已安装客户端的 `--help`、`doc api`、`doc format` 输出作为最终权威，而非静态文档或历史记忆。
2. **真实存档与官方文档冲突时，以真实客户端存档与本地运行时校验结果为准**（例如客户端实际写入的 `groupId` 类型、SMD 焊盘零尺寸孔对象、`DOCHEAD.client` 混用等，详见第 3.5 节）。

---

## 2. `JLCEDACli`（桌面端命令行与桥接能力）全特性汇总

### 2.1 发行版、运行前提与版本门禁

- **产品形态限制**：仅 **EasyEDA Pro / 嘉立创EDA专业版桌面客户端** 内置 CLI 与本地桥接服务；同一可执行文件既启动 GUI 也提供 CLI 子命令。**Web 网页版** 与 **旧版标准版（6.x `lceda.exe` / `easyeda.exe`）** 均不支持 CLI。
- **双发行版对照**（共享完全相同的 CLI、API 与设计文件格式，严禁在同一次会话中混用）：

| 发行渠道 | 可执行文件 | 产品名称 | 默认本地数据目录（Windows 示例） |
| :--- | :--- | :--- | :--- |
| 国内版 | `lceda-pro` | 嘉立创EDA专业版 / JLCEDA Pro | `%USERPROFILE%\Documents\LCEDA-Pro` |
| 国际版 | `easyeda-pro` | EasyEDA Pro | `%USERPROFILE%\Documents\EasyEDA-Pro` |

- **关键版本门禁表**：

| 客户端版本 | 新增关键能力与门禁意义 |
| :--- | :--- |
| **`v4.1.70+`** | 最低可用门禁：内置 CLI、本地桥接服务、基础 `session` / `invoke` / `doc` / MCP |
| **`v4.1.79+`** | 新增 `DMT_Project.waitForReady`、`DMT_EditorControl.waitForDocumentReady` |
| **`v4.1.83+`** | 新增原理图 `SCH_Source*` 异步创建/更新 API（绕开画布渲染的快速读写路径） |
| **`v4.1.91+`** | 新增 `SCH_SourcePin.getGeometry`（获取应用旋转/镜像后的引脚方向、几何与包围盒） |
| **`v4.1.94+`** | `easyeda-eprj3-skill` 2.x 客户端桥接（器件检索/导入、铺铜重建、截图、SCH DRC）验证基线 |
| **`v4.1.106+`** | 新增 `SCH_SourceDocument.waitForPersistReady` / `getPersistState`（磁盘持久化等待屏障） |
| **`v4.1.118+`** | 新增 `SCH_Document.waitForAllDocsConsistent`（画布/读模型一致性屏障，**当前推荐基线**） |

- **跨平台只读探测规范**（参考 `easyeda-cli-skill/scripts/detect-easyeda-cli.sh` / `.ps1`）：
  - 会话启动前只读扫描 Windows / macOS / Linux 标准安装路径与 `PATH`，不主动安装、启动或关闭编辑器。
  - 默认输出 JSON，核心字段包括 `ok`、`distribution`、`edition`、`installDir`、`executable`、`command`、`onPath`、`version`、`buildId`、`cliCapable`、`ambiguous`（双发行版并存冲突）、`warnings`、`doctor`（带 `--doctor` 时）。

### 2.2 核心架构：本地桥接、运行模式、会话与信封

1. **本地桥接服务（Bridge）**：
   - 操作窗口的命令通过桌面进程提供的本地桥接服务通信；若无客户端运行，可使用 `lceda-pro --owner` 以隐藏托盘模式冷启动桥接，避免直接弹出完整主界面。
   - **离线静态命令无需编辑器窗口**：`--help`、`--search`、`doctor`、`doc api`、`doc format`、`format validate` 可脱离运行中的编辑器执行。
2. **三种运行模式（`mode query` / `mode switch`）**：
   - `ONLINE`：在线模式（**固定不可切入也不可切出**）。
   - `HALF_OFFLINE`：半离线模式（本地存储工程，必要时可访问在线器件库等服务）。
   - `OFFLINE`：完全离线模式（无云端/团队库依赖）。
   - `mode switch --target offline|half_offline` 会立即全局生效并写入 `config.json`，不重启窗口也不中断进行中的调用。
3. **会话与双向同步（Session）**：
   - 一个编辑器窗口 = 一个会话，由 `open` 创建并返回 `sessionId`；`session list` 会标识来源 `origin`（`cli` 或 `user`）。
   - 支持 `--headless true` 无头隐藏项目渲染窗口；`.eprj3` 文件夹工程在打开后与磁盘保持**双向同步**（编辑器保存立即落盘，磁盘直接编辑会被编辑器重载）。
   - **安全规则**：CLI 自建会话结束后必须执行 `session close --session <id> --destroy` 防止渲染进程堆积；严禁关闭或中止 `origin: "user"` 的会话。
4. **统一 JSON 响应信封与两类嵌套陷阱**：
   - 成功：`{ "ok": true, "value": ..., "logs": [], "durationMs": 12 }`
   - 失败：`{ "ok": false, "error": { "code": "<CODE>", "message": "..." } }`
   - **陷阱 1（`invoke`）**：顶层 `ok: true` 仅代表 JS 代码已执行完，**不代表业务成功**。必须检查 `value`；调用 `SCH_Source*` 时其内部返回 `{ ok, value, error }`，应在 JS 中检查内层 `ok` 并显式 `throw`。
   - **陷阱 2（`format validate`）**：即使检测到格式错误，顶层仍可能返回 `ok: true`，必须检查内层的 `value.ok`、`value.summary` 与 `value.problems`。

### 2.3 命令家族全览

| 命令分类 | 命令 / 参数形式 | 核心作用与注意事项 |
| :--- | :--- | :--- |
| **自发现** | `lceda-pro --help` | 头部输出精确产品名与版本号，下方列出权威命令全集 |
| | `lceda-pro --search <keyword>` | 使用英文关键词搜索命令（如 `session`、`invoke`、`doc`、`gerber`） |
| | `lceda-pro <cmd> [subcmd] --help` | 查看精确参数、默认值与约束（执行前必查） |
| **环境诊断与模式** | `lceda-pro doctor` | 探测本地桥接：`endpoint`、`connected`、`bridgeVersion`、`versionMatch` |
| | `lceda-pro mode query` | 读取权威运行模式（`ONLINE` / `HALF_OFFLINE` / `OFFLINE`） |
| | `lceda-pro mode switch --target <offline\|half_offline>` | 切换运行模式并持久化 |
| | `lceda-pro activate [--new-window true\|false]` / `stop` | 唤醒窗口 / 优雅停止本地服务（非必要不调用 `stop`） |
| **会话管理** | `lceda-pro open [--path <file>] [--headless true\|false]` | 支持 `.eprj`、`.eprj2`、`.eprj3`、`.elib`，返回 `sessionId`、`renderId` |
| | `lceda-pro session list` | 列出所有窗口会话（`origin`、`path`、`title`） |
| | `lceda-pro session close --session <id> --destroy` | 关闭并销毁 CLI 会话及其渲染窗口 |
| | `lceda-pro session abort --session <id>` | 强制中止卡死会话（会丢失未保存修改，慎用） |
| **JS 脚本执行** | `lceda-pro invoke --session <id> [--code ... \| --code-file <path\|->] [--fn run] [--args '<json>'] [--timeout ms]` | 在编辑器内执行异步函数体；`--args` 仅接受 JSON 对象并注入 `__CLI__.args`；`--timeout` 范围 `1–86400000`（默认 `60000`），超时**不中断**执行，需查 `error.cause.executionState`；返回 `File`/`Blob` 需转 Base64 |
| | `lceda-pro functions --session <id>` | 列出当前会话可见的扩展能力 |
| **文档查询（`doc`）** | `lceda-pro doc api [--search <kw> \| --class-name <cls> [--method-name <m>]]` | 查询编辑器 API 类、`callPath`（如 `DMT_Project` → `eda.dmt_Project`）、方法签名、枚举 `writeAs` 拼写与示例 |
| | `lceda-pro doc format [--search <kw> \| --class-name <type>]` | 查询当前版本权威设计文件字段、类型与 `required` 约束 |
| | `lceda-pro doc external --session <id>` | 探索第三方扩展注入到 `external` 全局对象的 API |
| **格式校验** | `lceda-pro format validate --file <path> [--lenient] [--max-problems N]` | 校验含 `DOCHEAD` 的 `.esch2`/`.epcb2`/`.epan2` 源码流（不直接校验 `.eprj3` 索引清单） |
| **MCP 服务** | `lceda-pro --mcp stdio` / `--mcp http --port <p> --token <t>` | 以 MCP 服务器暴露工具给本地或远端 Agent（实际选项以 `--mcp --help` 为准） |

### 2.4 编辑器 API 双路径（Source API vs Canvas API）与异步屏障

1. **原理图高速路径：`SCH_Source*`（Source API）**
   - **定位**：直接操作工程源数据，不依赖当前打开标签页，不触发画布渲染，速度远高于 `SCH_Primitive*`。
   - **显式寻址**：无隐式“当前页”上下文，每次调用必须传入三元组 `{ projectId, schematicName, pageName }`（从 `DMT_Schematic.getAllSchematicsInfo()` 读取，勿自行猜测）。
   - **公开类与用途**：
     - `SCH_SourceDocument`：`getPersistState`、`waitForPersistReady`、功能组管理
     - `SCH_SourcePrimitiveComponent`：`add`、`addNetFlag`（系统库电源/地符号）、`update`、`updateAttribute`、`replace`、`remove`、`removeNetFlag`、`get`
     - `SCH_SourcePrimitiveWire`：`add`、`remove`、`removePinWires`
     - `SCH_SourcePrimitiveAttribute`：`addNetLabel`、`updateNetLabel`、`removeNetLabel`（**网络标签归属此类，而非 Text 类**）
     - `SCH_SourcePin`：`getGeometry`、`setNoConnect`
     - 几何辅助类：`SCH_SourcePrimitiveArc` / `Circle` / `Polygon` / `Rectangle` / `Text`
   - **字面写入铁律**：Source 写入不做自动吸附、合并或清理——导线端点必须与引脚热点坐标精确相等才会连接；导线跨过引脚不产生连接；十字交叉默认不连接；线段必须水平或垂直；**拒绝零长度线段**；向 `properties` 传入保留键（`Symbol`、`Device`、`Footprint`、`Unique ID` 等）会报 `PARAM_INVALID`。
   - **Alpha 警告**：`PCB_SourcePrimitiveComponent`、`DMT_SourceProject/Schematic/Pcb/Board`、`SCH_SourceDrc` 属于 Alpha 状态且可能未下发到 `doc api`，`PCB_SourceDocument` 在 `eda` 命名空间中**不存在**。PCB 侧默认坚持使用稳定画布 API（`PCB_Primitive*`）。

2. **画布与域能力 API（Canvas / Domain API）**
   - `DMT_*`：工程信息与就绪等待（`DMT_Project`）、原理图目录（`DMT_Schematic`）、文档激活与截图（`DMT_EditorControl.getCurrentRenderedAreaImage`）。
   - `LIB_*`：系统库与立创编号（LCSC）检索（`LIB_Device.search` / `searchByProperties`）及符号/封装几何读取（`LIB_Symbol.getGeometry` / `LIB_Footprint.getGeometry`）。
   - `SCH_*`：原理图导入/属性（`SCH_PrimitiveComponent.getAllPinsByPrimitiveId`、`SCH_PrimitivePin.modify({ noConnected: true })`）、原理图 DRC（`SCH_Drc.check`）、制造导出（`SCH_ManufactureData.getNetlistFile` / `getPngFile`）。
   - `PCB_*`：网表同步（`importChanges(schematicUuid)` —— **必须传原理图 UUID 而非页 UUID**）、器件/焊盘/走线/过孔（`PCB_PrimitiveComponent`、`PCB_PrimitivePad`、`PCB_PrimitiveLine`、`PCB_PrimitiveVia`）、铺铜（`PCB_PrimitivePour.create` 本身不填充铜皮，必须配对 `rebuildCopperRegion`）、自动布线（`PCB_Document.autoRouting()` 有 **900 秒硬上限**且 `--timeout` 无法覆盖，长任务需改用 `startAutoRouting` + 轮询 `getAutoJobStatus`）及 Gerber/BOM/坐标/STEP 导出。
   - `SYS_*`：`SYS_Environment`（`getEditorCurrentVersion`、`isClient`、`isHalfOfflineMode`）；`SYS_FileSystem` 仅允许在 `getProjectsPaths()` 返回的工程根目录下读写，其中 `saveFileToFileSystem(uri, fileData, fileName?)` 仅 3 个参数（无第 4 个 `force` 参数）。

3. **四类异步等待屏障（写入返回仅代表入队，读盘或读取网表前必须 await 对应屏障）**：

| 使用场景 | 屏障 API | 关键行为与错误码 |
| :--- | :--- | :--- |
| 需保证**磁盘 `.eprj3` 文件最新**（切会话、关闭、外部读文件） | `SCH_SourceDocument.waitForPersistReady({ projectId, docIds?, timeoutMs? })` | 仅针对文件夹工程；云端工程返回 `{ notApplicable: true }` 视为成功；`timeoutMs` 默认 `30000`、上限 `120000`；错误码 `PERSIST_TIMEOUT` / `PERSIST_FAILED` / `INTERNAL_ERROR`。可配合 `getPersistState` 检查 `pendingDocs` 与 `pendingManifest` |
| 需保证**画布/读模型最新**（网表、DRC、区域查询、飞线） | `SCH_Document.waitForAllDocsConsistent({ timeoutMs? })` | 默认 `60000`；**仅在原理图编辑器处于激活态时可用**，否则瞬间返回 `{ ok: false, timeout: false }` |
| 工程创建 / 重命名 / 删除 / 移动后 | `DMT_Project.waitForReady(projectUuid?, timeoutMs?)` | 默认 `60000`，返回布尔值 |
| 打开新文档标签页准备操作画布前 | `DMT_EditorControl.waitForDocumentReady(documentUuidOrTabId, timeoutMs?)` | 惰性标签页需激活后才加载完成 |

### 2.5 跨平台坑点与能力边界

- **跨平台陷阱**：
  - **Windows PowerShell stdout 捕获失效**：`$x = & easyeda-pro --help` 返回空，需用 Bash（推荐）或 `| Out-String` / `Start-Process -Wait -RedirectStandardOutput`。
  - **Windows 命令行长度上限（约 32 KB）**：大段 JS 严禁用 `--code`，必须写入文件走 `--code-file`（或 `-` 标准输入），否则报 `ENAMETOOLONG`。
  - **路径统一正斜杠**：所有传入 CLI / JS 的路径使用 `C:/Users/...`，避免反斜杠被 Shell 或 JSON 转义破坏。
  - **WSL / Linux / macOS 细节**：WSL 建议直接调用 Windows 侧或 Git Bash 运行 CLI 以稳定连接 Windows 客户端桥接；Linux AppImage 需 `chmod +x` 与 FUSE 支持；macOS 首次运行需 Finder 授权。
- **明确的能力边界（截至官方案例文档）**：
  - CLI **不支持直接执行 SPICE 仿真**（需编辑器手动操作或外部仿真引擎）。
  - 嘉立创EDA **不支持 PCB 电磁/热仿真**（需导出 HyperLynx/GenCAD/数据后交由外部工具如 KiPI/PADEN 等分析）。
  - CLI **不支持直接输出 PCB 3D 光追渲染图**（需在桌面客户端手动打开 3D 光追预览）。

---

## 3. `.eprj3`（文件夹化离线工程格式）全特性汇总

### 3.1 工程格式演进对比

| 格式后缀 | 版本与存储形态 | 底层技术 | Git 协作 | 第三方直接读写 | 定位说明 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `.eprj` | V2 及以下离线单文件 | SQLite（V2 格式） | 极差 | 不支持 | 历史格式，V3 客户端打开时自动升级为 `.eprj2` |
| `.eprj2` | V3+ 离线默认单文件 | SQLite（V3 日志数据） | 差 | **禁止绕过客户端直接修改** | 离线桌面客户端默认单文件格式 |
| `.epro2` | V3+ 归档压缩包 | ZIP（内含 V3 日志文件） | 差 | 解压后可读 | 工程导出/分享归档包 |
| **`.eprj3`** | **V3/V4 主推文件夹格式** | **JSON 索引 + 行式文本日志** | **原生友好** | **完全支持（且与客户端双向同步）** | **`.epro2` 的解包文件夹形态，AI 与脚本开发首选** |

### 3.2 目录结构与 `.eprj3` 索引清单

```text
MyProject/                              # 工程根目录（工程名取自文件夹名与 .eprj3 文件名）
├── MyProject.eprj3                     # 工程索引与元数据 JSON（唯一创建工程即生成的文件）
├── sch/                                # 原理图目录（每个原理图独立子目录）
│   └── <SchematicName>/
│       ├── <SheetTitle>.esch2          # 原理图图页容器（内嵌引用库 + SCH_PAGE 主文档）
│       ├── <SchematicName>.ecfg        # 原理图级设计规则（DOCHEAD(SCH) + META + RULE）
│       └── <SchematicName>.evar        # 装配变体与元件分组数据（可为空文件）
├── pcb/                                # PCB 目录
│   └── <PcbTitle>.epcb2                # PCB 容器（内嵌引用库 + PCB 主文档）
└── panel/                              # 拼板目录（可选，仅需要拼板时存在）
    └── <PanelTitle>.epan2              # 拼板容器
```

**`.eprj3` 索引核心规范**：
- 顶层元数据：`name`、`format: "folder"`、`owner_uuid` / `creator_uuid` / `modifier_uuid`（标准 32 位十六进制，注意离线实测中 `profile.owner.uuid` 有时可能存本地文件路径，解析时不可死假设定长）、`created_at` / `updated_at`、`pcb_count`、`config`。
- `profile` 索引表：`boards`、`schematics`、`sheets`（通过 `schematic_uuid` 关联）、`pcbs`（通过 `board` 关联）、`panels`、`blockSymbols`、`simSchematics`、`simulations`（`docType: 8` 为 NGspice，`docType: 9` 为 SimulIDE）、`owner`。
- **关键存储约定**：
  1. 工程名、图页名、PCB 名、拼板名分别由目录名与文件名决定。
  2. **无独立工程库**：器件（`DEVICE`）、符号（`SYMBOL`）、封装（`FOOTPRINT`）按容器按需内嵌；导入工程时未被已放置元件引用的游离库数据会被忽略。
  3. 真彩图（`BLOB`）和字体（`FONT`）随引用文档保存，不单独拆文件；缩略图和工程预览树不存储在 `.eprj3` 中。

### 3.3 V3/V4 行式日志文法与最终一致性

1. **双层 JSON 行格式**：
   - `.esch2` / `.epcb2` / `.epan2` / `.ecfg` / `.evar` 均为按行组织的增量日志，每行由 `||` 分隔外层一致性元数据与内层原子键值对象：
     ```json
     {"type":"TYPE","id":"UUID","ticket":1}||{"key":"value"}|
     ```
   - **行尾 `|` 分隔符铁律**：**除文件最后一行外，每一行末尾必须带 `|`**；最后一行末尾不加 `|`。
   - 键名采用小驼峰（camelCase）；布尔值在通用规范中约定 `1`/`0`，部分实测记录中存在原生 `true`/`false`（详见第 3.5 节兼容规则）；颜色为 `"#RRGGBB"`（`""` 为全透明）。
2. **文档头（`DOCHEAD`）与文档类型**：
   - 每个内嵌文档由 `{"type":"DOCHEAD"}||{"docType":...,"client":"<16hex>","uuid":"<16|32hex>","updateTime":<ms>,"version":"<ms>","editVersion":"...","user":{}}| ` 开头（不带 `id`，V4 保存时外层可带 `ticket`）。
   - 字符串 `docType`：`PROJECT_CONFIG`、`BOARD`、`SCH`、`SCH_PAGE`、`PCB`、`PANEL`、`PANEL_LIB`、`SYMBOL`、`FOOTPRINT`、`DEVICE`、`BLOB`、`INSTANCE`、`SIMULATION`、`SIMULATION_SCH`、`VARIANT`、`COMPONENT_GROUP`、`COMPONENT_GROUP_DATA`。
   - 文档内 `META.docType` 数值枚举（典型）：`2` 普通符号、`8` 电源符号 / NGspice 仿真、`9` SimulIDE 仿真、`18` NetFlag 电源标识、`19` NetPort 网络端口。
3. **最终一致性（Eventual Consistency）**：
   - 所有增删改均以追加记录完成：相同 `(type, id)` 保留 `ticket` 更大者；`ticket` 相同则保留所属文档头 `client` 更小者。
   - **删除语义**：记录级删除将内层置为空字符串（`||""`）；整文档删除追加 `DELETE_DOC` 标识（克隆工程可压实清理已删记录）。
4. **真实 V4 客户端往返实测约束**（修正早期直观假设）：
   - **混合 `client` 属正常态**：客户端保存仅刷新被修改文档的 `client`/`version`/`updateTime`，未改动的内嵌文档保留原始作者哈希。
   - **仅要求同文档内 `(ticket, id)` 对唯一**：不同 `id` 可共享同一 `ticket`（如多条 `FONT` 同为 `ticket: 1`），且官方保存文件中大量存在倒序 `ticket`，不要求文件内单调递增。
   - **`CANVAS` 严格限定范围**：仅 `SCH_PAGE`、`SYMBOL`、`SIMULATION`、`PCB`、`FOOTPRINT`、`PANEL`、`PANEL_LIB` 7 类文档拥有 `CANVAS` 行，且原理图、PCB/封装、拼板三套 `CANVAS` 结构互不兼容；`DEVICE` / `SCH` / `CONFIG` / `BOARD` / `FONT` / `BLOB` 等文档**严禁写入 `CANVAS` 行**。
   - **单例固定 ID 约定**：`META`、`CANVAS` 省略或用类型名作 `id`；`NET` 的 `id` 为 `["NET","<name>"]`；`LAYER` 为 `["LAYER",<layerId>]`；`PAD_NET` 为 `["PAD_NET",<compId>,<padNum>,<padElemId>]`；`POURED` 为 `["POURED","<id>"]`；`RULE` 为 `["RULE",...]`；`FONT` 为完整字体参数数组。

### 3.4 容器文件组织与核心图元记录

- **容器文档排序铁律**：容器内先依次放置所有被引用的库文档（`SYMBOL` / `FOOTPRINT` / `DEVICE` 等），**最后一个 `DOCHEAD` 必须是主文档**（`.esch2` 中为 `SCH_PAGE`，`.epcb2` 中为 `PCB`，`.epan2` 中为 `PANEL`）。
- **`.esch2`（原理图页）核心结构**：
  - `META` → A4 图框元件（`1170×825` 图纸单位，`origin` 在左下角）→ 普通元件块（`COMPONENT` + `Symbol`/`Device`/`Unique ID`/`Name`/`Designator`/`DeviceName`/`Devices`/`Footprints`/`Symbols` 等 `ATTR`）
  - **特殊器件（电源标识 `docType:18` 与网络端口 `docType:19`）**：没有专用 `PORT` 记录类型，本质仍是 `COMPONENT`，但其 `attrs.DeviceName` 为 `null`，网络名通过独立 `Name` 与 `Global Net Name` 两条 `ATTR` 表达。
  - **导线块**：`WIRE` + 线段 `LINE`（`LINE.lineGroup` 指向 `WIRE.id`）+ 命名网络的 `NET` `ATTR`（`parentId` 指向 `WIRE.id`；无网络名导线可省去 `NET` `ATTR`；标签文本坐标/角度记录在同一条 `NET` `ATTR` 上）。
  - **非电气注释图元**：`TEXT`、`RECT`、`POLY`、`CIRCLE`、`ELLIPSE`、`ARC`（3 点式：起点、经过参考点 `referX/referY`、终点）、`BEZIER`。
- **`.epcb2`（PCB）核心结构**（必须严格保持节序）：
  1. `META` → `LAYER` 定义（`1` Top、`2` Bottom……）
  2. **强制空网络** `{"type":"NET","id":"[\"NET\",\"\"]"}||{}|`（不可缺失）
  3. 命名 `NET` 列表（**必须全部位于第一条 `PAD_NET` 之前**，且后续 `LINE`/`VIA`/`POUR` 引用的网络名必须已有对应 `NET` 记录）
  4. `BOARD_OUTLINE` `POLY`（`layerId: 11`）
  5. 元件块：`COMPONENT`（使用 `angle` 而非 `rotation`，`zIndex: -1`，含 `Unique ID` `gge<N>`、`3D Model`、`3D Model Transform`、`pinSwap`/`pinSwapInfo`、`footprintPrimitives`）+ `PAD_NET` + 属性 `ATTR`
  6. 铜箔与丝印图形：`LINE`（走线）、`VIA`（过孔，需同时具 `holeDiameter` 与 `viaDiameter`）、`ARC`、`POLY`、`POUR`（铺铜边界，需客户端计算生成 `POURED` 实心铜皮）、`FILL`、`REGION`（禁布/规则区域，推荐用字符串数组 `prohibitType` 如 `["COPPER","TRACK"]`）、`STRING`（文字）。

### 3.5 坐标、单位、路径编码、层 ID 与高频工程陷阱

| 维度 | 核心规范与实测工程陷阱（必避） |
| :--- | :--- |
| **坐标系与单位** | 原理图（`SCH_PAGE`/`SYMBOL`）：**`1 单位 = 10 mil`（`0.01 inch`），Y 轴向上**；PCB 与封装（`PCB`/`FOOTPRINT`）：**`1 单位 = 1 mil`（`1 mm = 39.37 mil`），Y 轴向上**。**`CANVAS.unit` 仅影响界面显示，绝不缩放数据**（即使 `unit:"mm"`，封装内部坐标依然是 `mil`）。角度统一逆时针为正（度）。 |
| **`yAxisDirection`** | `down` 为编辑器内部/云端坐标；本地文件落盘时通过全坐标 Y 翻转成 Y-up（组件 y 常为负值）。官方示例通常省略该字段而直接存 Y-up 坐标。 |
| **路径编码（`POLY`/`BOARD`/`POUR`/`REGION`/`FILL`）** | ① 折线：`[x0, y0, "L", x1, y1, ..., x0, y0]`（首尾闭合）；② 矩形：`["R", x, y, w, h, 0, 0]`，**`(x, y)` 是左上角（min-x / max-y）且 `h` 向 `-y` 延伸**（覆盖 `x..x+w`、`y-h..y`），极易画反！③ 圆：`["CIRCLE", cx, cy, r(, isCCW)]`；④ 复杂多边形与 `BOARD`/`POUR`/`REGION`/`FPC_FILL`/`FONT`/`FILL` 须使用二维嵌套 `any[][]`（首环顺时针外框，后续逆时针挖空）。 |
| **旋转中心差异** | `RECT` 绕角点 1（`dotX1/dotY1`）旋转；`TEXT` 绕文本锚点；`COMPONENT` 绕放置原点；`BUSENTRY` 绕端点。 |
| **核心层 ID** | `1` Top Copper、`2` Bottom Copper、`3` Top Silk、`4` Bottom Silk、`11` Board Outline、`12` Multi（通孔多层焊盘）、`15+` 内电/内信号层、`48` Courtyard/Body。层数上限：内层 `<=32`、自定义层 `<=30`、基板层 `<=31`。 |
| **`null` vs `0` 规则继承** | PCB `PAD`/`VIA` 的阻焊外扩（`topSolderExpansion`/`bottomSolderExpansion`）、热焊盘连接方式等字段中，**`null` 表示“跟随设计规则”**；若误填 `0` 会静默覆盖为 0 间距。 |
| **SMD 焊盘孔与底层文字** | 实测存档中 SMD 焊盘 `hole` 常写作零尺寸对象 `{"holeType":"ROUND","width":0,"height":0}`（而非仅 `null`）；底层（layer 2/4）`STRING` 必须将 `mirror` 置 `true`。 |
| **`groupId` 与 `fontWeight` 差异** | 未分组的 `groupId` 在原理图是空字符串 `""`，在实测 PCB 记录中是数字 `0`（非文档所写的 `"0"`）；`fontWeight`/`italic` 实测常出现 `0`/`1`，解析应兼容数字与布尔。 |
| **`ATTR.parentId` 合法形态** | ① 同文档记录 ID；② 同文件内兄弟嵌入库文档元素 ID；③ `NO_CONNECT` 的实例路径 ID（`eNNNN-eNN` / `eNNNN-ieNNNN`）。 |
| **跨文档同名图元校验歧义** | `SCH_PAGE` 的 `LINE`（导线）与 `PCB` 的 `LINE`（铜线）同名但 Schema 完全不同！调用 `easyeda-format-skill/validate.js` 时必须使用前缀 `PCB_LINE` 或 `--doc PCB`（且未知类型会静默透传）。 |
| **废弃与无 Schema 记录** | `PROP`、`SHELLCUT`、`SHELL.strokeWidth` 已在格式中废弃移除；`NetFlag (18)` 与 `NetPort (19)` 在 `easyeda-format-skill` 中尚无 Schema 与示例，必须以真实客户端导出的 `.eprj3` 样本为准。 |

### 3.6 离线五道校验门禁与客户端复核边界

参考 `easyeda-eprj3-skill`，离线静态工具链可在无 GUI 环境下执行五道独立门禁与双视图网表审计：

1. **格式门禁（`validate`）**：索引结构、`.ecfg`/`.evar` 存在性、同文档 `(ticket, id)` 唯一性、无孤立 `||` 坏 JSON、`Device`/`Symbol`/`Footprint` 引用完整性、`LINE↔WIRE`、`PAD_NET↔NET↔COMPONENT` 闭环。
2. **电气门禁（`erc`：`E001–E008`, `W001–W003`）**：未连线引脚（`NC`/`DNC` 除外）、单脚悬空网络、生成网表 vs 设计意图逐脚差异（`E003`）、重名位号、原理图/PCB 缺失器件、自动命名网络（`N$…`）、已声明方向的输出脚冲突（`E008`，未声明方向不覆盖）。
3. **原理图版面门禁（`lint-layout`：`L001–L010`）**：符号重叠、器件出功能框、非正交导线（`L003`）、导线穿符号本体（`L004`）、文本/网络标签遮挡、偏离 10 mil 栅格、悬空线端。
4. **PCB DRC/DFM 门禁（`drc`：`D001–D014`）**：铜皮间距、最小线宽、铜距板边/出板框、多焊盘网络全连通（`D004`，含穿孔/过孔跨层与铺铜覆盖）、最小钻孔（`D009` 默认 12 mil / 0.30 mm）、最小孔环（`D010` 默认 4 mil）、丝印压焊盘（`D011`）、锐角走线（`D012` `<45°`）、器件体旋转包围盒重叠/出框（`D013`/`D014`）。
5. **设计意图门禁（`intent`：`I001–I006`）+ 双视图网表审计（`netcheck` & `netlist --audit`）**：极性防反接（`+` 接 `GND` 检查，排除 `role: "shunt"` TVS）、电源去耦电容检查、差分对引脚平衡、阻容工程数值范围及分压比容差核算。

**本地离线检查与客户端必须复核的严格边界**：

| 本地离线脚本可验证 | 必须由嘉立创EDA客户端或专业工具复核（禁止宣称本地已通过） |
| :--- | :--- |
| 格式文法与引用闭环 | 真实客户端 DRC（含差分规则、阻抗规则、生产公差） |
| 原理图 ↔ PCB ↔ 设计意图逐脚网表一致 | 铺铜真实填充、死铜孤岛与安全间距（`rebuildCopperRegion`） |
| 简化 AABB 间距/板边/过孔几何/锐角/丝印压焊盘 | 回流路径连续性、参考平面分割、SI/PI/EMC、叠层阻抗 |
| 顶层元件包围盒重叠/出框 | 底层翻转器件与镜像焊盘坐标、3D 机械干涉、载流压降与热分析 |

---

## 4. 项目开发起点：双引擎融合架构与下一步建议

### 4.1 动态执行层与静态数据层互补矩阵

| 能力维度 | `JLCEDACli`（动态执行引擎） | `.eprj3`（静态数据引擎） |
| :--- | :--- | :--- |
| **运行依赖** | 需要桌面客户端 v4.1.70+（推荐 v4.1.118+）及图形/桥接环境 | 纯 JSON 与行式文本，零客户端依赖，可在任意 Linux 服务端高速运行 |
| **最强擅长** | 官方系统库/LCSC 实时检索、原理图 `SCH_Source*` 高速编辑、客户端网表导入 `importChanges`、铺铜填充重建、自动布线、截图、Gerber/BOM/坐标/STEP 导出、MCP 工具暴露 | Git 友好版本管理、高速度离线解析与语义 Diff、精准批量增量改写、五道静态门禁（ERC/Lint/DRC/Intent/Netlist Audit）、端到端回归评测 |
| **主要短板** | PCB Source 仍为 Alpha；受限于桌面环境与跨进程调用开销；900s `autoRouting` 限制 | 无内置官方器件库；不能独立完成铺铜填充、真实复杂 DRC、3D STEP 与制造文件导出 |

### 4.2 推荐分层架构与本仓库算力适配

结合本仓库“**本地轻量编辑（2v2G）+ 远端 `mayx`（16 线程 14 GiB Linux）重载执行**”的拓扑，推荐构建三层解耦架构：

1. **核心静态引擎层（在 `mayx` 运行全部重计算、单测与回归）**
   - 实现 `.eprj3` 目录装载器、V3/V4 行式日志读写器（严格维护 `||`、末行无 `|`、`(ticket, id)` 唯一性、Y-up 单位换算与 `"R"` 左上角锚点）。
   - 提供静态语义模型（`Project / Schematic / Sheet / PCB / Library`）、五道静态校验门禁、跨版本语义 Diff 与增量 Patch 能力。
2. **动态 CLI / MCP 桥接层（按需对接桌面端 `lceda-pro`）**
   - 封装跨平台 CLI 探测、版本门禁检查、会话生命周期管理（强制 `--destroy` 清理 CLI 会话）、`SCH_Source*` 异步调用与四大等待屏障。
   - 若桌面端运行在其他宿主机（如 Windows 工作机）而引擎运行在 Linux，可通过 `lceda-pro --mcp http --port ... --token ...` 或局域网/Tailscale 桥接打通工具链。
3. **验证与交付闭环层**
   - 离线阶段：静态校验 + ERC + Lint + DRC + Intent + 双视图网表审计。
   - 客户端阶段（若接入桌面端）：`format validate` → `sch_Drc.check` → `importChanges` / `rebuildCopperRegion` → 截图与制造文件（Gerber / BOM / CPL）核验。

### 4.3 下一步立项决策清单

以本文档为起点进入编码前，建议先明确 3 个核心项目决策：
1. **产品定位**：要开发通用 `.eprj3` 读写与校验 SDK/CLI、面向上层 AI 的 MCP/Agent 工具集（参考 `@jlceda/mcli`），还是面向特定硬件工作流（审查/Diff/自动生成）的专用系统？
2. **主力技术栈**：选择 **Node.js / TypeScript**（与官方 `easyeda-eprj3-skill`、`easyeda-format-skill`、`@jlceda/mcli` 及扩展 JS API 同构，可直接复用 JSON Schema / `ajv`）还是 **Python**（适合工程解析/科学计算/AI Agent 编排）？
3. **桌面客户端联动方式**：项目初期是否需要先跑通纯离线 `.eprj3` 引擎（完全在 `mayx` 开发测试），后续再通过 `lceda-pro --mcp http` 或本地 Windows 客户端对接真实桥接？
