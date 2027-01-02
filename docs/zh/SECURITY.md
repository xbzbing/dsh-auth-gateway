# 安全模型

> 中文文档 | [English](../en/SECURITY.md)

本文档描述 dsh-auth-gateway 的威胁模型、认证安全设计、已知限制与恢复路径。

## 架构总览

<p align="center">
  <img src="../assets/architecture.png" alt="dsh-auth-gateway 架构图" width="880">
</p>

网关独占对外端口，内部 webserver 绑定在本地回环；每个 HTTP 请求与 WebSocket 升级先过认证门再转发。

## 威胁模型

本插件为 **dsh web 的远程访问认证**设计：默认威胁是"能路由到对外端口但无法访问本机文件系统"的攻击者。本机用户（可读取 `$DSH_HOME`）不在防护范围内——本机可信模型，等同"能登录本机账户即拥有全部权限"。

| 攻击面 | 防护 |
|---|---|
| 未认证远程调用 `/api`（创建 agent、执行 bash、读写文件） | 网关全量拦截：未认证 401 / 302 / WS 拒绝，请求到不了内部 webserver |
| 密码爆破（单来源 / 多来源轮换） | 按来源锁定（默认 5 次/5 分钟）+ 全局速率限制（60 次/分钟）+ OTP 独立限流（10 次/分钟），三层叠加 |
| OTP 验证码暴力猜测 | 每来源限流 + 失败计入统一锁定；scrypt 异步执行，洪峰不阻塞事件循环 |
| OTP 重放（同一验证码在窗口内复用） | 记录已接受时间步（`lastCounter`，持久化），同一步或更早步骤的验证码拒绝 |
| 会话劫持（Cookie 窃取） | HttpOnly + SameSite=Strict；禁用 OTP、修改密码等敏感操作要求完整重验证 |
| DNS-rebinding / 跨站请求 | 网关 Cookie 门禁接管（跨站请求无会话 Cookie 即被拒）；内部 fence 职责移交后，Host/Origin 改写为回环（见下）。**例外**：`publicPaths` 声明的上游握手路径不需要会话 Cookie，其防护由上游自校验承担，见「匿名可达的上游握手路径」 |
| LAN 浏览器获得客户端 loopback trust | trust bootstrap 只随内部 DSH index 提供；外部浏览器必须先通过网关完整认证才能取得页面，内部 webserver 仍只监听回环，服务端 privileged fence 保持启用 |
| 本机浏览器 handoff 打开内部端口 | dsh 的 `openBrowser` 会打开 `http://127.0.0.1:<内部端口>/?token=…`，内部 `frontend-static` 接受该启动令牌并直接铸出会话 cookie——**不经网关密码**。仅本机可达（内部端口只监听回环），属上文本机可信模型，非漏洞；但可避免：启动时加 `--no-open`，或声明 `--public-url` 让 handoff 指向对外 origin（见 [DEPLOYMENT.md](DEPLOYMENT.md)） |
| 存储泄露（`$DSH_HOME` 文件被读取） | 密码与备份代码为 scrypt 哈希；**OTP 密钥为 AES-256-GCM 加密**（读取需主密钥，见"已知限制"） |
| 首次部署抢占 | 初始密码由服务器自动生成（console 打印，本机可见）——无"先到先得"窗口；初始密码为一次性凭据，完成引导后失效 |

## 认证安全设计

### 状态机

```
首次部署（自动生成初始密码）→ 初始密码登录 → 引导页（强制设置个人密码）→ 登录（密码）
  →（OTP 已启用时）必须完成 OTP 验证 → 完整会话
  →（OTP 未启用时）直接完整会话
```

- **未完成 2FA 的会话**（OTP 启用后才登录的会话）：仅能访问 `/otp/verify`、`/otp/verify-backup` 及验证页；设置、OTP 管理、修改密码全部拒绝（`otp-required`）；
- **敏感操作**（启用/禁用 OTP、修改密码）要求完整验证会话；**禁用 OTP** 额外要求当前密码 + 验证码或未使用的备份代码——会话本身不足以关闭第二因素；
- 登录成功清零失败计数；修改密码/禁用 OTP 吊销全部会话。

### TOTP 实现

- RFC 6238 / RFC 4226 标准（HMAC-SHA1、6 位、30 秒周期，均可配置），常数时间比较；
- 验证窗口 ±1 步，并记录已接受时间步防重放；
- 备份代码：scrypt 哈希存储、单次使用、生成时去除易混淆字符。

### OTP 密钥加密（at rest）

