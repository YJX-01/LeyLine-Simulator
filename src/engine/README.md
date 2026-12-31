# engine

当前属性与直接伤害在attributes，时间轴校验及原生结构化求值入口在timeline，核心公式与项目求值在calculation。只依赖schema，并只计算调用者提供的快照。退休模拟器与旧自定义节点图已退场。公式及边界见[直接伤害](../../docs/calculation.md#伤害计算)。

| 入口 | 维护职责 |
| --- | --- |
| resolveStaticBuild | 成长、装备与静态修饰 |
| resolveBuild | 通过共同依赖图求属性 |
| evaluateDamage / evaluateSingleHit / createSingleHitScalarEvaluator | 独立单点上下文、轻量单段伤害求值与标量复用求值器 |
| calculation/snapshot（evaluateCalculatorBuffChoices / applyCalculatorBuffs / reconcileCalculatorHitState / prepareCalculatorEvaluationProject / evaluateCalculatorSingleHit） | 单人快照求值、条件与 Buff 控件归约、队友默认协调与捕获校验纯内核（零 UI 文案） |
| calculation/project/project-primitives（clonePlain / createDefaultEnemy / nextTimelineRecordId / appendAttributeCapture / appendSingleContributorReaction / pruneObsoleteProjectFacts） | 共享纯项目构造、克隆与废弃事实清理原语 |
| evaluateTimeline / evaluateNativeTimeline | 校验项目并统一走原生结构化求值（无壳 `definitions`；遇到退场的旧自定义公式/定义效果时返回显式 `unsupported` 诊断），并投影只读排程摘要与资源告警 |
| spawnActionChildren / spawnBuffsForRecords / spawnStatesForRecords / upsertTimelineBuffInterval / splitTimelineBuffInterval / isMultiInstanceAdditiveBuff / upsertStateOverrideInterval / splitStateOverrideAt / summarizeTimelineSchedule | 纯静态一次性生成新增动作的子命中、召唤节拍、产球、组合增益与机制状态条（含 `buff-intervals.ts` 与 `state-spawner.ts` 的同轨重叠裁剪、剪刀拆分与尾段解绑）；原生模式不写壳定义，纯只读汇总动作时长与取消点 |
| resolveFallbackHits / listActionCandidateHits | 无动作帧表角色的确定性主命中降级与动作候选命中列表查询 |
| compareTimelineLoadouts | 固定原轴动作、时刻与 `buffs`，替换候选队员完整 Build 独立重算并按新配装补生成解锁增益（兼容无壳 `definitions`） |
| compileCalculation | 检查模板数据闭包、精确版本、单位、依赖循环与展开预算，返回不可变程序 |
| evaluateFormula | 运行明确纯公式输出，返回known/unknown/invalid、按输出关联的诊断和逐节点追踪 |
| evaluateBoundFormula | 将角色/目标属性、参数、事实、效果与捕获按需绑定到相同纯公式解释器 |
| calculationEffectInstanceId | 用所有者、精确定义和触发事件构造适用事实引用的实例身份 |
| evaluateDamageQuery | 求明确技能命中或既有事件的输出，只累计该事件列出的伤害occurrence |
| selectCalculationValue | 按eventId+outputId或明确事件合计读取结果；缺失、删除或失效不自动改选 |
| checkInventoryFeasibility | 独立检查明确账号中的库存重复占用，不修改数学输出或装备引用 |
| compileStructuredCharacter | 校验v3角色的闭包、属性面板、命中输出、参数单位与全部绑定 |
| compileCharacterActions | 校验精确角色动作闭包（`calculation` 可选；省略时仍校验 `actions[]` 与角色天赋绑定），并检查可选状态声明的引用有效性 |
| collectCalculationRoots | 从明确注册表收集精确依赖，输出独立JSON；工具与浏览器共用 |
| prepareStructuredBuilds | 校验内容及配装，根据每名队员的快照汇总原始属性、命座与队伍天赋加级和条件效果 |
| createStructuredCombatContext / evaluateStructuredHit | 用已准备配装及明确世界事实求值稳定命中/输出，检查相关覆盖缺口 |
| evaluateAggregate | 逐贡献者求值、按声明依据排序和加权；在每个独立/联合概率状态内重排后求精确期望 |
| computeSubstatMarginalGains / computeEffectAttributions / computeMultiplierDiff / computeCritBalance / runDamageAnalysisWorkflow | 词条边际收益与曲线、增益边际贡献、乘区差值、双暴配比参考及单段/多段伤害分析编排 |
| createArtifactRollAnalyzer / createFiveStarRollAnalyzer | 四/五星圣遗物副词条档位统一分析内核（micro-units 整数求和、Enka 银行家舍入校验、概率分布与跨实例隔离缓存，数据表经参数注入） |
| createFastArtifactEvaluator | 复用编译闭包与轻量求值会话（跳过追踪与热循环校验），快速评估五部位圣遗物组合 |
| optimizeArtifacts / optimizeTeamArtifacts / runArtifactOptimizationWorkflow | 面向期望伤害的指定 4 件与多组 2+2 单人/整队分支定界圣遗物优化及 Top-K 精确复算编排 |
| runReverseSearch / buildGroupedBuffVariables / runReverseDamageWorkflow | 伤害反推引擎、无文案候选命中与场景矩阵编排及 Buff 变量分组剪枝搜索 |
| analyzeDustReroll / rankDustInventory / analyzeSanctifyingElixir / analyzeUpgradeDecision / simulateFarmingEvolution / compareFarmingRoi / generateArtifacts / runProjectionWorkflow | 统一多角色圣遗物推演内核、贝叶斯 4 词条后验及 7 类推演任务编排（外部概率与档位表经参数注入） |
| timeline（projectGlobalBuffSpans / projectActorBuffSpans / resolveTimelineBuffCore / buildActorEnergySeries / createOnFieldResolver / estimateActionTiming / summarizeTimelineDamageCore） | 时间轴 Buff 区间投影、能量序列、站场与动作时序冷却推导、敌人分段抗性及无文案多命中期望/DPS 聚合 |

角色、装备和公共效果在各自的授予处定义 Buff。修饰项从持有者、受益者、精炼、天赋参数和记录的战斗事实读取数值，触发器按项目中的动作或命中筛选事件。相加和比较要求单位相容，换算先统一来源单位再乘系数。

天赋参数按受益人的基础等级、命座和实际队伍读取。达达利亚提升全队普通攻击等级，丝柯克在队伍只有冰水元素且两者齐备时提升全队元素战技等级。队员元素待定时，只对可能随等级变化的参数报告缺项，固定持续时间和冷却仍可求值。

效果实例身份保留所有者、来源实体及修订、规则与触发事件。常驻效果显式permanent，在合法最大查询时刻3600000毫秒仍常驻；触发效果使用左闭右开区间和before/after。修订中的禁用、固定值及失效引用按现有语义执行，完整五类修订的接入状态登记于[计算资料](../../tools/data/README.md#计算支持与验证资料)。

calculation 中的纯公式编译不读取游戏目录或网络；调用者提供公式、表和来源的完整快照。相同完整身份可合并相同内容，冲突或缺修订直接拒绝。攻击、生命、防御和精通通过显式scale-to-damage转换；相加要求同单位，乘法至少一侧无量纲。

静态校验覆盖全部节点、属性和效果绑定，select和嵌套调用的运行输入按需读取。每次运行重新建立缓存与追踪，输入对象和编译快照独立；0乘未知仍为未知。运行限制为100000次访问、128层深度和100000条追踪，公式、属性、效果实例筛选与嵌套绑定共享预算，达到预算返回明确诊断。项目查询复用共同属性和公式解释器。

上下文读取明确区分owner、recipient和contributor。效果未解锁、命中筛选不符、区间已结束或适用事实明确为false时，跳过效果值的依赖；其余默认解析与回退规则见[统一默认解析与运行时回退](#统一默认解析与运行时回退)。端口输入由效果合并独占，不能重复手工绑定。只检查声明目标的效果，不穿透纯公式调用修改内部节点。

捕获按槽声明的技能、属性及阶段校验，来源事件必须满足所有者和时间约束。每项绑定独立选择捕获或动态读取，当前状态覆盖不会带到其他来源事件。属性和效果依赖循环返回cycle；规则可显式excludeCurrentEffect，运行时不自动消除循环。

事件来源图检查循环与已知的未来引用。同刻同序的不同事件按事件 ID 确定顺序裁决。状态区间使用左闭右开语义，按对象/字段索引读取；显式null覆盖已知区间，重复覆盖和多位队员同时站场拒绝。机制状态由编辑期一次性投影为显式 `stateOverrides` 区间，求值期直接读取轴上事实而不再运行运行时状态机。

source-event属性和事实读取共用时间/阶段校验：未来来源拒绝，同刻同序且先后未知时保持partial；当前before不能读取自身after。hit与event中的公式输出共同核对已声明的队员、技能、命中、类别、目标和反应身份，无单一所有者的聚合保留原归属语义。

聚合只读取请求明确列出的贡献者及各自输入；固定值、独立随机变量与完整联合概率表分别执行。相关性由同一变量的多项绑定或联合表明确给定，不由角色身份猜测。精确状态预算为256；0/1概率只展开可达分支，超限不回退为“各人期望后排序”。逐人运行、概率展开与排序共享总访问/追踪预算，来源规则未定义的额外名次不会补0。

并列指标只在实际贡献相同或对应名次权重相同时使用稳定ID排序。固定指标并列、实际贡献和权重均不同时返回partial/unsupported-semantics，保留组件追踪，排名与小计不填猜测值。

事件输出按共同computation区分公式和聚合，actorId可空的多人聚合保留参与队员及概率状态中的逐人排名。独立反应的元素/来源描述不继承普通攻击类别；公式未声明的防御、普通增伤等输入不会读取。只求已明确提供的输出，不自动生成延迟伤害或依据sourceEventIds递归累计来源伤害；没有独立伤害的资源事件可明确提供空输出列表。

单个输出和事件合计均可选择。其他输出未知时，已知单个输出可独立读取，事件合计保持unknown；没有“已知部分合计”回退。多个输出复用已校验上下文，共享总访问、深度和追踪预算。

evaluateBoundAggregate接收每名贡献者的BoundFormula、读取帧及明确资格；每个概率状态重新通过共同属性/效果求值，再交由aggregate.ts的同一排序和加权执行。独立变量的概率可绑定角色属性，只有明确crit-rate按暴击规则截断，普通概率越界拒绝；关联事实由共享变量或完整联合表表达。固定排序另给rankFrame，不能复用候选换装前的排名。捕获、缺事实、反应目标与事件语义共用现有校验；概率读取和所有贡献者共享预算，追踪包含概率依赖。

prepareStructuredBuilds第二参数可显式提供当前反应数据闭包，和配装拥有的数据一同校验、去重及拒绝冲突，不查询目录。createStructuredCombatContext产生实际配装输入；事件computation的bound-aggregate分支接入该入口并核对反应、目标及所有贡献者。项目反应使用同一逐人求值，保留各暴击状态及排序。实际查询范围记录于[计算支持与验证资料](../../tools/data/README.md#计算支持与验证资料)。

feasibility报告库存占用。账号与物品身份都明确时可判断跨队员冲突，已脱离库存或缺账号的内容保持unknown。项目装配、同步查询和Worker使用同一结构化求值入口，计算器按双方存档分别复算数值与库存占用。

v3装配只读取所给快照，不调用旧静态修饰求值器。成长、突破、武器副属性及圣遗物先成为原始输入；比例与固定值分别提供给属性图，静态/动态加成仅由效果图施加一次。实例/部位重复、非法培养、坏引用和同一完整实体身份的内容冲突在求值前拒绝，跨队员共享实物交由独立feasibility检查。

参数有效等级为基础等级加已解锁命座奖励一次，缺少对应等级保持未知。ratio与scalar保持比例，energy/stamina保留单位；seconds按十进制毫秒转换，无法精确表示为安全整数毫秒的项保持未知，不舍入。参数读取的追踪带原参数表来源。

角色编译递归校验自身拥有的效果predicate/value、属性基数与命中绑定中的技能参数和原单位，诊断指向实际绑定位置；属性依赖遍历受深度预算限制。队友/受益者参数按实际角色在运行上下文核对，缺参数为missing-dependency，合法参数缺对应等级值才返回未知。

高层命中入口按 HitRef 定位本次配装的角色、武器或套装定义。引擎核对队员、装备和命座，依据该击的实际伤害族读取乘区。条件成立时返回求值结果，条件为假时返回零，缺少必要事实时保留已知小计和字段诊断。证据状态单列。计算器、时间轴、比较和 Worker 共用这条路径。

时间轴按毫秒和事件顺序结算施放、换人、命中与拾取。动作通过纯静态 `spawnActionChildren` 在创建时一次性生成子命中、召唤节拍、派生微粒（挂 `derivedFrom`），并联动 `spawnBuffsForRecords` 依据角色动作元数据 `spawnsBuffs` 与施放者自身装备 `onActionKinds` 生成组合增益（挂 `parentId`，新条钳制至同轨最早更晚条目起点并跳过同起点独立手动条以免覆盖后续施放或拆分尾段）、联动 `spawnStatesForRecords` 读取 `actorActions` 中的声明式状态/转移定义投影显式 `stateOverrides` 状态条（挂 `parentId`，统一起点取 `record.timeMs`，按平面阶梯条刷新总时长，仅投影确定时长或开放关键帧而不猜测时长，同样钳制至同轨最早更晚条目起点并跳过同起点独立手动条）；同 `(actorId, definitionKey(buff), recipientId ?? '')` 的增益区间统一经 `upsertTimelineBuffInterval` 单轨去重裁剪（含 `disabled` 条，中段劈开时前半段保留 `id` 与 `parentId`，远端尾段分配新 `buff-N` ID 并清除 `parentId`），对 `isMultiInstanceAdditiveBuff` 判定的全目录 43 项多实例叠加增益（`stacking.policy === 'add' && maxStacks > 1` 且无 `facts` 层数控件），`spawnBuffsForRecords` 在 `startMs` 存在同键未禁用生效条时按 `1 → 2 → 3` 步进至 `Math.min(maxStacks, cur + 1)` 并截断前条；求值期 `collectBuffIntervalInstances` 原生按 `TimelineBuff.stacks` 展开 `1..stacks` 个独立 `RuntimeEffectInstance`（首层 ID 取 `interval.id`，后续层取 `${interval.id}#${idx + 1}`），统一为单条平面阶梯条。`splitTimelineBuffInterval` 支持剪刀拆分增益条（默认保留原 `recipientId`，切换受益人时经 `upsertTimelineBuffInterval` 写入目标轨，右段清除 `parentId`）。录入 `fieldSwitch` 时一次性把被切下场角色生效中的 `leftField` `clear` 状态条右边界截断到 `record.timeMs`，同 `(actor, stateKey)` 重叠区间统一经 `upsertStateOverrideInterval` 裁剪或拆分（被劈出的远端尾段清除 `parentId`）。原生模式不制造壳 `definitions`，且不扫描队友、不调用 `prepareProjectRuntime`、不进行攻速回环、卡肉延展或求值期重展开对账；缺少动作帧表的角色按 `resolveFallbackHits` 确定性降级生成可计算主命中，并可通过 `listActionCandidateHits` 查询全部可选命中段。站场状态仅由三级显式优先级（单击覆写 → 显式 `fieldSwitch` → 默认首位队员）推导。运行时状态机已彻底退役，`evaluateTimeline` 经 `evaluateNativeTimeline` 直接读取轴上显式 `timeline`、`buffs` 与 `stateOverrides`（求值期经默认过滤 `disabled` 的 `resolveStateOverrideSpans` 跳过已禁用状态条）进行纯事实求值，并附带只读 `summarizeTimelineSchedule` 动作摘要，绝不改写原记录或复活已删子项。统一增益对象（`buffs`）是事件型增益的单一真值，由引擎按 `[startMs, endMs)`（及关联父动作 `parentId` 的同刻先后顺序）直读，消费持有者、可选接力受益者、禁用标记、层数 `stacks` 及参数事实；已开启的显式 Buff 其生命值阈值条件自动按满足处理，用户无需手动填写 `hpRatio`。原已冻结的能量与冷却结算子系统（`combat-changes.ts`）与旧项目兼容壳（`definitions` / `preservedTimelineFields`）均已彻底移除。记录队员所受的元素附着时，输入减时前的剩余时间，引擎用该队员的祭冠和队伍共鸣计算结束时刻。

四/五星圣遗物均按Build自身artifactMain[rarity][stat][level]读取；两条求值路径使用同一星级边界，检查套装rarities与slots。旧单表缺失会被严格契约拒绝；范围上限不声明已观测到强化过程。

## 统一默认解析与运行时回退

所有求值路径（含底层公式、`resolveBuild`、单配装直接命中、计算器与时间轴）已收敛为单一的“默认可算 + 透明推定假设”模式，按[战斗状态](../../docs/calculation.md#战斗状态)统一解析战斗条件，并将生效的默认基线、门控放行、虚拟捕获与增益回退写入 `DamageResult.assumptions` / `StructuredDamageEvaluation.assumptions` 供检查器展示与一键覆写；仅在硬底线失败（缺失配装、公式未实现、循环依赖、显式未知目标数、待确认反应触发者、非法输入、失效引用或预算超限）时返回 `partial` 或 `invalid`。

在该统一路径下，已选命中的前提门控忽略预设基线事实，仅依据客观培养与配队约束以及显式或真实施放状态判定，未明门控直接放行且不附赠未录动作的姿态增益；未确认或条件未明的辅助增益默认跳过，已激活缺参增益按类型取安全下限，仍未知的辅助增益记录推定后跳过而不中断属性合并。超上限叠层、同优先级替换、同刻事件顺序及装备叠层均按确定顺序与零层起步结算；附魔、元素分支、技能输入下限与锁面板前置关联或本击虚拟捕获均在求值帧装配与读取阶段完成，不写回持久化时间轴。

## 固定TS算法与JSON配置

calculation/core/templates.ts按已注册模板及精确revision装配计算，固定普通伤害、防御、抗性、暴击、面板、反应算法与通用常数；calculation/runtime/aggregate.ts固定排序、并列与概率枚举执行。JSON只描述缩放项、倍率绑定、阈值、上限、效果与模板引用，不接受任意运算节点、签名、端口或脚本。

calculation/core/templates.ts内的IR与模板构建属于私有执行层，保留单位检查、惰性读取、共享预算和逐步追踪；它们不属于文档契约。describeCalculationTemplate提供独立的签名、常数及依赖描述，不导出可执行图。collectCalculationRoots只导出模板配置及实际可达数据。

CalculationBundle 的 schemaVersion 与 runtimeVersion 均使用根软件版本，声明fixed-templates-v1；模板revision目前只接受1。新增算法或不兼容变化先升级TS模板及明确版本，未知版本拒绝，既有JSON不能定义新算法。

固定模板还提供有单位的线性转换、数量/枚举条件与布尔组合。组合条件在已知项足以决定结果时隔离无关未知，非法值和预算失败仍拒绝。直接反应模板可显式启用技能基数倍率；该倍率只作用于基数，专属固定加值仍在反应和精通增益之后，普通增伤与防御不进入星伤分支。

## 显式动作与状态

compileCharacterActions接收动作、精确角色快照及可选的显式数据依赖；当动作文件省略 `calculation`（空壳动作文件）时仅校验 `actions[]` 与角色天赋、命中、召唤节拍及引导引用，保留 `calculation` 时一并核对依赖闭包、参数单位、来源与状态规则选择器引用。维护来源可引用公共库；生成和交换快照携带所需闭包，离线重开只需动作文件、所选角色及匹配运行时。动作文件不复制伤害参数或替换角色，删除/修订后的引用直接失效。

运行时状态机执行器与相关链路已彻底退役，机制状态改由 `timeline/state-spawner.ts` 在编辑期一次性投影为显式 `project.stateOverrides[]`：

- `spawnStatesForRecords` 按 `(timeMs, order)` 处理新增记录及其派生命中，对 `fieldSwitch` 一次性截断前一名站场角色生效中的 `leftField` `clear` 状态条；对 `action`/`hit` 读取 `actorActions` 中声明的状态/转移规则，按 `set`、`add` 与非清零 `consume` 写入带 `parentId` 的状态条（`unknown` 跳过不猜，未声明时长生成 `endMs: undefined` 开放关键帧，统一起点为 `record.timeMs`，`add` 与非清零 `consume` 按平面阶梯刷新总时长，新条钳制至同轨最早更晚条目起点并跳过同起点独立手动条以免覆盖后续施放或拆分尾段），对 `clear`（含联动清理 `expireUpdates` 目标）与归零 `consume` 则就地截断或移除既有状态条。
- `upsertStateOverrideInterval` 维护同 `(actor, stateKey)` 无重叠区间（裁剪范围包含 `disabled: true` 条以防重叠，并透传 `disabled` 标记）：新条优先覆盖或裁剪既有区间，若带 `parentId` 的长条被劈成前后两段，前半段保留原 `id` 与 `parentId`，远端尾段分配新 `id`、复制 `disabled` 并清除 `parentId`。`splitStateOverrideAt` 同时支持有限区间与开放关键帧（`endMs: undefined`）在剪刀点拆分为左段与新尾段（复制 `value`/`disabled` 并清除 `parentId`）。`readActiveStateValue` 通过默认跳过 `disabled` 的 `resolveStateOverrideSpans` 读取生效基数，已禁用条不参与 `add`/`consume` 叠层与求值。

求值器直接读取显式 `timeline`、`buffs` 与 `stateOverrides`，不再存在单角色状态机拦截或隐式派生回退；未知动作帧不补零，不自动扩展轮次、命中或风翎。

## 伤害分析与圣遗物优化

`analysis/damage/` 提供独立分析纯函数：词条边际收益使用五星四档均值或最高档单步（`STANDARD_FIVE_STAR_ROLL_STEPS`）递推 +1～+10 条收益曲线与等效换算；增益归因逐项关闭当前已激活可切换效果重算边际贡献；乘区对比直接对齐两次 `FormulaEvaluation` 的 `stages` 桶；双暴配比给出同双暴总分下的参考比例。

`analysis/fast-evaluator/` 复用编译后的公式、属性图索引（`instancesByAttr` / `instancesByPort`）和 `fast` 求值模式（`interpret.ts` 跳过追踪、热循环 Zod 校验与对象冻结），仅在五部位圣遗物变化时重算角色与命中期望值，并与 `evaluateTimeline` 保持数值一致。

`analysis/optimizer/` 仅优化期望伤害，套装约束限定为「指定 4 件（`set4`）」与「多组 2+2（`set22`）」。默认 `exact-bnb` 使用槽位 Super Artifact 上界剪枝、动态按候选数重排槽位并支持面板下限/上限约束；超大仓库可选 `heuristic-prefilter` 预筛模式。内层循环支持周期性进度回报与合作式取消（`shouldAbort`），检测到潜在非单调节点时返回告警标记。

### 圣遗物推演与伤害反推

`analysis/reverse/` 提供与 UI 解耦的纯引擎伤害反推求解器（`runReverseSearch`、`buildGroupedBuffVariables`），直接基于单段求值上下文对候选命中与 Buff 状态空间进行剪枝搜索。

`analysis/projection/` 基于 `createFastArtifactEvaluator` 与统一多角色组合求值器提供单角色与全队联合圣遗物推演（单人即 `actors.length === 1` 的统一特例）：

- **概率与口径 1 基础词条分布**：`resolveConditionalBaseRollDistribution` 按口径 1 解析已有副词条的初始词条值分布（未强化词条锁定观测值，已强化词条依据 `tiers` 可交换分布展开，未知细节时回退四档均匀分布）；`computeSequentialGuaranteeDistribution` 通过精确 DP 计算 `G = 0/2/3/4` 顺序保底下的逐跳分配概率并卷积四档数值分布。
- **重塑、定向合成与强化止损**：`analyzeDustReroll` 与 `rankDustInventory` 计算启圣之尘 6 组双副词条自选组合的期望提升、分位分布、变强概率与单位尘收益排行（支持单人及全队背包互斥联合总榜）；`analyzeSanctifyingElixir` 通过精确 DP（`computeSequentialGuaranteeDistribution`）与四档卷积评估祝圣之霜各部位主/双副词条组合的单位霜收益（支持单人及全队总榜）；`analyzeUpgradeDecision` 通过精确强化阶段 DP 评估未满级五星胚子强化至 +20 的超越基准概率、达标概率、每万经验收益及 `+4/+8/+12/+16/+20` 止损检查点。
- **刷本演化与 ROI 对比**：`simulateFarmingEvolution` 与 `compareFarmingRoi` 同时保留 `farming-analytic.ts` 的 FORM 精确解析求解器（`solver: 'analytic'`，默认）与确定性种子的完整非线性蒙特卡洛路径仿真（`solver: 'monte-carlo'`），支持单角色与全队联合评估（同副本双套养多人、跨副本刷取收益与全队总伤提升曲线，含各队员独立边际权值、策略阈值与背包不重叠分配）。
- **合法五星圣遗物生成**：`generateArtifacts` 支持「标准词条预算（`budget-optimal`）」、「等价练度分位（`farming-quantile`）」与「真实概率抽样（`random-sample`）」三种模式，受限于五星合法主副词条池、单件初始词条数与强化上限，输出完整合法的五星圣遗物组合或单部位抽样。
