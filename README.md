# ZJY 助手

ZJY 助手是面向智慧职教的 Android 应用，支持同步 SPOC（职教云课堂）、MOOC 学院和资源库的课程，并查看课件任务的实时处理日志。

## 下载与安装

**[下载最新 Android APK](https://github.com/xxxx773/ZJY-Apk/releases/latest)** · [查看历史版本](https://github.com/xxxx773/ZJY-Apk/releases)

当前发布版本为 [v0.8.30](https://github.com/xxxx773/ZJY-Apk/releases/tag/v0.8.30)。

1. 打开发布页，在 **Assets** 下选择以 `.apk` 结尾的文件。v0.8.30 的安装包名为 `ZJY-Android-0.8.30-Brush.apk`。
2. 在安卓手机上打开下载好的 APK。若系统提示需要授权，在设置里允许当前浏览器或文件管理器安装应用。
3. 如果覆盖安装时报签名冲突，先备份需要保留的数据，再卸载旧版后安装。卸载可能清除本机设置和登录状态。

## 使用方法

1. 打开应用，使用自己的智慧职教账号登录。如遇平台官方滑块，按页面提示完成验证。
2. 在「我的课程」中点「同步」，找到要处理的课程。
3. 选择课程后启动任务，在日志中查看每个课件的处理结果。运行中的任务可以暂停和继续。

| 功能 | 说明 |
| --- | --- |
| 课程同步 | 支持 SPOC（职教云课堂）、MOOC 学院和资源库 |
| 课件任务 | 支持视频、文档和资源类课件 |
| 课程讨论 | 默认关闭，开启前请确认课程要求 |
| 任务日志 | 按课件显示进度和处理结果 |

## 从源码构建

`main` 分支的 `package.json` 当前标注为 `0.3.0`。要安装 v0.8.30，请使用发布页 **Assets** 中的 APK。

构建当前仓库源码需要 Node.js 20 或更高版本、JDK 17 或更高版本及 Android SDK。请设置 `ANDROID_HOME` 或 `ANDROID_SDK_ROOT` 指向 SDK 目录。

```bash
npm install
npm test
npm run apk
```

构建完成后，安装包位于 `dist/`。项目技术文档见 [docs/](docs/)。

## 反馈与许可

遇到安装、登录或课程同步问题，可以到 [Issues](https://github.com/xxxx773/ZJY-Apk/issues) 提交应用版本、安卓版本和复现步骤。请从截图和日志中移除账号、密码、验证码和令牌。

项目采用 [MIT 许可证](LICENSE)。请遵守学校和平台的使用规则，并仅使用你有权访问的账号和课程。
