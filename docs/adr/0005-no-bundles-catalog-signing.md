# ADR 0005：安装信任暂不引入 bundle、公共 catalog 与签名验证

- 状态：已取代（bundle/catalog 部分由 ADR 0006 取代；签名仍暂缓）
- 日期：2026-12-09
- 关联：`docs/specs/install-import-safety/PRODUCT.md`、`docs/specs/bundles-catalog/PRODUCT.md`（研究笔记 `参考/spec-kit-borrowing-report.md` 仅本地保留，不入库）

## 背景

Spec Kit 的安装模型包含 bundle、公共 catalog 与来源声明，但其文档也明确这些“已验证”徽章不是代码审计。Zoder 当前的安装面是技能/配方/扩展/应用，已经具备哈希、导入确认、路径 containment 与删除保护。继续引入公共目录需要产品、托管与供应链责任，而不是单纯代码改动。

## 决策

当前版本不引入：

- bundle 角色/团队一揽子安装；
- 公共技能/配方 catalog；
- 第三方签名验证与“已验证”徽章。

继续使用现有本地导入、哈希记录与显式确认；未来若做，必须先确定托管方、签名密钥生命周期、撤销策略与责任边界。

## 替代方案

- 直接复制 Spec Kit 的 catalog 与 bundle：产品与维护成本高，且没有对应需求。
- 只做签名不做 catalog：仍然需要密钥分发与撤销，收益不足以覆盖成本。
- 把“已验证”当作安全背书：明确拒绝，避免误导用户。

## 影响

- 用户仍需自行判断第三方技能/配方来源；导入确认与哈希只提供本地完整性提示。
- 不做 bundle 意味着团队分发继续通过现有导出/导入 JSON 完成。
- 若未来启用，需要新增 ADR 与 `docs/evaluation/` 评测证据。

## 回滚

本决策不引入代码，无需回滚；未来实现时以新 ADR 取代本记录。
