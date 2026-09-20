# mobile/ —— Capacitor 安卓壳

这个目录把 `web/` 里的移动端 UI 包成 APK。**不要手改 `www/`**，它是 `npm run sync:web` 生成的。

## 出包

```bash
npm run apk                # 从仓库根目录跑，全自动
```

手动步骤（等价）：

```bash
node scripts/sync-web.mjs          # web/ → mobile/www/
cd mobile
npm install @capacitor/core@6 @capacitor/cli@6 @capacitor/android@6
npx cap add android                # 首次
npx cap sync android               # 每次改完 UI
cd android && ./gradlew assembleDebug
```

产物：`mobile/android/app/build/outputs/apk/debug/app-debug.apk`

## 改完 UI 之后

```bash
npm run sync:web && cd mobile && npx cap sync android
```

不 `sync` 的话 App 里还是旧页面。

## 配置

`capacitor.config.json`：

| 字段 | 说明 |
|---|---|
| `appId` | 包名，改了要删掉 `android/` 重新 `cap add` |
| `appName` | 桌面显示名 |
| `webDir` | 固定 `www` |
| `server.androidScheme` | `https`（WebView 内的虚拟源） |
| `server.cleartext` | `true`，允许明文 HTTP 访问局域网服务端 |

## 引擎在哪

App 里没有内置服务端。首次启动在「账号」页填服务器地址（如 `http://192.168.1.10:8711`），
存在 `localStorage.serverUrl`，之后每次请求都带上它。

判断逻辑在 `web/app.js` 顶部：

```js
const isShell = location.protocol === 'file:' || (location.hostname === 'localhost' && location.port === '');
const API = isShell ? savedServer.replace(/\/$/, '') : '';   // 浏览器里直接同源
```

所以同一份 `web/` 既能被服务端直接托管（浏览器访问 `:8711`），也能打进 App。

## 注意

- `android/`、`www/`、`node_modules/` 都在 `.gitignore` 里，不入库
- CI 上会自动生成壳工程（`.github/workflows/android.yml`）
- 需要 Android SDK 的构建工具 34+、JDK 17
