# 机制与动作集开发

## 伤害与 Buff：从正式入口走一遍

1. 在 [tools/data/README.md](../../../../tools/data/README.md#计算支持与验证资料) 定位已支持的行为和固定来源；在 `src/game-data/data/` 下查找正式角色、武器、套装、动作或公共计算表，确认身份、命中段、元素、倍率单位、精度、触发者和受益者。名称相似、单个读数接近的映射先保留为候选。正式 JSON 默认省略 `"namespace": "builtin"`、空数组与空 `activation`，不写已移除的 `schemaVersion`、`runtimeVersion` 或模板 `revision`。
2. 用正常入口描述缺口。相同症状可能来自正式绑定、属性分域可见性、`offPanel` 标记、输入控件或缺失动作/增益。对照角色 JSON 的 `calculator` 字段，或运行 `node tools/scripts/checks/audit-calculation-coverage.mjs --json` 查看卡片入口与命中/增益 ID。
   - **卡片文案**：编写 `calculator` 的 `alias` 与 `note` 须遵循 [src/game-data/README.md](../../../../src/game-data/README.md#逐角色核对计算器卡片)（社区俚语、中文命座、`<b>` 成对闭合、武器与套装简称前缀、禁用 `·` 与末尾 `。`、技能缩写大小写区分）。
   - **属性分域与可见性**：内置属性在 `src/game-data/data/calculation/{common,reactions}.json` 显式声明 7 类 `AttributeDomain`，经 `isBuffModifierVisibleInView` 与 [buff-visibility.ts](../../../../src/engine/src/calculation/runtime/buff-visibility.ts) 按视图（`damage-hit` / `timeline-combat` 等）统一过滤。`damage-conditional`（充能效率、治疗加成）仅在队伍存在转模消费时开放；非伤害条目保留在 `calculator.buffs` 中供扩展视图复用，由统一契约自动隐藏。
   - **非面板条件加成**：仅在命中计算生效、不计入角色静态/实时面板的条件加成（如冰套 4、深廊 4、冰共鸣、莫娜四命等）须在效果修饰上标注 `offPanel: true`。
3. 实体数值与配置放正式 JSON，优先复用已有模板、选择器与限时效果；通用伤害/反应算法与新模板归 `src/engine/src/calculation/`，契约归 `src/schema/src/`。内置与自定义角色共用 `CharacterMetadata`，保留旧 ID 与手动确认入口。
4. 用独立来源推导期望，从正常计算入口取实际值。伤害选足以区分公式的输入（例如改目标数核对基础伤害与命座加值）；Buff 核对触发前、启用、禁用三态并注明授予者与受益者；来源写了刷新、叠层、到期、前后台限制或 `offPanel` 时补齐相应边界。

## 角色动作集（`src/game-data/data/actions/`）

完整规范见 [docs/action-sets.md](../../../../docs/action-sets.md) 与 [docs/calculation.md](../../../../docs/calculation.md#增益轨与状态轨的界定)：

- **拆分与分层**：动画总帧数、前摇或取消帧表不同一律拆为独立 `actions[]`；`variants` 仅保留同帧表分支。按 L1–L4、`stances[]` 姿态、`comboStep` 与 `channel` 持续引导建模，不改变按键逻辑的效果与后台协同追击不进入动作栏。
- **增益轨与状态轨严格分离**：修改面板属性或敌方减抗/减防的效果归增益轨（`project.buffs[]`，动作通过 `spawnsBuffs` 与行动者自身装备 `onActionKinds` 显式生成）；状态轨（`stateMachine` / `project.stateOverrides[]`）仅承载自身附魔、直接参与倍率/基础区缩放的专属资源层数与技能形态，不建纯占位状态，也不与增益轨重复建模。
- **审计与解析**：`node tools/scripts/checks/audit-character-actions.mjs --check --verbose` 校验 `kind`、姿态引用、`slotOrder` 唯一性、普攻连段、异帧回流与 `channel.tickHitId`；gcsim 动作解析共用实现位于 `tools/lib/audit/actions/gcsim-action-parser.mjs`。

## 容易误判的现象

| 现象 | 如何区分 |
| --- | --- |
| 真实武器事件已记录，但离线探针所有精炼档都无加成 | 核对事件主体、种类及顺序，检查探针是否默认写入了 `windowFact=false`。验证事件触发时保持未指定，另用显式 true/false 验证手动覆盖。示例见 [roster-equipment-evaluation.mjs](../../../../tools/lib/audit/roster/roster-equipment-evaluation.mjs)。 |
| 新增队友 Buff 后，离线严格审计报未知，但时间轴/计算器有数值 | 区分底层严格探针与产品主路径：应用/时间轴按五类默认规则回退并输出 `DamageResult.assumptions`；离线审计仍按 `requiredInputs` 暴露缺口，在确属中性场景的一方显式填写未启用状态后再按原容差复算。 |
| 增益在伤害页或时间轴快捷栏看不到，或错误计入角色面板 | 查所属属性 `domain`、`scope: "exploration"` 及 `isGrantVisibleInView` 视图过滤规则（含 `damage-conditional` 队伍转模门控）；核对是否漏标或误标 `offPanel: true`。 |
| 一次命中运行失败或读数异常 | 查输入合法性（反应第二元素、效果限定角色本人、范围与整数约束）。保留无效输入的诊断，用合法输入重跑并核对实际面板、命座、反应、单位与独立期望。 |

## 短验证

- 单机制离线集成：`node --test tests/integration/content/mualani-target-decay.test.mjs`
- 全目录伤害与增益默认值：`pnpm exec vitest run tests/unit/web/domain/calculator-catalog-defaults.test.ts`
- 属性分域可见性与非面板排除：`pnpm exec vitest run tests/unit/web/domain/buff-domain-visibility.test.ts tests/unit/engine/timeline/cursor-panel-and-offpanel.test.ts`
- 动作集门禁：`node tools/scripts/checks/audit-character-actions.mjs --check --verbose`