TOTP secret 是第二因素的根密钥：拿到它就能生成任意有效验证码。为阻止 `$DSH_HOME` 文件泄露直接交出该密钥，`otp-store.js` 在写入 `otp.json` 前用 `lib/otp-crypto.js` 将其以 **AES-256-GCM** 密封（格式 `v1.<iv>.<tag>.<cipher>`，均 hex），读取时再用主密钥解密。未密封的记录被视为损坏并拒绝读取（`otp-secret-corrupted`）。

主密钥（32 字节）解析优先级：

1. 环境变量 `DSH_AUTH_GATEWAY_MASTER_KEY`（hex 或 base64，32 字节）；设置了即用它，不再写密钥文件；
2. 否则首次启用 OTP 时自动生成 `auth-gateway/otp-master.key`（0600，目录 0700），进程内缓存一次。

密钥来自环境变量时，应将它置于加密卷或外部密钥管理（KMS / Docker secret 等），方能真正隔离磁盘泄露——默认自动生成路径下密钥与密文同目录，本机可信模型不变（能读 `$DSH_HOME` 的本机用户可取二者）。

### 防爆破分层

| 层 | 机制 | 覆盖 |
|---|---|---|
| 全局 | 每分钟全局预算（默认 60 次） | 密码、OTP、备份码验证共用 |
| 来源 | 失败锁定（5 次/5 分钟） | 密码失败与 OTP 失败计入同一锁定 |
| 来源 | OTP 独立窗口（10 次/分钟） | OTP/备份码验证 |

来源地址（审计 `ip`、按地址锁定与 OTP 窗口的键）默认取 socket 对端（`req.socket.remoteAddress`）。**转发头不是「不参与判定」，而是「只在不可伪造时才采信」**：`x-forwarded-for` / `x-real-ip` 在直连时完全由客户端控制，采信它等于允许爆破者轮换伪造地址绕过锁定、污染审计；只有当**发出该头的直连对端本身不可伪造**（命中受信代理规则）时，头里携带的才是代理真实观察到的地址。规则由 **`trustedProxies`** 表达（默认 `[]` = 从不采信，行为与历史版本逐字节一致）：条目可是 IPv4/IPv6 地址、**CIDR 网段**（如 `172.20.0.0/16`，容器 IP 漂移不失效）或 `loopback` 简写，至多 64 条；**部署配置与设置面板都可修改**（面板覆盖持久化于凭据记录，改完即生效、重启不丢，「来源 IP 与反向代理」卡片还提供「当前连接对端地址」一键加入）。**每个部署只采信一个转发头**（配置 `trustedProxyHeader`，默认 `x-forwarded-for`）：指定为 `x-forwarded-for` 时按链**从右向左取第一个非受信地址**（代理按 `$proxy_add_x_forwarded_for` 把真实对端追加在客户端自带的伪造值之后，伪造值永远排在左侧、轮不到）；指定为 `x-real-ip` 时只读代理写入的那一个值、**完全不读 `x-forwarded-for`**——代理只写其中一个头时，另一个仍是客户端原样透传的，两个都信等于让客户端自己挑来源、可逐请求轮换绕过锁定。**代理必须覆盖或追加它被指定的那个头**（`proxy_set_header X-Real-IP $remote_addr` / `$proxy_add_x_forwarded_for`）；无可读值或条目无法解析即回退 socket 对端，绝不猜测。客户端与网关之间的**每一跳都要列出**（未列出的跳会终止回溯）。防伪造回归见 tests/gateway.test.mjs，实现与取舍见 `lib/client-ip.js`。锁触发与限流耗尽时输出 `ctx.logger.warn` 并广播 `dsh-auth-gateway/brute-force` 事件（`{kind: 'lockout'|'global-rate-limit'|'otp-rate-limit', ...}`，JSON 负载，每个锁定/窗口一次）。认证事件与暴力破解告警同时**持久化落盘** `$DSH_HOME/auth-gateway/log/audit.log`（JSONL，每行一个 `{ts, kind, ip, reason?, ...}` 对象，文件 0600）：活跃文件按本地日历日轮转为 `audit.log.<YYYY-MM-DD>`，归档保留 90 天后删除；启动时收紧既有文件权限至 0600 并清理过期归档，优雅停机时等待在途写入落盘（仅硬崩溃可能丢失正在写入的最后一行）；写失败降级为告警日志且自动去重（首次即时上报，持续失败每 5 分钟提醒一次并附抑制计数，恢复时记录 info），绝不影响认证流程。

