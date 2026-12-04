# 「伤害分析」页重构与圣遗物优化设计方案

## 1. 背景、决策与工作区约定

### 1.1 已确认产品与技术决策

1. **原时间轴汇总视图收进「时间轴」页内**：现有 [AxisAnalysisView.vue](../../src/web/src/components/AxisAnalysisView.vue) 属于时间轴项目的全轴与目标伤害汇总，迁入「时间轴」页内作为子视图，不再独占一级导航「伤害分析」页。
2. **「伤害分析」页重新定位**：以当前独立伤害计算对象为中心，提供**圣遗物优化**与**伤害效果可视化分析**工作台；数据来源直连「伤害计算」页发布快照及已保存伤害列表，不强迫重复配置。
3. **圣遗物优化先用纯 TypeScript，不急于引入 Rust/WASM**：在 `@leyline/engine` 中构建冻结上下文快速求值内核与改进版分支定界优化器，配合独立 Web Worker 异步执行；按真实 benchmark 数据与判定门槛决定后续是否需要 WASM 加速。
4. **独立 Worktree 隔离开发**：主仓库 `main` 上存在其他并行工作，所有改动仅在独立 worktree 中推进，严禁触碰主仓库工作区与 `main` 分支已有文件。
5. **主从代理分工原则**：主代理负责统筹设计契约、共享接口与阶段验收；单模块实现、图表组件编写、单元测试与回归用例迁移由子代理分片完成，控制主上下文体积。

### 1.2 Worktree 环境与离线依赖准备

| 项目 | 约定值 |
| --- | --- |
| 主仓库路径 | `D:\fish\LeyLine-Simulator`（保持只读，不改动追踪文件） |
| 独立 Worktree 路径 | `D:\fish\LeyLine-Simulator\.worktrees\damage-analysis` |
| 开发分支 | `feat/damage-analysis-redesign`（基于 `b7c7930f`） |
| 排除配置 | 已写入主仓 `.git/info/exclude`（`.worktrees/`），不修改 `.gitignore` |
| 离线依赖安装（Phase 1 启动时） | 在 worktree 目录以 `BypassSandbox: true` 执行 `pnpm install --frozen-lockfile --offline --store-dir D:\fish\LeyLine-Simulator\.cache\pnpm-store`（缺失单包时回退在线 `--frozen-lockfile`） |
| 浏览器夹具准备 | 将被 `.gitignore` 忽略的 `.references/enka/official-example.json` 复制到 `.worktrees/damage-analysis/.references/enka/` 以运行本地 Playwright 用例 |

### 1.3 模块边界与架构红线

来自 [check-architecture.mjs](../../tools/scripts/checks/check-architecture.mjs) 与 [AGENTS.md](../../AGENTS.md) 的硬性约束：

- **依赖方向**：`@leyline/schema` 无依赖；`@leyline/engine` 仅依赖 `@leyline/schema`，**严禁**导入 `@leyline/game-data`、Node 内置模块（`node:*`）、Vue/Pinia 或任何第三方图表库。
- **跨包导出**：所有对外接口必须经包入口（如 `src/engine/src/index.ts` 或 `package.json` 声明的 `exports`）导出，禁止跨工作区相对路径导入。
- **领域层纯净度**：`src/web/src/domain/**` 禁止导入 Vue、Pinia、stores 或 UI 组件；无运行时循环依赖。
- **词条档位数据边界**：`artifact-rolls.json` 与 `effective-roll-basis.json` 当前仅由 `@leyline/web` 通过 Vite 虚拟模块读取，未从 `@leyline/game-data` 导出。`@leyline/engine` 新增分析函数需通过可选参数接收词条档位/有效基底表，并提供标准五星/四星默认常量，或将公共常量抽至 `@leyline/schema`。
- **测试与源码禁区**：测试统一置于 `tests/`（禁止置于 `src/`）；源码禁止引用 `.references` 或 `tools/data/sources`。

---

## 2. 现状摸底与影响清单

### 2.1 页面与导航耦合点

