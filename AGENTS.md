# AGENTS.md

dsh-auth-gateway 是 dsh web 前面的密码 + TOTP 认证网关（Cordis 插件）：网关独占对外端口，bundle patch 把内部 webserver 绑定在 `127.0.0.1:<N+1>`，每个 HTTP 请求与 WebSocket 升级先过认证门再转发。ESM（`"type": "module"`）、Node >= 20。改 `lib/` 前先读 [docs/zh/DEVELOPMENT.md](docs/zh/DEVELOPMENT.md)；安全语义见 [docs/zh/SECURITY.md](docs/zh/SECURITY.md)。

## 仓库布局

```
index.js        插件入口：gateway 生命周期、tapIndex 注入（randomUUID polyfill +
                basePath 全局量）、初始密码铸造、安全事件与登录审计接线
lib/
  gateway.js    认证门禁：路由、认证状态机（会话/onboarding/OTP 三态）、三层防爆破、basePath 剥离
  gateway-otp.js OTP 路由 handler（自 gateway.js 拆分，经 priv 桥接访问网关私有方法）
  gateway-panel-api.js 设置面板 API（/login-api/*，含 cookieName / cookieSecure / sessionPersistence / trustedProxies 运行时覆盖）
  forward.js    HTTP/WS 转发管道：Host/Origin 回环改写、upgrade 双向管道、lanAddresses
  upstream-auth.js 上游 BrowserAuth cookie 铸造（credentials record 读密钥 + 缓存；dsh <= 0.2.2 回退路径）
  upstream-provider.js 上游官方认证提供者（dsh >= 0.2.3：connection:authentication，旧版回退 connection.authentication；进程内随机凭据请求头，见 docs/adr/0001）
  rate-limit.js 三层防爆破状态机（全局限流 / 按地址锁定 / OTP 窗口）
  client-ip.js  来源地址解析：trustedProxies 规则（IP / CIDR / loopback，部署配置与面板双写入口）
                + 只采信 trustedProxyHeader 指定的唯一转发头（x-forwarded-for 右起首个非受信跳 /
                x-real-ip 单值；审计 ip / 按地址锁定键 / OTP 窗口键共用同一拼写；
                默认 [] = 从不读转发头，防伪造）
  auth.js       会话表（256-bit token）+ Cookie 编解码；持久化开关/冻结与吊销语义（签发 best-effort、吊销 strict）
  audit-log.js  审计日志文件 sink（JSONL，$DSH_HOME/auth-gateway/log/audit.log，按天轮转、保留 90 天）
  locale.js     页面语言解析（settings preference > Accept-Language > zh）
  errors.js     页面错误文案总字典（中英；errorsFor 按页选取 + 场景覆盖）
  store.js      密码存储（异步 scrypt，$DSH_HOME/auth-gateway/password.json）
  session-store.js 会话表可选持久化（默认关闭）：sessions.json AES-256-GCM 密封、0600 原子写、
                密码/OTP/有效 Cookie 名称指纹及单调代际绑定；加载失败一律丢弃文件，绝不阻塞登录页
  otp-store.js  OTP 记录（mtime+size 缓存；secret AES-256-GCM 密封落盘）
  otp-crypto.js 主密钥解析（env > key 文件）与 seal/unseal；解密失败分类为 OTPCryptoError
  totp.js       TOTP RFC 6238/4226 + 备份码；qr-svg.js 零依赖 QR SVG
  *-page.js     自包含 HTML 页面（login / onboarding / otp），共享脚手架在 page-shell.js
  policy.js     密码强度策略（服务端权威，客户端仅提前反馈）
  config.js     Standard Schema v1 配置校验
  paths.js      $DSH_HOME 路径解析
  version.js    自身版本/仓库读取（package.json）+ SemVer 子集比较
  update-check.js 新版本检查：唯一的对外请求（npm registry latest），默认不自动发起、仅手动按钮或 updateCheck=true 触发；TTL 缓存、绝不抛错
  lan-trust-script.js 认证后 LAN trust bootstrap（透传代理仅拦截 connection 注册，见下方安全例外）
client/         设置面板（slot settings.section）；src/index.jsx 为容器（全部 state/handler + api 工厂 + slot 注册），
                展示卡片 src/*-card.jsx 与 src/otp-setup-dialog.jsx、src/session-persistence-dialog.jsx、
                src/cookie-name-dialog.jsx（只吃 props、无 state 无请求）、
                字典 src/locales.js、设计 token/样式 src/styles.js、原语 src/ui.jsx；
                index.js+.map 为入库构建产物（npm run build:client 重建）
locale/          插件管理页展示用的标题/描述字典（zh.json / en.json）；icon.svg 为插件图标（package.json 的 icon 字段），dsh 0.1.7 起不执行插件代码即可读取
scripts/        deploy.sh 同步流水线；verify.sh/e2e.mjs 实机验证；
                reset.mjs/uninstall.mjs 凭据命令（bin）；screenshots.mjs README 截图
tests/          node:test 单测（文件清单见 package.json 的 test script）
docs/           zh/ 与 en/ 双语文档目录（成对）；adr/ 架构决策记录，仅中文（<编号>-<slug>.md，索引见 adr/README.md）
.github/        GitHub Actions CI（workflows/ci.yml）：check 矩阵（Node 20/22/24）+ client 产物新鲜度 + lock 源检查
```