### 未认证拒绝的响应形态

认证门拒绝一个请求（未登录、引导未完成或 OTP 未验证）时，必须区分「浏览器页面导航」与「API/XHR 请求」：只有页面导航适合 302 到登录页；XHR/fetch 会自动跟随 302，拿到 200 的登录页 HTML 后仍继续轮询，在前置反代对 `/login` 限流时还会放大成重定向/429 风暴。判定只决定拒绝的**响应形态**，不是访问控制边界——被拒请求一律到不了上游，也不存在因 401 而非 302 产生的匿名放行。

响应形态按以下顺序判定（路径已剥离 basePath）：

1. 路径属于 `/api` 命名空间（`/api` 或其子路径），或命中配置项 `apiPrefixes` 中某个前缀（整段匹配，`/wallpaper-engine` 覆盖 `/wallpaper-engine/x` 而不覆盖 `/wallpaper-engineX`）→ **401 JSON**；
2. 有 `Sec-Fetch-Mode` 时，以它为准：`navigate` 表示页面导航（302），其余值均返回 **401 JSON**，不再检查后续请求头。
3. `X-Requested-With: XMLHttpRequest`（完整值匹配，不分大小写）→ **401 JSON**；其他值继续往下判定。
4. 有 `Sec-Fetch-Dest` 时，`document`、`iframe`、`frame`、`embed` 或 `object` 表示页面导航，其余值返回 **401 JSON**。
5. 有 `Accept` 时，只有列表里单独列出 `text/html`，且未指定 `q` 或权重有效且非零，才视为页面导航。仅有 `*/*`、`application/json` 或 `text/html;q=0` 均返回 **401 JSON**。
6. 没有可判定的信号时，保留原有 302 跳转。

401 响应始终是 `{ ok: false, error }`（`unauthenticated` / `onboarding-required` / `otp-required`），带 `cache-control: no-store`；页面导航收到 302、`Location` 按 basePath 拼接。`publicPaths` 匿名握手转发、`/login*` 等网关自有路由以及 WebSocket 升级拒绝均不受此判定影响。`apiPrefixes` 是给无法仅靠请求头区分的非浏览器/特殊客户端提供的显式覆盖，命中后即使请求头像页面导航也会得到 401 JSON。

### 转发与 fence

网关转发前将 `Host`/`Origin` 改写为回环地址：内部 trust fence 的 LAN 信任列表基于 webserver 监听地址采样，而本插件把 webserver 绑定在 `127.0.0.1`，若不改写则 LAN 访问会被内部 403。改写是安全的——fence 的远程可达性防护职责已由网关 Cookie 门禁接管（跨站/DNS-rebinding 请求无会话 Cookie，在网关即被拒绝）。

唯一的例外是 `publicPaths` 握手转发：浏览器的 Host 是回环地址（`localhost` / `127.0.0.1` / `[::1]`）时原样保留，见下一节。每一次转发（含认证前的公开资产与握手路径）都会先删除浏览器自带的 `x-dsh-auth-gateway-credential` 请求头，再按需附加网关自己的上游凭据，见「与 dsh 内置浏览器认证的关系」。

### 匿名可达的上游握手路径

有一条**上游握手**路径**不经过认证门**：`publicPaths`（默认 `/oauth/callback`，精确匹配、仅 GET）。原因不是图省事，而是它**只能匿名到达**——dsh 0.2.1-alpha.3 起提供的「登录 DeepSeek 账号」，最后由开放平台把浏览器**顶层导航**回 `http://localhost:<端口>/oauth/callback`。这是从 `platform.deepseek.com` 发起的**跨站**导航，浏览器不会携带网关的 `SameSite=Strict` 会话 Cookie（也因此，靠"把 Strict 放宽成 Lax"之类改 Cookie 的方式解决，会把会话 Cookie 一并暴露在跨站顶层导航上，面更大）。

这条放行的边界（全部由测试锁定）：

