# web 目录结构与分层约束

本页记录 `src/web/src/` 当前采用的五层单向架构、模块职责、机器门禁与文件分布。交互契约与使用说明见 [README.md](README.md)。

## 五层单向依赖拓扑

依赖仅允许由上层指向下层（`src/web/src/` 根目录仅允许 `.d.ts` 声明文件，当前为 `display-modules.d.ts`）：

```text
应用装配层：app/（入口、侧栏、路由定义、WorkspaceShell.vue）
    ↓
业务竖切层：features/{account,teams,calculator,timeline,analysis,projection,reverse,compendium,settings}/
    ↓
跨切片领域层：entities/project/  →  entities/account/  →  entities/combat/
    ↓                              ↓                        ↓
通用底座层：shared/{styles,ui,overlays,workbench,game,charts,platform,lib}/
    （内部方向：workbench → overlays、game、ui；overlays 与 game 独立 → ui；
      {workbench,overlays,game,ui,charts} → platform → lib；
      {workbench,overlays,game,ui,charts,platform} → styles（.css 导入仍仅限 app/main.ts）；
      lib 与 styles 为叶子目录；跨子目录直引文件，不设 index.ts barrel）

后台线程层：workers/{timeline.worker.ts, analysis.worker.ts}
    （仅允许触达纯 TS 计算/协议模块与 @leyline/engine）
```

- **应用装配层（`app/`）**：仅保留 5 个固定文件（`main.ts`、`App.vue`、`WorkspaceShell.vue`、`WorkspaceSidebar.vue`、`routes.ts`），`src/web/index.html` 挂载 `/src/app/main.ts`。`WorkspaceShell.vue` 负责路由装配、懒加载 `features/*` 下的全部 11 个顶层业务页（均接入 `WorkspacePageLayout`）及按需加载账号弹窗（`CharacterDetailDialog.vue`、`ReferenceDetail.vue`），禁止被其他层反向导入。
- **业务竖切层（`features/`）**：按 9 个独立业务域组织，切片之间严格保持 0 交叉导入，且禁止直接导入 `workers/`。`features/timeline/` 包含候选队伍编辑器 `candidate-team/TeamWorkspace.vue` 与专属纯计算子目录 `domain/`；`features/analysis/` 包含图表配置 `charts/` 与面板顺序持久化 `panel-order.ts`；`features/compendium/` 为只读图鉴页与纯模型 `compendium-model.ts`。
- **跨切片领域层（`entities/`）**：按 `project -> account -> combat` 严格单向依赖，承载跨多个业务切片复用的领域模型、存储、IndexedDB 状态与共享业务组件：
  - `entities/combat/`：战斗增益、乘区公式树、命中展示、面板元数据、项目突变/同步与共享计算器 UI（含统一 `CalculatorBuffPicker.vue`、`CalculatorBuffCard.vue`、`CalculatorHitBuffRow.vue`、`use-reverse-buff-constraints.ts`），对外统一经公开出口 `entities/combat/index.ts`（仅 `project/mutations.ts` 与 `project/hydration.ts` 允许跨层直引），禁止重新导出 `@leyline/engine` 运行时值。
  - `entities/account/`：9 个纯 TS 账号领域模块（`model/`）、IndexedDB 与文件读写适配（`storage/`）、账号域状态（`stores/`）、权威圣遗物卡片与装备条（`artifacts/`）、角色详情与培养组件（`characters/`，含 `LevelPicker.vue`）及共享库页控件（`library/`，含 `CelticKnot.vue`、`use-library-browse.ts`、`LibraryRoleFilter.vue`）。
  - `entities/project/`：共享时间轴纯模型与 Worker 任务协议（`timeline/`，含 `timeline-task.ts`）、项目/计算器会话与时间轴状态（`stores/`）、共享队伍面板与草稿底层（`teams/`，含 `use-team-draft.ts`、`TeamDraftBody.vue`）、共享计算器与已保存伤害 UI（`ui/`，含 `CalculatorActorRow.vue`、`CalculatorSourceDialogs.vue`）及共享分析底座（`analysis/`，含 `AnalysisWorkspaceShell.vue`、`AnalysisContextBar.vue`、`use-analysis-target-context.ts`、`use-analysis-worker.ts`、`use-artifact-writeback.ts`）。