## 命令

```sh
npm test              # 全量测试；测试文件在 package.json 显式列出——
                      # 新增 tests/*.mjs 必须手动加入该列表，否则不会被执行
npm run typecheck     # tsc --noEmit --checkJs：index.js + lib/*.js 的 JSDoc 类型检查
                      # （tsconfig.json；宿主服务类型见 types/dsh-host.d.ts）
npm run check         # node --check lib/*.js + npm run typecheck + npm test
npm run build:client  # esbuild 构建 client bundle（改动 client/src/ 后必须运行）
npm run build:check   # 重建并断言产物与源码一致
npm run deploy        # 语法检查 → 类型检查 → 测试 → 同步到 $DSH_PROFILE_DIR（默认 ~/.dsh/profiles/web）→ 安装后验证
```

单文件语法检查用 `node --check <file>`；实机端到端见下方「实机验证」。

## 约定

- **一切变更必须符合 dsh/Cordis 规范（最高优先级）**：只用官方扩展点——`ctx.effect`、`ctx.inject`、`ctx.slots`、`ctx.emit`、`webServer.tapIndex`（仅限自包含全局量注入）、`dsh.bundle` patch、client 插件 inject 声明。禁止触碰宿主运行时内部：不包装/替换 `window.__ModuleLoader__` 的任何方法，不包装第三方模块的 factory/apply/provide，不做全局 DOM 探测与样式注入。跨插件冲突或对 dsh 升级敏感的实现，一律视为规范违规并重构。
- **LAN trust 是本项目唯一记录在案的安全例外**：dsh 把配置平面（settings/credentials RPC）钉死在 loopback，官方注释写明"直到真实认证层存在"（`until a real authentication layer exists`）但从未实现——本项目自行承担该认证层角色，因此允许对 `window.__ModuleLoader__` 做**最小介入**：在 `loader.load` 上套**透传代理**，**仅拦截** `@deepseek-ai/dsh-client-connection` 的注册（其余插件原样通过，否则视为违规）；其 `apply` 包装**不得**赋值 `ctx.provide`（mixin-bound accessor，会污染共享服务注册表并让所有 provide 落入 connection 的 fiber scope——这是 0.4.2 破坏 better-sidebar 的机制），只能在共享 Cordis service registry 上临时替换未绑定的 `provide` 本体捕获 handle、转发 `originalProvide.call(this, ...)` 保调用者归属，apply 返回后同步翻转 `connection.isLoopback`。dsh 0.4.1-alpha.2 起共享注册表位于 `Context.services` 符号宿主（`ctx[Symbol.for('cordis.services')]`），优先走符号宿主；只暴露旧别名的宿主回退 `ctx.reflect`。实现见 `lib/lan-trust-script.js`；任何放宽（如包装其他插件、触碰 ctx.provide、修改 loader 语义）都属破坏性变更。
- **零运行时依赖**：host 代码只用 Node 内置模块；client 构建产物只允许 external 引用 dsh 运行时模块。新依赖需要证明现有手段不可行。
- **类型检查由 JSDoc 驱动，宿主服务类型就地声明**：`npm run typecheck`（tsconfig.json，allowJs + checkJs + noEmit，strict 关闭）检查 `index.js` 与 `lib/*.js`，**注释即类型**——改函数签名时同步写准 `@param`/`@returns`，否则新代码不受保护。dsh 提供的服务（`ctx.webServer` / `ctx.credentials` / `ctx.settings`）只在 `types/dsh-host.d.ts` 里按**最小结构类型**声明，本仓库不引 dsh 包作 devDependency（避免把安装耦合到某个 dsh 预发布版本）；该文件是**手工同步**的，宿主 API 变更时按 `dsh-*/lib/types/*.d.ts` 更新，漏改只会表现为调用点的类型报错、不影响运行时。注意 `types/*.d.ts` 里做模块增补必须让文件成为模块（有顶层 `export {}`），否则 `declare module` 会变成环境模块声明、**替换**而非增补宿主类型。
- **依赖只从公共 npm registry 解析**：package-lock.json 的 `resolved` 必须指向 `https://registry.npmjs.org/`，禁止内网镜像；提交前检查 lock 文件无内网 registry 残留。
- **回环绑定是安全根基**：webserver 必须保持 `127.0.0.1`（cordis.patch.yml），对外暴露由网关 `listenHost` 承担；任何放宽都是破坏性变更。
- **匿名可达的**上游**路径只有 `publicPaths` 声明的那些**（默认 `/oauth/callback`：dsh 账号登录回调，见 [docs/zh/SECURITY.md](docs/zh/SECURITY.md)）：只接受精确绝对路径且仅 GET，禁止通配符，保留路径（`/`、`/api*`、`/connect`、网关自有页面与已公开静态资产）在加载期直接报错；新增或放宽任何匿名上游路径都必须同步双语文档的边界说明，并在 `tests/gateway.test.mjs` 锁定「同路径非 GET / 相似路径仍被门禁拦住」。既有匿名面（`/assets/*`、`/favicon.svg`、`/manifest.webmanifest` 与网关自服务的 `/login*`、`/login-api/*`、`/otp/*`、`/onboarding*`）是既定口径，不属本条约束。
- **新增 lib 文件必须同步两处清单**：package.json 的 `test` script（测试可见性）与 scripts/deploy.sh 的 `JS_FILES`（部署同步按显式列表复制，不在列表即不到达已安装副本）。展示资源（`locale/*.json`、`icon.svg`）同样按 deploy.sh 的 `RESOURCE_FILES` 显式列表同步，并需在 package.json 的 `files` 中声明才随 npm 包分发。
- **Cordis patch 的 `config:` 是整对象替换**：profile patch 覆盖字段时必须重申 bundle patch 的全部字段（含 `!!js` 动态端口表达式），漏写即回退默认值。
- **客户端面板经注入的 basePath 全局量构造 API 路径**（`window.__dshAuthGatewayBasePath__`，由 index.js tapIndex 写入）：面板内禁止根绝对路径 fetch/跳转，否则子路径部署失效。
- **client 契约测试对 `client/src/index.jsx` 做源码字符串断言**：`tests/client-contract.test.mjs` 用 `source.includes(...)` 在 **index.jsx 文本**上钉住 `config?.['dsh-auth-gateway']`、`cfg.cookieSecure`、`cfg.cookieSecureSource`、`data.requestSecure`、`setCookieSecure: async`、`resetCookieSecure: async`、`const inject = ['slots', 'locale', 'connection']`、`function UserSettingsPanel({ api, t })`、`__dshAuthGatewayBasePath__`，并断言不得出现 `MutationObserver`/`NAV_MARKER`；Cookie 名称的提交/点击 handler 与纯校验模块 `src/cookie-name.js` 另有锚定断言与分支单测。因此全部 state/handler 与 api 工厂必须留在 index.jsx；把**展示**卡片拆到 `src/*-card.jsx` 是安全的（它们只吃 props），但搬走上述任一字符串前，必须同步把该测试的 `source` 改成 `client/src/` 下全部源码的拼接，否则测试会静默失败或被迫回退重构。
- **面板图标统一画在 16 网格上**：`Icon`（client/src/ui.jsx）用 `viewBox="0 0 16 16"`，笔画落在约 2–14、`strokeWidth` 1.3——这是宿主自己的 medium 笔画（`ICON_MEDIUM_STROKE`），`settings.section.icon` 的光学尺寸就是这个网格（官方 nav 图标 ink 宽约 11.3–12.3px）。画在 20 网格再缩到 16px 会比相邻图标小约 20%，笔画用 1.5 又比相邻图标重一档，导航栏里都肉眼可见。**画锁要有锁的比例**：锁体宽高比控制在 ~1.2–1.3:1（早期 11.4×7 的扁盒子加个短 shackle 会被读成手提箱），横档宽度约锁体 55–60%，腿长要够，让 U 形在 16px 下仍可辨认。
- **自建弹窗必须自己接管 Escape/Tab**：设置面板宿主用 document 级（冒泡阶段）的 Escape 关闭自己，面板内的自建 dialog 若只监听冒泡，按 Escape 会连带关掉整个设置面板。`session-persistence-dialog.jsx` 与 `cookie-name-dialog.jsx` 的做法是在 document 上用**捕获阶段**监听，`preventDefault()` + `stopImmediatePropagation()` 抢占 Escape，并把 Tab 限制在弹窗内（保存中所有按钮禁用时也不让 Tab 逃逸）；新增弹窗照此办理。
- **`settings.section` 的 `order` 必须严格大于官方全部 section 的最大值**：slot 列表按 `order` 稳定排序，与官方取值相等时位置由插件加载顺序决定；第三方面板必须落在所有官方菜单之后。
- **登录失败只返回统一错误码** `invalid-credentials`（防凭据枚举）；受保护流程（OTP 绑定/禁用）才允许细分错误码。页面文案一律走 lib/errors.js 字典，不硬编码。
- **安全状态变更必须留审计**：登录/登出/改密/OTP 启停经 `onAuthEvent` 输出（只含 kind/ip/reason，绝不带凭据），并与暴力破解告警（`onSecurityEvent`）一同落盘 `audit.log`（lib/audit-log.js）；错误密码计入与登录共享的按地址锁定。**来源 IP 一律经 `gateway.sourceIp(req)`（lib/client-ip.js）取值**——默认 socket 对端；转发头只在**直连对端命中 `trustedProxies` 规则（即该头不可伪造）**时才采信（规则支持 IP / CIDR / `loopback`，部署配置与设置面板均可写，面板覆盖持久化于凭据记录、改完即生效）；禁止在各 handler 里各自读 `req.socket.remoteAddress` 或转发头，否则审计与锁定的键会漂移。
- **凭据落盘模式**：原子写（temp + rename）、文件 0600 / 目录 0700；scrypt 只用异步 API；OTP secret 与（开启持久化时的）会话表先 AES-256-GCM 密封再写盘，主密钥缺失时显式报错、绝不静默重生成。会话持久化默认关闭；关闭语义是「磁盘上不得留票据」——启动、面板关闭与吊销失败都会尝试删除，重试不得短路成成功。
- **CLI 脚本输出中英双语**（reset/uninstall 及首次部署控制台提示），保持既有格式风格。

