# 工具索引

工具脚本按职责分为 `scripts/checks`、`scripts/build`、`scripts/dev`、`scripts/capture` 四个域，共用实现按层分置于 `lib/` 八个子目录，依赖补丁放在 `patches`，素材采集 Python 依赖声明在 `requirements-assets.txt`。具体来源和采用记录见[资料入口](data/README.md)。

| `lib/` 子目录 | 模块 |
| --- | --- |
| `lib/shared` | `repo.mjs`、`cli.mjs`、`module-loader.mjs` |
| `lib/checks` | `formatting.mjs` |
| `lib/build` | `catalog-plugin.mjs`、`third-party-bundle.mjs`、`build-outputs.mjs`、`desktop-location.mjs`、`generated-files.mjs` |
| `lib/catalog` | `domain-modules.mjs`、`content-source.mjs`、`catalog-data.mjs`、`calculation-library.mjs`、`runtime-catalog.mjs`、`catalog-check.mjs`、`metadata-order.mjs`、`source-fingerprint.mjs` |
| `lib/assets` | `asset-capture.mjs`、`asset-index.mjs`、`display-data.mjs` |
| `lib/fixtures` | `benchmark-account.mjs`、`benchmark-account-presets.mjs` |
| `lib/capture` | `anime-game-data-{io,extract,verify}.mjs` |
| `lib/audit` | `shared/audit-harness.mjs`、`actions/gcsim-action-parser.mjs`、`calculation/{calculation-coverage,calculator-entry-audit,numeric-audit,set-condition-audit,single-hit-modifier-matrix}.mjs`、`roster/{roster-equipment-evaluation,roster-evaluation,roster-public-scene-audit,roster-reference-damage,roster-rules-audit}.mjs` |

## 工具命令

