# 里程碑 M2 验收报告（`@jlc/bridge` 无头桥接与 `@jlc/catalog` 黄金库/实库锁定器）

> 本文档依据 [开发计划](../development-plan.md) 第 4 节与第 6 节 M2 退出标准及 [里程碑验收规范](../../.agents/skills/milestone-acceptance/SKILL.md) 编制，记录 M2 全部源码与测试、20 条错误码 1:1 覆盖矩阵、`lceda-pro v4.1.123` 实测行为适配、`bench-01-usbc-ldo` 11 颗器件实库锁定结果及远端 `mayx` 全绿实测证据（已按公开仓库规范清洗主机名与绝对家目录路径）。

---

## 1. 验收结论摘要

- **里程碑范围**：M2（`packages/bridge` / `@jlc/bridge` 无头 `Xvfb` + `lceda-pro` 桥接与类型化 API；`packages/catalog` / `@jlc/catalog` V1 黄金常用库目录与立创实库引脚/包围盒锁定器）
- **验证节点**：远端 `mayx`（Node `v22.23.5` / pnpm `12.26.0` / Vitest `3.2.7` / `lceda-pro v4.1.123` `HALF_OFFLINE`）
- **综合状态**：**全部通过（`pnpm install --frozen-lockfile`、`pnpm -r build`、`pnpm -r typecheck`、`vitest run --reporter=verbose` 16 个测试文件 103 个用例 100% 通过；`pnpm test:unit` 14/14 101/101 通过；`pnpm test:e2e:bench01` 2/2 实库/实机端到端通过；20/20 错误码全覆盖；无任何残留 `lceda-pro`/`Xvfb` 进程）**
- **归档标签**：`m2-accepted`（分支 `main`，已验收归档）

---

## 2. 磁盘交付物清单

### 2.1 `@jlc/bridge`（`packages/bridge`）

| 模块 | 文件 | 职责摘要 |
| :--- | :--- | :--- |
| **包配置** | [`package.json`](../../packages/bridge/package.json)、[`tsconfig.json`](../../packages/bridge/tsconfig.json)、[`tsconfig.typecheck.json`](../../packages/bridge/tsconfig.typecheck.json) | `@jlc/bridge` 工作区包声明（依赖 `@jlc/ir`、`zod`）、严格 `NodeNext` 构建与类型检查 |
| **错误体系** | [`errors.ts`](../../packages/bridge/src/errors.ts) | 导出 `BRIDGE_ERROR_CODES`（15 个强类型错误码）与 `BridgeError` |
| **CLI 只读探测** | [`detector.ts`](../../packages/bridge/src/detector.ts) | `detectCli`、`parseCliVersion`、`compareSemver`、`evaluateDetectedEditions`（`>= 4.1.118` 版本门禁与 `lceda`/`easyeda` 双发行版歧义拒绝）、`assertSupportedMode` |
| **命令执行器** | [`runner.ts`](../../packages/bridge/src/runner.ts) | `CliRunner`（无 Shell `spawn`、严格分离 `stdout` 与 Electron GPU `stderr` 噪声、`--code-file` 临时脚本与 `finally` 清理）、`parseCliEnvelope`、`assertInnerSourceResult`、`assertFormatValidateResult` |
| **无头守护管理器** | [`daemon.ts`](../../packages/bridge/src/daemon.ts) | `HeadlessBridgeDaemon`（独占文件锁防并发竞态 + 死进程陈旧锁自动清理、空闲 X11 显示号分配、按需托管 `Xvfb` + `lceda-pro --owner --disable-gpu --gtk-version=3`、空闲回收、`stop` + `-pgid` 零残留清理） |
| **会话隔离** | [`session.ts`](../../packages/bridge/src/session.ts) | `listSessions`、`openSession`、`closeSession`、`abortSession`、`withSession`（`finally` 必然 `--destroy`；`USER_SESSION_PROTECTED` 严禁触碰 `origin: "user"` 会话） |
| **类型化 API 封装** | [`format.ts`](../../packages/bridge/src/api/format.ts)、[`project.ts`](../../packages/bridge/src/api/project.ts)、[`library.ts`](../../packages/bridge/src/api/library.ts)、[`sch.ts`](../../packages/bridge/src/api/sch.ts)、[`pcb.ts`](../../packages/bridge/src/api/pcb.ts) | `format validate` 门禁、`createEprj3Project`（`createProject` → `openProject` → 无参 `createBoard`）、`LIB_Device`/`LIB_Symbol`/`LIB_Footprint`（含 `batchSearchDevices` 自动降级 `search`）、`SCH_Source*` 内层校验、`PCB_Drc.checkDetailed` `INCOMPLETE_RESULT` 硬拒绝 |
| **门面与导出** | [`bridge.ts`](../../packages/bridge/src/bridge.ts)、[`index.ts`](../../packages/bridge/src/index.ts) | `LcedaBridge` 一站式门面与统一包导出 |