1. **[WorkspaceShell.vue](../../src/web/src/pages/WorkspaceShell.vue)**
   - 第 5 行导入 `AxisAnalysisView`；第 49 行 `Page` 包含 `'analysis'`。
   - 第 101–102 行 `isAxisPage = page === 'timeline' || page === 'analysis'` 与 `needsAxis = isAxisPage || page === 'team'` 将 `analysis` 强绑定到 `axisStore` 懒加载和 `.axis-page` 包装区。重构时须将 `'analysis'` 移出 `isAxisPage` 与 `needsAxis`，并在第 103–105 行滚顶监听中覆盖 `current === 'analysis'`。
   - 第 114 行 `activeDomain` 仍保持 `'analysis'` 属于 `'project'`。
   - 第 299–301 行 `<KeepAlive><DamageCalculator v-if="page === 'calculator'" ref="calculator" /></KeepAlive>` 保留计算器草稿与 `dirty` 状态；切换页面仅关闭临时弹窗，不触发未保存离开提示。
   - 第 380–383 行时间轴内 `.axis-summary` 存在 `data-testid="workspace-total"` 与按钮「进入伤害分析」；第 412–421 行在 `page === 'analysis'` 分支挂载 `AxisAnalysisView`。
2. **[AxisAnalysisView.vue](../../src/web/src/components/AxisAnalysisView.vue)**
   - 接收 `project`、`result`、`recordTimes`，触发 `navigate-team`、`navigate-timeline`、`open-point`、`toggle-damage`。
   - 迁入「时间轴」页内后建议采用 `ChoiceGroup` 切换「轴编辑」与「伤害构成」，避免时间轴底部汇总与 `AxisAnalysisView` 同时渲染重复的 `data-testid="workspace-total"`；点击逐点贡献条目 `@open-point` 时切回「轴编辑」并定位选中记录，保留「调整候选配装」按钮直达配队页。

### 2.2 受影响的 Playwright 用例与文档

| 文件 | 涉及行号 | 原有断言路径 | 迁移方向 |
| --- | --- | --- | --- |
| [character-definition.spec.ts](../../tests/browser/development/character-definition.spec.ts) | L69–70, L93–106 | 点 `workspace-nav-analysis` → 操作「调整候选配装」/「逐点贡献」/「分析定位」 | 改为在 `workspace-nav-timeline` 内切换「伤害构成」子视图并保留定位检查 |
| [design-language.spec.ts](../../tests/browser/development/design-language.spec.ts) | L63–64, L102–129 | L63–64 同上；L105–108 强校验 `region[name="伤害分析"]`、无截断控件、390×844 零横向溢出 | L63–64 迁至时间轴内子视图；L105–108 继续针对新版「伤害分析」页生效 |
| [unsaved-actions.spec.ts](../../tests/browser/development/unsaved-actions.spec.ts) | L80–81 | 点 `workspace-nav-analysis` → 点「调整候选配装」 | 改为在 `workspace-nav-timeline` 内切换到「伤害构成」后点「调整候选配装」 |
| [src/web/README.md](../../src/web/README.md) | L53, L121 | 描述「伤害分析」为全轴汇总页 | 同步更新为时间轴子视图与新版「伤害分析」定位说明 |

### 2.3 引擎求值热路径瓶颈实测清单

通过追踪 `useCalculatorEvaluation` → `axis.worker.ts` → `evaluateTimeline` → `evaluateDependencyGraph` → `evaluateRuntimeHit` / `evaluateCombatBindings` / `interpretFormula`，定位到以下 5 类决定搜装速度的核心瓶颈：

1. **内外层重复 Zod 校验与结构扫描**：
   - 外层 `evaluateTimeline`（`timeline/index.ts:4`）、`prepareStructuredBuilds`（`build/build-context.ts:94,109,113,122,256,291,293,310,336,341`）、`evaluateDamageQuery`（`runtime/queries.ts:40,45,58`）和 `evaluateCombatBindings`（`runtime/context.ts:458–478,491–533`）重复全量校验。
   - **内层热循环瓶颈**：`CalculationSession.known`（`core/session.ts:56`）与 `interpretFormula`（`core/interpret.ts:82,156,216`）在**每一次算术节点与函数调用**上均调用 `calculationValueSchema.safeParse`。
