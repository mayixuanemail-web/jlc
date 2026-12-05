# M6 验收记录：`@jlc/api` HTTP 服务层与作业模型

> 验收日期：2026-12-05 · 节点：`mayx`（全部构建/测试经 `./scripts/mayx.sh run` 执行）· 结论：**通过**

## 1. 范围与结论

按已对齐边界 B1–B4 新增 `packages/api`（`@jlc/api`）：`node:http` 零依赖 HTTP 服务层，**进程内直连 `WorkflowManager`**（与 CLI/MCP 同级），暴露项目注册、阶段触发、三关卡签收、IR 只读、产物下载（路径白名单防穿越）、audit 端点；分钟级编译经**作业模型**（`202 + jobId` + SSE 进度流）异步化；同项目同阶段作业串行（重复提交 `409 JOB_CONFLICT`）。引擎能力零扩张。

## 2. 交付物清单

| 文件 | 说明 |
| :--- | :--- |
| [packages/api/package.json](../packages/api/package.json) | 包清单（bin: `jlc-api`） |
| [packages/api/src/errors.ts](../packages/api/src/errors.ts) | 错误码 → HTTP 状态映射 + `{ ok, error }` 信封 |
| [packages/api/src/jobs.ts](../packages/api/src/jobs.ts) | `JobRegistry` 作业模型（queued/running/succeeded/failed + 事件缓冲） |
| [packages/api/src/routes.ts](../packages/api/src/routes.ts) | 15 条路由 handler + `ProjectRegistry` + 产物防穿越 |
| [packages/api/src/app.ts](../packages/api/src/app.ts) | 路由表匹配、JSON body、SSE 回放+实时流、SPA 静态托管 |
| [packages/api/src/audit.ts](../packages/api/src/audit.ts) | 任意 `.eprj3` 的 G1–G5 离线审计封装 |
| [packages/api/src/bin.ts](../packages/api/src/bin.ts) | `jlc-api [--port] [--host] [--web-dist]` 启动入口 |
| [packages/api/test/api.test.ts](../packages/api/test/api.test.ts) | 8 个 HTTP 级单测（mock 库客户端/编译器） |
| [package.json](../package.json) | 新增根脚本 `test:e2e:api` |

## 3. 端点 × 测试覆盖矩阵

| 端点 | 单元测试（api.test.ts） | E2E（api.e2e.test.ts，真实引擎） |
| :--- | :--- | :--- |
| `GET /api/health` | ✓ serves health | — |
| `POST /api/projects` | ✓ registers a project（含缺 wish.yaml 400） | ✓ 三关卡流第 1 步 |
| `GET /api/projects` | ✓（随注册用例） | — |
| `GET /api/projects/:id/status` | ✓ + 未知 id 404 | ✓ |
| `POST .../spec/validate` | ✓（SPEC_DRAFT） | ✓ |
| `POST .../bom/resolve` | ✓（partCount + bomLock 回读） | ✓（实库锁定） |
| `POST .../gates/:gate/approve` | ✓ 乱序审批 409 `GATE_TRANSITION_DENIED` | ✓ Gate 1/2/3 人工签收 |
| `POST .../jobs` | ✓ 202 + 409 `JOB_CONFLICT` 串行 | ✓ 409 + sch/pcb 作业 |
| `GET .../jobs` · `GET /api/jobs/:jobId` | ✓（waitForJob 轮询） | ✓ |
| `GET .../jobs/:jobId/events`（SSE） | ✓ queued→started→succeeded 顺序 | — |
| `GET .../spec` `/bom` `/circuit` `/pcb` | ✓ spec/bom 回读 | — |
| `GET .../artifacts/:kind` | ✓ PNG 字节 + 404 + 未知 kind 400 | ✓ 八件交付物全部非空且格式合法 |
| `POST /api/audit` | ✓ ok=true / ok=false / 缺参 400 | ✓ 交付工程 G1–G5 全绿 |
| 错误信封 | ✓ 乱 JSON 400 / 未知路由 404 / 未知项目 404 | — |

## 4. 验证证据（mayx，原始输出已脱敏）

```text
$ ./scripts/mayx.sh run "pnpm --filter @jlc/api build && pnpm --filter @jlc/api typecheck && pnpm test:unit packages/api/test/api.test.ts"
$ tsc -p tsconfig.json && tsc -p tsconfig.typecheck.json
$ vitest run --exclude '**/*.e2e.test.ts' packages/api/test/api.test.ts
 ✓ packages/api/test/api.test.ts (8 tests) 1319ms
   ✓ serves health and rejects unknown routes
   ✓ registers a project, validates spec, resolves BOM, and rejects out-of-order gate approval
   ✓ runs sch/pcb compile jobs to DELIVERED, downloads artifacts, and approves gate 3
   ✓ rejects concurrent jobs of the same kind with 409 JOB_CONFLICT
   ✓ streams job progress over SSE (queued → started → succeeded)
   ✓ drives wish_run auto job from INIT to GATE3_APPROVED
   ✓ returns audit reports with ok flag for valid and failing .eprj3 directories
   ✓ rejects malformed JSON bodies and unknown project ids
 Test Files  1 passed (1) · Tests  8 passed (8)

$ ./scripts/mayx.sh exec "pgrep -a lceda-pro; pgrep -a Xvfb"
--- residual check done (empty above = clean)
```

## 5. 边界符合性

- B2：API 层进程内 `new WorkflowManager()`，无子进程、无 MCP 桥接；
- B3：IR 端点全部只读（服务端按 Zod Schema 解析校验），无任何写端点；
- B4：服务端随引擎部署于 mayx；本地零负载；
- 上游 SHA-256 关卡锁、`WorkflowError` 错误码信封与 CLI/MCP 完全一致（乱序审批 409、上游篡改 409 均直达）。

## 6. 归档

- 归档标签：`m6-accepted`（见 Git）。