### 2.2 `@jlc/catalog`（`packages/catalog`）与根配置

| 模块 | 文件 | 职责摘要 |
| :--- | :--- | :--- |
| **包配置** | [`package.json`](../../packages/catalog/package.json)、[`tsconfig.json`](../../packages/catalog/tsconfig.json)、[`tsconfig.typecheck.json`](../../packages/catalog/tsconfig.typecheck.json) | `@jlc/catalog` 工作区包声明（依赖 `@jlc/ir`、`@jlc/bridge`、`zod`） |
| **V1 黄金目录** | [`golden-basic-parts.json`](../../packages/catalog/data/golden-basic-parts.json) | 20 条实测立创 C 编号常用器件（覆盖 `bench-01-usbc-ldo` 全部 8 种角色及常见阻容/LED/排针），**严格不含任何静态引脚表或包围盒** |
| **错误与目录装载** | [`errors.ts`](../../packages/catalog/src/errors.ts)、[`catalog.ts`](../../packages/catalog/src/catalog.ts) | `CATALOG_ERROR_CODES`（5 个错误码）、`GoldenCatalogSchema.strict()`（校验拒收静态 `pins`/`footprintBboxMil`）、`matchGoldenPart` |
| **实库引脚锁定器** | [`resolver.ts`](../../packages/catalog/src/resolver.ts)、[`index.ts`](../../packages/catalog/src/index.ts) | `resolvePartByLcscId`、`resolveRequirement`、`resolveBomFromSpec`、`selectBestLiveCandidate`（过滤 `C99xxxxxxx` 与停产料并优先 `Basic Part`）、输出不可变 `BomLock` 绑定 `specSha256` |
| **测试与工作区配置** | [`package.json`](../../package.json)、[`vitest.config.ts`](../../vitest.config.ts)、[`pnpm-lock.yaml`](../../pnpm-lock.yaml) | 新增 `test:unit` / `test:e2e:bench01` 脚本与 E2E 超时配置，锁文件已拉回本地并冻结通过 |

---

## 3. 错误码覆盖矩阵（20/20）与实测运行时发现

经源码枚举校验：`BRIDGE_ERROR_CODES`（15 条）+ `CATALOG_ERROR_CODES`（5 条）共 **20** 条，测试覆盖缺失数为 **0**（`Missing in tests: []`）。

### 3.1 `@jlc/bridge` 错误码（15/15）

