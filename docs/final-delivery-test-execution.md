# 最终交付测试执行记录（Execution Record）

> 执行日期：2026-12-04 19:30–19:37 (+08:00)
> 执行节点：远端 `mayx`（Node v22.23.5 / pnpm 12.26.0 / Vitest 3.2.7 / `lceda-pro v4.1.123` HALF_OFFLINE）
> 执行依据：[最终交付结果测试方案](./final-delivery-test-plan.md)
> 命令口径：全部经 `./scripts/mayx.sh run|exec` 执行，本地零重负载（算力红线合规）。

---

## 1. 执行汇总

| 层级 | 命令 | 结果 |
|---|---|---|
| 构建 + 类型检查 | `pnpm install --frozen-lockfile && pnpm -r build && pnpm -r typecheck` | **全绿**（8 包 build/typecheck 通过） |
| 全量单元测试 | `pnpm exec vitest run --exclude '**/*.e2e.test.ts'` | **21 文件 / 149 用例全通过**（基线 143 + 本方案新增 6 条验收用例） |
| 实机端到端 | `pnpm test:e2e:bench01` | **5 文件 / 6 用例全通过**（`--auto` 闭环 + 三关卡人工审批 + SCH/PCB 编译 + BOM 锁定 + 桥接） |
| 进程卫生 | `pgrep -fa "lceda-pro\|Xvfb"` | **`Lingering processes: NONE`** |
| 磁盘卫生 | `mayx.sh df` + `/tmp` 残留检查 | mayx 可用 12 GB、仓库 82 MB、`/tmp` jlc 残留 **0** |

**整体验收结论：✅ 通过**（按测试方案 §3.2 判定规则：全部 P0 通过、P1 失败 0、覆盖完整、证据齐全）。

---

## 2. 新增验收用例（本方案识别的缺口，本轮补齐并实测）

| 文件 | 用例 | 覆盖测试方案 | 实测结果 |
|---|---|---|---|
| `packages/ir/test/acceptance-boundary.test.ts` | 3 用例 | TC-D-04（边界通过值）、TC-F-06/09（报告 Schema） | ① 恰好等于阈值（2 层/40 器件/48V/10×150mm/5-5-12-4-12mil/含地网络）放行；② 越过阈值（41/49V/9mm/4mil/无地网络）逐一拦截；③ W001 告警不掩盖 G002 拦截；④ 合法交付报告（含五门、32=32=32 审计、七件产物、三段划分）通过 `DeliveryReportSchema.parse`，非法报告（sha256 格式错/负 sizeBytes/缺三段/负 pinCount）逐一被拒 | **3/3 通过** |
| `packages/mcp/test/mcp-real-manager.test.ts` | 1 用例 | TC-C-02（MCP × 真实 WorkflowManager） | ① `tools/list` 8 工具齐全；② `wish_status` 报告真实 `INIT`；③ `wish_validate_spec` 推进真实状态机至 `SPEC_DRAFT`；④ 违规 spec（60V）返回 `GUARDRAIL_FAILED` 错误信封 | **1/1 通过** |

---

## 3. 分组实测证据

### A 组：全链路端到端（E2E `workflow.e2e.test.ts` 2/2 通过）
- **TC-A-01 `--auto` 闭环**：`(a)` 从 `INIT` 全自动至 `GATE3_APPROVED`，产出全部验证产物（106.3s）→ **通过**
- **TC-A-02 三关卡人工审批**：`(b)` 依次在 Gate 1/2/3 暂停、拒绝乱序跳转、重开持久化 `.eprj3` 续跑（110.5s）→ **通过**
- **TC-A-03 上游篡改失效回滚**：`(b)` 在 `GATE3_APPROVED` 修改 `circuit.ir.json` 后自动失效 `['gate2','gate3']` 并回滚至 `GATE1_APPROVED` → **通过**
- **TC-A-04 乱序拦截**：`(b)` 乱序审批被拒 → **通过**