- **通用底座层（`shared/`）**：领域无关基础设施，划分为 8 个平级子目录（共 74 个文件），禁止依赖 `entities/`、`features/`、`app/` 或 `workers/`。跨子目录一律按具体文件路径直接导入，不设 `index.ts` 汇总出口（barrel），并强制执行单向 DAG：`shared/workbench/` → `shared/overlays/`、`shared/game/`、`shared/ui/`；`shared/overlays/` 与 `shared/game/` 相互独立并可向下依赖 `shared/ui/`；`shared/{workbench,overlays,game,ui,charts}/` → `shared/platform/` → `shared/lib/`；`shared/{workbench,overlays,game,ui,charts,platform}/` → `shared/styles/`（`.css` 导入仍仅限 `app/main.ts`）；`shared/lib/` 与 `shared/styles/` 为叶子目录。`shared/platform/local-storage.ts` 是全站唯一允许直接访问 `localStorage` 的网关；`shared/lib/clone-reactive.ts` 是纯 TS 模块中唯一允许导入 `vue` 用于响应式解包的例外。
- **后台线程层（`workers/`）**：
  - `workers/timeline.worker.ts`：导入 `@leyline/engine`、`entities/combat` 与 `entities/project/timeline/timeline-task.ts`，执行完整时间轴求值、单段命中快路径与同轴候选配装对比。
  - `workers/analysis.worker.ts`：聚合 `features/{analysis,reverse,projection}/types.ts` 任务协议，按任务类型懒加载纯计算入口 `features/analysis/visualization.ts`、`features/analysis/optimization.ts`、`features/reverse/reverse-damage.ts` 与 `features/projection/runner.ts`。

项目页缓存与跨页命令共享 `account-lifecycle.ts` 的会话标识，由账号 ID、单账号移除次数和全量清空次数组成。切换账号保留各自的草稿。删除账号或全量替换后，即使恢复同一 ID，旧的缓存实例也不能发布或清除计算器快照、消费配装或导入命令、接收时间轴分析选区。

## 分层归属原则

- 单一业务域独占的页面、子面板、专属组合式与专属计算逻辑归入对应 `features/<name>/`。
- 被两个及以上业务切片共用的领域模型、持久化状态或业务组件，按职责与依赖方向归入 `entities/{combat,account,project}/`。
- 与具体业务概念无关的视觉 token、样式表、通用控件、ECharts 封装、平台适配与纯工具归入 `shared/`。

## 已落地的机器门禁

以下规则由 [check-architecture.mjs](../../tools/scripts/checks/check-architecture.mjs) 与 [web-gates.mjs](../../tools/lib/checks/web-gates.mjs) 执行（`pnpm check` 或 `pnpm architecture:check` 触发），构建闭包规则由 [check-build.mjs](../../tools/scripts/checks/check-build.mjs) 执行（`pnpm build:check` 触发）：