| 错误码 | 触发边界与语义 | 直接测试文件与断言用例 |
| :--- | :--- | :--- |
| `CLI_NOT_FOUND` | 未发现可执行文件或显式路径不存在 | [`detector-runner.test.ts`](../../packages/bridge/test/detector-runner.test.ts) — `throws CLI_NOT_FOUND, CLI_AMBIGUOUS_EDITION, and CLI_VERSION_TOO_OLD appropriately` |
| `CLI_AMBIGUOUS_EDITION` | 同机并存 `lceda-pro` 与 `easyeda-pro` 且未指定偏好发行版 | [`detector-runner.test.ts`](../../packages/bridge/test/detector-runner.test.ts) — 同上 |
| `CLI_VERSION_TOO_OLD` | 客户端版本低于 `4.1.118` | [`detector-runner.test.ts`](../../packages/bridge/test/detector-runner.test.ts) — 同上 |
| `CLI_MODE_UNSUPPORTED` | `ONLINE` 模式或不在允许列表的运行模式 | [`detector-runner.test.ts`](../../packages/bridge/test/detector-runner.test.ts) — `assertSupportedMode accepts HALF_OFFLINE/OFFLINE and throws CLI_MODE_UNSUPPORTED for ONLINE` |
| `RUNNER_SPAWN_ERROR` | CLI 进程无法拉起或运行超时强杀 | [`detector-runner.test.ts`](../../packages/bridge/test/detector-runner.test.ts) — `throws RUNNER_SPAWN_ERROR when executable is missing or times out` |
| `RUNNER_INVALID_JSON` | `stdout` 为空、非 JSON 或非信封结构（与 `stderr` 隔离） | [`detector-runner.test.ts`](../../packages/bridge/test/detector-runner.test.ts) — `isolates Chromium stderr GPU noise and detects RUNNER_INVALID_JSON and CLI_ENVELOPE_ERROR` |
| `CLI_ENVELOPE_ERROR` | 外层 CLI 信封返回 `{ ok: false, error }` | [`detector-runner.test.ts`](../../packages/bridge/test/detector-runner.test.ts) — 同上 |
| `INNER_SOURCE_ERROR` | `SCH_Source*` 内层返回 `{ ok: false, error }` 或格式畸形 | [`detector-runner.test.ts`](../../packages/bridge/test/detector-runner.test.ts) — `enforces INNER_SOURCE_ERROR and FORMAT_VALIDATE_FAILED on nested envelopes` |
| `FORMAT_VALIDATE_FAILED` | `format validate` 虽外层 `ok:true` 但内层 `value.ok:false` | [`detector-runner.test.ts`](../../packages/bridge/test/detector-runner.test.ts) — 同上 |
| `USER_SESSION_PROTECTED` | `closeSession` / `abortSession` 严禁操作 `origin: "user"` 会话 | [`session-api.test.ts`](../../packages/bridge/test/session-api.test.ts) — `protects origin="user" sessions (USER_SESSION_PROTECTED) on closeSession and abortSession` |
| `SESSION_OPEN_FAILED` | `open` 未返回有效 `sessionId` | [`session-api.test.ts`](../../packages/bridge/test/session-api.test.ts) — `throws SESSION_OPEN_FAILED on missing sessionId and always destroys session in withSession` |
| `DAEMON_LOCK_TIMEOUT` | 并发活进程持有独占锁超时（含死 PID 陈旧锁自动回收） | [`session-api.test.ts`](../../packages/bridge/test/session-api.test.ts) — `handles DAEMON_LOCK_TIMEOUT for live PID lock and recovers stale dead PID lock` |
| `DAEMON_START_FAILED` | `Xvfb` 或 `lceda-pro --owner` 异常早退/超时并回滚锁与进程 | [`session-api.test.ts`](../../packages/bridge/test/session-api.test.ts) — `throws DAEMON_START_FAILED when Xvfb or owner process exits prematurely` |
| `DRC_INCOMPLETE_RESULT` | `PCB_Drc.checkDetailed()` 抛 `INCOMPLETE_RESULT` 绝不误判通过 | [`session-api.test.ts`](../../packages/bridge/test/session-api.test.ts) — `rejects INCOMPLETE_RESULT with DRC_INCOMPLETE_RESULT and wraps API_OPERATION_FAILED cleanly` |
| `API_OPERATION_FAILED` | 工程/同步/保存/一致屏障等底层 API 返回 `false` 或空结果 | [`session-api.test.ts`](../../packages/bridge/test/session-api.test.ts) — 同上；及 [`bridge.e2e.test.ts`](../../packages/bridge/test/bridge.e2e.test.ts) |