2. **`JSON.stringify` / `canonicalJson` 键构造与缓存抖动**：
   - `prepareStructuredBuilds`（`build/build-context.ts:98–100`）每次对整队定义做 `isCacheableJson` + `JSON.stringify`，且缓存上限仅 16 条（L22），搜装循环 100% 未命中；`canonicalJson` 与 `validateContextDefinitions` 重复序列化源码记录。
3. **重复编译与冻结**：
   - 每次缓存未命中都重新执行 `compileCalculation`（`core/compile.ts:52–346`）、深度 `Object.freeze` 与 `validateCharacterBindings`。
4. **全量 Trace 分配与全量面板读取**：
   - 每次读取属性/节点均分配 `CalculationTraceNode` 并复制 `dependencies` 与 `sourceRefs`（`core/session.ts:46–48`），`absorb` 再次复制全量数组（`runtime/queries.ts:13–21`）。
   - `evaluateRuntimeHit`（`project/project.ts:325`）无条件调用 `readRuntimePanel` 计算全部 19+ 项属性与 BFS `panelTrace`。
5. **线性扫描实例列表**：
   - `new BoundEvaluator`（`runtime/context.ts:38–56`）每次从零构建所有映射表与排序区间；`contributions()`（`runtime/context.ts:317–363`）在每次属性查询时线性遍历全量 `this.instances`。

---

## 3. 新版「伤害分析」页信息架构与 UI 设计（待用户审阅确认）

> 本节UI设计需在进入代码实施前由用户确认，且全程严格遵守 [docs/interface.md](../../docs/interface.md) 视觉与交互规范。

### 3.1 规范约束核对

- **语义根节点**：页面外层固定为 `<section class="panel library-page" aria-label="伤害分析">`，附带 `<LibraryCornerOrnaments />`，保证无障碍标题区与回归检查通过。
- **文案与排版纪律**：
  - 严禁使用中点 `·` 作为文案分隔符。
  - 严禁堆砌冗余解释性描述文本，状态与数值直接自明表达。
  - 字号与控件高度遵循：`页面标题 24px / 700`、`弹窗标题 20px / 700`、`分节与常规控件 16px / 700`、`正文标签 14px`；控件高度分 `40px` / `32px` / `24px`，常规圆角 `7px`；数字采用 `tabular-nums`，完整精确值走原生 `title`（由 `CelticTooltip` 接管）。
- **色彩与零重型依赖**：复用 [palette.ts](../../src/web/src/styles/palette.ts) 七元素三阶色板与 [design-language.css](../../src/web/src/styles/design-language.css) 语义变量；所有图表均使用纯轻量 SVG / CSS 渲染，不引入 ECharts 等外部图表库；在 `390×844` 窄屏下自动折叠为单列布局，零横向溢出。

### 3.2 页面结构与交互流程

1. **顶部上下文栏（始终可见）**
   - 左侧展示当前分析上下文：角色头像/名称、当前命中技能与反应标签、队伍成员简标、当前基准暴击伤害与期望伤害。
   - 右侧操作区：「同步计算器」「已存伤害」「前往伤害计算」。
   - **预览态对比条**（当从优化列表选中某套方案对比时出现）：展示当前基准 vs 预览方案的差值与百分比提升，提供「清除预览」「应用到计算器」「存为圣遗物组合」「存为角色配置」。
2. **空态（尚未在伤害计算页开启计算且未载入已存伤害时）**
   - 复用 `LibraryEmptyState`，提供「前往伤害计算」与「从已存伤害载入」（复用 `SavedDamageList` 弹窗）两个明确入口。
3. **主视角切换（`ChoiceGroup`）**
   - 切换 **「伤害可视化」** 与 **「圣遗物优化」**；优化结果中点击任意方案可直接切换至「伤害可视化」并携带该方案作为对比候选。

#### 视角一：伤害可视化

围绕“加什么词条最赚、哪个增益最有效、换装赢在哪个乘区、双暴是否失衡” 4 个高频决策组织为 3 块有序卡片：

