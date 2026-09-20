<div align="center">

# ZJY 助手

**智慧职教（职教云 / MOOC / 资源库）刷课工具 · 安卓 App · 无服务端**

装上就能用：填账号密码 → 滑一下官方滑块 → 勾课 → 开始刷

`零依赖引擎` · `不需要服务器` · `不需要 root` · `纯黑白界面`

</div>

---

## 这是什么

一个安卓 App，把「智慧职教」（icve.com.cn）的课件学习记录刷到 100%。

引擎是一段纯 JS，**跑在 App 自己的 WebView 里**——没有后端、没有云函数、不经过任何第三方服务器。
账号密码只在手机上用一次（换 token 用），**不落盘、不上传**。

| | |
|---|---|
| **支持板块** | SPOC / 职教云课堂、MOOC 学院、资源库 |
| **刷什么** | 课件学习记录（视频 / 文档 / 资源）、课程讨论 |
| **怎么刷** | 一个课件交一条学习记录，**提交后回读验证**，不是"一次灌满" |
| **暂停 / 继续** | 真挂起：挂起期间不发请求，继续后接着刷 |
| **讨论** | 默认**不发**，要你勾选「自动发讨论」才会发 |
| **日志** | 逐课件实时日志，就在刷课页 |

## 几个值得看的技术点

- **登录**：官方登录页用的是阿里云托管的行为验证滑块，App 复刻不了。
  这里做成「App 出账号密码表单 → 点登录**弹出官方滑块** → 用户自己滑 →
  拿到 `captchaVerifyParam` → 换两段式 token」。全程不猜轨迹、不做图像识别。
- **纯 JS 加密**：SPOC 的进度上报 body 是 `AES-128-ECB` 加密的，密钥为 `md5(access_token)` 的前 16 位。
  浏览器里没有 `node:crypto`，所以手写了一份 AES（[`engine/runtime/aes.mjs`](engine/runtime/aes.mjs)），
  拿 NIST FIPS-197 向量和 `node:crypto` 逐条对过。
- **同构引擎**：同一份 `engine/` 既在 Node 里跑测试，也在 WebView 里跑产品，
  零 `node:*` 静态依赖，构建后自动自检。
- **每个结论都有测试兜着**：104 条端到端断言 + 42 条密码学对照 + 图标逐像素审查，
  包括「提交后平台到底认没认」。

## 快速开始

### 用现成的 APK

```bash
npm run apk                                   # 出包 → dist/zjy-assistant-debug.apk
adb install -r dist/zjy-assistant-debug.apk
```

打开 → 填智慧职教账号密码 → 点「登录」→ 弹出官方滑块，自己滑一下 → 进主界面。

### 只想看看界面

```bash
npm run preview      # → http://127.0.0.1:8712
```

### 从源码出包

需要 **Node ≥ 20** + **JDK 17+**（本地用 21）+ **Android SDK**（compileSdk 35）。

```bash
npm run apk
```

这一步会自动：生成引擎 → 同步界面 → 装 Capacitor 依赖 → 生成 Android 壳工程 →
生成图标（切圆角）→ 替换启动屏 → 编译 → **把刚出的 APK 解开来确认里面就是当前源码**。

> 没装 Android SDK 也行：推到 GitHub，[`.github/workflows/ci.yml`](.github/workflows/ci.yml)
> 会在 Actions 里出包，产物在 Artifacts。

## App 长什么样

```
┌─────────────────────────────┐        ┌─────────────────────────────┐
│  ZJY 助手                    │        │  刷课                v0.3.0  │
│                             │        │  测试同学 · 示例大学   [切换] │
│  账号 / 学号                 │        ├─────────────────────────────┤
│  ┌───────────────────────┐  │        │  ▸ 我的课程   5门·未完成3·67% │
│  │ 2024010001            │  │        ├─────────────────────────────┤
│  └───────────────────────┘  │        │  ▸ 刷课参数      默认即可    │
│  密码                        │        ├─────────────────────────────┤
│  ┌───────────────────────┐  │        │  刷课日志            [清屏]  │
│  │ ••••••••              │  │        │  [SPOC]《形势与政策》        │
│  └───────────────────────┘  │        │   提交成功：[视频] 绪论      │
│                             │        │   讨论回复成功：……          │
│  [ →  登  录 ]              │        │                             │
│                             │        ├─────────────────────────────┤
│  1 填账号密码，点登录         │        │  已选 3 门      [▶ 开始刷课] │
│  2 弹出的官方滑块自己滑一下    │        └─────────────────────────────┘
│  3 通过后自动进主界面         │
└─────────────────────────────┘
```

两边都是**可折叠面板**：课程列表默认收起（标题上带「N 门 · 未完成 M · 整体 X%」），
刷课参数也默认收起。课程多的时候用搜索框找人，或者点「选未完成」一键全选。

## 命令一览

| 命令 | 作用 |
|---|---|
| `npm test` / `npm run verify` | 跑全部测试（运行时 + 图标 + 端到端，**104 条断言**） |
| `npm run apk` | 出安卓包（含图标生成与 APK 内容自检） |
| `npm run preview` | 本地看界面 |
| `npm run mock` | 起一个和真实平台同构的模拟平台（测试用） |
| `npm run login:live -- --token <凭证>` | 用真实凭证干跑：换 token → 拉课程 → 拉课件 |
| `npm run login:live -- --token <凭证> --brush` | 再加一步：真提交一门课（会改平台数据，默认不做） |
| `npm run icons <图片>` | 用设计稿生成 App 图标（自动切圆角） |
| `npm run check` | 语法自检 |