### 3.2 `@jlc/catalog` 错误码（5/5）

| 错误码 | 触发边界与语义 | 直接测试文件与断言用例 |
| :--- | :--- | :--- |
| `CATALOG_INVALID_DATA` | 黄金目录缺失、坏 JSON 或夹带静态 `pins` 等违禁字段 | [`catalog-resolver.test.ts`](../../packages/catalog/test/catalog-resolver.test.ts) — `rejects malformed catalog or static pinouts with CATALOG_INVALID_DATA` |
| `PART_NOT_FOUND` | 指定 LCSC C 编号或实库搜索均未命中合法器件 | [`catalog-resolver.test.ts`](../../packages/catalog/test/catalog-resolver.test.ts) — `covers PART_NOT_FOUND, PART_MISSING_GEOMETRY, PART_DISCONTINUED, and BOM_LOCK_INVALID` |
| `PART_MISSING_GEOMETRY` | 缺失符号/封装 UUID、空引脚列表或非法包围盒 | [`catalog-resolver.test.ts`](../../packages/catalog/test/catalog-resolver.test.ts) — 同上 |
| `PART_DISCONTINUED` | 立创名含 `停产` / `discontinued` / `obsolete` 的废料 | [`catalog-resolver.test.ts`](../../packages/catalog/test/catalog-resolver.test.ts) — 同上 |
| `BOM_LOCK_INVALID` | 组装产物无法通过 `BomLockSchema` 强校验（如空 BOM） | [`catalog-resolver.test.ts`](../../packages/catalog/test/catalog-resolver.test.ts) — 同上 |

### 3.3 对齐 `lceda-pro v4.1.123` 实机探测的架构修正

1. **工程创建后需显式打开且无参 `createBoard()` 避免游离文档**：无头裸窗口调用 `createProject` 后，必须在前端调 `openProject(projectUuid)` 切换上下文；初始无板时直接调用无参 `createBoard()` 可一次生成干净的 `Schematic1`/`PCB1`/`Board1` 关联组（避免游离重名 `Schematic1_1`/`PCB2`）。
2. **`batchSearchDevices` 在匿名半离线模式降级至 `search`**：`v4.1.123` `HALF_OFFLINE` 下 `batchSearchDevices` 会抛出 `unexpected batch-search response shape: "result.lists" is not an array`，`@jlc/bridge` 已内置透明降级至逐词 `LIB_Device.search`（并在冷启动 `DOCUMENT_NOT_READY` 窗口自动重试）。
3. **`.eprj3` 文件夹工程的 `deleteProject` 实测语义**：实测确认 `DMT_Project.deleteProject` 在 `HALF_OFFLINE` 本地文件夹工程上统一返回 `false`；端到端测试采用先销毁编辑器会话再通过 `rmSync` 清理临时文件夹确保磁盘零残留。

---

## 4. `bench-01-usbc-ldo` 实库锁定实测快照（8 类器件 / 11 颗，真实几何）

输入 [`benchmarks/bench-01-usbc-ldo/spec.yaml`](../../benchmarks/bench-01-usbc-ldo/spec.yaml)（`specSha256: 59d5b00bc352873119f285c30bdc1c3e0a410e65840d07a97b8683f481aa3ab6`），经 `mayx` 实机 `lceda-pro v4.1.123` 实时拉取符号引脚几何与封装包围盒（单位：`mil`）：