## 文档与发布

- 文档双语：`docs/zh/` + `docs/en/` 一一对应（第 3 行语言切换，跨语言链接 `../zh/`、`../en/`），README.md（中文）与 README.en.md 成对修改；改动后校验链接可解析。docs 一般不打进 npm 包（`files` 不含 docs/）；唯一例外是插件详情页文档 `docs/details/DETAIL*.md`——`locale/*.json` 的 `meta.detail` 指向它，文件不在安装副本时详情页报「插件声明的详细介绍文件无效」，故 `files` 与 `scripts/deploy.sh` 的 `RESOURCE_FILES` 都须收录。
- 版本号同时改 `package.json` 与 `package-lock.json`（根 + `packages[""]` 两处）；打 tag `vX.Y.Z`，`gh release` 用中文发布说明。
- 提交信息：conventional 前缀（`feat:`/`fix:`/`docs:`/`chore:`）+ 中文描述。

## 实机验证

`scripts/verify.sh`（curl 门禁）与 `scripts/e2e.mjs`（Playwright）需要运行中的实例（`BASE=... PASSWORD=... ./scripts/verify.sh`），且**都会真实修改密码**。本插件只能在本地 dsh 环境开发；测试用隔离实例——`DSH_HOME` 指到临时目录，profile 也建在同一 `DSH_HOME` 下，用完删除：