## 项目结构

```
engine/                  引擎（零依赖，Node 与浏览器同构）
├── platforms/icve.mjs   智慧职教适配器：真实端点 + 平台原生刷课流程
├── tasks/brush.mjs      刷课调度（有原生流程就交给适配器，否则走通用分批引擎）
├── http.mjs             Bearer token + 限速 + 重试 + CookieJar
├── queue.mjs            任务队列（同账号串行 + 暂停闸门）
├── store.mjs            存储层（后端可注入）
└── runtime/             同构垫片：Emitter / md5 / sha1 / AES-128-ECB / base64 / sleep

web/                     界面（引擎直接跑在这里，没有服务端）
├── index.html app.js    登录 · 刷课 · 日志
├── engine-api.mjs       把引擎包成界面能直接调的接口
└── core/                生成物：engine/ 的浏览器版（gitignore）

mock-platform/           模拟平台（与真实 /prod-api 同构，端到端测试用）
scripts/                 verify / e2e / 构建 / 图标 / 打包 / 干跑
docs/                    架构 · 板块接口 · 登录 · 图标 · 打包
assets/app-icon.png      图标设计稿（`npm run apk` 拿它生成各尺寸）
```

架构细节见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。

## 测试

```bash
npm test
```

| 套件 | 规模 | 查什么 |
|---|---|---|
| `verify:runtime` | **42 / 42** | 手写的 md5 / sha1 / hmac / AES 对照 `node:crypto` 逐条相等（含 NIST 向量） |
| `audit:icons` | **9 / 9** | 每个界面图标真渲染成像素图，查墨量 / 留白 / 视觉重心 |
| `audit:appicon` | **3 / 3** | App 图标的圆角 / 正圆 / 自适应安全区 |
| `e2e` | **104 / 104** | 加载 **App 里那份引擎**，在模拟平台上跑完整流程 |

端到端查的不是"函数被调用了"，而是**结果对不对**：

- 账号密码 + 滑块登录 → 三个板块各换一个 `access_token`
- 三板块刷课 → 回读平台侧数据，**课件进度确实变成 100%**
- 讨论 → 回读平台侧，**帖子确实发出去了**；没勾选时一条都不该发
- 暂停期间**不发请求**、继续后接着刷、对非暂停任务返回 409
- 旧存档里已删板块不会冒出幽灵失败
- 界面自检（无 iframe / 无外链 / 单色配色 / 默认折叠 / 版本号）

## 接口是怎么来的

不是抓包猜的，是**逐个打过真实请求验证**的。关键几条：

```
登录（两段式）
  POST https://sso.icve.com.cn/prod-api/data/userLoginV2
       { type:1, userName, password, webPageSource:1, captchaVerifyParam, sceneId }
       → data.token                                     loginToken
  GET  {板块域名}/prod-api/auth/passLogin?token=<loginToken>
       → data.access_token（JWT）                        之后 Authorization: Bearer

SPOC 进度上报（body 是加密的）
  POST https://zjy2.icve.com.cn/prod-api/spoc/studyRecord/update
       { "param": URLEncode(Base64(AES-128-ECB(JSON, md5(access_token)[0:16]))) }
```

完整对照表（每个板块的域名、章节树怎么递归、讨论怎么回帖、**哪些路径还没拿真账号校准过**）
在 [`docs/DOMAINS.md`](docs/DOMAINS.md)，登录链路在 [`docs/LOGIN.md`](docs/LOGIN.md)。

## 自己验一遍

不想装 App，只想确认这套东西对你的账号能不能工作：

```bash
# 从浏览器拿凭证：登录智慧职教 → F12 → Application → Cookies → 复制 token 的值
npm run login:live -- --token <那个值> --save

# 输出：每个板块的 access_token 换取结果 / 课程数 / 抽样课件数与已完成数
```

## 已知边界

诚实列出没做到和没验证的部分：

| 项 | 状态 |
|---|---|
| SPOC / MOOC | 全链路实测跑通 |
| 资源库 | 域名与课程列表实测；章节/上报路径是按 SPOC 形状推的，**没拿真账号校准过** |
| 数字教材（szjc） | **不支持**。平台没给它开 `auth/passLogin`，得单独绑账号；而且那边是教材作业/考试，不是课件学习记录 |
| 真机滑块 | 阿里云验证码 SDK 在 Android WebView 里的加载**只在模拟环境验过**，真机待确认 |
| 平台改版 | 接口路径可用环境变量覆盖（`ICVE_EP_RES_COURSES` 等），不用改代码 |

## 免责声明

- 本项目**仅用于学习与技术研究**（WebView 混合应用架构、移动端逆向、同构 JS 引擎）。
- 使用本工具可能**违反你所在学校或平台的服务条款**，可能导致账号受限。
  **后果由使用者自负**，作者不承担任何责任。
- 请只对**自己有权访问的账号**使用。
- 不提供账号、凭证或代刷服务。

## 参与

欢迎 Issue 和 PR。提 PR 前跑一遍 `npm test`——**测试全绿是唯一的合并条件**。

代码风格就三条：

1. **不猜**。接口路径、参数形状必须有据可依（真实验证过，或有测试固定住）。
2. **不装作成功**。提交后要回读验证；拿不到数据就报错，不要返回空数组糊弄过去。
3. **不加依赖**。引擎保持零依赖，手写的东西都有对照测试。

## 许可

[MIT](LICENSE)
