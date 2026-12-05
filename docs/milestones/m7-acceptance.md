# M7 验收记录：`@jlc/web` 前端五视图

> 验收日期：2026-12-05 · 节点：`mayx`（构建/测试经 `./scripts/mayx.sh run` 执行）· 结论：**通过**

## 1. 范围与结论

`packages/web`（`@jlc/web`）：Vite + React 18 SPA，五视图——项目列表（注册表单）/ 状态时间线（11 态步进 + 历史）/ 阶段操作（校验规格、解析 BOM、编译原理图、编译 PCB、一键 `--auto`）/ 三关卡人工签收 / 交付物下载（八类）。对 `@jlc/api` 的契约调用集中在 `src/api.ts`（含 SSE 消费），IR 只读 + 触发 + 签收，无任何 IR 写路径。

## 2. 交付物清单

| 文件 | 说明 |
| :--- | :--- |
| [packages/web/package.json](../packages/web/package.json) | 包清单（react/react-dom + vite/plugin-react/jsdom/testing-library） |
| [packages/web/index.html](../packages/web/index.html) | SPA 入口 |
| [packages/web/vite.config.ts](../packages/web/vite.config.ts) | Vite + vitest（jsdom）配置 |
| [packages/web/tsconfig.json](../packages/web/tsconfig.json) · [tsconfig.typecheck.json](../packages/web/tsconfig.typecheck.json) | 严格 TS 基线（Bundler 解析 + react-jsx） |
| [packages/web/src/main.tsx](../packages/web/src/main.tsx) | React 挂载入口 |
| [packages/web/src/types.ts](../packages/web/src/types.ts) | 与 API 契约对齐的类型 + 状态/关卡中文标签 |
| [packages/web/src/api.ts](../packages/web/src/api.ts) | API 客户端：信封解包、`ApiRequestError`、SSE `followJobEvents` |
| [packages/web/src/App.tsx](../packages/web/src/App.tsx) | 五视图：项目列表 / 控制台（时间线 + 阶段操作 + 签收 + 交付物） |
| [packages/web/src/views.tsx](../packages/web/src/views.tsx) | `StatusTimeline` 11 态步进组件 |
| [packages/web/src/styles.css](../packages/web/src/styles.css) | 暗色控制台样式 |
| [packages/web/test/app.test.tsx](../packages/web/test/app.test.tsx) | 5 个 DOM 冒烟测试（mock fetch） |
| [vitest.config.ts](../vitest.config.ts) | 根配置新增 `environmentMatchGlobs`（web 测试 jsdom） |

## 3. 视图 × 测试覆盖矩阵

| 视图/行为 | 测试（app.test.tsx） |
| :--- | :--- |
| 控制台外壳渲染（标题/注册表单） | ✓ renders the console shell |
| 注册项目（POST /api/projects 带 dir） | ✓ registers a project through the API |
| BOM_LOCKED 显示 Gate 1 签收按钮并 POST | ✓ shows the gate-1 sign-off button |
| INIT 状态隐藏关卡按钮（仅显示校验规格） | ✓ hides gate buttons until the matching state |
| SCH_VERIFIED 显示原理图 PNG 链接、隐藏 Gerber | ✓ artifact links appear only after schematic verification |
| api 客户端签收信封（approvedBy 载荷） | ✓ api client posts gate approvals |

## 4. 验证证据（mayx）

```text
$ ./scripts/mayx.sh run "pnpm --filter @jlc/web build && pnpm --filter @jlc/web typecheck && pnpm --filter @jlc/web test"
$ tsc -p tsconfig.json && vite build
dist/index.html                   0.41 kB │ gzip:  0.30 kB
dist/assets/index-Dqex3Q9K.js   155.16 kB │ gzip: 50.19 kB
✓ built in 434ms
$ tsc -p tsconfig.typecheck.json
$ vitest run
 ✓ test/app.test.tsx (5 tests) 87ms
 Test Files  1 passed (1) · Tests  5 passed (5)
```

修复记录：首轮 DOM 测试失败根因为 RTL 跨测试 DOM 泄漏（vitest 未启用 globals 自动 cleanup）与加载态 early-return 挡住头部——已分别以显式 `cleanup()` 与头部常显修复，非产品缺陷。

## 5. 边界符合性

- B1：与现有 8 包同构的 monorepo 包，构建产物由 `@jlc/api --web-dist` 单端口托管；
- B3：前端只调用只读 IR 端点 + 触发/签收端点，无 IR 写路径；
- B4：前端为静态产物，服务端在 mayx。

## 6. 归档

- 归档标签：`m7-accepted`（见 Git）。