1. **词条边际收益**
   - 顶部轻量工具条：`ChoiceGroup` 切换词条档位（`平均档` / `最高档`，复用 [effective-roll-basis.ts](../../src/web/src/domain/account/effective-roll-basis.ts) 口径）与目标口径（`期望伤害` / `暴击伤害`）。
   - 左栏「+1 词条提升排行」：水平条形图列出有效副词条（大攻击、生命百分比、防御百分比、暴击率、暴击伤害、元素精通、元素充能等）增加 1 条后的伤害提升 `%`、绝对增量及相对最优词条的等效换算比。
   - 右栏「1～10 条边际递减曲线」：轻量多折线 SVG 图，纵轴为累计提升 `%`，横轴为追加词条数 `1..10`，支持鼠标悬停与点击定位显示各曲线精确读数。
2. **增益边际贡献**
   - 逐个开关当前已启用的角色增益、队友增益、武器特效与圣遗物套装效果，计算「撤除该增益后伤害损失」并换算为**该增益实际带来的边际提升 `%` 与伤害差值**。
   - 按贡献降序渲染水平排行条，条形颜色复用来源语义色板（角色/武器/圣遗物/队伍共鸣）。
3. **乘区归因与双暴诊断**
   - **乘区对比条**（有预览方案或计算器比较基准时显示）：对比基准与候选方案在核心乘区（基础倍率区、基础附加区、增伤区、双暴区、反应区、防御抗性区、独立乘区）的变化百分比，正向使用风元素绿、负向使用火元素红，下方可展开 `FormulaDrilldown` 查看完整乘区树。
   - **双暴配比与伤害区间**：展示当前暴击率/暴伤配比、暴击/期望/非暴击三态刻度条，以及相同双暴分下理论最优暴击暴伤参考点。

#### 视角二：圣遗物优化

1. **紧凑约束配置区**
   - **优化目标**：固定仅优化**期望伤害**（不设其他目标切换，保持计算器单次命中语义一致）。
   - **套装限定**（移除「不限套装」与「单 2 件」，因计算器严格限定增益，搜索过程不随意更改 4 件套）：
     - **指定 4 件套**（`{ mode: 'set4'; setId: string }`）：默认自动锁定当前配装激活的 4 件套（也可显式选择目标 4 件套）。
     - **多组 2+2 组合**（`{ mode: 'set22'; pairs: readonly [string, string][] }`）：支持同时勾选或配置多组 2+2 组合（例如 `A2+B2`、`B2+C2` 同场纳入搜索对比），2 件套均为静态属性加成。
   - **主词条范围**：时之沙、空之杯、理之冠可多选允许主词条（默认全选，随词条权重降序）。
   - **面板下限**：可选填写最小元素充能效率、暴击率、暴击伤害、元素精通、生命值、攻击力、防御力。
   - **库存范围与策略**：仅五星 / 最低强化等级（默认 +16 或 +20）/ 最低收藏等级 / 排除其他角色已装备圣遗物 / 搜索模式（`精确分支定界` vs `启发式预筛`）。
   - **执行与状态条**：操作按钮「开始优化」/「取消优化」，运行时显示进度条、已评估组合数、已剪枝分支数、当前阶段最优解与已耗时。
2. **Top-K 优化结果列表**
   - 每张方案卡复用 `ArtifactPortrait` + `ArtifactSetSummary` 展示 5 件套、有效词条数汇总、关键面板摘要（复用紧凑两列读数）、暴击/期望伤害及相对当前配装提升 `%`。
   - 单卡直接动作：「归因对比」（带入伤害可视化对比）、「应用到计算器」、「存为圣遗物组合」、「存为角色配置」。

---

## 4. 核心技术设计

### 4.1 跨页状态桥接（`src/web/src/stores/calculator-session.ts`）

