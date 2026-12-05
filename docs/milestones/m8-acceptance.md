# M8 验收记录：mayx 上 bench-01 全链路 UI（API）驱动 E2E 与验收归档

> 验收日期：2026-12-05 · 节点：`mayx`（E2E 真实 `lceda-pro v4.1.123` 无头引擎）· 结论：**通过**

## 1. 范围与结论

以 HTTP API（Web UI 的同一契约）驱动 `bench-01-usbc-ldo` 全流程：注册 → 校验规格 → 实库解析 BOM → **三关卡人工签收**（HTTP 签收即 UI 签收）→ 原理图编译作业 → **Gate 2 签收** → PCB 编译作业（布局布线铺铜自愈）→ **Gate 3 签收** → `GATE3_APPROVED`；八件交付物经 API 全部下载非空且格式合法；交付工程 G1–G5 离线审计全绿；并发作业 409 拦截；零残留进程；文档同步与隐私审计完成。

## 2. 交付物清单

| 文件 | 说明 |
| :--- | :--- |
| [packages/api/test/api.e2e.test.ts](../packages/api/test/api.e2e.test.ts) | API 级真实引擎 E2E（2 用例，显式 600s 超时） |
| [package.json](../package.json) | 根脚本 `test:e2e:api` |
| [docs/development-plan.md](./development-plan.md) | 第 8 节：B1–B4 边界、API 契约、M6–M8 里程碑 |
| [docs/environment.md](./environment.md) | 前端依赖清单 + 变更记录 |
| [README.md](../README.md) | Web 控制台章节与三入口说明 |
| [docs/milestones/m6-acceptance.md](./m6-acceptance.md) · [m7-acceptance.md](./m7-acceptance.md) | M6/M7 验收记录 |

## 3. 关键断言（E2E 用例 1，105.7s）

| 断言 | 结果 |
| :--- | :--- |
| 注册 + spec validate → `SPEC_DRAFT` | ✓ |
| bom resolve（实库）→ partCount>0 + 下游 IR 哈希重烘焙 | ✓ |
| Gate 1 人工签收（`approvedBy: e2e-human`）→ `GATE1_APPROVED` | ✓ |
| sch_compile 作业 202 → `SCH_VERIFIED` | ✓ |
| Gate 2 人工签收 → `GATE2_APPROVED` | ✓ |
| pcb_compile 作业 → `DELIVERED` | ✓ |
| Gate 3 人工签收 → `GATE3_APPROVED` | ✓ |
| 八件交付物 HTTP 下载：PNG×3 魔数合法、Gerber.zip `PK` 头、BOM/CPL/report 非空 | ✓ |
| 交付 `.eprj3` 经 `POST /api/audit` G1–G5 全绿 | ✓ |
| 用例 2：同阶段并发作业 second → `409 JOB_CONFLICT`，首作业正常完成 | ✓（63.0s） |

## 4. 验证证据（mayx）

```text
$ ./scripts/mayx.sh run "pnpm --filter @jlc/api typecheck && pnpm test:e2e:api"
$ vitest run --no-file-parallelism packages/api/test/api.e2e.test.ts
 ✓ packages/api/test/api.e2e.test.ts (2 tests) 168686ms
   ✓ drives bench-01 through the HTTP API: three human gates → GATE3_APPROVED with full manufacturing package  105671ms
   ✓ rejects a second job of the same kind while one is running (409 JOB_CONFLICT)  63014ms
 Test Files  1 passed (1) · Tests  2 passed (2)

$ ./scripts/mayx.sh exec "pgrep -a lceda-pro; pgrep -a Xvfb"
--- residual check done (empty above = clean)
```

上游 SHA-256 关卡锁在 E2E 中全程有效（乱序审批与哈希链断裂均被引擎强拦截，见 M6 单测证据）。

## 5. 隐私审计与同步

- 公开仓库隐私审计（4 段式正则：家目录前缀 / RFC1918 / Tailscale CGNAT / 主机名 / 私钥头 / sudoers 路径）：新增 `packages/api`、`packages/web`、`docs/**` 全部零命中；
- 无新增系统包（纯 JS 依赖，前端链锁入 `pnpm-lock.yaml`）；
- `./scripts/mayx.sh sync` 已执行。

## 6. 归档

- 归档标签：`m8-accepted`（见 Git）。