| Role (`spec.yaml`) | 数量 | `partKey` | 立创编号 | JLCPCB 等级 | MPN | 实测引脚数及样本 (`number:name`) | 实测封装包围盒 (`mil`: `[minX, minY]..[maxX, maxY]`) |
| :--- | :---: | :--- | :--- | :--- | :--- | :--- | :--- |
| `usbc_receptacle` | 1 | `usbc-16p` | `C2765186` | `extended` | `TYPE-C 16PIN 2MD(073)` | 14 脚（`A1B12:GND`, `A4B9:VBUS`, `B8:SBU2`, `A5:CC1`, `B7:Dn2`, `A6:Dp1`…） | `[-193.90, -200.87]..[193.90, 115.16]` |
| `cc_pulldown_resistor` | 2 | `res-5k1-0603` | `C23186` | `basic` | `0603WAF5101T5E` | 2 脚（`2:2`, `1:1`） | `[-57.53, -29.01]..[57.53, 29.01]` |
| `ldo_3v3` | 1 | `ldo-ams1117-3v3` | `C6186` | `basic` | `AMS1117-3.3` | 4 脚（`1:GND`, `2:VOUT`, `3:VIN`, `4:VOUT`） | `[-162.99, -133.95]..[198.88, 133.95]` |
| `bulk_cap_10uf` | 2 | `cap-10uf-0805` | `C15850` | `basic` | `CL21A106KAYNNNE` | 2 脚（`2:2`, `1:1`） | `[-80.31, -38.58]..[80.31, 38.58]` |
| `decouple_cap_100nf` | 2 | `cap-100nf-0603` | `C14663` | `basic` | `CC0603KRX7R9BB104` | 2 脚（`1:1`, `2:2`） | `[-59.72, -32.95]..[59.73, 32.96]` |
| `pwr_led_green` | 1 | `led-green-0603` | `C12624` | `extended` | `KT-0603G` | 2 脚（`2:A`, `1:K`） | `[-61.60, -32.32]..[57.70, 32.74]` |
| `led_resistor_1k` | 1 | `res-1k-0603` | `C21190` | `basic` | `0603WAF1001T5E` | 2 脚（`2:2`, `1:1`） | `[-57.53, -29.01]..[57.53, 29.01]` |
| `output_header_4p` | 1 | `hdr-1x4-254` | `C124378` | `extended` | `B-2100S04P-A110` | 4 脚（`1:1`, `2:2`, `3:3`, `4:4`） | `[-205, -55]..[205, 55]` |

---

## 5. `mayx` 复验命令与实测输出留存

### 5.1 全量构建、类型检查与全套逐用例测试（16 文件 103 用例）