从仓库根运行命令。环境要求和工作流见[开发入口](../README.md)及[工具维护规范](../docs/development-and-delivery.md#工具维护流程)。

### 校验与审计（`scripts/checks`）

| 命令 | 输入与输出 |
| --- | --- |
| `pnpm architecture:check`、`node tools/scripts/checks/check-architecture.mjs --report` | 核对模块边界、全量导入环（含类型导入）、纯领域约束、反压行棘轮及可选架构健康摘要 |
| `node tools/scripts/checks/check-docs.mjs` | 核对文档目录规范、正文规则、链接、标题锚点、参考清单与 `package.json` 脚本路径 |
| `pnpm format` / `pnpm format -- --check`、`node tools/scripts/checks/format-code.mjs [--write\|--check] [--changed] [--metadata] [files...]` | 格式化或校验 `src/`、`tools/` 与 `tests/` 源码（BOM/LF/尾空/单行压缩 CSS/压行与行宽）；传 `--metadata` 按 `lib/catalog/metadata-order.mjs` 排序并核对角色、武器与圣遗物 JSON 元数据 |
| `node tools/scripts/checks/check-content-sources.mjs [--write-audit]` | 只读校验正式内容、目录依赖、展示与导入映射及数值精度；传 `--write-audit` 更新 `tools/data/audits/numeric-precision.json` |
| `node tools/scripts/checks/check-ui-assets.mjs` | 核对资源格式、来源、别名、预算和角色引用 |
| `node tools/scripts/checks/audit-character-actions.mjs [--json] [--check] [--verbose] [--diff] [--report <path>] [--only <ids>]` | 核对正式角色动作帧、参数与 gcsim 参考实现的一致性 |
| `node tools/scripts/checks/audit-calculation-coverage.mjs [--report <file>] [--json] [--require-complete] [--require-current] [--check]` | 编译正式目录依赖闭包并报告覆盖、命中绑定、效果与计算器入口；`--check` 阻断回归，`--require-current` 要求当前求值闭合，`--require-complete` 要求全目录闭合 |
| `pnpm build:check`、`node tools/scripts/checks/check-build.mjs [--dist=<dir>] [--output=<file>]` | 校验生产构建清单、分块闭包与体积预算 |

### 构建、许可与发布（`scripts/build`）

| 命令 | 输入与输出 |
| --- | --- |
| `pnpm data:build`、`node tools/scripts/build/build-assets.mjs [--check]` | 从正式资源生成 `.cache/public/assets`，复用相同字节并清理废弃副本；`--check` 仅核对资源缓存 |
| `pnpm desktop:build`、`node tools/scripts/build/package-desktop.mjs` | 准备资源并在临时工作区打包 Electron 桌面应用，成功后原子登记至 `artifacts/desktop/releases` |
| `node tools/scripts/build/third-party-notices.mjs [--capture\|--check]` | `--capture` 读取安装依赖并更新许可原件与清单（元数据核验可联网）；默认离线复制分发许可，`--check` 只读核对 |
| `node tools/scripts/build/prepare-release.mjs` | 生成网页本地交付候选，核对源码指纹、当前完整用例清单及 Chromium 开发和生产报告 |
| `node tools/scripts/build/verify-release.mjs --dir=<目录>` | 核对交付候选的文件清单、长度及 SHA-256 |

### 开发、基准与清理（`scripts/dev`）

| 命令 | 输入与输出 |
| --- | --- |
| `pnpm preview --port=5175`、`node tools/scripts/dev/serve-dist.mjs [--dir=<path>] [--base=/] [--port=5175]` | 本地托管网页构建与 Enka 同源代理，校验路径及隐藏文件并返回 MIME 与缓存头 |
| `node tools/scripts/dev/start-desktop.mjs` | 启动 `artifacts/desktop/releases` 中 `latest.json` 指向的最新桌面包 |
| `node tools/scripts/dev/clean.mjs [--cache \| --releases] [--dry-run]` | 清理约定输出、整个 `.cache`（`--cache`）或保留范围之外的成功包（`--releases`）；加 `--dry-run` 仅预览 |
| `node tools/scripts/dev/refactor-bench.mjs [--save-baseline] [--compare] [--output=<file>] [--baseline=<file>]` | 运行离线微基准并可选保存或对比 `.references/plans/refactor/baseline-metrics.json` |
| `node tools/scripts/dev/generate-benchmark-account.mjs [--output <path>] [--compact] [--timestamp <iso>]` | 生成全角色满命与主流配队的离线测试 `.account.json` 备份文件 |

### 采集（`scripts/capture`）

| 命令 | 输入与输出 |
| --- | --- |
| `node tools/scripts/capture/capture-anime-game-data.mjs [--fetch-only] [--offline] [--refresh] [--verify] [--revision=<sha>] [--concurrency=<1..16>]` | 生成并交叉核对 `tools/data/sources/anime-game-data/` 主数据源快照 |
| `python tools/scripts/capture/sync-game-icons.py [--out <新目录>] [--offline]` | 校验并压缩生成离线游戏角色、武器、圣遗物与天赋图标至 `artifacts/content-candidates/` 下的新目录（需要 Python 与 Pillow） |

正式 JSON 由 Vite 读取，计算定义由 `lib/catalog/calculation-library.mjs` 装配，离线脚本通过 `lib/shared/module-loader.mjs` 加载同一 TS 路径。角色和可选动作按精确身份解析各自依赖，闭包由共同引擎编译。数值审计直接比较 TS 模板和 JSON 参数与采用来源，`numericAudit` 为异步入口。

素材采集与本地缓存位置见[资源维护](../assets/README.md#生成与验证)。

## 构建、托管与本地交付操作

### 构建与验证

1. `pnpm install --frozen-lockfile` 安装依赖。`pnpm build` 准备资源并构建至 `src/web/dist`，`pnpm data:build && pnpm --filter @leyline/web build --base=/leyline/ --outDir=dist-subpath` 构建基址为 `/leyline/` 的 `src/web/dist-subpath`。其他基址使用 `pnpm --filter @leyline/web build --base=/<路径>/` 并按相同基址验证。
2. 按改动执行数据、架构、类型、体积和行为检查。浏览器、桌面和性能命令见[测试入口](../tests/README.md)。
3. 网页交付运行完整的 `pnpm test:e2e` 和 `pnpm exec playwright test --config playwright.production.config.ts`。报告在 `artifacts/playwright`，失败 trace 在 `test-results/development` 和 `test-results/production`。Safari 兼容性按需用 WebKit 检查，记录在 `test-results/webkit`。
4. 桌面使用 `pnpm exec install-electron` 准备对应运行时，再运行 `pnpm desktop:build` 和 `node tests/e2e/desktop/workspace.mjs`。
5. `pnpm build && pnpm build:check && node tools/scripts/build/prepare-release.mjs` 生成网页本地候选，核对源码指纹、当前完整用例清单及 Chromium 开发和生产报告。每条用例须首次通过。`node tools/scripts/build/verify-release.mjs --dir=<目录>` 核对文件清单、长度及 SHA-256。

### 桌面与产物管理

桌面入口为 `artifacts/desktop/Start-LeyLine.cmd`，也可执行 `node tools/scripts/dev/start-desktop.mjs`。成功包位于 `artifacts/desktop/releases`，`latest.json` 指向最新成功包。本地预览使用同一个包，版本取根 `package.json`。

离线打包可通过 `LEYLINE_ELECTRON_ZIP_DIR` 提供与依赖版本匹配的 `electron-v<版本>-<平台>-<架构>.zip`。默认由 Packager 下载。桌面和网页在 `.cache/build` 里分别完成临时构建，结束后清理中转。成功登记后每个交付系列保留最新及上一次成功包，正在运行的桌面包留待关闭后处理。

| 清理入口 | 范围 |
| --- | --- |
| `node tools/scripts/dev/clean.mjs --releases --dry-run` | 预览两版保留范围之外的成功包 |
| `node tools/scripts/dev/clean.mjs --dry-run` | 预览资源缓存、网页构建、报告与中转。保留最终包、原件、候选和基线备份 |
| `node tools/scripts/dev/clean.mjs --cache --dry-run` | 预览整个 `.cache` |

去掉 `--dry-run` 执行清理。清理检查解析路径、目录链接、Git 跟踪文件及正在使用的打包工作区。

### 托管与缓存

静态站可使用 HTTPS 或 localhost，部署基址与构建一致。为入口设置 `Cache-Control: no-cache`，为带摘要的资源设置长期 `max-age` 和 `immutable`，失败响应使用 `no-store`。Worker 与懒加载分块使用同源资源和正确的 JavaScript MIME。部署与回滚见[交付规范](../docs/development-and-delivery.md#托管与分发)。

本地候选包含 `site`、`manifest.json`、用户指南及服务脚本。运行 `node tools/scripts/dev/serve-dist.mjs --dir=site` 可在 `127.0.0.1` 查看。服务检查路径及隐藏文件，返回正确的 MIME 和缓存头。构建使用的 `.vite/manifest.json` 留在构建输出。候选指南从[地脉工作台使用说明](../src/web/README.md#地脉工作台使用说明)提取。

### 许可与指纹

[外部许可与鸣谢](../licenses/NOTICE.md)记录原件、分发包及声明。构建将许可与根 `LICENSE` 同步到 `.cache/public/licenses`，按实际模块生成 `bundled-packages.json`。桌面包保留 Electron 自带的两份许可原件。

生成时计算资源缓存修订和交付指纹。承诺采用的来源记录使用路径、身份、别名与来源版本。网页交付清单包含源码、验收证据、版本和站点文件摘要。
