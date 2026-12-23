# 性能基准与预算

所有性能脚本均使用基于 `src/game-data/data/` 确定性生成的合法数据，不依赖任何本地私有样本文件，可在任意克隆环境零跳过运行。

## 1. 构建配装解析与空轴基准

```bash
node tests/performance/timeline.mjs
```

- 输入：`createSampleAccount` 生成的 4 人满配账号（`jean`、`bennett`、`xiangling`、`kaeya`，共 20 件合法五星圣遗物，固定种子 `20260401`）。
- 口径：预热 1 次 + 采样 7 次 `resolveBuild`，p95 取最大值，预算 `2000ms`；另行核对空轴求和为 `0`。
- 输出：`artifacts/performance/timeline.json`。

## 2. 优化器、刷本推演与调度吞吐基准

```bash
node tests/performance/optimizer-and-projection.mjs
```

- **500 件圣遗物优化器**：确定性生成 500 件合成圣遗物，对比 `set4` 与三对 `set22` 在 `exact-bnb` 与 `heuristic-prefilter` 下的耗时、剪枝率、微秒/评估与解保留率（要求保留率 `> 0.9`）。
- **刷本推演收敛**：对比 `analytic` 解析解与 `monte-carlo`（`200` / `600` 次抽样，`maxRuns=100`）的耗时、同种子确定性与相对偏差。
- **高频调度吞吐**：在 `bennett` / `furina` / `ineffa` 三人项目上测量 `N=10/30/60/120` 动作的 `spawnActionChildren` + `summarizeTimelineSchedule` 平均耗时及 SHA-256 指纹一致性。
- 输出：`artifacts/performance/optimizer-and-projection.json`。

## 3. 浏览器配置导航与角色详情渲染

```bash
pnpm exec playwright test --config playwright.performance.config.ts
```

- 输入：`createSampleAccount({ artifactCount: 200 })` 生成的 200 件圣遗物账号，经 `seedVaultAccount` 写入 IndexedDB `account-vault` v2。
- 口径：配置列表导航测量 3 次点击至双 rAF 绘制耗时与 CDP CPU 采样；角色详情预热 1 次 + 采样 10 次并计算中位数；前后核对 IndexedDB 账号摘要不变。
- 输出：`artifacts/performance/config-navigation-*.json` 与 `artifacts/performance/character-detail-*.json`（可通过 `LEYLINE_PROFILE_PHASE=before` 标记基线）。

## 4. 打包体积极限

`pnpm build:check` 预算：单个 JS 文件 `500000` 字节、启动 gzip `50000` 字节、工作区静态依赖 gzip `150000` 字节。
