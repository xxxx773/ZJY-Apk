# 架构

## 一张图

```
┌──────────────────────── 手机 App（APK）─────────────────────────┐
│  WebView                                                        │
│   ┌────────────┐        ┌────────────────────────────────────┐  │
│   │ 界面        │───────▶│ 引擎（web/core/，由 engine/ 生成）  │  │
│   │ index.html  │  直调   │  登录 · 刷课 · 讨论 · 日志          │  │
│   │ app.js      │        │  任务队列 · 事件总线 · 本地存储      │  │
│   └────────────┘        └──────────────┬─────────────────────┘  │
│   └─ 官方滑块（阿里云验证码 SDK）         │                         │
└─────────────────────────────────────────┼────────────────────────┘
                                          │ HTTP（CapacitorHttp 走原生，绕过 CORS）
                                   智慧职教服务器
```

**没有服务端。** 引擎是一段纯 JS，跑在 WebView 里。

## 分层

```
engine/
├── platforms/icve.mjs   适配器：只做"翻译"（三板块的接口差异 + 原生刷课流程都在这）
├── platforms/base.mjs   适配器接口
├── tasks/brush.mjs      刷课调度：有原生流程就交给适配器，否则走通用分批引擎
├── http.mjs             Bearer token + 限速 + 重试 + CookieJar
├── queue.mjs            任务队列（同账号串行 + 暂停/继续）
├── store.mjs            存储（后端注入）
├── bus.mjs              事件总线（UI 直接监听）
└── runtime/             同构垫片：Emitter / 纯 JS md5+sha1 / AES-128-ECB / base64 / sleep / PauseGate
```

## 刷课：不自己发明流程

真实平台**不是一秒一秒上报**，而是「一个课件交一条学习记录」，流程也是固定的。
所以 `brushCourse()` 先看适配器有没有 `brushCourseware()`：

```
brushCourse()
  ├─ 有 brushCourseware()  → 交给适配器（真实平台的走这条）
  │     SPOC：三层取树 → 跳过已完成 → AES 加密提交 → 二次验证 → 讨论(可选)
  │     MOOC：已完成清单 → design/cell 树 → 跳过非课件 → 明文提交 → 二次验证
  └─ 没有                  → 通用分批引擎（kind=video/page/resource 那套）
```

## 登录：三段

```
账号密码（App 里的表单）
  ＋ 官方滑块 → captchaVerifyParam（阿里云验证码 SDK 弹出来，用户自己滑）
  → POST sso.icve.com.cn/prod-api/data/userLoginV2
       → loginToken
  → GET {板块域名}/prod-api/auth/passLogin?token=<loginToken>
       → 该板块的 access_token（JWT）→ Authorization: Bearer
```

滑块一律由用户滑，App 不做图像识别、不猜轨迹、不缓存验证结果。

## 同构：一份引擎，两种宿主

引擎既要在 Node 里跑测试，又要在 WebView 里跑产品，所以**没有任何 `node:*` 静态依赖**。

| 原来用 | 改为 |
|---|---|
| `node:events` | 自写 `Emitter` |
| `node:crypto`（md5/sha1/hmac） | 纯 JS（`runtime/hash.mjs`） |
| `node:crypto`（AES-128-ECB） | 纯 JS（`runtime/aes.mjs`） |
| `node:timers/promises` | 自写 `sleep(ms, signal)` |
| `Buffer` 做 base64 | `btoa`/`atob`（Node 下自动走 Buffer） |
| `process.env` | `ENV` 访问器 |
| `node:fs` 落盘 | 存储后端注入（App 用 localStorage） |

`npm run verify:runtime` 用 **42 项断言**对照 `node:crypto` 逐条校验纯 JS 的哈希和 AES
（含 NIST FIPS-197 向量）；`build-core.mjs` 生成 `web/core/` 后会自检，
出现一个 `import ... from 'node:*'` 就直接失败。

## 三个关键取舍

### 同账号串行

同一个账号的请求永远排队。并发比频率更致命 —— 那是脚本最明显的特征。

### 提交后必须回读验证

平台有同步延迟，提交完直接报「成功」是不负责任的。所以提交后等 700ms 再拉一次清单确认；
没确认写入的标成「等待官方同步」，**不假装成功**。

### 状态码必须断言

登录失效时平台仍然返回 **HTTP 200**，只是 body 里 `code=401/500`。
早期版本没检查，导致「失效 token 也被当成登录成功（0 门课程）」。
现在所有接口都过一遍 `#assertOk`。

## 一次刷课的数据流

```
req('/api/tasks/brush')
  → store.addTask()              落库
  → queue.submit()               入队（同账号串行）
  → brushCourses()               逐门课
      → brushCourseware()        平台原生流程
          → 取树 / 已完成清单
          → 逐课件：跳过 or 提交
          → gate.waitIfPaused()  暂停闸门（挂起期间不发请求）
          → bus.log()            推给界面
          → 二次验证
          → 讨论（只有勾选了才发）
  → saveSession()                会话回写
  → store.updateTask({result})
```
