# 测试入口

`unit` 按包组织，`integration` 拆分为 `integration/app`（Vitest 应用链路集成）与 `integration/content`（Node `--test` 内容与工具链集成），`browser` 分开发和生产，`desktop` 和 `performance` 单独运行。辅助代码集中在 `helpers`。

| 命令 | 用途 |
| --- | --- |
| `pnpm test` | Vitest 单元及 `tests/integration/app` 应用集成检查 |
| `pnpm exec vitest run tests/unit/web/domain/calculator-catalog-defaults.test.ts` | 遍历正式目录的命中与增益，检查默认值、命座限制和计算页文案 |
| `pnpm exec vitest run tests/unit/engine/damage-analysis.test.ts tests/unit/engine/fast-evaluator.test.ts tests/unit/engine/artifact-optimizer.test.ts tests/unit/web/domain/damage-analysis-visualization.test.ts tests/unit/web/domain/artifact-optimization.test.ts` | 伤害分析内核、快速求值一致性、圣遗物优化器与前端领域编排检查 |
| `pnpm test:content` | Node `tests/integration/content` 内容、目录及文件工具检查 |
| `node --test tests/integration/content/single-hit-modifier-matrix.test.mjs` | 离线核验五类直伤与套装、武器、队友增益的交叉组合，以及生命阈值和层数边界 |
| `pnpm exec playwright test tests/browser/development/inventory.spec.ts --project=chromium --workers=1` | Chromium 真实库存流程 |
| `pnpm exec playwright test tests/browser/development/damage-analysis.spec.ts --project=chromium --workers=1` | Chromium 伤害分析可视化、圣遗物优化、归因对比与回写流程 |
| `pnpm exec playwright test tests/browser/development/ui-contracts.spec.ts --project=chromium --workers=1` | Chromium 真实样式、焦点与窄屏 |
| `pnpm test:e2e` | 完整 Chromium 开发回归 |
| `pnpm exec playwright test tests/browser/development/roster-replay.spec.ts --project=chromium --workers=1` | 把正式目录的角色命中、武器精炼档、套装件数门槛和场景通过计算器文件与时间轴文件分别保存、重开并交给 Worker 求值 |
| `pnpm exec playwright test --config playwright.production.config.ts` | 根路径和子路径的 Chromium 生产检查 |
| `node tests/desktop/workspace.mjs` | 独立用户目录下的桌面库存和原生文件往返 |
| `node tests/performance/timeline.mjs`、`pnpm exec playwright test --config playwright.performance.config.ts` | 可独立运行的[性能测量](performance/README.md) |

桌面验收可通过 `node tests/desktop/workspace.mjs --recorded` 重放已保存的展柜响应。原始响应经桌面 IPC 和导入确认流程处理。

浏览器与桌面串行、单工作线程执行。开发浏览器检查前先运行 `pnpm data:build`，生产检查前先构建根路径和子路径。安装 Chromium 使用 `pnpm exec playwright install chromium`，Linux 可加 `--with-deps`。按需复查 Safari 交互时，安装 WebKit 后用 `pnpm exec playwright test --config playwright.webkit.config.ts <相关用例文件>`。完整操作见[交付流程](../tools/README.md#构建与验证)。

游戏资料验收直接读取获授权的 `.references/artifacts_mona.json` 与 [Enka 展柜原件](../tools/data/README.md#验证资料与独立计算记录)。记录依赖的检查在原件缺失时明确跳过。版本、错误和边界从原件派生，保存与取消等行为可用当前空文档。机制期望按来源独立推导，游戏观测单独登记。详见[测试规范](../docs/evidence-and-validation.md#测试与验证)。

展柜构筑作为计算或文件用例的准备数据时，由 [recorded-project](helpers/recorded-project.ts) 复用原件解析结果，每次返回独立的构筑副本。核对展柜导入、确认和入库的用例各自通过实际入口执行。

Playwright 辅助代码的运行时映射在 `browser/playwright-runtime.json`，类型检查使用仓库根 `tsconfig.json`。

## 命名与示例规范

- **文件名**：全部使用 `kebab-case`，描述被测能力或用户流程，格式为 `<domain-feature>.test.ts`（Vitest / Node）或 `<user-journey>.spec.ts`（Playwright）。禁止使用开发阶段/批次/修补代号（如 `p1..p5`、`r1..r3`、`batch1..6`、`fixes`、`redesign`、`refinements`、`current-format`）或失去区分意义的 `-real` 后缀。
- **用例标题**：`describe` / `it` / `test` 标题遵循「`<具体角色/机制场景> <触发条件或动作> -> <可验证契约结果>`」，禁止在标题中保留 `P1..P5`、`R1..R3`、`Batch N`、`Item N`、`Group N`、`Phase N` 等内部排期代号。
- **测试示例与角色标识**：变量与夹具优先使用表达角色机制含义的命名（如 `bennettNoblesseSupport`、`kaeyaFavoniusCryoSkill`、`furinaSalonSummoner`），并始终保留正式规范角色 ID（注意 `vesna` 薇斯纳 与 `varesa` 瓦雷莎 是两名不同的正式角色，不可混用或互改）。
- **本地存储键**：浏览器用例读取或断言 `localStorage` 时优先通过 `storageKeyFor(...)`（来自 `@leyline/schema/version`）动态生成键名，避免硬编码过期版本键。

## 伤害计算器回归

[全目录测试](unit/web/domain/calculator-catalog-defaults.test.ts)随正式数据扩展，检查增益在初始和启用时的取值、计数的合法范围，以及已有的零值和“否”能否保留。伤害数值另用独立公式核对，具体案例见[计算支持与验证资料](../tools/data/README.md#计算支持与验证资料)。

[伤害计算](browser/development/damage-calculator.spec.ts)和[展柜配装重放](browser/development/vesna-production-chain.spec.ts)覆盖页面与 Worker 的实际操作。两组用例共用[浏览器检查](helpers/calculator-browser.ts)，在渲染时检查增益卡控件的初始值，并检查页面、弹窗、输入提示和无障碍标签是否出现旧的待确认文案。

## 伤害分析与圣遗物优化回归

引擎分析与优化单元检查位于 `tests/unit/engine/damage-analysis.test.ts`、`tests/unit/engine/fast-evaluator.test.ts` 与 `tests/unit/engine/artifact-optimizer.test.ts`，分别验证词条边际收益与乘区归因、`fastEvaluate` 与 `evaluateTimeline` 的数值一致性、小池暴力枚举精确一致（含 `set4` 与多组 `2+2`）、进度取消与非单调提示及 500 件基准性能指标。

前端领域与浏览器回归位于 `tests/unit/web/domain/damage-analysis-visualization.test.ts`、`tests/unit/web/domain/artifact-optimization.test.ts` 与 `tests/browser/development/damage-analysis.spec.ts`，覆盖可视化与优化状态编排、正式引擎 Top-K 复算，以及真实网页中的可视化展示、优化搜索、归因对比、应用到计算器和存为组合/配置闭环。
