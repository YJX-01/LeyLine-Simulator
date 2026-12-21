# 日常开发与交付

## 改动放在哪里与硬门禁

| 需求 | 维护入口、架构门禁与常见误区 |
| --- | --- |
| 共享契约与架构边界 | `src/schema` 同时维护 Zod 校验与推导类型，改契约须同步消费方与文件校验。`pnpm architecture:check`（[check-architecture.mjs](../../../../tools/scripts/checks/check-architecture.mjs)）强制校验：① `src/{schema,game-data,engine,web}/src` 单文件 **≤1200 行**且仅用 `.ts`/`.vue`；② 禁止在有子目录的目录中混放平铺业务文件；③ 跨工作区仅通过 `@leyline/*` 公开出口导入，`domain/` 不得依赖 `vue`/`pinia` 或非 domain 模块；④ `domain/timeline/` 与 `domain/analysis/` 须经 `domain/calculator` barrel 导入；⑤ 无运行期循环依赖，禁止退场 API 名称与生产代码引用 `.references` / `tools/data/sources`。 |
| 角色、武器、套装、动作与资源 | 正式输入在 `src/game-data/data/`（含 `actions/`），独立证据在 `tools/data/sources/`，未采用上游材料放 `.references/`。先审阅候选差异，保留身份、原始精度、单位与数组顺序。用 [content-source.mjs](../../../../tools/lib/catalog/content-source.mjs) 读写严格 JSON，格式化元数据用 `tools/scripts/data/format-metadata.mjs`。图像与矢量真值在 `assets/`，`.cache/public/assets` 不作为维护源。 |
| 导入自定义角色 | [structured-character-import.ts](../../../../src/web/src/domain/imports/structured-character-import.ts) 负责准备、预览、应用与导出。核对精确身份、固定 TS 模板、参数单位与可达依赖；注册表变化时旧预览失效；同身份内容冲突不能覆盖本地定义。 |
| UI、样式与平台差异 | 页面壳在 [WorkspaceShell.vue](../../../../src/web/src/pages/WorkspaceShell.vue)，队伍与轴候选编辑在 [TeamWorkspace.vue](../../../../src/web/src/components/account/characters/TeamWorkspace.vue)。改动前先核对 [docs/interface.md](../../../../docs/interface.md)（含禁用 `·`、去冗余说明、光学对齐与同心圆等原则）及 [src/web/README.md](../../../../src/web/README.md#已确认交互契约)。报错与提示统一使用顶层悬浮 Toast（`stores/workspace/toast.ts`、`composables/ui/use-error-toast.ts`），不写入文档流；暴击/期望元素样式复用 [damage-style.ts](../../../../src/web/src/domain/calculator/presentation/damage-style.ts)。桌面文件与 IPC 查 [desktop.ts](../../../../src/web/src/platform/desktop.ts) 与 `src/web/desktop/`；网页 Enka 同源代理查 [enka.mjs](../../../../src/web/server/enka.mjs)。 |
| 项目文档与证据 | 主题规范放 `docs/*.md`，模块命令与操作细节放对应 `README.md`。依据 [docs/evidence-and-validation.md](../../../../docs/evidence-and-validation.md) 区分公式独立推导、软件运行与游戏观测；获授权原件缺失时说明受影响检查。改文档后运行 `node tools/scripts/checks/check-docs.mjs`。 |

## 常用命令怎么选

以下从仓库根运行，按任务取用。环境版本见[仓库开发约定](../../../../AGENTS.md#local-development)，脚本以 [package.json](../../../../package.json) 为准。

| 用途 | 入口 |
| --- | --- |
| 开发网页、查看现有构建 | `pnpm dev` 先准备资源再起开发服；`pnpm preview --port=5175` 服务已有网页构建与本地 Enka 通道。 |
| 资源、数据与动作集审计 | `pnpm data:build` 离线生成 `.cache/public/assets`；`pnpm data:check` 只读依次执行内容源、资源缓存、动作集与计算覆盖 4 项审计；`pnpm actions:audit` 单独输出动作集详细审计。 |
| 架构、类型与文档检查 | `pnpm architecture:check`、`pnpm typecheck`、`node tools/scripts/checks/check-docs.mjs`。 |
| 复现项目读数 / 生成基准账号 | `node tools/scripts/data/evaluate-project.mjs <项目.json>`（接受已解包 `Project`，结果写 stdout）；`pnpm account:benchmark` 生成离线测试 `.account.json`。 |
| 选择最小验证 | 领域/引擎改单个 Vitest 用例，内容/工具改单个 Node 用例；浏览器与桌面必须串行单工作线程（`--project=chromium --workers=1`）。完整目录与前置条件见 [tests/README.md](../../../../tests/README.md)。即使传入单个文件也先确认其是否遍历全目录。 |
| 构建与本地交付 | 网页：`pnpm build && pnpm build:check`；桌面：`pnpm desktop:build` 与 `node tests/desktop/workspace.mjs`。正式交付按 [tools/README.md](../../../../tools/README.md#构建托管与本地交付操作) 使用匹配当前源码的完整证据，短验证只报告实际覆盖范围。 |
| 清理产物 | 按 [tools/README.md](../../../../tools/README.md#桌面与产物管理) 区分资源缓存、网页候选、桌面成功包与用户文件；清理前先跑 `node tools/scripts/dev/prune-outputs.mjs --dry-run` 或 `node tools/scripts/dev/clean.mjs --dry-run`，保护用户文件、浏览器存储、原件与运行中的包。 |

遇到“换端后资料不见”先核对内置账号归属、文档类型与浏览器域名/协议/端口（以及 v0.6.0 旧版缓存清理规则）。遇到“本地能开、子路径打不开”先核对构建基址、Worker 与懒加载分块的同源 URL、MIME 和缓存头。用户资料恢复与静态资源缓存是两条独立路径。