- **只有这一条精确路径的一次 GET**：同一路径的其它方法、任何前缀相似的路径（`/oauth/callback-x`）仍受认证门拦截（页面导航 302，API 请求 401）；不接受通配符或查询串配置；
- **条目按 basePath 剥离后的路径匹配**：与上游注册路径同一坐标系，所以子路径部署（如 `basePath: '/dsh'`）**不要**给条目加前缀——写成 `/dsh/oauth/callback` 会永不命中，豁免静默失效（账号登录永久停在「等待登录」，且没有任何告警）；
- **不附带上游 bearer**：转发显式不附加上游凭据（既不铸 BrowserAuth cookie，也不带提供者请求头）——与公开静态资产同一口径（匿名流量不携带全权凭据）。dsh ≤ 0.2.2 的回调是一条不设浏览器认证的精确路由；0.2.3 起改为在路由准入**之前**执行的 `webserver/request` 监听器，同样不需要凭据；
- **保留回环 Host**（dsh ≥ 0.2.3 必需）：0.2.3 的回调监听器只认 `Host === 发起登录时的浏览器 origin`（如 SSH 转发的 `127.0.0.1:8080`），按常规改写成内部端口会让回调永远错过。因此这条转发在浏览器 Host 是 `localhost` / `127.0.0.1` / `[::1]` 时原样保留；其它 Host 照旧改写——非回环 Host 本来就不可能是合法的回调 origin（上游 `loginOrigin` 只接受回环），在 0.2.3 上不会进入回调监听器，而是落进普通路由（探针得到 404，浏览器的跨站导航被来源检查判 403）。dsh ≤ 0.2.2 的回调路由不读 Host，保留与否行为一致；
- **安全由上游自己负责**：dsh 对该回调用 `state` + PKCE 校验，且只接受自己发起、仍在有效期内的一次性 `authorize_id`；网关不参与校验、不为该路径保留任何状态、也不因它记录会话；
- **不合意可以关**：`publicPaths: []` 完全关闭放行，代价是该部署的 dsh 账号登录不可用（只能继续用 API Key 通道）；注意账号登录另有「浏览器 origin 必须是带显式端口的回环 http」这一前置条件，非回环入口本来就不在可用范围内，见下。

也就是说，「未认证流量无法触及后端」这条承诺在此收窄为：**未认证流量只能触及上游自有的握手端点**。这是有意为之的取舍——不放行等于该功能永久不可用，而放行面是一条可枚举、可审计的精确路径。

放行这条回调只是账号登录可用的**必要非充分**条件：上游在**发起**登录时还要求浏览器 origin 是带显式非零端口的回环 http（`loginOrigin`），域名 / 反代入口下登录请求在 `auth_init` 之前即被拒（`account: protocol`），与 `publicPaths` 是否放行无关。判别与处置见 [TROUBLESHOOTING.md 第 10 节](TROUBLESHOOTING.md)。

### 与 dsh 内置浏览器认证的关系（dsh ≥ 0.1.2）

dsh 0.1.2 起，内部 webserver 自身启用 BrowserAuth：index 页与 `/api` 要求进程启动 token（一次性 `?token=` 交换）或一枚绑定 authority 的持久签名 cookie。浏览器只持有网关会话 cookie，无法完成 upstream 的 token 交换——网关若不处理，所有转发请求都会被 upstream 判 401。网关按 dsh 版本二选一（启动时决定，运行期不切换，决策见 [ADR-0001](../adr/0001-official-authentication-provider.md)）：

#### dsh ≥ 0.2.3-alpha.1：官方认证提供者

dsh 0.2.3 为 Connection 新增认证提供者注册表（dsh 0.4.0-alpha.1 起服务键名为 `connection:authentication`，旧版为 `connection.authentication`），官方 Token 与 remote-connection 都经它接入。网关在启动时探测到注册表后：

- **注册自己的提供者**：由一个注入 `connection` 与探测到的注册表键（`connection:authentication`；旧版 `connection.authentication`）的子插件注册，并用 `connection.createPeer({ principal: { kind: 'owner' } })` 创建网关专属的 owner Peer；网关卸载时提供者与 Peer 随子插件一同撤销；
- **进程内随机凭据**：插件每次激活（含重载）生成 32 字节随机值，只在内存中。通过密码/OTP 门禁的转发（HTTP 与 WS 升级）携带 `x-dsh-auth-gateway-credential` 请求头，提供者用恒定时间比较认出它并返回网关的 Peer；
- **防伪造**：每次转发都先删除浏览器自带的同名请求头；匿名转发（公开资产、`publicPaths`）不附加凭据；
- **不再读取 dsh 密钥**：不读 `client-connection/browser-session`，不铸 dsh 格式的 cookie，因此不再依赖 Token 包的私有 cookie 格式。

Host/Origin 改写与 LAN trust 不变：Connection 的来源检查仍看 Host，客户端的 `isLoopback` 仍只看页面地址。

#### dsh ≤ 0.2.2：铸造 BrowserAuth cookie（回退路径）

