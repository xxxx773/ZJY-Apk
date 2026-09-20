# 打包 APK（手机版）

## 先理解一件事：手机端连的是哪台机器

**默认不需要连任何机器。** APK 里带着完整引擎，装上去选「本机模式」就能自己干活 ——
引擎跑在手机 WebView 里，只要手机能上网即可。详见 [`MODES.md`](MODES.md)。

下面这一节只适用于**服务器模式**（多人共用 / 长期挂机 / 跨网段时才需要）：

```
[ 手机 App ]  ──HTTP──▶  [ 服务端 :8711 ]  ──▶  [ 课程平台 ]
```

## 服务器模式（可选）

### 为什么不能把地址写死在 APK 里

| 原因 | 说明 |
|---|---|
| 地址会变 | 每换一个 WiFi，电脑拿到的 `192.168.x.x` 就变了；写死等于每次换网都要重新打包 |
| APK 要通用 | 同一个包应该能连你自己的电脑，也能连云服务器 |
| 手机上的 `127.0.0.1` 是手机自己 | App 里填 `127.0.0.1` 指的是手机本机，那里没有服务在跑 |

### 这个地址由两部分组成

```
http://192.168.43.207:8711
       └──────┬───────┘└─┬─┘
          哪台机器        哪个端口
```

- **机器地址**：同一 WiFi 下就是电脑的局域网 IPv4（`192.168.x.x` / `10.x.x.x`）
- **端口**：服务端监听端口，默认 `8711`

服务端默认 `HOST=0.0.0.0`（监听所有网卡），所以局域网设备才连得上；
如果改成 `HOST=127.0.0.1`，即使手机填对了 IP 也连不上。

**不用手动查 IP**：`npm run dev` / `npm run server` 启动时会自动探测并打印：

```
   手机要填的地址（同一 WiFi 下，任选一个）:
     http://192.168.43.207:8711     〔WLAN〕
```

（会自动跳过 VMware / VirtualBox / WSL / Hyper-V 等虚拟网卡。）

### 不想受"电脑 IP"限制的三条路

| 方案 | 做法 | 适合 |
|---|---|---|
| **本机模式**（推荐） | App 里不填地址，引擎直接在手机上跑 | 自己用 |
| **内网穿透** | frp / ngrok / Cloudflare Tunnel 把本机 `8711` 映射到一个固定域名 | 想随时随地用，但服务仍跑在电脑上 |
| **部署到云服务器** | 仓库丢到 VPS，`HOST=0.0.0.0 PORT=8711` 启动，手机填公网 IP 或域名 | 多人共用 / 长期挂着 |

地址填一次存在 `localStorage`，之后不用再输。

## 三种出包路径

### 路径 A：本机出包（需要 JDK + Android SDK）

```bash
npm run apk                # debug 包，全自动
npm run apk -- --release   # release 包（需要签名配置）
npm run apk -- --init-only # 只生成壳工程，不编译
npm run apk -- --clean     # 删掉 android/ 重新生成
```

脚本会依次做：检查环境（**按 JDK 版本自动选 Capacitor 7 或 6**）→ 同步 `web/` 到 `mobile/www/`
→ 装 Capacitor → `cap add android` → `cap sync` → **适配本机环境** → `gradlew assembleDebug`
→ 把 APK 复制到 `dist/`。

### 脚本自动做的环境适配（都是实测踩出来的坑）

| 坑 | 现象 | 脚本的处理 |
|---|---|---|
| JDK 版本 | JDK 21 配 Capacitor 6 会因 Gradle 8.2.1 不支持而失败 | JDK ≥ 21 用 Capacitor 7（compileSdk 35 / AGP 8.7.2 / Gradle 8.11.1）；JDK 17 退回 Capacitor 6 |
| Gradle 官方源慢 | 实测 `services.gradle.org` 只有 **66 KB/s**，触发 wrapper 的 `networkTimeout=10000` → `SocketTimeoutException` | 从腾讯云 / 华为云镜像下载到 `~/.zjy-gradle/`（实测 **2.8 MB/s**，快 40 倍），再把 `distributionUrl` 改成 `file://` |
| Maven Central 慢 | 依赖下载超时 | 往 `build.gradle` 注入阿里云镜像，`google()` / `mavenCentral()` 仍作兜底 |
| SDK 路径 | Gradle 找不到 SDK | 写 `mobile/android/local.properties` 的 `sdk.dir` |
| 应用名 | 改 `appName` 后桌面图标名字不变 | 同步写入 Android 的 `strings.xml` |

### 实测构建记录（本机验证）

```
✓ Node 24.16.0
✓ JDK 21 → 使用 Capacitor 7
✓ Android SDK: D:\Android\Sdk
✓ Gradle 8.11.1 分发包已在缓存：C:\Users\<user>\.zjy-gradle\gradle-8.11.1-bin.zip
✓ gradle-wrapper.properties 已指向本地分发包
✓ Maven 镜像已配置
BUILD SUCCESSFUL in 4s
✓ app-debug.apk → dist/zjy-assistant-debug.apk  (3.90 MB)
```