```bash
./scripts/mayx.sh run "pnpm install --frozen-lockfile && pnpm -r build && pnpm -r typecheck && pnpm exec vitest run --reporter=verbose"
```
退出码：`0`。实测输出（已脱敏）：
```text
✓ Lockfile passes supply-chain policies
· Lockfile is up to date, resolution step is skipped

Done in 28ms using pnpm v12.26.0
packages/ir build$ tsc -p tsconfig.json
packages/ir build: Done
packages/bridge build$ tsc -p tsconfig.json
packages/eprj3 build$ tsc -p tsconfig.json
packages/bridge build: Done
packages/catalog build$ tsc -p tsconfig.json
packages/eprj3 build: Done
packages/catalog build: Done
packages/ir typecheck$ tsc -p tsconfig.typecheck.json
packages/ir typecheck: Done
packages/bridge typecheck$ tsc -p tsconfig.typecheck.json
packages/eprj3 typecheck$ tsc -p tsconfig.typecheck.json
packages/bridge typecheck: Done
packages/catalog typecheck$ tsc -p tsconfig.typecheck.json
packages/eprj3 typecheck: Done
packages/catalog typecheck: Done

 RUN  v3.2.7 ~/jlc

 ✓ packages/eprj3/test/real-sample.test.ts > real lceda-pro v4.1.123 exported .eprj3 fixture > loads the real client fixture cleanly and passes G1 format gate 16ms
 ✓ packages/eprj3/test/real-sample.test.ts > real lceda-pro v4.1.123 exported .eprj3 fixture > round-trips every embedded real container without delimiter or parse defects 13ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > converts between mm, mil, and schematic units accurately 2ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > snaps values to grid and guards invalid grid steps 1ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > computes identical SHA-256 regardless of object key order while preserving arrays 1ms
 ✓ packages/ir/test/units-io.test.ts > units and deterministic IO helpers > hashes and parses JSON files on disk 5ms
 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > parses JLCEDA Pro and EasyEDA Pro CLI headers and compares semver cleanly 3ms
 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > throws CLI_NOT_FOUND, CLI_AMBIGUOUS_EDITION, and CLI_VERSION_TOO_OLD appropriately 3ms
 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > assertSupportedMode accepts HALF_OFFLINE/OFFLINE and throws CLI_MODE_UNSUPPORTED for ONLINE 0ms
 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > isolates Chromium stderr GPU noise and detects RUNNER_INVALID_JSON and CLI_ENVELOPE_ERROR 1ms
 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > throws RUNNER_SPAWN_ERROR when executable is missing or times out 108ms
 ✓ packages/bridge/test/detector-runner.test.ts > @jlc/bridge detector and runner > enforces INNER_SOURCE_ERROR and FORMAT_VALIDATE_FAILED on nested envelopes 1ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > validates wish.yaml and spec.yaml and passes all V1 guardrails 27ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > populates default manufacturing rules when omitted 1ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G001: rejects non-2-layer boards 10ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G002: rejects >40 components via estimate or BOM sum 14ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G003: rejects AC mains designs 11ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G004: rejects >48V DC on spec or power rails 36ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > loads on-disk bench-01 IR files, verifies SHA-256 chain, and passes all validators 30ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom catches component and block rule violations (CIRCUIT_TOO_MANY_COMPONENTS, DUPLICATE_REF, UNKNOWN_BLOCK_ID, UNKNOWN_PART_KEY) 10ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom catches net and pin rule violations (DUPLICATE_NET_NAME, UNKNOWN_NET_COMPONENT, HALLUCINATED_PIN, PIN_MULTI_NET, DUPLICATE_NET_ENDPOINT) 12ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom catches noConnect rule violations (UNKNOWN_NC_COMPONENT, HALLUCINATED_NC_PIN, NC_PIN_CONNECTED) 17ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validateCircuitAgainstBom validates all 5 DesignIntentRule kinds (positive & negative: UNKNOWN_INTENT_REF, UNKNOWN_INTENT_NET, HALLUCINATED_INTENT_PIN) 13ms
 ✓ packages/ir/test/validators.test.ts > on-disk bench-01 fixtures & cross-stage IR validators > validatePcbAgainstCircuit catches all 8 PCB rule violations 14ms
 ✓ packages/eprj3/test/netlist-diff.test.ts > 3-way netlist audit, semantic diff, and full offline suite > passes all 5 offline gates and 3-way netlist audit under 500ms on clean bench-01 project 71ms
 ✓ packages/eprj3/test/netlist-diff.test.ts > 3-way netlist audit, semantic diff, and full offline suite > reports all 5 netlist diff statuses (missing_in_sch, extra_in_sch, missing_in_pcb, extra_in_pcb, mismatch) 26ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > passes cleanly on valid bench-01 project + CircuitIR and supports shunt TVS allowShunt=true 36ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I001: detects reversed polarity when anode is tied to GND (allowShunt omitted) 18ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I002: detects missing power rail decoupling capacitor 14ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I003: detects shared/missing/wrong-value USB-C CC pulldown resistors 18ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I004: detects LED without series current-limiting resistor 8ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "ac_mains" 6ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "high_voltage_isolation" 6ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "rf_antenna" 9ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "bga" 16ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "high_speed_length_match" 11ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G005: rejects forbidden feature tag "impedance_controlled_diff_pair" 7ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G006: rejects out-of-range board dimensions 14ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G007: rejects manufacturing rules below JLCPCB 2-layer minimums 31ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > G008: requires at least one ground power rail 6ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > passes with 0 errors and 0 warnings on clean bench-01 project + CircuitIR 32ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E001: detects unconnected pin without No-Connect marker 11ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E002: detects single-pin dangling net 11ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E003: detects schematic netlist mismatch vs CircuitIR 12ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E004: detects duplicate schematic component designator 9ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E005 & E006: detects SCH-missing-in-PCB and PCB-missing-in-SCH components 12ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E007: detects conflicting net labels merged onto the same electrical wire node 11ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > passes with 0 violations on valid synthetic bench-01 PCB 54ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D001: detects same-layer copper clearance violation between different nets 22ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D002: detects track width below minimum 15ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > passes cleanly on valid synthetic bench-01 schematic 50ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L001: detects overlapping component symbol bodies 17ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L002: detects component outside sheet frame or straddling functional box 15ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L003: detects non-orthogonal schematic wire segment 15ms
 ✓ packages/ir/test/guardrails.test.ts > bench-01-usbc-ldo fixtures & V1 guardrails > W001: warns when BOM count sum differs from estimatedComponentCount 6ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > passes cleanly on valid synthetic bench-01 .eprj3 project 38ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT001: detects invalid or missing .eprj3 manifest 22ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT002: detects missing referenced .esch2/.ecfg/.epcb2 file 14ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT003: detects malformed JSON, missing ||, or record before DOCHEAD 21ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT004: detects missing or spurious trailing pipe delimiter 11ms
 ✓ packages/eprj3/test/netlist-diff.test.ts > 3-way netlist audit, semantic diff, and full offline suite > computes semantic diff across schematic and PCB snapshots 38ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I005: detects missing or out-of-range resistor/capacitor values 16ms
 ✓ packages/eprj3/test/intent-gate.test.ts > G5 Design Intent Gate (I001–I006) > I006: validates voltage_divider positively and catches wrong ratio/tolerance 13ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > E008: detects multiple declared output pins driving the same net 14ms
 ✓ packages/eprj3/test/erc-gate.test.ts > G2 Electrical Rules Check (E001–E008, W001–W003) > W001, W002, W003: emits expected ERC warnings without failing ok 13ms
 ✓ packages/catalog/test/catalog-resolver.test.ts > @jlc/catalog Golden Catalog and live resolver > loads real golden-basic-parts.json without static pinouts and matches all 8 bench-01 roles 36ms
 ✓ packages/catalog/test/catalog-resolver.test.ts > @jlc/catalog Golden Catalog and live resolver > rejects malformed catalog or static pinouts with CATALOG_INVALID_DATA 2ms
 ✓ packages/catalog/test/catalog-resolver.test.ts > @jlc/catalog Golden Catalog and live resolver > covers PART_NOT_FOUND, PART_MISSING_GEOMETRY, PART_DISCONTINUED, and BOM_LOCK_INVALID 15ms
 ✓ packages/catalog/test/catalog-resolver.test.ts > @jlc/catalog Golden Catalog and live resolver > filters C99 community pseudo-parts, prefers Basic over Extended, and resolves all 3 sources 2ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L004: detects schematic wire crossing through component symbol body 12ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L005: detects zero-length wire segment 10ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L006 & L007: detects text/netLabel overlap with another label and with symbol body 11ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L008: detects off-grid component origin and wire endpoint 12ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L009: detects dangling wire endpoint 14ms
 ✓ packages/eprj3/test/layout-lint-gate.test.ts > G3 Schematic Layout Lint Gate (L001–L010) > L010: detects overlapping collinear redundant wire segments 12ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT005: detects duplicate (ticket, id) within the same embedded doc 7ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT006: detects main document not placed last in container 21ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT007: detects forbidden CANVAS row in DEVICE or SCH doc 9ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT008: detects broken Symbol/Device/Footprint reference 18ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT009: detects schematic LINE referencing missing WIRE group 10ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT010: detects populated PCB missing mandatory empty net ["NET",""] 7ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT011: detects named NET declared after PAD_NET 8ms
 ✓ packages/eprj3/test/format-gate.test.ts > G1 Format Gate (FMT001–FMT012) > FMT012: detects PAD_NET/LINE referencing missing COMPONENT or undeclared NET 10ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D003: detects copper too close to or outside board outline 19ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D004: detects disconnected multi-pad net (unrouted ratline / missing POURED bridge) 14ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D005: detects missing board outline 14ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D006: detects copper placed on inner layers exceeding 2-layer limit 20ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D007: detects explicit 0 solder mask expansion instead of null inheritance 22ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D008: detects bottom-layer string without mirror=true 13ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D009 & D010: detects drill diameter < 12 mil and annular ring < 4 mil 15ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > protects origin="user" sessions (USER_SESSION_PROTECTED) on closeSession and abortSession 5ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > throws SESSION_OPEN_FAILED on missing sessionId and always destroys session in withSession 2ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > handles DAEMON_LOCK_TIMEOUT for live PID lock and recovers stale dead PID lock 404ms
 ✓ packages/eprj3/test/line-log.test.ts > V3/V4 line-log parser and serializer > enforces eventual consistency (max ticket, min client tie-breaker, deletions, and mixed clients) 5ms
 ✓ packages/eprj3/test/line-log.test.ts > V3/V4 line-log parser and serializer > tracks DELETE_DOC documents and parses empty files gracefully 1ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > throws DAEMON_START_FAILED when Xvfb or owner process exits prematurely 1ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > rejects INCOMPLETE_RESULT with DRC_INCOMPLETE_RESULT and wraps API_OPERATION_FAILED cleanly 3ms
 ✓ packages/bridge/test/session-api.test.ts > @jlc/bridge session lifecycle, daemon guards, and PCB/API wrappers > falls back cleanly from batchSearchDevices to searchDevices on known v4.1.123 error 2ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D011: detects silkscreen overlapping exposed pad on matching side 19ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D012: detects acute trace corner < 45 degrees 14ms
 ✓ packages/eprj3/test/pcb-drc-gate.test.ts > G4 Offline PCB DRC/DFM Gate (D001–D014) > D013 & D014: detects PCB component courtyard overlap and out-of-board placement 17ms
 ✓ packages/catalog/test/catalog.e2e.test.ts > @jlc/catalog live E2E BOM resolution on mayx > locks all 11 instances (8 unique parts) of bench-01-usbc-ldo with real LCSC IDs and live geometry 28754ms
 ✓ packages/bridge/test/bridge.e2e.test.ts > @jlc/bridge live headless E2E on mayx > starts managed Xvfb+owner daemon, creates blank .eprj3 project, runs format validate, and tears down cleanly 44708ms

 Test Files  16 passed (16)
      Tests  103 passed (103)
   Start at  13:29:05
   Duration  45.35s
```

### 5.2 分层测试入口、错误码审计、进程清理与磁盘核查

- **纯单元测试（`./scripts/mayx.sh exec "pnpm test:unit"`）**：14 个文件 101/101 通过（耗时 `1.13s`，零 Electron 依赖）。
- **端到端无头实机测试（`./scripts/mayx.sh exec "pnpm test:e2e:bench01"`）**：2 个文件 2/2 通过（耗时 `44.62s`）。
- **错误码覆盖枚举**：`BRIDGE_ERROR_CODES` `15/15`（`Missing in tests: []`）、`CATALOG_ERROR_CODES` `5/5`（`Missing in tests: []`）。
- **无头 EDA 进程检查**：`pgrep -fa "lceda-pro|Xvfb" || echo "Lingering processes: NONE"` → `Lingering processes: NONE`。
- **双端磁盘巡检（`./scripts/mayx.sh df`）**：本机 `/` 49G（可用 `9.4G`，80%）；`mayx` `/` 22G（已用 `9.1G` / 可用 `12G`，44%；`~/jlc` `61M`）。