| 门禁 | 约束内容 |
| --- | --- |
| 顶层目录白名单 | `ALLOWED_WEB_SRC_DIRS` 限定 `src/web/src/` 仅允许 `app`、`features`、`entities`、`shared`、`workers` 五个目录，`ALLOWED_WEB_SHARED_DIRS` 限定 `src/web/src/shared/` 仅允许 `styles`、`ui`、`overlays`、`workbench`、`game`、`charts`、`platform`、`lib` 八个目录，二者根目录均仅允许 `.d.ts` 文件。 |
| `checkAppPurity` | `src/web/index.html` 须加载 `/src/app/main.ts`；`app/` 禁止出现子目录且仅允许固定 5 个文件；`WorkspaceShell.vue` 异步导入的 `features/*.vue` 顶层页均须渲染 `<WorkspacePageLayout`。 |
| `checkWebLayerDirection` | 禁止非 `app/` 反向导入 `app/`；禁止 `features/<A>/` 导入 `features/<B>/`（`A !== B`）或 `workers/`；禁止 `shared/` 导入 `entities/`、`features/`、`app/`、`workers/`，并强制 `shared/` 8 个子目录内部单向 DAG（`workbench` → `overlays`/`game`/`ui`，`overlays`/`game` 相互独立 → `ui`，`{workbench,overlays,game,ui,charts}` → `platform` → `lib`，`{workbench,overlays,game,ui,charts,platform}` → `styles`，`lib`/`styles` 为叶子目录；`.css` 文件归口与导入限制另由 `checkWebCssFile` 与 `finalizeWebStyleGates` 强制）；禁止 `entities/account/` 导入 `workers/`；强制 `entities/project -> entities/account -> entities/combat` 单向依赖。 |
| `PURE_TS_MODULE_PATTERN` / `violatesDomain` | `shared/lib/`、`shared/platform/`、`entities/combat/` 纯子目录与 `index.ts`、`entities/account/model/`、`entities/project/timeline/`、`entities/project/analysis/`（非 `use-*.ts`）、`features/timeline/domain/`、`features/compendium/compendium-model.ts` 及各切片纯计算模块禁止依赖 `.vue`、跨 feature 模块、UI/状态层模块及 `vue`/`pinia`/`echarts`（仅 `shared/lib/clone-reactive.ts` 允许导入 `vue`）。纯领域模型与计算模块也禁止导入 `shared/platform/` 和 `shared/lib/clone-reactive.ts`。 |
| `checkWorkerPurity` | `workers/` 运行时依赖图禁止到达 `.vue` 或由 `check-architecture.mjs` 的 `UI_STATE_LAYER_PATTERN` 匹配的 UI/状态层模块，禁止导入 `vue`、`pinia`、`echarts`。 |
| `crossesDomainCalc` | `entities/combat/` 外部的非测试模块导入 `entities/combat/{buffs,factors,hits,panel,presentation,project}/` 时须走公开出口 `entities/combat/index.ts`（例外：`project/mutations.ts`、`project/hydration.ts`）。 |
| `crossesTimelineEntity` | `entities/project/timeline/` 外部的非测试模块导入 `entities/project/timeline/` 子模块时须走公开出口 `entities/project/timeline/index.ts`（例外：`timeline-task.ts` 作为 Worker 协议模块隔离，仅限 `workers/timeline.worker.ts` 与 `entities/project/stores/timeline-project.ts` 直引）。 |
| `checkWebCalculatorEngineReexport` | `entities/combat/` 禁止重新导出 `@leyline/engine` 运行时值，调用方须直接从 `@leyline/engine` 导入。 |
| `localStorage` 单一网关 | `LOCAL_STORAGE_OWNER_PATH` 限定 `src/web/src/` 内仅 `shared/platform/local-storage.ts` 可直接引用 `localStorage`。 |
| `clonePlain` 单点真值 | `checkWebAstNode` 禁止在 `src/web/src/` 重复声明 `clonePlain`（须从 `@leyline/engine` 导入）；生产代码禁用 `JSON.parse(JSON.stringify(...))`。 |
| CSS 与权威圣遗物卡片门禁 | `checkWebCssFile` 与 `finalizeWebStyleGates` 强制全部 `.css` 仅限 `shared/styles/` 内的 6 个全局文件（0 `domain-*.css`）、仅 `app/main.ts` 可导入 `.css`、声明 `@layer`、0 硬编码 hex、除 `base.css` 外 0 `!important`、`primitives.css` 0 未消费 `.ui-*` 原语、0 `data-accent`/`.tone-*`/元素名 `data-tone` 遗留、非 `tokens.css` 0 裸用 `--neutral-*` 与非元素语义 `--element-*`、唯一 `color-mix()` 配方 `≤ 25`；`tools/lib/checks/formatting.mjs` 另行守护 `shared/styles/*.css` 的 2 空格缩进、块间空行、单引号与禁用裸 `0px`（含安全例外）；`checkWebVueGates` 禁止 Vue `<style>` 块，并禁止在 `entities/account/artifacts/` 之外手写 `kind="artifacts"` + `substats` 圣遗物卡片。 |
| `checkMixedDirectory` | 禁止业务目录混放平铺代码文件与子目录；`features/<name>/` 根目录除外，允许切片内直接平铺自身文件（全局放行 `index.ts`、`vite.config.ts`、`playwright-runtime.json`）。 |
| `check-build.mjs` | 校验生产构建全量清单不含已退役 UI（`RETIRED_UI_PATTERN`），`src/app/WorkspaceShell.vue` 动态入口闭包不包含 `shared/charts/`、`echarts-*`、`EChartCanvas`；守护单文件与首屏/工作台 gzip 体积预算。 |

