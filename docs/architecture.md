# 架构与数据流

正式 JSON 是角色、装备、动作帧表和公共表的维护入口。构建和开发服务直接读取这些文件，在构建期完成引用预归一化并按需装配列表与实体模块，运行期内容加载器返回只读冻结对象以避免重复深拷贝。应用保存选定的培养、装备与轴记录，打开文件时恢复快照并交给求值器。

```mermaid
flowchart LR
  Content[正式 JSON] --> Catalog[校验与按需装配]
  Catalog --> Authoring[动作生成与组合编排]
  Authoring --> Evaluation[原生求值与可行性]
  Evaluation --> Result[结果与推定来源]
```

账号拥有培养、库存、展柜和穿戴；轴项目拥有队员配装、时间轴记录、状态与增益对象及修订；内容定义库拥有可复制定义与编辑草稿。跨域操作通过明确命令传递快照，各域分别保存。

时间轴区分编辑编排与求值两个层次。动作在录入时通过 `spawnActionChildren` / `spawnStatesForRecords` 一次性投影出派生命中与微粒（`derivedFrom`）、子增益（`parentId`）以及子机制状态条（`project.stateOverrides[].parentId`），共同连成统一的 NLE 父子组合；子项均可独立编辑、调整间距、解除组合或单独删除且不会复活，移动或删除父记录时整组联动。引擎面向配装快照与时间轴对象执行纯事实求值，直接读取轴上显式存在的 `timeline`、`buffs` 与 `stateOverrides`（不再运行期执行状态机），提供完整时间轴求值与轻量化单段命中求值两条同源入口，并统一承载多角色圣遗物推演与伤害反推核心算法；默认条件解析在运行期确定性完成，产生的推定假设随结果返回供检查器展示与一键覆写；能量与冷却作为独立可行性轨道并行结算。应用层负责编辑命令、交互与展示，不承担运行期状态推演或增益回写。

文本与计算绑定读取相同技能参数，结构化内容规则进入共同求值路径；每次运行独立装配状态，事件按确定顺序执行。

后台任务按会话、任务和修订标识接收结果，编辑使原结果失效，取消终止当前任务，迟到结果丢弃。具体职责见[模块划分](architecture.md#模块职责)，持久化规则见[文件与状态](files-and-state.md)。

## 模块职责

| 模块 | 职责 |
| --- | --- |
| 共享契约 | 身份、单位、内容、账号、项目、文件交换和任务协议；运行时校验与类型共同维护 |
| 游戏内容 | 正式实体、公共表、目录发现与按需装配 |
| 计算引擎 | 配装属性、直接伤害、效果依赖和时间轴求值 |
| 应用 | 页面、控件、纯领域操作、状态、后台任务与平台适配 |
| 测试 | 单元、集成、浏览器、桌面、性能及测试辅助 |
| 资源 | 图片、矢量、装饰、来源与分发配置 |
| 工具 | 采集、候选、生成、检查、构建、交付、清理和许可维护 |
| 文档 | 思路、规范、通用契约与工作流程 |

依赖方向为应用到引擎、契约和内容，引擎到契约，内容到契约。共享契约保持业务包独立，跨包通过公开入口导入。

模块按业务职责内聚，单一功能逻辑就近组织，跨功能共享能力归入公共层，减少跨业务域深层耦合。文件拆分依据真实复用或清晰边界（如计算逻辑、界面状态与后台任务隔离），按内聚度而非行数或字段数划分。

前端应用采用 `app -> features -> entities (project -> account -> combat) -> shared` 单向五层架构并配独立 `workers/` 线程（详见 [web 结构说明](../src/web/structure.md)）：`app/` 仅保留入口、侧栏、路由与 `WorkspaceShell.vue` 外壳，业务切片在 `features/` 内彼此隔离，顶层页统一接入 `shared/workbench/WorkspacePageLayout.vue`；纯领域模块保持响应式状态与平台独立；状态层通过 IndexedDB 单一真相源管理领域持久化，`localStorage` 仅经 `shared/platform/local-storage.ts` 读写轻量界面偏好；样式集中收口于 `src/web/src/shared/styles/` 的 6 个全局 `@layer` 样式表（由 `app/main.ts` 统一按层序导入，0 `domain-*.css`、0 Vue `<style>`、0 硬编码 hex，另由 `tools/lib/checks/formatting.mjs` 守护缩进、块间空行、单引号与禁用裸 `0px`）；`shared/` 按职责拆为 8 个平级子目录（72 个文件：`styles`、`ui`、`overlays`、`workbench`、`game`、`charts`、`platform`、`lib`），跨子目录直引文件不设 `index.ts` barrel，并由 `checkWebLayerDirection` 强制单向 DAG（`workbench` → `overlays`/`game`/`ui`，`overlays`/`game` 相互独立 → `ui`，`{workbench,overlays,game,ui,charts}` → `platform` → `lib`，`{workbench,overlays,game,ui,charts,platform}` → `styles`，`lib`/`styles` 为叶子目录；`.css` 导入仍仅限 `app/main.ts`）及 `UI_STATE_LAYER_PATTERN` 保障 Worker 纯度；`shared/ui/` 收口纯基础 `Ui*` 原语（12 个组件及 `ui-types.ts`，其中 7 件套 Slot-first 薄组件基础样式位于 `primitives.css`）与三分法语义色彩协议，权威圣遗物卡片、`clonePlain`、`unwrapReactivePlain` 与 `use-analysis-worker` 均通过单点真值复用；`shared/platform/` 处理原生文件、剪贴板、存储与网络边界。应用运行代码、维护工具和测试分别归位。

内容维护负责定义与绑定，引擎维护负责公式和能力判定，应用维护负责编辑、确认与保存，工具维护负责来源、生成和分发。契约变更同步直接消费者及文件校验。

源代码按两空格缩进、严格类型、单引号字符串和分号维护；组件用大驼峰，函数用小驼峰，普通文件用短横线命名。具体目录见[仓库入口](../README.md)及各包说明。
