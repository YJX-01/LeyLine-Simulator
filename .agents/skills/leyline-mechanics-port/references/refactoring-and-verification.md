# 重构纪律、并发编排与验证避坑

本指南汇总 R4 架构重构与多轮独立复查沉淀的实战规则，供主 agent 排批、子 agent 落地及审查 agent 验收共用。

## 反假装重构六条铁律

1. **禁止“包娃式”拆接口与 `interface → type` 刷指标**：把大接口平铺字段塞进 `meta`/`controls`/`display` 子对象、把 `interface` 改写为 `type` 或改返回匿名大对象，均不算削减。评审须同时核对 `Combined Types (interface + type)` 与展开后的叶子字段总数；真实收敛应采用 `z.infer` 推导、删除可内部推导的冗余字段、或用判别联合替代散装回调袋。
2. **禁止横向压行与单行 CSS 压缩**：严禁将多条语句、对象字面量或 CSS 属性压进单行以虚降行数或硬挤单文件上限。验收须对照 **净字节变化 vs 行数变化（行均字节 B/L 密度）**，并在改后必跑 `pnpm format -- --changed` 与 `pnpm check`（CI 已永久阻塞全仓单行压缩 CSS、`src/web/src/` 内置 `<style>` 与硬编码 hex、`src/web/src/`/`tools/`/`tests/` 的 TS AST 同行多语句压行与 `>220` 字符代码行回潮）。
3. **禁止单调用方切片伪装减大文件/长函数**：不要把超长函数硬拆为带 7–11 个位置参数的单调用方辅助函数，也禁止新建 `*-helpers.ts` 碎片文件、重复声明 `clonePlain`、手写重复圣遗物卡片（`kind="artifacts"` + `substats`）或引入 `any`；仅当形成多方复用或内聚领域职责时再拆分。
4. **严守 Worker 打包隔离与双验证**：`domain/calculator/` 等 Worker 可达子域严禁静态导入 `@leyline/game-data`（`virtual:leyline-catalog/*`）或 `showcase-inventory.ts`（`virtual:leyline-display/*`），否则 `pnpm typecheck` 虽绿但 `pnpm build` 的 Rollup Worker 打包会直接失败。凡涉及跨域/barrel 导出调整，必须补跑 `pnpm build && pnpm build:check`。
5. **守住零拷贝冻结目录与单一存储契约**：`@leyline/game-data` 返回构建期预归一化的 `deepFreeze` 只读对象，测试或业务需原地改写前须先 `structuredClone`（注意 `talents` 与 `metadata.talents` 可能共享对象引用，遍历修改须去重）。生产代码严禁新增 `JSON.parse(JSON.stringify)`（纯 JSON 用 `domain/shared/clone.ts` 的 `clonePlain`，Vue 响应式对象用 `composables/ui/clone-reactive.ts` 的 `unwrapReactivePlain`）或领域 `localStorage` 双写（仅 `stores/library/library-preferences.ts` 允许存 UI 偏好）。
6. **独立复查与诚实验收**：多代理或大范围重构合入前，切忌轻信执行方自报数字。应按互不重叠域派独立审查子代理做代码与字节密度审计，核查测试断言零静默删除/弱化（禁止把语义断言降级为 `toBeDefined()` 或擅自 `.skip`）；未达标项如实标红，绝不美化。

## Playwright `webServer` 与 Windows 沙箱防卡死指南

1. **严禁与重负载并发**：运行 Playwright 浏览器回归（`pnpm test:e2e`）、性能基准（`tests/performance/*`）或 `node tools/scripts/dev/refactor-bench.mjs --compare` 时，必须**独占 CPU 串行执行**，禁止与 `pnpm typecheck`、`pnpm build` 或其他测试并发，否则 Vite 首次冷启动易导致首个 `page.goto('/')` 撞上超时，或导致性能断言抖动。
2. **防止 Playwright `webServer` 清理阶段假死**：在 Windows 沙箱下，Playwright 跑完最后一条用例后，其拉起的 Vite `webServer` 子进程偶发不自动释放句柄，导致命令行不返回 EOF（此时 `artifacts/playwright/results.json` 可能尚未刷新，后台任务会一直挂起）。
   - **排查与定位失败用例**：优先用 `--project=chromium --workers=1 --reporter=line -g "关键词"` 小批定向运行，避免反复全量 50 条耗时过长。
   - **超时保护与及时止损**：为 Playwright 后台命令设置明确 `NotificationTimeoutSeconds`（如 120–300s）；查看日志确认最后一条用例已打印结果却长期无进展时，直接终止残留进程，依据已打印结果或 `test-results/development/*/error-context.md` 继续排查。
   - **单工作线程硬要求**：浏览器与桌面验收始终串行 `--project=chromium --workers=1`。
3. **其他常见 Windows 沙箱注意点**：
   - `pnpm install` / 变更依赖须在非沙箱下执行，离线重装优先用 `--prefer-offline`（避免缓存缺包时 `--offline` 报错）。
   - `git commit` / `git merge` / `git worktree` 写 `.git/index.lock` 在沙箱遇 `Permission denied` 时，仅对单条 git 写命令提权，不要连带整条命令链提权。
   - 本地起的预览或开发服务在 Windows 沙箱内仅同命令可见；如需用户浏览器直接访问，单条启动命令需非沙箱运行。
   - 重构后的 `tests/engine/**` 与 `tests/workflows/**` 全局 `testTimeout: 10000` 且严禁单测显式写入 `>=10000` 超时；重负载性能测量已迁至 `tests/performance/`（独立手动运行）。

## 多代理并行重构与编排技巧

1. **先立基线与门禁，再并行施工**：大改动前先采集可复现的架构与离线微基准基线（`node tools/scripts/dev/refactor-bench.mjs --compare`），每波合入后同口径复测，用实测数据说话。
2. **按目录所有权严格互斥切分**：给并行代理分配互不重叠的文件/目录边界（例如存储加载、版式页面、引擎核心各自独立，或计算器、时间轴、工具门禁三路切分），可实现零合并冲突集成。
3. **Worktree 卫生**：若为并行代理建多 worktree，`.references/` 可通过目录 Junction 共享；删除 worktree 前务必先解除 Junction 以保护原件。
4. **提交规范**：按主题拆分为规范中文分类提交（如 `refactor(engine):`、`style(web):`、`test(calculator):`），提交信息不夹带测试结果；合并主分支与 `git push` 须先获用户明确许可。