## 当前模块清单

`src/web/src/` 当前共 375 个文件（含根目录 `display-modules.d.ts` 1 个）：

| 层级 | 目录 | 文件数 | 主要内容 |
| --- | --- | --- | --- |
| 应用装配 | `app/` | 5 | `main.ts`、`App.vue`、`WorkspaceShell.vue`、`WorkspaceSidebar.vue`、`routes.ts` |
| 业务竖切 | `features/account/` | 11 | `AccountLibrary.vue`、`AccountConfigurations.vue`、`AccountSettings.vue`、`import/`（含 `enka-import.ts`、`mona-import.ts`）、`settings/` |
| 业务竖切 | `features/teams/` | 1 | `TeamLibrary.vue` |
| 业务竖切 | `features/calculator/` | 7 | `DamageCalculator.vue`、基础/结果面板及专属组合式 |
| 业务竖切 | `features/timeline/` | 58 | `TimelineWorkspace.vue`、`canvas/`（含统一横竖排 `TimelineCanvasTracks.vue`）、`editor/`、`inspector/`、`toolbar/`、`candidate-team/TeamWorkspace.vue`、`composables/`、`domain/` |
| 业务竖切 | `features/analysis/` | 32 | `DamageAnalysis.vue`、`ArtifactOptimizerPanel.vue`、`visualization.ts`、`optimization.ts`、`panel-order.ts`、`charts/`（含 `stat-gain-chart.ts`）及可视化/优化子面板 |
| 业务竖切 | `features/projection/` | 16 | `ArtifactProjection.vue`、`use-artifact-projection.ts`、`runner.ts`、`types.ts`、`ProjectionPanelFrame.vue`、`use-projection-target-form.ts`、`use-projection-farming.ts` 及刷本推演（`ProjectionFarmingPanel` / `ProjectionFarmingResults`）、重塑强化、圣遗物生成子面板 |
| 业务竖切 | `features/reverse/` | 6 | `DamageReverse.vue`、`use-damage-reverse.ts`、`reverse-damage.ts`、`types.ts` 及约束、结果子面板 |
| 业务竖切 | `features/compendium/` | 7 | `CompendiumPage.vue`、`CompendiumCharacterDialog.vue`、`CompendiumActionList.vue`、`CompendiumEquipmentDialog.vue`、`CompendiumBuffGrid.vue`、`CompendiumHitList.vue`、`compendium-model.ts` |
| 业务竖切 | `features/settings/` | 6 | `AppSettings.vue`、色板预览、库分页、自动保存、快捷键与许可说明 |
| 跨切片领域 | `entities/combat/` | 31 | `buffs/`（4）、`factors/`（4）、`hits/`（1）、`panel/`（3）、`presentation/`（1）、`project/`（3：`mutations.ts`、`hydration.ts`、`index.ts`）、`ui/`（14：含统一 `CalculatorBuffPicker`、`CalculatorBuffCard`、`CalculatorHitBuffRow`、`use-reverse-buff-constraints.ts`）、公共出口 `index.ts`（1） |
| 跨切片领域 | `entities/account/` | 76 | `model/`（9）、`storage/`（5：`account-vault.ts`、`indexed-snapshot-store.ts`、`saved-damage.ts`、`saved-timeline.ts`、`mona-export-io.ts`）、`stores/`（7）、`artifacts/`（18：含权威 `ArtifactSummary`、`EquipmentStrip`、`StatPicker`、`StatFilterChoices`）、`characters/`（18：含 `LevelPicker.vue`）、`library/`（19：含 `CelticKnot.vue`、`use-library-browse.ts`、`LibraryRoleFilter.vue`） |
| 跨切片领域 | `entities/project/` | 42 | `timeline/`（12：含 `timeline-task.ts`）、`stores/`（7：含 `calculator-session.ts` 与时间轴状态）、`teams/`（7：含 `TeamLibraryPanel`、`TeamCard`、`TeamEditorDialog`、`TeamDraftBody`、`use-team-draft.ts`）、`ui/`（8：`CalculatorBuildSection`、`CalculatorActorRow`、`CalculatorSourceDialogs`、`SavedDamageList`、`SavedTimelineList`、`TimelineShortcutEditor`、`TimelineShortcutsDialog`、`use-calculator-sources.ts`）、`analysis/`（8：`AnalysisWorkspaceShell`、`AnalysisContextBar`、`use-analysis-target-context`、`use-analysis-worker`、`use-artifact-writeback`、`engine-adapters`、`target-derivation`、`types`） |
| 通用底座 | `shared/styles/` | 7 | 6 个全局 `@layer` CSS 样式表（`tokens`/`base`/`primitives`/`controls`/`widgets`/`timeline-canvas`）与 `palette.ts` |
| 通用底座 | `shared/ui/` | 14 | 纯基础 `Ui*` 原语：`ui-types.ts`、`UiBadge`、`UiBanner`、`UiButton`、`UiCard`、`UiField`、`UiPanel`、`UiRichText`、`UiTable`、`UiCancelButton`、`UiCloseButton`、`UiStatusBadge`、`UiDisclosureHeading`、`UiNumberStepper` |
| 通用底座 | `shared/overlays/` | 12 | `OverlayDialog`、`ConfirmationDialog`、`UnsavedChangesDialog`、`use-unsaved-changes.ts`、`ContextMenu`、`use-context-menu.ts`、`ToastViewport`、`toast-store.ts`、`use-error-toast.ts`、`CelticTooltip`、`tooltip-geometry.ts`、`use-floating-panel-drag.ts` |
| 通用底座 | `shared/workbench/` | 14 | `WorkspacePageLayout`、`GroupedPickerDialog`、`LibraryToolbar`、`LibraryEmptyState`、`LibraryFilterDialog`、`EditorActions`、`EditorNameField`、`FilterActions`、`ImportActions`、`SortPanel`、`ChoiceGroup`、`SingleSelectPicker`、`MultiSelectPicker`、`use-details-dropdown.ts` |
| 通用底座 | `shared/game/` | 9 | `GameIcon`、`CornerBadge`、`CardReplaceMark`、`SlotPlaceholder`、`WeaponPlaceholder`、`StatLabel`、`RarityFilter`、`FormulaDrilldown`、`FormulaDrilldownNode` |
| 通用底座 | `shared/charts/` | 5 | `EChartCanvas.vue`、`echarts-engine.ts`、`echarts-bundle.ts`、`echarts-advanced.ts`、`echarts-theme.ts` |
| 通用底座 | `shared/platform/` | 5 | `local-storage.ts`、`desktop.ts`、`clipboard.ts`、`enka.ts`、`local-cache-cleanup.ts` |
| 通用底座 | `shared/lib/` | 8 | `workbench-labels.ts`、`formula-tree.ts`、`rich-text.ts`、`content-document.ts`、`download.ts`、`catalog-release.ts`、`character-info.ts`、`clone-reactive.ts` |
| 后台线程 | `workers/` | 2 | `timeline.worker.ts`、`analysis.worker.ts` |