- **单向发布只读快照**：`DamageCalculator.vue` 保持原有内部 `dirty`、`useUnsavedChanges` 与 `beforeunload` 逻辑不动；通过 `watchEffect` 将经 `prepareCalculatorDocument` 规范化后的只读快照同步发布到 `useCalculatorSessionStore`：
  - `document?: DamageCalculatorDocument`（已同步当前 `damage`、`enemy`、`hitTime` 与 `recordId`）
  - `selectedLabel: string`
  - `buffs: readonly CalculatorBuff[]`
  - `criticalPoint` / `expectedPoint` / `evaluating: boolean`
  - `effectiveStats: readonly StatKey[]`
  - `linkedConfiguration?: TeamConfigurationRef`
  - `accountId: string`
  - `applyBuild?: (build: Build) => void`（供分析页显式回写至计算器草稿）
- **独立性与账号切换安全**：分析页若从 `SavedDamageList` 载入快照，仅保留在分析页本地状态，不覆盖计算器页未保存内容；账号切换（`accountStore.account.id` 变更）时自动作废与旧账号绑定的缓存结果与候选预览。

### 4.2 纯 TS 两级求值内核（`src/engine/src/analysis/fast-evaluator.ts`）

核心思路是把“随圣遗物变化的最小增量”与“整场战斗的固定上下文”彻底剥离：

1. **外层冻结上下文（Prepare Once）**：
   - 将当前分析目标 `DamageCalculatorDocument` 中的**非圣遗物静态部分**一次性完成校验与构建：
     - 收集当前队伍已有套装定义 + 候选圣遗物池涉及的全部 `ArtifactSetDefinition`，合并编译为**唯一不可变 `CompiledCalculation`**。
     - 一次性完成 `Project`、`CombatContext`、`CombatFrame` 校验，冻结队友属性与非圣遗物基底（`whiteHp`、`whiteAttack`、`whiteDefense`、`characterBase + specialized + weaponSubstat`）。
     - 确定目标输出记录 `recordId` 及对应伤害节点、暴击/期望分支模式。
2. **套装结构外层预绑定（Per Set Config）**：
   - 仅当套装激活组合变化时，计算一次 `setCounts`、更新目标角色 `actor.effects`、过滤失效的 `effectRevisions`、处理显式触发套装 `applications` 策略与稀有套装 `categoryStacks`，并预构建目标属性/端口索引映射表（避免每次线性扫描 `instances`）。
3. **内层微秒级求值（Inner Hot Loop）**：
   - 使用 `Float64Array(19)` 汇总 5 件圣遗物的主词条查表值与副词条累加值，直接写入目标角色 19 个输入槽位。
   - 在核心解释路径（`CalculationSession` / `interpretFormula` / `BoundEvaluator`）引入轻量化执行模式开关：
     - 跳过 `calculationValueSchema.safeParse` 热循环校验（依赖外层一次性静态编译类型校验）。
     - 跳过 `CalculationTraceNode` 分配与 `sourceRefs`/`dependencies` 数组拷贝。
     - 跳过 `readRuntimePanel` 全面板与 `panelTrace` 提取；面板下限约束先直接读取目标对应属性表达式或快速求值所需属性。
4. **强一致校验门槛**：
   - 单元测试覆盖含暴击、增幅反应、剧变反应、多角色协同、属性转化（生命转攻、充能转增伤、精通转区）与 4 件套触发的典型队伍，强制要求 `fastEvaluate` 与正式 `evaluateTimeline` 标量结果相对误差 `< 1e-9`。

### 4.3 改进版分支定界（A*）圣遗物优化器（`src/engine/src/analysis/artifact-optimizer.ts`）

在参考 `.references/mona-community` `CutoffAlgo2` + `AStarCutoff` 思想的基础上做针对性修正与 TS 化落地：

1. **Super Artifact 构造与缺陷修正**：
   - 分别按 `(setId, slot, mainStat)`（套装位）与 `(slot, mainStat)`（散件位）构造虚拟上界圣遗物 `SuperArtifact`。
   - **修正 Mona 缺陷 1**：合并组内圣遗物时，`mainStat` 数值与所有出现过的 `substats` 均严格取 `Math.max`，避免混入未满级或四星圣遗物时上界偏小导致误剪最优解。
   - **修正 Mona 缺陷 2**：Top-K 最小堆在结果数**达到 K 之后**才启用堆顶门槛剪枝，确保严格 Top-K 均不被提前剪掉。
