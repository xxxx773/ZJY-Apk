# 登录：账号密码 + 官方滑块

## 结论（一句话）

App 里**自己出账号密码输入框**；点「登录」时**弹出官方的滑块**让用户自己滑；
滑过之后拿 `captchaVerifyParam`，连同账号密码交给 SSO 换 token，再逐板块换 `access_token`。

App 不猜滑块轨迹、不做图像识别、也不缓存验证结果。

```
用户填账号密码
  → 点「登录」
  → App 拉起官方滑块（阿里云验证码组件，SDK 从 o.alicdn.com 加载）
  → 用户自己滑 → 拿到 captchaVerifyParam
  → POST https://sso.icve.com.cn/prod-api/data/userLoginV2
       { type:1, userName, password, webPageSource:1, captchaVerifyParam, sceneId }
       → data.token （loginToken）
  → 逐个板块 GET {origin}/prod-api/auth/passLogin?token=<loginToken>
       → data.access_token（JWT）
  → 之后所有请求 Authorization: Bearer <access_token>
  → 探测三个板块 → 建账号 → 同步课程 → 刷课
```

## 滑块是官方的，不是 App 画的

| 项 | 值 |
|---|---|
| 脚本 | `https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js` |
| 全局配置 | `window.AliyunCaptchaConfig = { region: 'cn', prefix: '106eu7' }` |
| SceneId | `e7gyz100` |
| 模式 | `mode: 'popup'`（弹窗，`instance.show()` 拉起） |
| 回调 | `success(captchaVerifyParam)` / `fail(err)` / `getInstance(inst)` |
| Logo | `https://file.icve.com.cn/app/site/prod/zyzyzx_components/zhzj_logo.webp` |

这两个参数（SceneId / prefix）是官方登录组件的配置值，写死在 `engine/platforms/icve.mjs`
的 `CAPTCHA` 里，可用环境变量覆盖：`ICVE_CAPTCHA_SCENE` / `ICVE_CAPTCHA_PREFIX` / `ICVE_CAPTCHA_SRC`。

> 早期版本试过"把官方登录页嵌进 iframe"。那条路的问题是：官方页本身就带一整套
> 第三方 SDK，在 WebView 里加载不稳，页面也打不开。改成现在这样：**表单在 App 里，
> 只把滑块那一个组件拉起来**，依赖面小得多。

**实测状态：真机（安卓 WebView）上官方滑块能正常弹出、能滑过、能登录成功。**
这条链路是端到端验证过的，不是只在模拟环境跑通。

## 认证方式（跟常见同类工具不一样）

不是 session cookie，是 **token**，而且是两段：

| 段 | 名字 | 用途 |
|---|---|---|
| 第一段 | `loginToken` | 换 access_token、查用户资料，不能直接当 Bearer 用 |
| 第二段 | `access_token`（JWT） | 真正干活的 Bearer；JWT payload 里就带用户信息 |

每个板块**各自的** `access_token` 由 `auth/passLogin` 下发，三个板块不能混用。

## 真实域名

| 板块 | 域名 | 说明 |
|---|---|---|
| SSO | `sso.icve.com.cn` | 账号密码登录 + 用户资料 |
| SPOC | `zjy2.icve.com.cn` | 职教云课堂 |
| MOOC | `ai.icve.com.cn` | 课件/上报；**课程列表反而在 zjy2** |
| 资源库 | `zyk.icve.com.cn` | |

接口清单见 [`DOMAINS.md`](DOMAINS.md)。数字教材（`szjc`）不在体系内（平台没开 passLogin），已移除，理由见同一篇。

## 代码位置

| 文件 | 职责 |
|---|---|
| `web/index.html` | `#username` / `#password` / `#loginBtn` + 滑块挂载点 `#captcha-host` |
| `web/app.js` | `onLoginClick` → `askCaptcha`（拉起官方滑块）→ `doPasswordLogin` |
| `web/engine-api.mjs` | `POST /api/login/password`：换 token → 探测 → 建账号 |
| `engine/platforms/icve.mjs` | `loginByPassword()` / `useLoginToken()` / `#passLogin()` |
| `web/style.css` | `.login-card` / `.field`（黑白表单） |

## 兜底路径

`POST /api/login/token { token }` 仍然保留：如果手里已经有 loginToken 或 access_token
（比如从别处复制来的），可以不走滑块直接接管。适配器会自己分辨是哪种：

- 长得像 JWT（`a.b.c`）→ 当 access_token，三个板块直接用
- 否则 → 当 loginToken，逐个板块换 access_token

干跑真实平台（不装 App）：

```bash
node scripts/login-live.mjs --token <凭证>              # 换 token + 拉课程 + 拉课件
node scripts/login-live.mjs --token <凭证> --brush      # 再加一步：真提交一门课
```

凭证可以是 `loginToken` 也可以是 `access_token`，脚本自己分辨。
缓存 12 小时，在 `data/live-session.json`。

> 命令行里过不了滑块（那是官方的人机验证组件，必须在界面里滑），
> 所以 CLI 只走「已有凭证」这条路。要从头登录就用 App。