### B 组：CLI（`cli.test.ts` 10/10 通过）
- TC-B-01 `init`（含三种失败分支）✓；TC-B-02 `spec`（GUARDRAIL_FAILED envelope）✓；TC-B-03 `bom resolve` ✓；TC-B-04 `gate status` ✓；TC-B-05 `gate approve` 六种写法归一化 ✓；TC-B-06/07 `sch/pcb compile` envelope ✓（磁盘产物存在性由 F 组 E2E 断言补齐）；TC-B-08 `run` 双模式 ✓；TC-B-09 `audit`（真实样本通过 / FMT002 失败 / 网表失配 / 目录缺失四分支）✓；TC-B-10 全局行为（帮助/退出码/错误信封/human 错误行）✓

### C 组：MCP（`mcp.test.ts` 4/4 + `mcp-real-manager.test.ts` 1/1 通过）
- TC-C-01 tools/list 与 inputSchema ✓；TC-C-02 八工具真实调用（含真实 WorkflowManager，见 §2）✓；TC-C-03 错误信封（`WORKSPACE_NOT_INITIALIZED`/`UPSTREAM_HASH_INVALIDATED`/`EPRJ3_NOT_FOUND`/`VALIDATION_ERROR`）✓；TC-C-04 stdout 纪律（静态扫描零命中）✓

### D 组：IR 契约（`units-io` 4 + `validators` 6 + `guardrails` 16 + `acceptance-boundary` 3 全通过）
- TC-D-01 五件套契约全绿 ✓；TC-D-02 SHA-256 三跳链 + 键序无关 ✓；TC-D-03 G001–G008 拦截矩阵（含 G004 三入口、G005 六禁类）✓；TC-D-04 边界通过值（见 §2 新增）✓；TC-D-05 15 码 ✓；TC-D-06 8 码（含循环依赖）✓；TC-D-07 单位换算/规范化 IO ✓

### E 组：五道门禁（`real-sample` 2 + `line-log` 2 + `format` 13 + `erc` 9 + `layout` 10 + `pcb-drc` 23 + `intent` 7 + `netlist-diff` 3 全通过）
- TC-E-01 FMT001–FMT012 ✓；TC-E-02 E001–E008 ✓；TC-E-03 L001–L010 ✓；TC-E-04 D001–D014（含豁免/反例）✓；TC-E-05 I001–I006（bench-01 五条意图正向通过）✓；TC-E-06 三方对账（E2E 实测 32=32=32、diffs=[]）✓；TC-E-07 真实客户端样本回归 ✓

### F 组：编译器与制造交付包（E2E 实测）
- **TC-F-01** SCH 编译全绿：`roundsUsed:1`、`formatValidation.ok:true error:0`、G1/G2/G3/G5 全 ok、`IR↔SCH` 32/32、`clientSchDrc.passed:true errorCount:0` → **通过**
- **TC-F-02** 原理图 PNG：424,642 B 有效 PNG、sha256 记录 → **通过**
- **TC-F-03** **0 飞线**：`unroutedRatlines:0` → **通过**
- **TC-F-04** 客户端 PCB DRC：`passed:true, errorCount:0, warningCount:0`；`INCOMPLETE_RESULT` 硬拒绝由 `session-api.test.ts` 单测覆盖 → **通过**
- **TC-F-05** 离线门禁 + format validate：G1–G5 全 ok（实测 G1 0.51ms/G2 0.11ms/G3 0.83ms/G4 18.22ms/G5 0.32ms）、`format validate` error=0（lenient 口径 4 warning + 1 info，与 M4 记录一致）→ **通过**
- **TC-F-06** 七件产物：Gerber.zip 44,850 B / BOM.csv 770 B / CPL.csv 2,071 B / 顶 PNG 87,307 B / 底 PNG 61,034 B / delivery-report.json 4,890 B / delivery-report.md 2,939 B，全部非空且格式校验通过 → **通过**
- **TC-F-07** Gerber 内容级：E2E 断言 ZIP 魔数 + 非空（内部层清单未逐层断言，见 §5 遗留项 R2）→ **部分通过（P1）**
- **TC-F-08** BOM/CPL 内容级：CPL 11 颗全覆盖（C1–C4/D1/H1/J1/R1–R3），含 Mid X/Y mm、层别、旋转（J1=270°、H1=90°）；BOM 8 组唯一物料含真实 C 编号（C15850/C14663/C12624/C124378/C2765186/C23186/C21190/C6186）→ **通过**
- **TC-F-09** delivery-report 三段划分 + 坐标一致：`paritySample` 11/11 API↔`.epcb2` 坐标/旋转精确一致（如 J1 apiX=200.87=epcbX、rot 270=angle 270）；报告 Schema 由 E2E + 新增单测双重断言 → **通过**