2. **剪枝效率增强**：
   - 启发式权重：基于当前基底给各有效词条追加 10 条标准档测灵敏度，降序排列沙/杯/头主词条及每组内圣遗物顺序，尽早抬高堆顶剪枝线。
   - 显式拆解两类套装模式：指定 4 件（`{ mode: 'set4'; setId: string }`，5 种散件掩码）与多组 2+2（`{ mode: 'set22'; pairs: readonly [string, string][] }`，每组对应 30 种掩码，同组或跨组共享 Top-K 最小堆剪枝线），在套装掩码层先用 5 件全 Super Artifact 做粗剪枝。移除「不限套装」与「单 2 件」以保证与计算器严格限定的 4 件套 Buff 语义一致。
   - **动态槽位重排**：在每棵子树内层递归前，按 5 个槽位当前候选列表长度升序排序，缩小分支扇出。
3. **非单调机制与超大仓库兜底**：
   - 支持两种运行模式：`exact-bnb`（严格分支定界）与 `heuristic-prefilter`（每 `(slot, mainStat)` / `(setId, slot, mainStat)` 组内按启发分保留前 N 件后运行分支定界）。
   - 检测到角色或目标配置存在反向/阈值型非单调词条时，向 UI 返回明确提示标记并允许用户一键切换安全模式。
4. **合作式调度与正式引擎复算**：
   - 内层循环每评估一定节点数（如 2000 次）检查时间片与取消信号 `shouldAbort()`，通过回调汇报进度与当前阶段最优解。
   - 搜索收敛后，将最终 Top-K 组合回放至正式 `evaluateTimeline` 计算完整 `DamageResult`、权威面板与乘区树，消除任何误差并直接服务可视化对比。

### 4.4 伤害可视化分析内核（`src/engine/src/analysis/damage-analysis.ts`）

- **`computeSubstatMarginalGains`**：复用快速求值器，在当前圣遗物面板上依次注入 `+1..+10` 条指定档位（平均/最高）各有效词条，输出单条排行、等效换算比与 10 步边际曲线。
- **`computeBuffAttributions`**：基于已激活的可切换 Buff/武器/套装清单，逐一撤除单条效应重新求值，返回逐项边际提升率 `%` 与伤害绝对差值。
- **`computeMultiplierDiff`**：解析基准与候选两次 `FormulaEvaluation` 的 `stages`（`skill-base`、`base-multiplier`、`base-flat`、`reaction-base`、`bonus`、`crit`、`defense`、`resistance`、`amplification`、`reaction-em`、`reaction-bonus`、`ordinary-elevation`/`elevation`），输出结构化乘区涨跌对比。
- **`computeCritBalance`**：读取当前暴击率、暴击伤害与期望/暴击/非暴击三值，计算同双暴总分下的理论最优配比参考点。

### 4.5 独立分析 Worker（`src/web/src/workers/analysis.worker.ts`）

- 与现有 `axis.worker.ts` 彻底解耦，避免相互抢占或终止误伤。
- 支持请求类型：`analyze-visualization`、`optimize-artifacts`、`cancel`；支持基于 `taskId` 的版本丢弃、流式 `progress` 回传与错误隔离。

### 4.6 纯 TS vs WASM 性能判定门槛

在 Phase 3 结束时使用离线生成的基准账号（`pnpm account:benchmark`，500～1000 件圣遗物规模）执行实测，作为是否维持纯 TS 方案的客观门槛：

| 指标 | 纯 TS 达标目标 | 触发 WASM 评估阈值 |
| --- | --- | --- |
| 单次内层快速求值耗时 | `< 50 μs` | 热点优化后仍 `> 120 μs` |
| 500 件指定 4 件精确搜索 | `< 2 秒` | 热点优化后仍 `> 6 秒` |
| 500 件多组 2+2（如 3～6 组）精确搜索 | `< 3 秒` | 热点优化后仍 `> 8 秒` |
| 500 件多组 2+2 启发式预筛模式 | `< 1.5 秒` | 预筛模式下仍 `> 5 秒` |