APK 校验结果：

| 项 | 值 |
|---|---|
| 包名 / 版本 | `cn.zjy.assistant` · versionCode 1 · versionName 1.0 |
| minSdk / targetSdk | 23 / 35 |
| 大小 | 3.90 MB |
| 签名 | v1 + v2（Android Debug 证书，SHA-1 `853a04df…`） |
| zipalign | Verification succesful |
| 明文 HTTP | `android:usesCleartextTraffic="true"` |
| 内置 Web 资源 | `assets/public/{index.html,app.js,style.css,icon.svg,manifest.webmanifest}` |

安装到手机：

```bash
adb install -r dist/zjy-assistant-debug.apk
```

> debug 包用 Android 调试证书签名。给**别人**的手机装，需要先卸载同包名应用，
> 或者按下面「换成正式签名」出 release 包。

### 路径 B：CI 出包（本机不用装 Android SDK）

仓库里带了 `.github/workflows/android.yml`：

```bash
git push        # 推到 main/master 即触发
```

CI 会装 JDK 17 + Android SDK，生成壳工程，编译 debug APK，
产物在 Actions 页面 → Artifacts → `zjy-assistant-debug-apk`。
同一个 workflow 还会跑一遍 `scripts/e2e.mjs`（登录 → 刷课 → 签到 → 改签），保证包是好的。

想手动触发：Actions → build-apk → Run workflow。

### 路径 C：Android Studio / HBuilderX

```bash
npm run sync:web
cd mobile && npx cap add android && npx cap sync android
# 然后用 Android Studio 打开 mobile/android
```

适合要改图标、改应用名、改包名、配正式签名的情况。

## 换成正式签名（release）

```bash
keytool -genkeypair -v -keystore zjy.keystore -alias zjy -keyalg RSA -keysize 2048 -validity 3650
```

`mobile/android/keystore.properties`：

```properties
storeFile=../../zjy.keystore
storePassword=你的密码
keyAlias=zjy
keyPassword=你的密码
```

`mobile/android/app/build.gradle` 里加：

```gradle
def keystorePropsFile = rootProject.file("keystore.properties")
def keystoreProps = new Properties()
if (keystorePropsFile.exists()) keystoreProps.load(new FileInputStream(keystorePropsFile))

android {
  signingConfigs {
    release {
      if (keystorePropsFile.exists()) {
        storeFile file(keystoreProps['storeFile'])
        storePassword keystoreProps['storePassword']
        keyAlias keystoreProps['keyAlias']
        keyPassword keystoreProps['keyPassword']
      }
    }
  }
  buildTypes {
    release {
      signingConfig signingConfigs.release
      minifyEnabled false
    }
  }
}
```

**注意**：`zjy.keystore` 和 `keystore.properties` 已在 `.gitignore` 里，不要提交。

## 应用信息

| 项 | 值 | 改哪里 |
|---|---|---|
| 应用名 | ZJY 助手 | `mobile/capacitor.config.json` 的 `appName` |
| 包名 | `cn.zjy.assistant` | `capacitor.config.json` 的 `appId`（改完要重新 `cap add android`） |
| 图标 | 设计稿切圆角后生成 | `assets/app-icon.png` 换掉它，然后 `npm run apk` 自动生成各尺寸 |
| 主题色 | `#0b0b0b` | `web/manifest.webmanifest` |

## 不需要出包也能用

服务端自带页面，手机浏览器直接打开 `http://<电脑IP>:8711` 就是同一套 UI，
可以「添加到主屏幕」当 PWA 用（`web/manifest.webmanifest` 已配好）。
出包的意义是：独立图标、全屏无地址栏、能装到没浏览器的设备上。

## 手机和服务端在同一网络

1. 电脑上跑 `npm run dev`（会打印局域网地址）
2. 确认防火墙放行 8711 端口
3. 手机浏览器先访问 `http://<电脑IP>:8711` 验证通不通
4. 通了再在 App 里填这个地址

跨网络（不在同一 WiFi）就用内网穿透或部署到服务器，
把 `PORT`/`HOST` 配好即可，App 里填公网地址。

## 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| App 打开一片空白 / 一直「连接中」 | 服务器地址没填或填错 | 账号页填写并保存 |
| 页面能开但登录报网络错误 | 服务端没起，或防火墙没放行 | 电脑上访问 `http://127.0.0.1:8711/api/health` |
| 登录报「需要图形验证码」 | 关掉了自动识别 | 打开「自动识别验证码」，或关掉它手动输入 |
| 刷课任务一直排队 | 同账号有任务在跑（同账号串行） | 任务页停掉旧任务 |
| `cap add android` 失败 | 缺 Android SDK 或网络受限 | 走路径 B 用 CI 出包 |