```sh
rm -rf /tmp/dsh-gw-home
DSH_HOME=/tmp/dsh-gw-home dsh plugin --profile shots add file:$PWD
# webStartup/webServer 由 @deepseek-ai/dsh-web-app 提供，必须补进 bundles 且排在插件之前：
# bundles 数组序即 bundle patch 叠加序，插件要把内部 webserver 绑定到 N+1，必须覆盖 web-app 的 webserver 行
DSH_HOME=/tmp/dsh-gw-home node -e "const f='/tmp/dsh-gw-home/profiles/shots/package.json',j=require(f);j.dsh.profile.bundles=['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','dsh-auth-gateway'];require('fs').writeFileSync(f,JSON.stringify(j,null,2)+'\n')"
DSH_HOME=/tmp/dsh-gw-home dsh plugin --profile shots install
DSH_HOME=/tmp/dsh-gw-home dsh --profile shots --port 8002 --no-open   # 初始密码打印在控制台
```

## CI

`.github/workflows/ci.yml` 在 PR 与 main 上跑仓库**自己的**门禁，命令与本地完全一致，避免 CI 与文档漂移：

- **`check`**（矩阵 Node 20 / 22 / 24，`engines` 声明 >=20）：`npm run check` = 语法检查 + 类型检查 + 全量单测。`npm ci` 顺带断言 package-lock.json 与 package.json 同步。
- **`client-artifact`**：`npm run build:check`。面板产物入库，改了 `client/src/` 忘记重建会让这个 job 红（esbuild 输出与 Node 版本无关，所以只跑一条腿）。
- **`lockfile-registry`**：断言 lock 里每个 `resolved` 都指向 `registry.npmjs.org`（见上方「依赖只从公共 npm registry 解析」），不需要安装依赖。

