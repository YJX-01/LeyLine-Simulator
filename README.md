# 地脉工作台 LeyLine

本地优先的原神角色配装管理、伤害核验、时间轴排轴与圣遗物优化推演工作台，支持 Web 静态站点与 Electron 桌面端。

## 核心能力

- **账号与配装库**：账号库存、队伍配置与时间轴项目分域独立存储；支持 Enka.Network 公开展柜导入与莫娜占卜铺 JSON 导入/导出。
- **独立伤害计算器**：基于共享求值引擎的单击伤害试算，支持全目录角色/武器/圣遗物增益勾选、条件覆写、公式树逐项下钻与双配装对照。
- **时间轴排轴（NLE）**：多角色轮转编排、切人与动作时序估算、增益区间投影、命中诊断、充能观察与同轴换装比较。
- **伤害分析、圣遗物优化与推演**：后台 Worker 驱动的副词条边际收益、增益归因、双暴配平、单人/全队圣遗物优化、伤害反推及养成概率推演。

## 快速开始

环境要求：**Node.js 24+**、**pnpm 11.3.0**。在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

常用命令：

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 准备静态资源并启动本地开发服务 |
| `pnpm build` | 构建生产网页包（`src/web/dist`） |
| `pnpm desktop:build` | 打包本地 Electron 桌面应用 |
| `pnpm check` | 运行架构边界、文档与 TypeScript / Vue 类型检查 |
| `pnpm test` | 运行引擎与工作流单元测试 |

详细使用说明见 [应用指南](src/web/README.md#地脉工作台使用说明)，构建与交付流程见 [工具与交付文档](tools/README.md#构建托管与本地交付操作)。

## 项目结构

| 目录 | 职责与入口 |
| --- | --- |
| `src/schema` | [共享数据契约与校验](src/schema/README.md) |
| `src/game-data` | [正式内容数据与运行时加载](src/game-data/README.md) |
| `src/engine` | [属性、伤害、增益、分析与时间轴求值引擎](src/engine/README.md) |
| `src/web` | [Vue 界面、状态、Worker 与桌面/服务端适配](src/web/README.md) |
| `assets` | [游戏图标、矢量与界面装饰资源](assets/README.md) |
| `tests` | [单元、工作流、浏览器、桌面与性能测试](tests/README.md) |
| `tools` | [数据采集、构建、检查与维护工具](tools/README.md) |
| `docs` | [产品方向、机制契约与工程规范](docs/README.md) |
| `licenses` | [外部依赖许可、数据/素材归属与鸣谢](licenses/NOTICE.md) |

更多设计约定参见 [产品方向](docs/product-direction.md) 与 [计算支持资料](tools/data/README.md#计算支持与内容绑定)。

## 许可证与声明

- **项目源代码**：采用 **MIT + NO CLAUDE License（MITNC-1.0，`LicenseRef-MITNC-1.0`）**，完整条款见 [LICENSE](LICENSE)（协议来源：[the-shop/mitnc](https://github.com/the-shop/mitnc)）。除协议第 2 条列明的排除方外，允许自由使用、复制、修改、合并、发布、分发、再许可或出售副本，须保留版权与完整许可声明。
- **第三方依赖、数据与鸣谢**：所有当前使用的开源依赖、社区数据、素材来源与上游许可原文统一归档于 [licenses/NOTICE.md](licenses/NOTICE.md)，亦可于应用内 **设置 → 开源许可与鸣谢** 查阅。
- **游戏内容版权**：原神相关游戏美术、名称及内容的知识产权归 **miHoYo / HoYoverse** 及相关权利人所有。本项目为非官方粉丝工具，与 miHoYo / HoYoverse 无隶属关系。
