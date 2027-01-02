# 测试指南

> 中文文档 | [English](../en/TESTING.md)

## 单元与契约测试

```bash
npm test
```

测试以 node:test 编写，覆盖：

| 文件 | 覆盖 |
|---|---|
| `tests/gateway.test.mjs` | 认证门禁（401/302/WS 拒绝）、转发（Host/Origin 改写、绝对 URI 规范化）、锁定/限流/安全事件、会话生命周期、DNS-rebinding 契约 |
| `tests/otp.test.mjs` | TOTP 算法（RFC 6238/4226）、备份码、OTP 存储、OTP 路由（启用/禁用重验证、防重放、限流、otpDigits）、S1/S2 安全回归 |
| `tests/basepath.test.mjs` | basePath 路由/重定向/转发、PWA 元数据与静态资产免认证放行 |
| `tests/locale.test.mjs` | 页面语言解析（preference > Accept-Language > zh） |
| `tests/policy.test.mjs` | 密码强度策略矩阵 |
| `tests/config.test.mjs` | 配置 Schema 校验（默认值、非法值、边界） |
| `tests/plugin-contract.test.mjs` | Cordis 插件契约（loader normalize、Config 校验、上游认证模式选择：有注册表走提供者且不读 dsh 密钥，无注册表走 cookie 回退；启动时读取面板 Cookie 名称覆盖并真正用于登录 Set-Cookie）；LAN trust 注入脚本的 VM 契约（优先 Cordis `Context.services` 符号宿主、回退旧 `ctx.reflect`、只读/缺失宿主降级、不改写 `ctx.provide`、保留调用者接收者、全部参数与返回值、恢复属性形态） |
| `tests/patch-ports.test.mjs` | bundle patch 端口表达式推导（`--port` 跟随）、remote-connection 行只按字段禁用 |
| `tests/client-contract.test.mjs` | client bundle 契约（loader 注册、inject 对齐、api inject face、无 ctx、external）；锚定 Cookie 名称提交/点击 handler 的双提交、basePath 回跳、Escape/Tab 捕获与焦点约束，并单测纯函数校验（无效草稿不打开确认框） |
| `tests/cookie-name-panel.test.mjs` | 面板会话 Cookie 名称：改名/恢复持久化与全员吊销、无变化不踢人、冗余覆盖恢复、并发与存储失败、重启保留、崩溃窗口、旧版会话文件兼容、未知代际拒绝改名、A→B→A 旧票据不复活与登录签发后并发吊销复核 |
| `tests/session-persistence-panel.test.mjs` | 面板会话持久化：开关只打开确认弹窗（不直接生效）、错误密码留在弹窗、在途去重、Escape/Tab 接管、降级与终态文案、审计事件 |
| `tests/session-carry.test.mjs` | 同一模块实例内先关闭旧网关，再启动新网关：验证会话交接、拒绝无效票据、Cookie 名称代际变化拒绝交接，以及交接与磁盘持久化的关系；不覆盖真实 dsh 的热更新时序 |
| `tests/audit-log.test.mjs` | 审计日志文件 sink（JSONL 追加、按天轮转、同日重启接管、重启接管陈旧文件、90 天清理、归档名冲突后缀、写失败隔离、flush 排空、权限 0600/0700 与启动收紧） |
| `tests/auth.test.mjs` | 会话 Cookie 基础件：`requestIsSecure`（TLS / X-Forwarded-Proto）、Cookie 属性、token 解析 |
| `tests/session-store.test.mjs` | 会话表落盘：AES-256-GCM 密封（无明文 token）、0600 原子写、密码/OTP/有效 Cookie 名称指纹及代际绑定、加载失败丢弃、关闭语义删除文件、吊销写失败即整车失效 |
| `tests/forward.test.mjs` | 转发响应逐跳头剥离（含 nginx 间歇空 400 回归）与响应中继、`isLoopbackAuthority` 字面量回环判定 |
| `tests/upstream-auth.test.mjs` | BrowserAuth record 校验、cookie 铸造与轮换、无密钥降级，以及 HTTP/WS 回环一跳端到端（dsh ≤ 0.2.2 路径） |
| `tests/upstream-provider.test.mjs` | dsh ≥ 0.2.3 官方认证提供者：随机凭据比较、伪造头剥离、注册表探测、子插件注册与超时，以及 HTTP/WS 转发端到端（不铸 cookie、匿名转发不带凭据） |
| `tests/rate-limit.test.mjs` | 三层防爆破状态机：全局窗口、按地址锁定、OTP 窗口与过期清理 |
| `tests/cookie-secure.test.mjs` | `cookieSecure` auto/true/false 的策略归一化与有效性推导（面板覆盖用例在 `tests/gateway.test.mjs`） |
| `tests/paths.test.mjs` | `$DSH_HOME` 路径解析与目录创建 |
| `tests/version.test.mjs` | SemVer 子集比较、仓库地址规范化、`package.json` 读取 |
| `tests/update-check.test.mjs` | npm registry 检查的缓存、并发合并与绝不抛错 |
| `tests/update-notice.test.mjs` | 面板更新提示的推导与失败降级 |
| `tests/chromium-resolve.test.mjs` | Playwright chromium 位置探测（多平台布局） |
| `tests/scripts-imports.test.mjs` | 脚本与 lib 的 `node:` 内置模块导入纪律 |
| `tests/uninstall.test.mjs` | 卸载脚本只清理自身数据、保留无关日志 |

