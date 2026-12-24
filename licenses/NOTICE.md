# 外部许可、素材归属与鸣谢

本文件统一记录地脉工作台（LeyLine）当前实际使用的外部软件依赖、数据与素材来源、上游许可原件及社区鸣谢。本项目自身源代码采用 **MIT + NO CLAUDE License（MITNC-1.0，`LicenseRef-MITNC-1.0`）**，完整条款见仓库根目录 [LICENSE](../LICENSE)。应用内查阅入口为 **设置 → 开源许可与鸣谢**。

## 目录说明

- [NOTICE.md](NOTICE.md)：本说明（总览、归属、补丁与鸣谢）。
- [DEPENDENCIES.md](DEPENDENCIES.md) / [dependencies.json](dependencies.json)：当前 `pnpm` 依赖树的实际版本、SPDX 协议声明与用途分类。
- [npm-licenses.txt](npm-licenses.txt)：已安装 npm 依赖的原始 `LICENSE` / `NOTICE` / `COPYING` 全文汇编。
- [sources.json](sources.json)：当前使用的数据、代码片段、素材与在线服务归属清单。
- [tooling.json](tooling.json)：当前使用的离线工具与运行环境清单。
- `upstream/`：非 npm 上游代码/素材与离线工具的原始许可文本（`genshin-optimizer.txt`、`miao-plugin.txt`、`mona.txt`、`pillow.txt`）。

## 软件依赖

当前依赖快照包含 **13 个直接依赖、199 个包版本**（其中网页生产产物实际入包 **9 个第三方包**：`@vue/reactivity`、`@vue/runtime-core`、`@vue/runtime-dom`、`@vue/shared`、`pinia`、`zod`、`echarts`、`zrender`、`tslib`；协议分布为 MIT 172、Apache-2.0 8、ISC 7、BlueOak-1.0.0 5、BSD-2-Clause 4、BSD-3-Clause 2、0BSD 1）。

| 直接依赖 | 用途 | 声明协议 | 使用范围 |
| --- | --- | --- | --- |
| Vue、Pinia | 界面渲染与状态管理 | MIT | 网页、桌面渲染器 |
| ECharts（含 zrender、tslib） | 伤害分析多维可视化与和弦图 | Apache-2.0 / BSD-3-Clause / 0BSD | 网页、桌面渲染器 |
| Zod | 数据契约校验 | MIT | 网页、桌面渲染器 |
| Electron | 桌面壳、文件与网络桥接 | MIT（内嵌 Chromium/Node.js/V8 各自许可） | 桌面运行时 |
| Vite、@vitejs/plugin-vue | 开发服务与生产构建 | MIT | 构建工具 |
| TypeScript、vue-tsc | 类型检查 | Apache-2.0 / MIT | 开发工具 |
| Vitest、@playwright/test | 单元与浏览器测试 | MIT / Apache-2.0 | 测试工具 |
| @electron/packager | 桌面应用打包 | BSD-2-Clause | 打包工具 |
| @types/node | Node.js 类型定义 | MIT | 类型检查 |

- 生产构建会自动生成 `licenses/bundled-packages.json`，列出实际进入浏览器 JavaScript 产物的第三方包。
- `@vue/devtools-kit@8.2.1` 应用了本地存储容错补丁，以保护浏览器禁用 `localStorage` 时的初始化流程。原始 MIT 声明保留，补丁说明见 `tools/patches/README.md`。
- 间接依赖 `stackback@0.0.2`、`err-code@2.0.3` 仅在 `package.json` 声明 MIT 而未随包附独立 `LICENSE` 文件，已在 [npm-licenses.txt](npm-licenses.txt) 收录其包声明与 README 许可段。

## 数据、代码、素材与服务归属（鸣谢）

仅保留当前版本实际使用中的外部来源，感谢以下作者与社区：

| 来源 | 当前实际用途 | 许可与原文 |
| --- | --- | --- |
| **DimbreathBot/AnimeGameData** | 当前主游戏数据源：角色、武器、套装、成长曲线、突破、天赋参数、圣遗物主副词条档位、Enka 技能顺序与反应等级系数 | 独立仓库许可缺失；游戏数据与文本版权归 miHoYo / HoYoverse |
| **梅信心 / Meropide** | 当前统一战斗公式、元素反应机制与全角色 theorycraft 资料依据 | 机制研究引用（快照清单见 `tools/data/references.json`） |
| **Genshin Optimizer**（frzyc 及贡献者） | 普通属性与圣遗物部位 SVG 矢量路径；部分装备、技能、命座、角色图标镜像 | 路径代码 MIT；原文见 [genshin-optimizer.txt](upstream/genshin-optimizer.txt) |
| **miao-plugin**（Yoimiya 及贡献者） | 角色默认有效副词条组与默认白值基准 | MIT；原文见 [miao-plugin.txt](upstream/miao-plugin.txt) |
| **莫娜占卜铺**（wormtql、TwiceDrop 及社区） | 莫娜 JSON 圣遗物导入导出格式、套装别名与部分图标镜像 | 代码/元数据 MIT；原文见 [mona.txt](upstream/mona.txt) |
| **Yatta / Project Amber** | 攻击%、生命%、防御% 三份原始百分比属性 SVG 路径 | 上游脚本中未附独立 SVG 许可声明（固定模块见 `assets/manifest.json`） |
| **Enka.Network** | 公开展柜查询服务、接口协议文档、兼容身份映射与部分图标镜像 | 遵循上游接口与缓存约束；固定资料独立许可未声明 |
| **PathOfGenshin/resources** | 原生增益/反应符号与部分图标镜像 | 仓库代码 GPL-3.0；本项目仅使用其整理的游戏图片 |
| **GenshinWikiMap**（CMHopeSunshine 及贡献者） | 五种通用普攻原始图标 | 仓库代码 GPL-3.0；本项目仅使用其整理的游戏图片 |
| **Anonymous / Openclipart #12699** | 页角藤结装饰 SVG（`assets/ui/ornaments/knot-corner.svg`），单色透明镂空适配 | [CC0-1.0 / Public Domain](https://openclipart.org/share)（[来源](https://openclipart.org/detail/12699/celtic-vine-corner-by-anonymous-12699)） |
| **miHoYo / HoYoverse** | 原神角色、武器、圣遗物、元素、技能美术原图与游戏名称/文本 | 游戏内容版权归 miHoYo / HoYoverse 及相关权利人所有 |

固定来源版本与用途明细见 [sources.json](sources.json)；逐图 URL 与转换记录见 [assets/manifest.json](../assets/manifest.json) 与 [assets/README.md](../assets/README.md)。

## 离线工具与桌面组件

- **Pillow 12.3.0**：用于离线图标解码、缩放与 WebP 编码（固定于 `tools/requirements-assets.txt`），MIT-CMU 及其随附图像库许可原文见 [pillow.txt](upstream/pillow.txt)。
- **开发与运行环境**：Node.js 24+、pnpm 11.3.0、Python 3.x；应用通过 CSS 使用系统字体。
- **Electron 桌面产物**：打包后在应用根目录原样保留 Electron 自带的 `LICENSE` 与 `LICENSES.chromium.html`（含 Chromium、Node.js、V8 等内嵌组件声明）。

## 维护命令

- 更新依赖、补丁或上游许可原件后运行：`node tools/scripts/build/third-party-notices.mjs --capture`
- 离线同步网页分发副本（`.cache/public/licenses/`）：`node tools/scripts/build/third-party-notices.mjs`
- 只读校验清单、校验和与分发副本：`node tools/scripts/build/third-party-notices.mjs --check`
