# 账号、导入与配装

## 数据归属与核心入口

| 操作 | 稳定入口与必须保留的语义 |
| --- | --- |
| Enka 展柜导入 | 领域逻辑在 [enka-import.ts](../../../../src/web/src/domain/imports/enka-import.ts) 与 [showcase-inventory.ts](../../../../src/web/src/domain/account/showcase-inventory.ts)，页面在 [EnkaImport.vue](../../../../src/web/src/components/account/import/EnkaImport.vue)。查询、预览、勾选、确认分阶段进行，确认前复核账号与相关快照。默认“导入并合并”完整替换所选角色的五部位引用，缺槽清空，保留旧库存及其他引用；带已验证四档 `tiers` 时还原精确四档累加值并同步关联配置/组合。“仅快照”与单件入库各自隔离。 |
| Mona 库存导入与导出 | [mona-import.ts](../../../../src/web/src/domain/imports/mona-import.ts)（`previewMonaImport` / `confirmMonaImport`，文件与粘贴共用）与 [mona-export.ts](../../../../src/web/src/domain/imports/mona-export.ts)。区分新增、重复、来源身份冲突与用户确认更新；保留 `equippedBy` 穿戴备注为来源信息。 |
| 选装、配置、组合与删除实物 | 见 `src/web/src/domain/account/`（`account-configurations.ts`、`artifact-combinations.ts`、`artifact-references.ts`）。多份角色/配置/组合可共享引用同一实物；应用配置或组合只更新目标角色草稿；删除库存后，既有方案保留 `inventoryId: null` 的脱库快照，再次应用须显式入库或替换。 |
| 多账号隔离、保存与缓存清理 | 文件与存储契约见 [src/schema/README.md](../../../../src/schema/README.md#文件与存储契约) 与 [docs/files-and-state.md](../../../../docs/files-and-state.md)。账号、轴项目、内容定义库分别持久化，跨域仅传独立快照。内置多账号由 IndexedDB（`stores/account/account.ts` 及其内部 `stores/account/vault-controller.ts`）管理；项目侧会话、本地恢复副本与已保存伤害均按账号隔离。v0.6.0 启动时通过 [local-cache-cleanup.ts](../../../../src/web/src/platform/local-cache-cleanup.ts) 自动清理旧版与无法解析的本地缓存。版本不匹配拒绝载入并保留当前编辑与磁盘原文件；异步保存仅确认实际写出的快照，写入期间的新编辑保持草稿。 |

## 两个常见排查场景

- **两件圣遗物显示值相同，导入后数量不对。** 先区分展柜内容匹配与 Mona 来源身份。展柜合并逐项核对套装、部位、稀有度、强化、主词条和值及有序副词条，消除百分数换算与四档显示舍入尾差，保留有意义的精度与顺序；优先复用默认原件库存 ID，排除显式副本与脱库快照，并维持跨账号隔离。规则以 [src/web/README.md](../../../../src/web/README.md#外部导入协议) 为准。
- **同一组合换角色后，有效条数变化。** 查 [effective-roll-basis.ts](../../../../src/web/src/domain/account/effective-roll-basis.ts) 与 [artifact-rolls.ts](../../../../src/web/src/domain/account/artifact-rolls.ts)。平均条数用保存的副词条实值除以同稀有度四档单次值的平均；生命、攻击、防御的有效条数先将固定副词条除以对应白值再与百分比合并。独立组合保存创建时的冻结分母，应用到角色草稿后按目标角色及武器白值重算；显示舍入只在展示层处理。完整口径见 [src/web/README.md](../../../../src/web/README.md#圣遗物统计口径)。

## 短验证

- 导入与去重：`pnpm exec vitest run tests/unit/web/domain/mona-import.test.ts`
- 有效条数与脱库引用：`pnpm exec vitest run tests/unit/web/domain/effective-rolls.test.ts tests/unit/web/domain/artifact-detachment.test.ts`
- 账号与项目隔离 / 缓存清理：`pnpm exec vitest run tests/unit/web/stores/project-account-isolation.test.ts tests/unit/web/platform/local-cache-cleanup.test.ts`
- 真实库存浏览器回归：`pnpm exec playwright test tests/browser/development/inventory.spec.ts --project=chromium --workers=1`