---

## 5. 分阶段实施路线与子代理分工

### Phase 1：导航解耦、时间轴收纳与跨页桥接骨架

- **目标**：修复原有错误导航关系，在不破坏现有计算器与时间轴功能的前提下建立新分析页骨架。
- **子代理分工**：
  - **子代理 A（时间轴收纳与测试迁移）**：将 `AxisAnalysisView.vue` 收进时间轴页内子视图（`ChoiceGroup` 切换，去重 `data-testid="workspace-total"`）；更新 `WorkspaceShell.vue` 解耦 `isAxisPage`/`needsAxis`；迁移 3 个受影响 Playwright 用例与 `src/web/README.md`。
  - **子代理 B（跨页桥接与分析页骨架）**：新建 `src/web/src/stores/calculator-session.ts`；在 `DamageCalculator.vue` 接入只读快照发布与 `applyBuildToCalculator`；新建 `src/web/src/pages/DamageAnalysis.vue` 含顶栏、空态、`SavedDamageList` 载入及视角切换壳。
- **阶段短验证**：
  - `pnpm architecture:check`
  - `pnpm typecheck`
  - `pnpm exec playwright test tests/browser/development/character-definition.spec.ts tests/browser/development/design-language.spec.ts tests/browser/development/unsaved-actions.spec.ts --project=chromium --workers=1`

### Phase 2：伤害可视化分析内核与轻量 SVG 图表上线

- **目标**：跑通词条边际收益、增益边际贡献、乘区对比与双暴诊断全链路可视化。
- **子代理分工**：
  - **子代理 A（引擎分析内核）**：在 `src/engine/src/analysis/` 实现 `damage-analysis.ts` 并经 `src/engine/src/index.ts` 导出；补齐 Vitest 单元测试（含边界词条、多 Buff、乘区差值校验）。
  - **子代理 B（Worker 与前端调度）**：实现 `src/web/src/workers/analysis.worker.ts` 与前端 composable `use-damage-analysis.ts`。
  - **子代理 C（纯 SVG/CSS 可视化组件）**：开发 `StatGainPanel.vue`、`BuffContributionPanel.vue`、`MultiplierDiffPanel.vue`，接入 `DamageAnalysis.vue`「伤害可视化」视角，严格复查光学对齐与 `390×844` 响应式。
- **阶段短验证**：
  - `pnpm architecture:check`、`pnpm typecheck`
  - 定向运行新增 `tests/unit/damage-analysis.test.ts`（Vitest）
  - 浏览器实测可视化页面渲染、交互tooltip、无横向溢出与无控制台错误

### Phase 3：纯 TS 快速求值内核、改进版 A* 优化器与优化界面

- **目标**：实现毫秒/秒级纯 TS 圣遗物优化闭环，跑出真实性能基准数据。
- **子代理分工**：
  - **子代理 A（快速求值内核）**：在 `src/engine/src/` 增加无 Trace/无热循环 Zod 轻量通道与 `fast-evaluator.ts`，完成 `fastEvaluate` vs `evaluateTimeline` `< 1e-9` 精确一致性单测。
  - **子代理 B（分支定界优化器与基准测试）**：实现 `artifact-optimizer.ts`（Super Artifact + 启发排序 + 严格 Top-K + 合作式取消/进度 + 预筛兜底），编写“小池暴力枚举 100% 一致性”单测与 `pnpm account:benchmark` 性能测量脚本。
  - **子代理 C（前端优化面板与回写闭环）**：在 `DamageAnalysis.vue`「圣遗物优化」视角实现约束表单、流式进度条、Top-K 方案卡片、联动「伤害可视化」归因对比、以及「应用到计算器 / 存为圣遗物组合 / 存为角色配置」。
- **阶段短验证**：
  - `pnpm architecture:check`、`pnpm typecheck`
  - 定向运行优化器与一致性 Vitest 用例 + 输出纯 TS 性能基准实测读数
  - `pnpm build` 后 `pnpm build:check`
  - 定向运行新版「伤害分析」Playwright 流程与回归测试（`--workers=1`）

