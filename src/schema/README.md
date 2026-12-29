# schema

共享Zod契约与推导类型。按扁平分层模块（version、content-hash、metadata-fields、primitives、artifact-tables、strict-json、calculation、buffs、actions、content、hit-bindings、account、project、protocol）组织；包根导出当前契约（含Enka输入契约）。契约不依赖UI、平台或旧实现。目录职责见[仓库地图](../../docs/architecture.md#模块职责)。

- [文件与存储契约](#文件与存储契约)
- [结构化纯公式](#结构化纯公式)
- [结构化内容与配装契约](#结构化内容与配装契约)

当前文件版本、存储命名空间及字段语义见下文。

## 文件与存储契约

当前运行校验定义在 src/account.ts、src/project.ts 及 src/protocol.ts，应用操作遵循[文件与状态规范](../../docs/files-and-state.md)。

根 package.json 的 version 用于软件版本与内置目录的 dataVersion（当前值为 `"0.6.0"`）。文件以 kind 区分，元数据与序列化文档不再携带冗余的 `schemaVersion`、`runtimeVersion`、`rulesVersion`、`algorithmRevision`、`requiredFeatures` 或模板 `revision`。内置内容默认 `namespace` 为 `"builtin"`（JSON 中省略，自定义内容显式声明 `custom:*`），以 `(namespace, id)` 标识身份并在序列化内容表内以 `(namespace, id, contentHash)` 去重与校验。空 `talentBonuses`、`sources` 及计算闭包中的空集合均可省略并按契约默认补齐。外部来源的版本沿用其原始记录。

| 文档 | 当前契约 |
| --- | --- |
| 角色定义 | kind=character-definition，文件根对象直接保存角色元数据 |
| 账号、轴项目 | kind=account 或 axis，document 保存编辑状态，content 保存引用的定义 |
| 轴项目规则 | 统一原生结构化求值 |
| 独立计算器 | kind=damage-calculator，document 内含 project、可选 baseline、actorId 和可选 recordId，最大 8 MiB |
| 轴片段 | `timelineSnippetSchema` / `TimelineSnippet`，按账号归属保存归一化相对时间片段（`id`、`accountId`、`name`、`createdAt`、`durationMs`、`actors`、`records`、可选 `buffs` / `stateOverrides`、`objectiveSelectedIds`），不携带 `Build` 配装快照 |

浏览器按用途分别存储账号、项目恢复、角色配置、队伍、收藏与偏好。键名由 storageKeyFor 生成，例如 `leyline-account-0.6.0`。应用启动时自动清理旧版本的 `leyline-*` 本地缓存与 IndexedDB，读取到当前版本内无法解析或校验失败的本地缓存时同样自动删除并回退到干净默认值。

读取按当前严格schema校验，旧版本标签或退休字段返回拒绝，当前编辑保留。磁盘文件及旧存储字节由用户维护，显式替换前完成备份。角色培养中的退休hpRatio字段按严格契约拒绝，生命条件由项目上下文提供。

计算器的actorId须指向有Build的队员，recordId须指向项目中的伤害记录。保存设定与快照，重开重新求值。内容更新通过显式审阅采用，文件打开保持自身定义。

轴项目和计算器用同一 HitRef 保存内容分组、命名空间、实体 ID 和命中 ID。打开文件时从内容表取回角色、装备、套装及成长曲线，按内容哈希校验一致性并按原快照求值。

kind=capture的独立记录关联同队员技能与合法时间且无damage；原生结构化时间轴允许省略 `definitions`（默认 `[]`）、队员 `character`/`weapon` 与记录 `definition`（显式提供 `definition` 时仍校验对应定义无公式和效果）。来源与命中的先后依order明确；before/after阶段按捕获契约执行。当前命中可以明确关联自身before阶段，自身after作为来源时拒绝；同刻缺order保持待确认，ID用于稳定排序而非补足依赖事实。

stateOverrides 保存按队员、状态键与时刻设置的显式机制状态区间或开放关键帧（`[startMs, endMs)` 或 `[startMs, ∞)`，可选 `parentId` 须指向 `project.timeline` 中存在的记录，与 `buffs[].parentId` 对称；可选 `disabled?: boolean` 表示跳过求值且不篡改原 `value`，`resolveStateOverrideSpans` 默认过滤已禁用条，画布投影传入 `{ includeDisabled: true }` 以完整展示，但同起点与区间重叠校验仍与启用条一视同仁），是状态层的唯一显式来源，不再覆写运行时状态机推演。buffs 保存按左闭右开区间 `[startMs, endMs)` 表达的统一增益对象（持有者、增益引用、可选父记录 `parentId`、可选受益队员、禁用标记、可选多实例叠加层数 `stacks?: number`（整数 `1..10000`）与参数事实），由引擎直接读取而不回写单条伤害记录。timeline 中的派生命中与派生微粒通过 `derivedFrom` 与父动作连成组合，解组清除 `derivedFrom` 与 `provenance` 后转为独立记录（独立 `derivedParticle` 状态事件同样合法）。damage.facts 按队员、目标、队伍或事件保存带类型的覆盖值，显式 null 表示未知，省略时继承。stateReads 记录实际取值。

createFieldPresenceReader 按显式覆写、状态区间、换人记录、他人站场覆写和动作事件的顺序解析站场；无冲突时单点手动非后台伤害默认归属角色站场，否则回退首位队员。

多人反应记录使用 reactionEvent，包含伤害族、元素、贡献者和暴击口径。联合概率表可显式指定各状态的暴击结果。reactionRules 保存采用的公式闭包。actorActions 保存各角色的动作定义列表（`{ actorId, actions }[]`，不含 `startMs` 或 `initial`），timeline 的 actionId 及 facts 明确执行事件。

damage.reaction 为 none、null 或严格的 type/trigger 对象。反应规则表选择引擎固定算法。damage.capture 关联 recordId 与 phase，damage.facts 按主体提供技能计数与战斗条件，damage.effectApplications 关联 instanceId 与 active。

正式查询使用 HitRef，按内容分组、命名空间、实体和命中 ID 定位。计算支持按当前内容、命座和相关依赖闭包核验。复制为自定义并修改倍率后按新内容计算，证明状态按自定义来源核验。

武器被动按精炼档读取数值，增益和追击写入该武器的 buffs 和 hits。培养、反应规则及来源适用事实分别按各自契约校验。

人类可读JSON统一由formatJson输出两空格缩进和末尾换行；存储和生成块按各自格式使用紧凑JSON。

## 结构化纯公式

primitives.ts 定义精确 namespace/id（缺省 `namespace` 为 `"builtin"`）、数量、布尔及枚举。次数和毫秒为非负安全整数；比例使用 scalar。calculation.ts 校验模板配置：精确身份、模板 id 与有限类型参数。输入签名、运算、输出、阶段及端口由 TS 模板产生；外部 nodes、inputs、outputs、stages、modifierPorts 及脚本字段拒绝。内容参数仍以角色定义为唯一真值。

strict-json.ts 在8 MiB及深度预算内先检查重复对象成员，再解析严格JSON；对象调用也先拒绝结构循环、访问器和超深结构。诊断使用转义后的JSON Pointer。显式null保持未知，纯数学可选参数可声明中性默认值。

calculation.ts 中的计算包契约要求 schemaVersion 与 runtimeVersion 都等于软件版本，要求fixed-templates-v1；接受模板配置、精确定义表、聚合、属性、效果和来源数据闭包，旧运算图库版本拒绝；聚合定义声明逐人公式、排序依据、权重及独立/联合概率输入。绑定契约明确施加者、受益者、贡献者、参数、事实及属性读取时间。current.phase=same沿用调用阶段；before/after为明确阶段，capture必须关联声明的捕获槽。

效果契约定义解锁、接收者、动作/命中筛选、伤害族、时效、适用事实、优先级及叠加规则。combatContextSchema 保存有类型的角色/目标输入、来源事实、有效天赋等级、明确事件、状态区间、统一增益区间（`buffs`）和单次覆盖，校验范围、重叠与多人站场冲突，并支持捕获槽 `virtual` 虚拟即时捕获标记；契约校验本身不改写缺失或显式 null。

计算包承载来源、公式、表、属性、效果、声明式状态/转移定义与聚合定义（不再附带手工 `coverage` / `support` 声明证书），完整性由编译校验、结构绑定、求值验证与外部生命周期缺口共同决定。动作状态见[动作与事件状态契约](#动作与事件状态契约)。

damageQuerySchema 区分技能命中与事件输出请求。独立反应描述允许空技能/命中/攻击类别，多人聚合无需伪造施放者；输出用eventId+outputId定位。CalculationSelection明确选择单个输出或事件合计，缺失/失效选择拒绝。装备占用按明确账号与库存物品身份检查，返回独立feasibility；缺账号及脱离库存的快照保持unknown。StructuredDamageEvaluation 与 `protocol.ts` 中的 `DamageResult.assumptions` 共同保留逐输出、事件合计、追踪、所需事实、推定假设（`CalculationAssumption`）与聚合状态，数学execution和库存冲突分开。

boundAggregateRequestSchema 约束逐贡献者公式、读取帧、资格及概率事实绑定，要求各自读取自己的配装并共享事件、目标和阶段。概率值由受限Binding读取；crit-rate与普通probability明确区分，独立和联合模型保持显式。事件的bound-aggregate分支要求bound-aggregate-v1，不接受手工贡献值替代已声明绑定。

## 结构化内容与配装契约

content.ts 约束装备、公共库及角色的计算定义与规则身份，并校验维护与交换共用的角色 JSON。文件保存角色专属定义、自定义曲线和公共依赖引用，装配由当前软件提供公共曲线与模板，并校验实际依赖。

talents.hits中的基数及输出使用完整模板身份与受校验的Binding。输出BoundFormula可声明布尔predicate，未知条件保持未知，明确不满足时拒绝该输出。参数、捕获和离线闭包校验包含该条件。

事实绑定的 `at: "hit"` 读取本次求值事件和阶段的状态。温迪风眼在施放时锁定面板，六命暴伤另按每次命中时目标是否处于减抗状态判定。战技参数按配装天赋等级与当前 `attribute.skillTalentLevelBonus` 之和查表。洛恩可在「乘兴」卡片确认加级窗口，奇谋普攻也使用战技的倍率表。

actor-state只读取已提供队员的突破、命座和精炼；team-count按队员identity中的元素身份计算，缺身份保持未知并保留来源。没有突破门槛的被动以unlockAscension:null表达，其规则按自身activation执行；不为星耀祝礼额外增加突破门槛。

artifact-tables.ts统一四/五星输入边界。Build.artifactMain按"4"/"5"、属性、强化等级寻址，分别17/21项，禁止单表或跨星级补配；套装rarities保留来源集合，rarity仅为目录最高星级投影。四星强化0–16，初始2/3条，完整rolls总量与等级一致；五星保留0–20及现行输入语义。上限校验与合法历史推定不等同于玩家观测。

content.ts 定义引擎读取的角色、武器和套装快照。角色参数按技能唯一保存，命中使用稳定 ID、参数绑定、捕获槽及命名输出。未审阅命中保留身份、原参数关系与支持缺口。装配生成 attributes.outputs，面板按类型和单位读取对应的角色属性。

calculation.bundle保存自身依赖，ruleIds关联精确效果身份。被动、命座、套装件数与效果解锁条件一致；覆盖记录须属于相同实体和对应命中/件数范围。技能输入携带明确数量类型、范围、整数要求和命座上限。

account.ts接收 calculation-build，携带角色与装备定义、培养、主词条表、来源和实物引用。本地配装的 weapon 为完整武器定义或明确的 null。空槽保留角色培养，武器等级、突破和精炼不提供数值或效果。展柜快照携带来源中已核验的武器定义。artifact.inventory为明确的accountId与itemId组合，或null。当前账号、轴项目及计算器均使用该配装契约。

## 动作与事件状态契约

正式命中可由技能、突破被动、命座、武器或套装件数授予。独立追加伤害只有在来源确认没有普攻、重击、下落、战技或爆发分类时才用 `other`。`critical: "always"` 表示必定暴击，`reactions: false` 表示该段不能触发元素反应。多段沿用各自的参数、伤害族、来源元素和伤害类型。

装备与角色效果的 `recipientElements`、`recipientWeaponTypes`、`recipientMoonsign`、`recipientHexerei` 分别按元素、武器、月兆和魔导身份筛选受益队员；`hexereiSecretRite` 在队伍至少包含两名魔导角色时派生激活。场景可以声明带类型的事实、公式和敌人属性修饰。单击条件以角色、队伍、敌人或当前事件为作用对象。`facts` 同时适用于技能命中与单独记录的反应。独立捕获或技能施放记录可用 `captureFacts` 保存当时的条件。读取施放时的属性时，绑定指定取值阶段和作用对象。尼可战技按施放前的非额外攻击力确定上限，并排除她上一次战技的加成。

装备效果的 `activation.characterGameIds` 按持有角色的 `identity.gameId` 授予，空和荧的各元素形态分别共用自己的游戏角色 ID。一次已确认的直接回能用能量单位表示，`directEnergyRestored` 给出回复量，`directEnergyChange` 可以表示扣除或恢复。

队伍附魔保存为本击的 `partyInfusion`。可用元素由实际配装、武器、命座及所选攻击共同决定。保护效果分别保存基础吸收量和声明的上限，单位为生命值。血量与治疗追踪及技能治疗记录契约已移除；已开启显式 Buff 的生命值阈值条件由求值器自动按满足处理。

场景快照的 `dependencies` 可携带该场景使用的感电影响范围或抗打断属性及其来源。给已有配装选择新场景时，求值器合并对应定义；同身份定义冲突会在导入或求值时报告。

actions.ts定义可选的 character-actions 文档：自身identity、精确character引用、可选stances姿态声明、稳定actions（含kind、layer、slotOrder、stance、comboStep、channel持续引导节拍、技能/命中/输出引用与可选hiddenFromActionBar）、来源、可选calculation（携带声明式状态/转移元数据与计算包闭包，空壳动作文件可省略）和具体缺口。durationMs、cancelAfterMs、offsetsMs中的null表示未采用时刻，不能当作零。动作只引用角色伤害与参数；game-data 按实体目录发现实际存在的动作文件；轴项目动作记录可用holdDurationMs保存持续引导时长。完整规范见[角色动作集](../../docs/action-sets.md)。

calculation.ts约束event-state声明契约（template.id为event-state），供编辑期状态投影读取。普通值可有单一时效；stacked必须有正整数容量、零清除值和逐层时效。同阶段priority必须唯一，不用ID裁定顺序。条件和时效使用同一BoundFormula，状态更新限于set/add/consume/clear/unknown；独立层数的逐层消耗未声明顺序时拒绝。容量未知可给已核验下界，超过可证明范围保持未知；缺口不会增加默认规则。

运行时状态机请求与事件阶段状态快照已从契约移除，轴项目统一以 `stateOverrides[]`（`[startMs, endMs)` 或开放关键帧 `[startMs, ∞)`，可选 `parentId`）保存显式状态。calculationEvent可携带稳定actionId；它不替代skillId、hitId或事件自身身份。
