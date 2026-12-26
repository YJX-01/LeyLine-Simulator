# web 目录结构与切片约束

本页记录 `src/web/src/` 当前采用的分层依赖、竖切准入条件、机器门禁与切片分布。模块职责与交互约定见 [README.md](README.md)。

## 三层单向依赖拓扑

依赖仅允许由上层指向下层：

```text
组合壳与顶层路由页层：pages/（WorkspaceShell.vue 及核心路由页）、workers/
    ↓
业务竖切层：features/{analysis,projection,reverse}/
    ↓
横切共享层：components/、composables/、domain/、stores/、styles/
```

- **组合壳与顶层路由页层**：`pages/WorkspaceShell.vue` 负责路由装配、懒加载顶层页与跨页会话桥接；`pages/` 下其余顶层路由页仅作路由壳，禁止被弹窗或其他模块反向导入；`workers/analysis.worker.ts` 按任务类型懒加载纯计算模块，不反向触达界面、组合式或状态层。
- **业务竖切层**：按独立业务域收口顶层页、子面板、专属组合式与专属纯计算逻辑，切片之间禁止相互导入，共享层禁止反向导入业务切片。
- **横切共享层**：承载跨业务域复用的布局原语、共享浏览/选择面板（如 `CharacterLibraryPanel.vue`、`TeamLibraryPanel.vue`、`AnalysisContextBar.vue`）、共享导航契约（`domain/shared/workspace-pages.ts`）、通用组合式、纯领域函数、单一 IndexedDB 状态与集中式样式；其中 `domain/` 仅保留纯 TypeScript 逻辑。

## 竖切准入与止损原则

满足以下全部条件时，才将业务域放入 `features/`：

1. 由单一业务域独占，页面、面板与专属逻辑内聚在同一切片内。
2. 对其他业务域的入边很少，仅通过组合壳层、共享上下文或公开入口协作。
3. 可直接配置对应的机器门禁约束边界，避免依靠口头约定维持隔离。

至少被两个业务域高频共用的模块默认留在横切共享层与 `pages/` 核心路由页，包括 `calculator`、`account`、`library`、`teams`、`timeline` 与共享分析底座。当前不为形式统一强行搬迁已有共享目录。

## 已落地的机器门禁

以下规则由 [check-architecture.mjs](../../tools/scripts/checks/check-architecture.mjs) 执行（`pnpm check` 或 `pnpm architecture:check` 触发）：

| 门禁 | 约束内容 |
| --- | --- |
| `violatesDomain` | 非测试 `domain/` 仅可依赖 `domain/` 内相对模块，禁止依赖 `src/web/src/` 其余目录及 `vue`、`pinia`。 |
| 跨 feature 隔离 | 非测试 `features/<A>/` 禁止导入 `features/<B>/`（`A !== B`）。 |
| `checkWebLayerDirection` | 禁止非 `pages/`（除 `App.vue -> pages/WorkspaceShell.vue`）反向导入 `pages/**`；禁止共享层（`components/`、`composables/`、`domain/`、`stores/`）反向导入 `features/**`。 |
| `checkWorkerPurity` | `workers/` 运行时依赖图禁止到达 `.vue`、`pages/`、`components/`、`composables/`、`stores/`，禁止导入 `vue`、`pinia`、`echarts`。 |
| `checkPagesPurity` | `pages/` 仅保留 `WorkspaceShell.vue` 与外壳异步导入的顶层路由页（禁止包含 `.ts` 文件）；外壳加载的 `pages/` 与 `features/` 顶层页须使用 `WorkspacePageLayout`。 |
| `crossesDomainCalc` | 非测试 `domain/timeline/`、`domain/analysis/` 与 `features/` 导入 `domain/calculator/` 时必须走公开出口 `domain/calculator/index.ts`。 |
| `checkMixedDirectory` | 禁止业务目录混放平铺代码文件与子目录；`features/<name>` 根目录除外，允许切片内直接平铺自身文件。 |

## 当前切片现状

| 归属 | 目录 | 主要内容 |
| --- | --- | --- |
| 业务竖切 | `features/analysis/`（27 文件） | `DamageAnalysis.vue`、`ArtifactOptimizerPanel.vue`、专属组合式（`use-damage-analysis-page.ts`、`use-damage-analysis.ts`、`use-analysis-formula-view.ts`、`use-analysis-candidate-actions.ts`、`use-artifact-optimizer.ts`）、`visualization.ts`、`optimization.ts` 及可视化与优化子面板 |
| 业务竖切 | `features/projection/`（15 文件） | `ArtifactProjection.vue`、`use-artifact-projection.ts`、`runner.ts`、`types.ts` 及成长推演、刷本收益、重塑强化、圣遗物生成子面板 |
| 业务竖切 | `features/reverse/`（6 文件） | `DamageReverse.vue`、`use-damage-reverse.ts`、`reverse-damage.ts` 及反推增益、约束、结果子面板 |
| 共享分析底座 | `components/analysis/`（1 文件） | `AnalysisContextBar.vue`（伤害分析与推演共用） |
| 共享分析底座 | `composables/analysis/`（3 文件） | `use-analysis-target-context.ts`、`use-analysis-worker.ts`、`use-artifact-writeback.ts` |
| 共享分析底座 | `domain/analysis/`（6 文件） | `worker-protocol.ts`、`chart-composition.ts`、`chart-series.ts`、`panel-order.ts`、`target-derivation.ts`、`types.ts` |

`workers/analysis.worker.ts` 经 `domain/analysis/worker-protocol.ts` 分发请求，按需懒加载各自切片内的纯计算入口：`features/analysis/visualization.ts`、`features/analysis/optimization.ts`、`features/reverse/reverse-damage.ts` 与 `features/projection/runner.ts`。