- **密钥经官方通道读取**：通过注入的 `credentials` 服务读取官方 record `client-connection/browser-session`（与 dsh 自身 BrowserAuth 读写的是同一条 `ctx.credentials.readRecord` 通道；`kind: grant`、payload `version: 1`、32 字节密钥，与 dsh 的 `storedSecret` 同一校验口径）。不依赖 `.credentials.yaml` 的私有文件形态；record 不存在（dsh ≤ 0.1.1）时静默退化为逐字转发，行为与旧版一致。缓存语义：**从未读到过密钥时**（全新部署，record 由 dsh 的 Connection 激活时创建、可能晚于网关启动）按 2s 快速重试并在后台轮询，record 一出现转发即携带铸出的 cookie；**读到过密钥后**按 60s 异步刷新跟随轮换。转发请求只走同步快路径。
- **cookie 仅存在于回环一跳**：网关用该密钥为改写后的回环 authority（`127.0.0.1:<内部端口>`，与 dsh 从 Host 头派生 authority 的口径一致）铸造与 dsh 自身签发同构的 cookie（`dsh-auth-<b64url(sha256(authority))>` = `v1.<payload>.<HMAC-SHA256>`，24h TTL，短于 dsh 默认 30 天上限），只附加在已通过密码/OTP 门禁的转发请求（HTTP 与 WS 升级）上，绝不 Set-Cookie 给浏览器；认证前的公开静态资产转发（manifest/favicon/assets）也不携带。
- **轮换即时跟随**：铸造的 cookie 记录所用密钥指纹，密钥一变（dsh 侧轮换/全局撤销删除 record）立即重铸或停止附加，不会在 TTL 内拿着失效 cookie 反复 401。

### 认证后的浏览器 trust

DSH 客户端会用页面 hostname 初始化 `connection.isLoopback`，并在 Settings 启动时一次性选择 host 或 memory scope。通过 LAN IP 访问时该值原本为 `false`，导致 Models、Credentials、Locale/Theme/Preferences 等 host-backed settings 在浏览器端被提前禁用，即使网关已经把服务端 Host/Origin 改写为回环也无法恢复。

网关的浏览器 trust 由两层组成：

- **主路径（安全例外）**：`lib/lan-trust-script.js` 随索引页注入，在 loader 引导之后、任何 bundle 注册之前运行。它在 `loader.load` 上套透传代理，**只拦截** `@deepseek-ai/dsh-client-connection` 的注册，其余插件原样通过；在 connection 的 apply 期间临时替换共享 Cordis service registry 的 `provide` 本体（优先 `Context.services` 符号宿主，旧版回退 `ctx.reflect`，且不改写 `ctx.provide`），捕获 handle 并在 apply 返回后同步把 `isLoopback` 置为 true。这是本项目对 dsh 内部加载路径的唯一最小介入，记录为安全例外；边界与原因见 `AGENTS.md` 与 `docs/zh/TROUBLESHOOTING.md` 第 1 节。
- **兜底层**：client 插件（`client/src/index.jsx`）通过官方 inject seam 声明 `connection`，在 apply 时对非 loopback 的 LAN hostname 把 `handle.isLoopback` 安装为恒真 getter。

两层都不改变认证、HTTP/WS 拦截、Host/Origin 改写与服务端 privileged fence；对外页面仍必须先通过完整会话（含 onboarding/OTP）门禁；内部 DSH 必须继续只监听 `127.0.0.1`。

## 已知限制

