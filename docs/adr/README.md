# 架构决策记录（ADR）

本目录记录**真正改变设计取舍**的决策：为什么这么做、否决了哪些替代方案、代价是什么。实现细节归代码注释与 `docs/zh/DEVELOPMENT.md`，UI 微调归 `AGENTS.md` 的约束条目——两者都不进 ADR。

## 约定

- **只有中文**。`docs/zh/` 与 `docs/en/` 是成对的双语文档；ADR 是维护者内部的决策记录，不做英文版。
- 文件名 `<四位编号>-<kebab-slug>.md`，编号从 `0001` 递增，不复用、不跳号。
- **修改既有决策**时在**原文件**追加「修订」小节并更新状态，不另建新 ADR；只有推翻方向时才新建。
- 状态取值：`提议中` / `已采纳（未发版）` / `已采纳（vX.Y.Z）` / `已废弃（由 ADR-NNNN 取代）`。
- 新建后**必须**在本页表格登记，并确保 `AGENTS.md`、代码注释、README 中对 ADR 的引用指向 `docs/adr/`。
- 纯删除清理留下的空号不必说明；未被提交的变更无需在索引注明撤回编号。

## 索引

| 编号 | 标题 | 状态 | 日期 |
| --- | --- | --- | --- |
| [ADR-0001](0001-official-authentication-provider.md) | 上游认证改用官方 `connection.authentication` 提供者 | 已采纳（0.9.0）；修订（0.11.0） | 2026-11-23 |
| [ADR-0002](0002-session-persistence.md) | 会话表可选持久化（默认关闭） | 已采纳（0.10.0）；修订（0.11.1） | 2026-12-08 |
| [ADR-0003](0003-inprocess-session-carry.md) | 网关进程内会话交接 | 已采纳（0.11.0）；修订（0.11.1） | 2026-12-29 |

## 与其他文档的分工

| 想知道什么 | 去哪看 |
| --- | --- |
| 为什么这样设计、否决了什么 | 本目录 |
| 系统怎么运作（模块、转发管道、状态机） | [docs/zh/DEVELOPMENT.md](../zh/DEVELOPMENT.md) |
| 威胁模型、已知限制、恢复路径 | [docs/zh/SECURITY.md](../zh/SECURITY.md) |
| 部署步骤、反向代理、版本兼容 | [docs/zh/DEPLOYMENT.md](../zh/DEPLOYMENT.md)、[docs/zh/NGINX-DEPLOYMENT.md](../zh/NGINX-DEPLOYMENT.md) |
| 故障排查 | [docs/zh/TROUBLESHOOTING.md](../zh/TROUBLESHOOTING.md) |
| 仓库约定与门禁 | [AGENTS.md](../../AGENTS.md) |