### Phase 4（可选进阶扩展）

- 0～20 条总词条预算最优分配曲线（参考 Mona `OptimalStatGainCurve`）。
- 同角色不同武器 / 不同圣遗物套装横向排行对比。
- 若 Phase 3 性能实测触发第 4.6 节阈值，再立项评估 Rust/WASM 替换内层求值热循环。

---

## 6. 进度看板与风险记录

### 6.1 阶段状态

| 阶段 | 状态 | 说明 |
| --- | --- | --- |
| 前期调研与方案落盘 | 已确认 | 已创建独立 worktree 并已确认仅优化期望伤害、限定指定 4 件或多种 2+2 组合 |
| Phase 1：导航解耦与桥接骨架 | 已完成 | 已收进 `AxisAnalysisView` 到时间轴（含 `navigate('timeline')` 视图复位）、建成 `calculator-session` 桥接与 `DamageAnalysis.vue` 骨架；`architecture:check`（544 文件）、`typecheck`、`character-definition.spec.ts`、`design-language.spec.ts`、`unsaved-actions.spec.ts`（`team candidate Save on exit`）均在末次改动后通过；既有基线 `b7c7930f` 的 `unsaved-actions.spec.ts:20` 因 `vaultManaged` 吞掉 `localStorage` 异常属主干既有失败 |
| Phase 2：伤害可视化分析 | 已完成 | 已完成 `src/engine/src/analysis/damage-analysis.ts`（词条边际收益、增益边际贡献、乘区对比、双暴配比）、`analysis.worker.ts` 与 `use-damage-analysis.ts`、三大纯 SVG/CSS 可视化组件并接入 `DamageAnalysis.vue`；`architecture:check`（555 文件）、`typecheck`、`damage-analysis.test.ts`（14 项）、`damage-analysis-visualization.test.ts`（5 项）、`damage-analysis.spec.ts` 与 `design-language.spec.ts`（2 项）均在末次改动后通过 |
| Phase 3：纯 TS 圣遗物优化 | 已完成 | 已完成快速求值内核（`session.ts`/`interpret.ts`/`context.ts`/`fast-evaluator.ts`，13 场景相对误差 `<= 1.87e-16`、`78.00 μs/eval`）、改进分支定界优化器（`artifact-optimizer.ts`，仅期望伤害、`set4` 与多组 `2+2`，500 件基准：`set4 exact-bnb` `408 ms` / `3-pair set22 exact-bnb` `6,144 ms` / `heuristic-prefilter` `180 ms` & `1,750 ms`，均未触发 WASM 阈值）、Worker ES 分包拆解（`evaluation-project.ts` + `analysis.worker.ts` 懒加载）、`optimization.ts` / `use-artifact-optimizer.ts` / `ArtifactOptimizerPanel.vue` 与 `DamageAnalysis.vue` 全闭环接线 |
| Phase 4：进阶横评与预算曲线 | 暂缓 | 核心 Phase 1～3 已完成交付且纯 TS 未触发 WASM 阈值，Phase 4 优先级低暂不推进 |

### 6.2 已知风险与对策

1. **显式触发类 4 件套（如需要主动勾选才能生效的套装特效）**：优化前由约束区自动默认激活候选 4 件套核心增益（或按用户指定开关覆盖），并剔除已换下旧套装的 `effectRevisions`，防止 `validateRuntimeFrame` 报错。
2. **非单调机制导致的分支定界误差**：当目标角色或武器存在血量/阈值倒挂或上限截断之外的非单调曲线时，Super Artifact 上界可能不严格满足单调递增；识别潜在非单调节点时在界面提示并提供切换启发式预筛或扩大保留宽度的选项。
3. **跨页编辑一致与存储隔离**：计算器修改后 `calculator-session` 自动推进版本并通知分析页刷新可视化，但不会在后台静默覆写计算器草稿或账号仓库；保存圣遗物组合或角色配置必须经过显式操作并走各自既有校验与持久化流程。