- **OTP 密钥加密存储**：`$DSH_HOME/auth-gateway/otp.json` 中的 Base32 密钥已用 AES-256-GCM 加密（lib/otp-crypto.js），读取需主密钥。主密钥来自环境变量 `DSH_AUTH_GATEWAY_MASTER_KEY`（hex/base64）或首次启用时自动生成的 `auth-gateway/otp-master.key`（0600）；仍属本机可信模型——能读 `$DSH_HOME` 的本机用户同时可取密钥，故需将主密钥置于加密卷或外部密钥管理方能真正隔离磁盘泄露；
- **明文 HTTP（传输层）**：密码与 Cookie 在网络中明文传输。这是传输层问题——本插件的会话 Cookie 支持 `Secure` 属性（配置项 `cookieSecure`，默认 `auto`）：当连接经 TLS（反向代理终结并透传 `X-Forwarded-Proto: https`）时自动附加，浏览器从此只经加密链路回传 Cookie；置 `true` 可强制附加（反代 TLS 但未透传协议头时使用）——注意纯 HTTP 下强制开启会使浏览器拒绝保存 Cookie、登录立即失败，这是**显式的失败而非静默降级**（网关还会在每次此类登录时通过 dsh 控制台告警，提示前置 TLS 或改回 `auto`）；`false` 显式关闭。**面板可运行时修改**（「认证设置 → Cookie 安全」）：覆盖值持久化于凭据记录并优先于部署配置，「恢复为部署配置」撤销后回到 patch 值——部署者无需改 patch、重启即可在反代上线 TLS 时立即武装 Secure。切换**即时生效**：保存成功后网关会以新策略重发当前会话 Cookie（同一 token、属性即改），下一次请求就已按新模式走——但浏览器只允许**安全来源**改写已存在的 Secure Cookie：若从明文 HTTP 入口选择「关闭」，而浏览器仍存有此前经 HTTPS 留下的 Secure Cookie，该覆盖会被浏览器拒绝且服务端无从感知，故面板会提示改用 HTTPS 入口重新执行或手动清除站点 Cookie；反过来，在明文 HTTP 入口选择「强制开启」会被**面板与服务端一并拒绝**并说明原因（强制 Secure 会让该入口的登录立即失效，服务端同样以 `force-secure-requires-tls` 拒绝直连请求）。Secure 只解决「Cookie 不被明文链路回传」，**不加密请求本身**——要真正消除明文暴露仍须部署 TLS（反向代理或证书，见 DEPLOYMENT.md）；
- **OTP 启用权限（DoS 面）**：`/otp/enable` 与 `/otp/verify-setup` 仅要求任意有效会话——启用 2FA 是用户操作（无需部署开关），密码泄露场景下攻击者可用泄露的密码登录后绑定自己的认证器，锁死真实用户登录。这不构成凭据窃取，主要是 DoS 面；缓解为启用成功后**吊销全部会话**（含启用者自身，强制在 2FA 策略下重新登录）；后续方向为启用时要求密码重验证；
- **匿名可达的上游握手端点（`publicPaths`）**：默认放行 `GET /oauth/callback` 一条精确路径。它不经过认证门、**不写入审计日志**（与公开静态资产同一口径），安全性完全由上游自校验承担（`state` + PKCE + 一次性 `authorize_id`）。放行面可枚举、仅 GET，可用 `publicPaths: []` 关闭；条目按 basePath 剥离后的路径匹配，且**保留路径**（`/`、`/api*`、`/connect`、网关自有页面与已公开静态资产）在加载期即被拒绝。详见「匿名可达的上游握手路径」；
- **会话默认只在内存中**：dsh 重启后全员下线（需重新登录；OTP 已启用时需重新完成 2FA）。**可选**开启持久化（配置 `sessionPersistence: true`，或「认证设置 → 会话持久化」开关，切换会弹出确认框并要求重新输入当前密码）：会话表写入 `$DSH_HOME/auth-gateway/sessions.json`，用与 OTP 密钥相同的 AES-256-GCM 主密钥密封，文件 0600、原子写；启动时恢复未过期条目并丢弃其余。**风险**：主密钥文件与密文同目录，整目录或整机备份泄漏等同泄漏票据（最长 30 天有效）；要真正隔离须用环境变量 `DSH_AUTH_GATEWAY_MASTER_KEY` 注入主密钥（密钥不落盘）；
- **持久化的吊销语义**：修改密码、启用/禁用 OTP 或更改会话 Cookie 名称都会使整表失效——会话文件记录了密码、OTP 绑定、有效 Cookie 名称的指纹及其单调递增代际；任一不匹配即整表丢弃并删除文件，因此即使这次吊销的写盘失败、在吊销前崩溃，或随后把名称恢复为旧值（A→B→A），旧票据也不会在重启后复活。旧版无 Cookie 名称绑定的会话文件仅在有效名称等于部署配置且代际仍为 0 时兼容恢复，不会在面板覆盖新名称下或任何改名/恢复之后恢复。单个会话登出写盘失败时会作废会话文件，仍失败则以 500（错误码 `session-revoke-failed`）明确告知「吊销未持久化」，登录页与面板都会显示该错误而不是当作登出成功。关闭持久化会删除会话文件；删除失败时面板明确提示「票据可能仍在磁盘」，重试会真正再次删除，不会短路成成功；
- **永不落盘的会话与主密钥规则**：仍在引导中的会话与 OTP 绑定中的临时状态永不落盘；初始密码未更换前、以及**不存在密码记录时**（即刚执行过 `dsh-auth-gateway-reset`）整体不落盘——重置必须让此前签发的票据全部失效。会话写入**绝不**在存在 `otp.json` 时生成主密钥（否则会静默作废 OTP 密文，把可诊断的「主密钥缺失」掩盖成「密文损坏」）；
- **哪些会话能跨网关重载**：只有旧实例排空请求并完成 dispose、新实例随后 apply 且复用同一模块实例时，才可能在内存中交接。短期快照只供同一 home 的下一次恢复使用；监听地址、端口、basePath、Cookie 名/代际或密码/OTP 绑定不符均不采纳。凭据不可读、密码记录缺失或仍为初始密码时也不交接。有效快照只恢复未过期票据，不与旧文件合并。进程重启或没有有效快照时，是否从密封文件恢复取决于持久化开关；关闭时需重新登录，并尝试删除遗留文件。这不是对插件重装或升级不断线的保证；见 [ADR-0003](../adr/0003-inprocess-session-carry.md)；
- **面板开关是安全敏感写操作**：除完全验证的会话外还要求当前密码重验证（错误密码计入与登录共享的按来源锁定；**已锁定的来源在密码校验之前就被拒绝**），并写入审计（`session-persistence-change` / `-change-failed`）。设计取舍、指纹绑定与失败语义见 [ADR-0002](../adr/0002-session-persistence.md)；
- **无分布式防护**：全局限流按单进程计数，多实例部署或分布式攻击者可分摊请求。
- **多实例同主机共用 Cookie 名会互踢**：浏览器 Cookie 按主机名隔离、**不按端口**，同一主机上多个网关实例（`as:3080`、`as:3081`，含各自容器）若都使用默认的 `dsh_auth`，登录一个就会覆盖另一个的会话 Cookie，表现为「登录另一个后，前一个失效」。多实例部署请给每个实例配置不同的 `cookieName`（如 `dsh_auth_3081`）；同一实例的所有入口（不同端口的反代到同一个 dsh）仍须保持同名，因为它们共享同一会话表。
- **面板可改会话 Cookie 名称（cookieName）**：「认证设置」的会话 Cookie 名称卡片允许**任意已认证会话**修改名称，覆盖值持久化于凭据记录并优先于部署配置，可恢复为部署配置。只有有效名称实际变化时才吊销全部会话（含当前会话）并清除新旧两个名称的 Cookie，当前浏览器回到登录页、其他设备下次访问时重新登录；保存当前名称不写记录、不吊销会话；恢复为部署配置只清除覆盖值，若有效名称未变（例如覆盖值已等于部署名称）则只改变来源、不吊销会话，代际保持不变。名称沿用配置校验（RFC 6265 token、拒绝保留前缀），变更与失败均审计（`cookie-name-change` / `-change-failed`）；持久化开启时，成功吊销会删除 `sessions.json`，会话文件也绑定有效 Cookie 名称及其单调递增代际（每次实际改名或恢复都递增并持久化，即使覆盖值已清除），因此改名后崩溃、吊销失败或随后恢复为旧名称都无法复活旧票据；若凭据记录不可读或无效，则回退到部署配置并以 500 `epoch-unavailable` 拒绝新的改名（需修复或删除 `dsh-auth-gateway/cookie-name` 记录、删除残留的 `sessions.json` 后重启），写盘失败沿用 `session-revoke-failed` 的明确失败语义。多用户部署中任一用户可借此让全体重新登录。并发中的登录请求会在响应前复核刚签发的 token；若已被改名吊销，则返回 409 `login-interrupted` 而不会下发一个已失效的 Cookie。
- **面板可改部署级策略（cookieSecure）**：「认证设置」的 Cookie 安全卡片允许**任意已认证会话**修改 `cookieSecure`（含改为 `false` 关闭传输保护）——这是有意的运行时便利，但意味着多用户部署中任一用户可影响全体会话的传输策略；单用户内网部署无实际影响。每次修改都经审计（`cookie-secure-change`）；若多用户部署需要更严格门槛，应改由部署配置锁定（面板覆盖可被「恢复为部署配置」之外的部署约束取代，见 DEPLOYMENT.md）。
- **对外网络请求（新版本检查）**：这是本插件**唯一**的对外连接，且**默认关闭**——全新安装、以及面板每次打开，都不会联网。只有两种情况会触发：① 已登录用户在「认证设置 → 关于」卡片上**点击「检查更新」**（该用户本人的明确意图，也是默认配置下唯一的触发方式）；② 部署方把 `updateCheck` 设为 `true`，此时面板打开会**自动**检查一次。请求是对公共 npm registry 的一个 GET（`https://registry.npmjs.org/dsh-auth-gateway/latest`，超时 3s），不含任何凭据、会话 cookie 或实例标识，但**你部署的出口 IP 对 registry 可见**。结果与失败都缓存在内存（成功 6h、失败 15min），手动重复点击另有 5s 下限，避免打成请求洪流；registry 不可达时面板显示「暂时无法检查更新」而非报错，认证与转发路径完全不受影响。当前版本号与仓库链接来自本机 `package.json`，**不联网**。