## 构建一致性

```bash
npm run build:check   # 重建 client bundle 并断言产物与源码一致（防手改产物）
```

## 浏览器端到端（Playwright，真实实例）

对运行中的实例执行完整浏览器流程（初始密码登录 → 引导设置个人密码 → 首页加载 → 登出/登录 → 弱密码/确认校验 → 改密/重登录，断言零 JS 错误；**会真实修改密码**，最终密码为 `PASSWORD-2`）：

```bash
# 已配置实例
BASE=http://127.0.0.1:8002 PASSWORD=your-password node scripts/e2e.mjs
# 全新部署：从 dsh 控制台复制初始密码
BASE=http://127.0.0.1:8002 INITIAL_PASSWORD=<控制台初始密码> PASSWORD=your-password node scripts/e2e.mjs
```

脚本区分"全新部署（传入 `INITIAL_PASSWORD` 走引导流程）"与"已配置（直接登录）"两种状态；需要本机有 playwright（`npm i -D playwright`）与 chromium。

## API/WebSocket 门禁验证（curl）

```bash
BASE=http://127.0.0.1:8002 PASSWORD=your-password ./scripts/verify.sh
```

覆盖：未认证页面导航（`Accept: text/html` 返回 302）和插件轮询（`Accept: */*` 返回 401）、设置/登录/改密/登出全流程、已认证转发、**未认证 WebSocket 升级拒绝**、改密后旧会话吊销。**会真实修改密码**（最终密码为 `PASSWORD-new`）。

## 隔离实例（临时 DSH_HOME）

本插件只能在本地 dsh 环境开发；测试用隔离实例，`DSH_HOME` 建到临时目录（profile 必须建在同一 `DSH_HOME` 下，用完删除该目录）：

```bash
rm -rf /tmp/dsh-gw-home
DSH_HOME=/tmp/dsh-gw-home dsh plugin --profile shots add file:$PWD
# webStartup/webServer 由 @deepseek-ai/dsh-web-app 提供，必须补进 bundles 且排在插件之前：
# bundles 数组序即 bundle patch 叠加序，插件要把内部 webserver 绑定到 N+1，必须覆盖 web-app 的 webserver 行
DSH_HOME=/tmp/dsh-gw-home node -e "const f='/tmp/dsh-gw-home/profiles/shots/package.json',j=require(f);j.dsh.profile.bundles=['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app','dsh-auth-gateway'];require('fs').writeFileSync(f,JSON.stringify(j,null,2)+'\n')"
DSH_HOME=/tmp/dsh-gw-home dsh plugin --profile shots install
DSH_HOME=/tmp/dsh-gw-home dsh --profile shots --port 8002 --no-open   # 初始密码打印在控制台
```

## 界面截图（README 演示图）

```bash
# 使用全新实例，然后：
node scripts/screenshots.mjs    # 输出到 docs/assets/*.png
```

截图脚本会重建凭据（初始密码登录后设置演示密码 `DemoPass!1`、启用 OTP），可重复运行；覆盖：引导（设置个人密码）、登录（含 2FA）、2FA 登录成功、OTP 设置（QR）、设置菜单、认证设置面板。
