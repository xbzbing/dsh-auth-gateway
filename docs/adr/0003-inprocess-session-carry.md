# ADR-0003：网关进程内会话交接（re-apply 不掉线）

- **状态**：已采纳（0.11.0）
- **日期**：2026-12-29
- **相关**：[ADR-0002](0002-session-persistence.md)（会话表可选持久化）

## 背景

设置面板保存任意配置（哪怕只是 cookieSecure 覆盖）都会重写 profile 的 `cordis.patch.yml`，dsh 的 HMR 监视器随之 recompose profile：网关插件 entry 被 dispose 并以新配置重新 apply。0.11.0 及之前，apply 的 dispose 关闭 `LoginGateway`，会话表随之消失——**未开启持久化时全员当场下线**。用户侧表现为「刚登录，过一会就被登出」，且触发点（面板保存、改配置、重装插件）与后果（掉线）之间毫无可见关联，是投诉集中点（`docs/zh/SECURITY.md` 旧「掉线触发条件」条目曾把这写成既定行为）。

## 决策

在 `LoginGateway` 的模块作用域维护一张按部署身份索引的**交接表**（`lib/gateway.js` 的 `carriedSessionTables`）：

- `close()` 在 `sessions.freeze()` 之前，把当前**内存**会话表原样放入交接表（key = `DSH_HOME` + `listenHost` + `listenPort` + `basePath`，同一部署身份的下一个实例才能消费）；
- 新实例 `restorePersistedSessions()` 无条件先消费交接表（早于持久化分支），把未过期行 `loadCarried()` 进自己的 `SessionStore`；
- 交接受与持久化**同一凭据门**约束：`hasPassword() && !isInitialPassword()` 才允许放入/采纳——刚执行过 reset 或仍在初始密码态时，旧票据不得跨越边界；
- 持久化语义完全不变：ON 时交接与密封文件恢复**协作**（文件 restore 循环对已采纳 token 直接 continue），OFF 时依然不落盘、依然删遗留文件。

审计新增 `session-carry-restore`（reason=交接条数），与 `session-persistence-restore` 并列可区分来源。

## 否决的替代方案

- **模块级复用 SessionStore 实例**：store 上挂着 persistence 闭包、`onPersistError` 回调与 `freeze()` 幂等标记，跨实例复用意味着旧配置闭包活在新网关里，配置热更新会静默失效；只搬数据不搬对象则无此问题。
- **把 dsh 的 HMR 触发掐掉（面板不写 patch）**：cookieSecure 运行时覆盖本来就走凭据记录不落 patch；但 `dsh plugin install`、手改 patch、版本升级同样触发 re-apply，掐掉一个触发源治不了病根。
- **强制全员开启持久化**：把默认安全姿态改成默认票据落盘，违背 ADR-0002 的默认关闭决策，也解决不了 OFF 用户的 re-apply 掉线。

## 代价与边界

- **跨进程语义不变**：交接表活在模块作用域，真实进程重启（dsh web 重启）后为空——「重启掉线、持久化救回」的既有契约原样保留；测试里用 `clearCarriedSessionTables()` 模拟新进程。
- 交接 key 含监听参数：部署改了端口/basePath 后旧表不消费（宁可掉线也不跨身份串会话）。
- 交接只在同模块图的实例间发生（正常 dispose→apply 序列保证）；若 dispose 未跑 close（如加载期异常），该次交接缺失，退化为旧行为（掉线）而非数据错乱。