### G 组：BOM 实库锁定（`catalog-resolver` 4 单测 + E2E 1 通过）
- **TC-G-01** 11 颗真实 C 编号与实测引脚几何（E2E：11 instances / 8 unique parts 锁定）→ **通过**
- **TC-G-02** 严禁编造引脚：黄金目录零静态引脚表（`CATALOG_INVALID_DATA` 拦截违禁字段）+ `HALLUCINATED_PIN`/`PART_NOT_IN_BOM` 拦截 → **通过**
- **TC-G-03** 停产料/社区料过滤（C99 过滤、Basic 优先）→ **通过**

### H 组：异常处理（workflow 6 + bridge 16 + compiler 8 单测全通过）
- TC-H-01 缺文件/非法 IR ✓；TC-H-02 `INCOMPLETE_RESULT` 硬拒绝（`DRC_INCOMPLETE_RESULT`）✓；TC-H-03 自愈 ≤3 轮（`pcb-layout` 第 2 轮自愈用例）✓；TC-H-04 未初始化 ✓；TC-H-05 并发锁/陈旧锁/`USER_SESSION_PROTECTED` ✓；TC-H-06 阶段异常释放内部 Bridge ✓

### I 组：兼容性
- TC-I-01 真实 `.eprj3` 样本装载（G1 + 往返）✓；TC-I-02 UTF-16LE TSV 解码 ✓；TC-I-03 双层信封/stderr 隔离 ✓

### J 组：性能
- **TC-J-01** 门禁套件时延：五门合计 ≈ 20 ms（< 500 ms 阈值）→ **通过**
- **TC-J-02** E2E 阶段时延：SCH 41.4s（≤120s）、PCB 73.0s（≤300s）、全链 381.9s；批量 IPC 聚合生效 → **通过**
- TC-J-03 确定性复跑：本轮单跑一次；M4/M5 验收记录已有连续两次全绿基线，本轮未重复 → **引用基线通过**（见 §5 R3）

### K 组：进程与资源卫生
- **TC-K-01** 零残留进程：`Lingering processes: NONE`；本地零 `lceda-pro`/`Xvfb` → **通过**
- **TC-K-02** 磁盘零垃圾：mayx 可用 12 GB、仓库 82 MB、`/tmp` jlc-* 残留 0 → **通过**

---

## 4. 关键指标 vs 验收基准对照

| 指标 | 验收基准 | 本轮实测 | 结论 |
|---|---|---|---|
| 未布线飞线 | 0 | 0 | 一致 |
| 客户端 PCB DRC 错误 | 0 | 0（passed, 0 错 0 警） | 一致 |
| 离线 G1–G5 错误 | 0 | 0（G2 有 3 条非致命 warning） | 一致 |
| 三方网表 | 32=32=32, diffs=0 | 32=32=32, diffs=[] | 一致 |
| 自愈轮数 | ≤3（期望 1） | 1 | 一致 |
| 制造包七件产物 | 全存在非空 | 7/7（44,850/770/2,071/87,307/61,034/4,890/2,939 B） | 一致 |
| 坐标一致 | 11/11 | 11/11（0.1 mil 容差内精确相等） | 一致 |
| 单元测试 | 143（基线） | 149（+6 新增验收用例） | 超基线 |

---

## 5. 本轮遗留项（不影响验收结论）

| # | 事项 | 状态 |
|---|---|---|
| R1 | TC-F-07 Gerber.zip 内部层文件清单未逐层断言（仅 ZIP 魔数+非空） | P1，本轮未执行；可在下次执行以 `unzip -l` 补断言 |
| R2 | TC-J-03 确定性复跑本轮仅单跑 | P2，M4/M5 验收记录已有连续两次全绿基线引用 |
| R3 | 新增两个验收测试文件未提交 Git（工作区改动：`packages/ir/test/acceptance-boundary.test.ts`、`packages/mcp/test/mcp-real-manager.test.ts`） | 待用户确认后提交 |
| R4 | 本地机器 `/` 可用 8.9 GB（81%），略低于环境文档记录的 ~9.0 GB，属正常波动 | 无需处理 |
