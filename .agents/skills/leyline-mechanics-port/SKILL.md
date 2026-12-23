---
name: leyline-mechanics-port
description: 用于 LeyLine-Simulator 的功能开发、故障定位和阶段复盘，覆盖伤害与 Buff 移植、角色动作集、Enka 与 Mona 导入、圣遗物库存与配装、独立计算器、时间轴 NLE、伤害分析/圣遗物优化/伤害反推、双 Worker 及网页与桌面交付。主 agent 可排批，子 agent 可按同一技能完成指定任务。
---

# LeyLine 项目开发

先确定用户在哪个入口操作、操作前后应看到什么、哪份数据应该改变。用户只问进展或要求复盘时，读取现有差异、报告和日志，注明证据对应的版本或时间。

## 按问题找入口

| 用户遇到的问题 | 先看哪里 |
| --- | --- |
| 某一击算不了、Buff/面板/非面板加成异常、移植角色或角色动作集 | [机制与动作集开发](references/mechanics.md) |
| 展柜重复入库、Mona 导入冲突、组合应用后条数变了、保存/取消或账号隔离异常 | [账号、导入与配装](references/account-and-imports.md) |
| 独立计算器、时间轴编排/增益与状态轨/光标面板、伤害分析/圣遗物优化/伤害反推、Worker 结果过时 | [计算器、时间轴与分析](references/timeline-and-analysis.md) |
| 共享契约与架构门禁、正式数据或图标、自定义角色导入、改 UI 或平台差异、命令与交付 | [日常开发与交付](references/development.md) |
| 大范围重构、防假装重构铁律、多代理并行编排、Playwright `webServer` 与 Windows 沙箱避坑 | [重构纪律、并发编排与验证避坑](references/refactoring-and-verification.md) |

项目核心覆盖正式目录单次命中、单轨显式时间轴、伤害分析、圣遗物优化与伤害反推；时间轴采用默认可算语义与 `DamageResult.assumptions` 推定回退，能量与冷却模拟已冻结为末尾只读提示，多段暴击联合组合与元素附着自动推演暂缓。当前边界以 [product-direction.md](../../../docs/product-direction.md) 与 [calculation.md](../../../docs/calculation.md) 为准。指南中的项目路径从仓库根目录解析。

## 主 agent 和子 agent 共用的做法

- 主 agent 以可交付行为排批，例如“持有者造盾后，场上队友下一击能得到加成”。先核对是否已有正式实现，再决定补数据、修产品入口或补证据。用户要求并行时，按实际可用并行席位分配独立实体或功能；共享契约、引擎或持久化文件各留一名负责人。
- 子 agent 接收一个具体边界。从用户入口追到负责数据或行为的模块，在分配范围内实现并返回文件、实际读数和仍未知的条件。已有实现只缺证据时如实登记。共享接口有冲突时把具体依赖交给负责人。
- 交接可以直接写成「使用 `$leyline-mechanics-port` 处理【用户入口与行为】。可写【范围】，共享接口由【负责人】负责。按【复现场景】返回改动、证据及缺口，只做短验证。」

## 验证和汇报

按[仓库测试约定](../../../AGENTS.md#testing)选择验证范围。每次代码改动收尾前须执行 `pnpm format -- --changed` 与 `pnpm check`（覆盖架构边界、反压行棘轮、`tools/` 永久门禁、`tests/` 五条永久防反弹护栏、文档链接与类型检查），涉及求值/加载/存储热路径时补跑 `node tools/scripts/dev/refactor-bench.mjs --compare`，涉及跨域导出或 Worker 路径时补跑 `pnpm build && pnpm build:check`。严禁横向压行、单行 CSS 压缩、“包娃式”拆接口、`interface → type` 刷指标、在 `tests/` 中引入 `.references/` / `JSON.parse(JSON.stringify)` / 调试截图 / 领域 `localStorage` 或静默删除/弱化测试断言（详见[重构纪律与验证避坑](references/refactoring-and-verification.md)）。估时要计入初始化和目录扫描，例如 `pnpm data:check` 会依次执行内容源、资源缓存、动作集审计与计算覆盖审计四项检查；浏览器回归须独占 CPU 串行执行（`pnpm test:e2e`，目标 ≤ 2 min）并防 Windows 沙箱 `webServer` teardown 挂起。命令工具的异步等待超时只决定何时返回进度，不代表任务已结束。

先汇报用户新增能做什么，再分别列新增证据、恢复的旧行为或读数、仍需确认的范围。交付需要的完整验收与当前短验证分别记录；报告中断、缺失或早于最后改动时，标明未验证部分。