**不覆盖** `scripts/verify.sh` 与 `scripts/e2e.mjs`：两者都需要运行中的实例、且都会真实修改密码，仍属手动 + 隔离实例步骤（见上方「实机验证」）。

上面五个 job 在 `main` 上是 **required status checks**（branch protection）：`strict` 开启（合并前分支需先与 main 同步，校验的才是真正要合入的结果），`enforce_admins` 关闭（管理员可绕过，所以「小改动直接推 main」的既有分工不受影响；贡献者的 PR 必须全绿才能合并），不要求 PR。改动用 `gh api -X PUT repos/<owner>/<repo>/branches/main/protection`；context 名必须与 job 的 `name` 一字不差（矩阵 job 带 `(node N)` 后缀）。

## 发版

`.github/workflows/release.yml` 在「version bump 合入 main」（package.json 变更）时执行，也可 `gh workflow run release.yml` 手动触发（仅 main 分支产生动作）：门禁（`npm ci` + `npm run check` + `npm run build:check` + `npm pack` + `scripts/assert-pack.mjs`）→ 打 tag `v<version>` →（**仅正式版**）经 **OIDC Trusted Publishing** 发布 npm（`npm publish --provenance --access public`，workflow 持 `id-token: write`、无任何 npm token/secret；一次性前提是把本 workflow 文件注册为 npmjs.com 上该包的 trusted publisher）→ 创建 GitHub Release 并附 tgz 附件（完整编译包，可在 dsh 中直接粘贴下载地址安装）。**预发布（版本号含 `-`）只发 GitHub，不发 npm**。

- **Release 正文必须中英双语**：正式版写 `docs/releases/v<version>.md`、随发版提交入库，格式唯一来源是 `.github/RELEASE_TEMPLATE.md`（缺失则 workflow 在打 tag 之前失败）；预发布不入库，页面先由 `.github/PRERELEASE_BODY.md` 的固定说明生成（含本版附件 URL），发布后 `gh release edit --notes-file` 补正文，重跑不覆盖。
- 预发布版本号含 `-`（如 `0.9.0-rc.1`）：GitHub 标 prerelease、`releases/latest` 不返回它，插件面板的「检查更新」不会提示升级到它。
- 每步先查状态再动手：已有 tag / Release 不重建（Release 原地改正文、补传附件），失败后直接重跑 `gh workflow run release.yml` 即可续跑。
- `scripts/assert-pack.mjs` 校验解包后的 tarball：必备文件齐全（cordis.patch.yml、client 产物、locale、docs/details、凭据脚本等）、checkout 里全部 `lib/*.js` 与 `locale/*.json` 都在包内、无 install 生命周期钩子、name/version 与 checkout 一致——`files` 清单漏项在发版时失败，而不是在用户安装后。
