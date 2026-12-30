# 测试入口

测试目录按真实用户场景划分为 4 个核心目录，另有独立的 `performance/` 性能基准与 `helpers/` 共享底座。所有测试均基于正式目录 `src/game-data/data/` 确定性生成合法数据，零 `.references/` 私有原件依赖，任意干净环境均可零 `skip` 跑通。

```text
tests/
├── engine/       # 核心计算数学与算法（直伤、反应、快照、Buff、状态机、时间轴调度、分析、优化、推演、反推）
├── workflows/    # 真实业务端到端流程（无浏览器 Vitest 秒级：账号仓库、导入导出、库存组合、计算器、公式面板、时间轴编排、分析优化推演反推）
├── e2e/          # 真实浏览器与桌面主流程（IndexedDB 持久化、0 领域 localStorage、0 调试截图）
│   ├── dev/      #   开发浏览器用户故事
│   ├── prod/     #   生产构建双路径检查（根路径 + /leyline/ 子路径 + Worker）
│   └── desktop/  #   Electron 独立目录工作区往返
├── content/      # 内容源、资源索引、构建产物与核心修正矩阵（与 pnpm data:check 互补）
├── performance/  # 独立性能基准（时间轴吞吐、500 件优化器/大样本推演、配置导航）
└── helpers/      # 共享底座（test-fixtures、vault-browser、timeline-fixtures、e2e-browser）
```

## 常用命令

| 命令 | 用途 | 目标耗时 |
| --- | --- | --- |
| `pnpm test` | 运行 `tests/engine/**` 与 `tests/workflows/**`（Vitest） | ≤ 15s，0 `skip` |
| `pnpm test:content` | 运行 `tests/content/*.test.mjs`（Node `--test`） | ≤ 20s |
| `pnpm test:e2e` | 运行 `tests/e2e/dev/**`（Chromium 串行单工作线程） | ≤ 2 min，0 `skip` |
| `pnpm test:e2e:prod` | 运行 `tests/e2e/prod/**`（根路径与 `/leyline/` 双路径生产检查） | 串行单工作线程 |
| `node tests/e2e/desktop/workspace.mjs` | 独立用户目录下的桌面库存与原生文件往返 | 独立运行 |
| `node tests/performance/timeline.mjs` | 时间轴吞吐[性能测量](performance/README.md) | 独立运行 |
| `node tests/performance/optimizer-and-projection.mjs` | 500 件优化器与推演[性能测量](performance/README.md) | 独立运行 |
| `pnpm exec playwright test --config playwright.performance.config.ts` | 配置导航[性能测量](performance/README.md) | 独立运行 |

定向运行示例：

- `pnpm exec vitest run tests/engine/damage-pipeline.test.ts tests/engine/reactions-and-lunar.test.ts`
- `pnpm exec vitest run tests/workflows/imports-and-exports.test.ts tests/workflows/account-and-vault.test.ts`
- `pnpm exec playwright test tests/e2e/dev/inventory-and-imports.spec.ts --project=chromium --workers=1 --reporter=line`
- `pnpm exec playwright test tests/e2e/dev/analysis-and-optimizer.spec.ts --project=chromium --workers=1 --reporter=line`
- `node --test tests/content/modifier-matrix.test.mjs`

开发浏览器检查前先执行 `pnpm data:build`；生产检查前先执行 `pnpm build && pnpm build:check` 与 `pnpm --filter @leyline/web build --base=/leyline/ --outDir=dist-subpath`（供 `/leyline/` 子路径检查使用）。浏览器与桌面检查必须独占 CPU 串行执行（`--project=chromium --workers=1`）；代理、子代理与后台任务每次执行 Playwright 均**必须**显式附加外层超时保护/计时器（如 `NotificationTimeoutSeconds` 或 `--global-timeout`），Windows 沙箱下需追加 `--reporter=line`，并在结果输出完毕但 Vite `webServer` teardown 挂起时及时终止残留进程。Playwright 辅助代码的运行时映射位于 `tests/e2e/playwright-runtime.json`，类型检查统一使用仓库根 `tsconfig.json`。

## 工程规范与永久门禁

以下规则已纳入 `pnpm check`（`architecture:check` + `format-code.mjs`）永久阻塞：

- **真实 User Case 优先与零私有依赖**：严禁 `tests/**/*.{ts,mjs}` 引用 `.references/`；测试构筑与库存一律经 [test-fixtures.ts](helpers/test-fixtures.ts) 基于正式目录确定性生成。
- **数据克隆与格式化**：严禁 `JSON.parse(JSON.stringify)`（冻结目录改写前用 `structuredClone`）；统一遵循 2 空格、单引号、分号、UTF-8 无 BOM、LF、单个末尾换行，严禁 TS AST 同行多语句压行与 `>220` 字符代码行。
- **E2E 卫生**：`tests/e2e/**` 严禁 `page.screenshot(` 调试截图与领域 `localStorage`（仅允许 `library-preferences`、`inventory-density` 与 `localStorage.clear()`），账号状态统一通过 [vault-browser.ts](helpers/vault-browser.ts) 注入或校验 IndexedDB。
- **Playwright 超时与外层计时器保护**：`playwright.config.ts` 强制声明有限正数 `globalTimeout` / `timeout` / `use.actionTimeout` / `use.navigationTimeout`（`playwright.production.config.ts` 与 `playwright.performance.config.ts` 通过展开继承），`tests/e2e/**` 严禁 `test.setTimeout(0)` 与 `test.slow()`，已纳入 `pnpm check` 永久门禁；代理与后台调用 Playwright 时必须显式配置外层超时 timer。
- **轻量单测与命名**：`tests/engine/**` 与 `tests/workflows/**` 严禁显式写入 `>=10000` ms 测试超时（全局 `testTimeout: 10000`）；文件名使用 `kebab-case`，严禁新建 `*-helpers.ts` / `*-helpers.mjs` 或含阶段、批次、重构代号（`p1..p5`、`r1..r3`、`batchN`、`refactor`）的文件名。
- **角色标识**：测试夹具保留正式规范角色 ID，注意 `vesna`（薇斯纳）与 `varesa`（瓦雷莎）为两名独立角色。

自动化测试与人工游戏观测的分工见[证据与验证](../docs/evidence-and-validation.md#测试与验证)。