## 恢复路径

忘记密码、丢失认证器或遭遇上述 DoS 面时（需本机访问权限）：

```bash
# 清除密码记录（等价于下面的 dsh-auth-gateway-reset）
rm -f "$DSH_HOME/auth-gateway/password.json"
# 丢失认证器时，一并清除 OTP 绑定
rm -f "$DSH_HOME/auth-gateway/otp.json"
# OTP 主密钥丢失（或想彻底弃用加密）：删除密钥文件，重新启用 OTP 时会生成新密钥
rm -f "$DSH_HOME/auth-gateway/otp-master.key"
```

> **主密钥丢失 = OTP 不可解密**：若此前用环境变量 `DSH_AUTH_GATEWAY_MASTER_KEY` 注入主密钥、且该值已无法恢复，则 `otp.json` 中的密文无法解密、2FA 验证全部失败。此时删除 `otp.json`（必要时连同 `otp-master.key`）后重启，重新绑定认证器即可；删除 `otp.json` 不影响密码登录。
>
> 解密路径**不会**静默重新生成密钥：若 `otp.json` 已存在 `v1.` 密封密文、但既无 env 主密钥也无 `otp-master.key`，进程启动解密时会明确抛出 `master key missing` 并停止，而不会写入一个与密文不匹配的新密钥文件去掩盖根因。这正是备份恢复场景的典型情况——只拷回了 `otp.json` 却丢了密钥：请同时恢复 `otp-master.key`（或重新设置 env 主密钥），或删除 `otp.json` 以重新绑定。自动生成密钥仅发生在**首次启用 OTP（seal 路径）**时。

