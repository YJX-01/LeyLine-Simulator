# 计算器、时间轴与分析

四个项目级入口共享原生无壳项目模型（`definitions: []`、统一 `project.buffs[]`）与共享求值引擎，公式和边界以 [docs/calculation.md](../../../../docs/calculation.md) 与 [src/web/README.md](../../../../src/web/README.md#队伍轴与独立计算) 为准。

## 独立伤害计算器

- **入口**：[DamageCalculator.vue](../../../../src/web/src/pages/calculator/DamageCalculator.vue) → `src/web/src/domain/calculator/`（按 `project/`、`hits/`、`buffs/`、`factors/`、`panel/`、`presentation/` 组织）。**跨子域（`timeline/`、`analysis/`）必须通过 [calculator/index.ts](../../../../src/web/src/domain/calculator/index.ts) 导入，不得引用私有子路径。**
- **边界**：与时间轴共用 `evaluateNativeTimeline`，仅在单点试算上叠加暴击与期望双口径、所选招式姿态前提与面板化增益开关。保有独立的配装、候选与基准；打开已保存记录或计算文件时经 [action-states-hydration.ts](../../../../src/web/src/domain/workbench/action-states-hydration.ts) 自动将内置官方定义对齐至当前版本并清理废弃事实，自定义定义保留原快照。需要锁面板的命中默认走引擎 L3 虚拟即时捕获，无需伪造 `capture` 记录。

## 时间轴 NLE 与同轴换装

- **入口**：[TimelineAxisWorkspace.vue](../../../../src/web/src/pages/timeline/TimelineAxisWorkspace.vue)、[TimelineEditor.vue](../../../../src/web/src/components/timeline/editor/TimelineEditor.vue)、[TeamWorkspace.vue](../../../../src/web/src/components/account/characters/TeamWorkspace.vue) → `src/web/src/domain/timeline/`（`actions/`、`editing/`、`inspector/`、`nle/`、`projection/`）与 `src/web/src/domain/workbench/`（`project-mutations.ts`、`axis-task.ts`、`state-override.ts`、`action-states-hydration.ts`）；持久与编辑器状态在 `src/web/src/stores/axis/{axis-workspace,axis-editor}.ts`。
- **单轨显式编排**：动作轨拆分为常规 / E / Q 三排并附冷却带与常驻智能磁吸。录入动作时一次性由 `spawnActionChildren` 与 `spawnBuffsForRecords` 生成派生命中、召唤节拍、产球（`derivedFrom`）与子增益（`parentId`，仅读动作 `spawnsBuffs` 与施放者自身装备 `onActionKinds`）；子项可独立调时、解组或删除且不复活，移父/删父整组联动。血量/治疗追踪、离场自动追击与旧版“补充观测”抽屉均已移除。
- **默认可算、站场与冻结项**：未显式填写的战斗条件按五类默认规则回退，推定假设随 `DamageResult.assumptions` 返回供详情栏一键覆写，零回写伤害记录。站场按单点覆写、状态区间、显式 `fieldSwitch` 切人、开场首位四级解析，录入后台动作时自动显式插切人。能量与冷却模拟已冻结实施，仅在求值末尾只读输出充能曲线与可行性提示，不影响伤害或增益。
- **轨道分工与光标实时面板**：增益轨（含全局增益轨）承载属性/减益，状态轨承载附魔、专属资源层数与形态；锁面板标识归属发生捕获的伤害点。未选中记录时默认浮窗 [AxisCursorInspector.vue](../../../../src/web/src/components/timeline/inspector/AxisCursorInspector.vue) 通过 `createTimelinePanelReader` / [cursor-snapshot.ts](../../../../src/web/src/domain/timeline/inspector/cursor-snapshot.ts) 展示当前时刻实时面板（自动排除 `offPanel` 与限命中 `appliesTo`）及生效定时/常驻增益。
- **同轴换装**：在 `TeamWorkspace.vue` 中固定原轴与时刻，直接替换候选队员完整配装快照后独立重算基准与候选。

## 伤害分析、圣遗物优化与伤害反推

- **入口**：[DamageAnalysis.vue](../../../../src/web/src/pages/analysis/DamageAnalysis.vue)（伤害可视化 + 圣遗物优化）、[DamageReverse.vue](../../../../src/web/src/pages/analysis/DamageReverse.vue)（伤害反推）→ `src/web/src/domain/analysis/`（`visualization.ts`、`optimization.ts`、`reverse-damage.ts`）与 `src/engine/src/analysis/`（`damage/`、`fast-evaluator/`、`optimizer/`）。
- **跨页桥接与权威复算**：`DamageAnalysis.vue` 通过只读 [calculator-session.ts](../../../../src/web/src/stores/workspace/calculator-session.ts) 实时承接伤害计算当前命中上下文（亦可载入已保存记录）。圣遗物优化在搜索期使用快速求值器 + 分支定界/启发式预筛，收敛后 Top-K 方案必须经正式 `evaluateTimeline` 与 `computeMultiplierDiff` 复算权威数值，再执行显式回写（应用到计算器 / 存为组合 / 存为配置）。

## 双 Worker 与结果过时排查

- **计算器与时间轴**：沿 [axis-task.ts](../../../../src/web/src/domain/workbench/axis-task.ts)、[axis.worker.ts](../../../../src/web/src/workers/axis.worker.ts) 与 [axis-workspace.ts](../../../../src/web/src/stores/axis/axis-workspace.ts) 核对请求、引擎读数与页面采纳结果。
- **分析、优化与反推**：运行在独立 ES 模块 [analysis.worker.ts](../../../../src/web/src/workers/analysis.worker.ts)（按需懒加载，与 `axis.worker.ts` 解耦），支持流式进度与取消。
- **排查要点**：遇到“编辑后闪跳或显示旧结果”，核对会话、任务与修订标识，确认编辑使旧结果失效、取消中止任务、迟到结果被丢弃。

## 短验证

- 计算器条件与卡片：`pnpm exec vitest run tests/workflows/damage-calculator.test.ts tests/workflows/formula-and-panel.test.ts`
- 时间轴 NLE、增益与光标面板：`pnpm exec vitest run tests/workflows/timeline-editing.test.ts tests/engine/timeline-buffs-and-state.test.ts tests/engine/timeline-scheduler.test.ts`
- 伤害分析、优化、推演与反推：`pnpm exec vitest run tests/engine/damage-analysis.test.ts tests/engine/fast-evaluator.test.ts tests/engine/artifact-optimizer.test.ts tests/engine/team-artifact-optimizer.test.ts tests/engine/artifact-projection.test.ts tests/engine/reverse-damage.test.ts tests/workflows/analysis-and-optimization.test.ts tests/workflows/projection-and-reverse.test.ts`
- 浏览器回归（串行单 worker）：`pnpm exec playwright test tests/e2e/dev/timeline-nle.spec.ts --project=chromium --workers=1 --reporter=line` 或 `tests/e2e/dev/analysis-and-optimizer.spec.ts`