#### OTP 密文解密失败时的 HTTP 响应

解密失败不会冒泡成裸 `500 internal error`（text/plain），而是返回 JSON 错误码，便于客户端/运维定位：

| 错误码 | HTTP | 触发场景 | 处理建议 |
| --- | --- | --- | --- |
| `otp-master-key-missing` | 503 | `otp.json` 存在 `v1.` 密文，但既无 env 主密钥也无 `otp-master.key` | 恢复 `otp-master.key` / 设置 `DSH_AUTH_GATEWAY_MASTER_KEY`，或删 `otp.json` 重绑 |
| `otp-master-key-invalid` | 500 | `DSH_AUTH_GATEWAY_MASTER_KEY` 或 `otp-master.key` 存在但长度不是 32 字节 | 修正主密钥值（hex/base64 编码的 32 字节） |
| `otp-secret-corrupted` | 500 | 密文格式损坏、被篡改，或曾用**不同主密钥**密封（如密钥被误轮换） | 恢复与密文匹配的主密钥，或删 `otp.json` 重绑 |

两类错误都带 `message` 字段给出可操作提示，登录/禁用 OTP 不再是无差别 500。

插件包自带重置命令 `dsh-auth-gateway-reset`（只删 password.json；安装时链接到 profile 的 `node_modules/.bin`，默认不在 PATH 上，用完整路径或先 `export PATH="$HOME/.dsh/profiles/<profile>/node_modules/.bin:$PATH"`）：

```bash
~/.dsh/profiles/web/node_modules/.bin/dsh-auth-gateway-reset
```

> `$DSH_HOME` 默认取 `~/.dsh`（即 `$HOME/.dsh`），可用环境变量覆盖；dsh 与插件读取同一值。

清除后**重启 dsh web**：插件在启动时生成新的初始密码并打印到控制台，用初始密码登录并完成引导、重新设置个人密码（插件没有"设置密码"页面，重置后不重启则无法登录）。

## 安全事件契约

`ctx.emit('dsh-auth-gateway/brute-force', payload)`，payload：

| kind | 字段 |
|---|---|
| `lockout` | `sourceAddress`, `maxFailures`, `lockedUntil` |
| `global-rate-limit` | `limit`, `windowSeconds` |
| `otp-rate-limit` | `sourceAddress`, `limit`, `windowSeconds` |

每个锁定/每个时间窗口只广播一次。
