/**
 * 一键把 Web UI 打成安卓 APK。
 *
 *   npm run apk                  # debug 包
 *   npm run apk -- --release     # release 包（需要签名配置）
 *   npm run apk -- --init-only   # 只生成/修好壳工程，不编译
 *   npm run apk -- --clean       # 先清掉 android/ 重新生成
 *
 * 脚本自带三处现实世界的兜底（都是实测踩出来的）：
 *   1) JDK 21 → 用 Capacitor 7（compileSdk 35 / AGP 8.7.2 / Gradle 8.11.1）
 *      JDK 17 → 退回 Capacitor 6
 *   2) services.gradle.org 在国内经常只有几十 KB/s，会触发 wrapper 的 10s 读超时。
 *      脚本会先把分发包从国内镜像下到本地缓存，再把 distributionUrl 改成 file://
 *   3) Maven Central 慢 → 注入阿里云镜像（google()/mavenCentral() 仍作为兜底）
 *
 * 前置条件：Node >= 20、JDK 17+、Android SDK（ANDROID_HOME）。
 * 都缺也不想装 → 推到 GitHub 由 .github/workflows/android.yml 出包。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mobileDir = path.join(root, 'mobile');
const androidDir = path.join(mobileDir, 'android');
const distDir = path.join(root, 'dist');

const args = process.argv.slice(2);
const release = args.includes('--release');
const initOnly = args.includes('--init-only');
const clean = args.includes('--clean');

const GRADLE_VERSION = '8.11.1';
const GRADLE_ZIPS = [
  `https://mirrors.cloud.tencent.com/gradle/gradle-${GRADLE_VERSION}-bin.zip`,
  `https://mirrors.huaweicloud.com/gradle/gradle-${GRADLE_VERSION}-bin.zip`,
  `https://services.gradle.org/distributions/gradle-${GRADLE_VERSION}-bin.zip`,
];
const GRADLE_CACHE_DIR = process.env.GRADLE_CACHE_DIR || path.join(os.homedir(), '.zjy-gradle');
const ALIYUN = [
  'https://maven.aliyun.com/repository/public',
  'https://maven.aliyun.com/repository/google',
  'https://maven.aliyun.com/repository/gradle-plugin',
];

const step = (n, msg) => console.log(`\n\u001b[36m[${n}]\u001b[0m ${msg}`);
const ok = (m) => console.log(`  \u001b[32m✓\u001b[0m ${m}`);
const warn = (m) => console.log(`  \u001b[33m!\u001b[0m ${m}`);
const info = (m) => console.log(`    ${m}`);
const die = (m) => {
  console.error(`\n\u001b[31m✗ ${m}\u001b[0m\n`);
  process.exit(1);
};

const isWin = process.platform === 'win32';
const npx = isWin ? 'npx.cmd' : 'npx';
const gradlew = isWin ? 'gradlew.bat' : './gradlew';

function run(cmd, cmdArgs, opts = {}) {
  console.log(`  $ ${cmd} ${cmdArgs.join(' ')}`);
  const r = spawnSync(cmd, cmdArgs, {
    cwd: opts.cwd || mobileDir,
    stdio: 'inherit',
    env: { ...process.env, ...opts.env },
    shell: isWin,
  });
  if (r.status !== 0 && !opts.allowFail) die(`命令失败：${cmd} ${cmdArgs.join(' ')}`);
  return r.status === 0;
}

function capture(cmd, cmdArgs) {
  try {
    const r = spawnSync(cmd, cmdArgs, { encoding: 'utf8', shell: isWin, stdio: ['ignore', 'pipe', 'pipe'] });
    return `${r.stdout || ''}${r.stderr || ''}`.trim();
  } catch {
    return '';
  }
}

/** 下载文件到 target，返回 true 表示成功 */
async function download(url, target) {
  const tmp = `${target}.part`;
  info(`下载 ${url}`);
  try {
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length') || 0);
    const file = fs.createWriteStream(tmp);
    let got = 0;
    let lastPrint = 0;
    for await (const chunk of res.body) {
      got += chunk.length;
      file.write(chunk);
      if (total && Date.now() - lastPrint > 1500) {
        lastPrint = Date.now();
        process.stdout.write(`      进度 ${Math.round((got / total) * 100)}%  (${(got / 1048576).toFixed(1)}/${(total / 1048576).toFixed(1)} MB)\r`);
      }
    }
    await new Promise((r) => file.end(r));
    process.stdout.write('\n');
    if (total && got < total * 0.99) throw new Error(`下载不完整：${got}/${total}`);
    fs.renameSync(tmp, target);
    return true;
  } catch (err) {
    warn(`失败：${err.message}`);
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* 忽略 */
    }
    return false;
  }
}

/* --------------------------------------------------------------- 0. 环境 */

step(0, '检查构建环境');
const nodeMajor = Number(process.versions.node.split('.')[0]);
if (nodeMajor < 20) die(`需要 Node >= 20，当前 ${process.versions.node}`);
ok(`Node ${process.versions.node}`);

const javaOut = capture('java', ['-version']);
const javaMatch = /version "(\d+)/.exec(javaOut);
const javaMajor = javaMatch ? Number(javaMatch[1]) : 0;
if (!javaMajor) {
  warn('没找到 java。Capacitor 7 需要 JDK 21，Capacitor 6 需要 JDK 17');
}
const capMajor = javaMajor >= 21 ? 7 : 6;
if (javaMajor) ok(`JDK ${javaMajor} → 使用 Capacitor ${capMajor}`);
if (javaMajor && javaMajor < 17) die(`JDK ${javaMajor} 太旧，Android 构建需要 17 或 21`);

const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
if (!sdk) warn('ANDROID_HOME / ANDROID_SDK_ROOT 未设置 —— 无法本地编译 APK');
else if (!fs.existsSync(sdk)) warn(`ANDROID_HOME 指向的目录不存在：${sdk}`);
else ok(`Android SDK: ${sdk}`);

/* ------------------------------------------------------------ 1. 同步 web */

step(1, '构建浏览器版引擎 + 同步 Web UI 到 mobile/www');
// sync-web 内部会先跑 build-core（把 server/src 的同构核心生成到 web/core/）
execFileSync(process.execPath, [path.join(root, 'scripts', 'sync-web.mjs')], { stdio: 'inherit' });
ok('server/src 同构核心 → web/core/ → mobile/www/');

/* ------------------------------------------------------------ 2. 依赖 */

step(2, `安装 Capacitor ${capMajor} 依赖`);
if (clean && fs.existsSync(androidDir)) {
  fs.rmSync(androidDir, { recursive: true, force: true });
  ok('已删除旧的 mobile/android');
}
if (!fs.existsSync(path.join(mobileDir, 'package.json'))) {
  fs.writeFileSync(
    path.join(mobileDir, 'package.json'),
    JSON.stringify(
      {
        name: 'zjy-assistant-mobile',
        version: '0.1.0',
        private: true,
        type: 'module',
        dependencies: { '@capacitor/android': `^${capMajor}.0.0`, '@capacitor/core': `^${capMajor}.0.0` },
        devDependencies: { '@capacitor/cli': `^${capMajor}.0.0` },
      },
      null,
      2,
    ),
  );
  ok('生成 mobile/package.json');
}
const hasModules = fs.existsSync(path.join(mobileDir, 'node_modules', '@capacitor', 'android'));
if (!hasModules) {
  run('npm', ['install', '--no-audit', '--no-fund']);
} else {
  ok('node_modules 已存在，跳过 npm install');
}

/* ------------------------------------------------------------ 3. 加壳 */

step(3, '生成 / 更新 Android 原生工程');
if (!fs.existsSync(androidDir)) {
  run(npx, ['cap', 'add', 'android'], { allowFail: true });
  if (!fs.existsSync(androidDir)) {
    die(
      'cap add android 失败。\n' +
        '  常见原因：网络受限（需要 npm 源）、或 Capacitor 未安装。\n' +
        '  也可以直接走 CI：git push 后由 .github/workflows/android.yml 出包。',
    );
  }
  ok('已生成 mobile/android');
} else {
  ok('mobile/android 已存在');
}
run(npx, ['cap', 'sync', 'android'], { allowFail: true });

/* --------------------------------- 4. 修好 Android 工程的"环境适配"部分 */

step(4, '适配本机构建环境（SDK 路径 / Gradle 分发包 / Maven 镜像）');

// 4.1 local.properties
if (sdk) {
  const escaped = sdk.replace(/\\/g, '\\\\');
  fs.writeFileSync(path.join(androidDir, 'local.properties'), `sdk.dir=${escaped}\n`, 'utf8');
  ok(`写入 local.properties → ${sdk}`);
}

// 4.2 Gradle 分发包：优先用本地缓存 / 国内镜像，避免 wrapper 10s 读超时
const wrapperProps = path.join(androidDir, 'gradle', 'wrapper', 'gradle-wrapper.properties');
if (fs.existsSync(wrapperProps)) {
  const installed = /gradle-(\d+\.\d+(?:\.\d+)?)-/.exec(fs.readFileSync(wrapperProps, 'utf8'));
  const gv = installed ? installed[1] : GRADLE_VERSION;
  fs.mkdirSync(GRADLE_CACHE_DIR, { recursive: true });
  const zipPath = path.join(GRADLE_CACHE_DIR, `gradle-${gv}-bin.zip`);

  const zipOk = () => {
    if (!fs.existsSync(zipPath)) return false;
    const size = fs.statSync(zipPath).size;
    return size > 120 * 1024 * 1024; // 8.x 的 bin 包约 130MB
  };

  if (zipOk()) {
    ok(`Gradle ${gv} 分发包已在缓存：${zipPath}`);
  } else {
    warn(`需要下载 Gradle ${gv} 分发包（约 130MB）`);
    const urls = GRADLE_ZIPS.map((u) => u.replace(GRADLE_VERSION, gv));
    for (const u of urls) {
      if (await download(u, zipPath)) break;
    }
    if (zipOk()) ok(`下载完成：${zipPath}`);
    else warn('全部镜像都失败，将退回 Gradle 官方源（可能很慢或超时）');
  }

  if (zipOk()) {
    const fileUrl = `file\\:/${zipPath.replace(/\\/g, '/')}`;
    const content = fs
      .readFileSync(wrapperProps, 'utf8')
      .replace(/^distributionUrl=.*$/m, `distributionUrl=${fileUrl}`)
      .replace(/^networkTimeout=.*$/m, 'networkTimeout=120000')
      .replace(/^validateDistributionUrl=.*$/m, 'validateDistributionUrl=false');
    fs.writeFileSync(wrapperProps, content, 'utf8');
    ok('gradle-wrapper.properties 已指向本地分发包');
  }
}

// 4.3 Maven 镜像（阿里云优先，官方源兜底）
const rootGradle = path.join(androidDir, 'build.gradle');
if (fs.existsSync(rootGradle)) {
  let g = fs.readFileSync(rootGradle, 'utf8');
  if (!g.includes('maven.aliyun.com')) {
    const mirrorBlock = ALIYUN.map((u) => `        maven { url '${u}' }\n`).join('');
    g = g.replace(/repositories \{\n(\s*)google\(\)/g, (m, indent) => `repositories {\n${mirrorBlock}${indent}google()`);
    fs.writeFileSync(rootGradle, g, 'utf8');
    ok(`注入 Maven 镜像 ${ALIYUN.length} 条（build.gradle）`);
  } else {
    ok('Maven 镜像已配置');
  }
}

// 4.4 应用名 / 包名跟随 capacitor.config.json（保证多次构建一致）
const cfgPath = path.join(mobileDir, 'capacitor.config.json');
const cfg = fs.existsSync(cfgPath) ? JSON.parse(fs.readFileSync(cfgPath, 'utf8')) : {};
if (fs.existsSync(cfgPath)) {
  const stringsXml = path.join(androidDir, 'app', 'src', 'main', 'res', 'values', 'strings.xml');
  if (fs.existsSync(stringsXml)) {
    const xml = fs.readFileSync(stringsXml, 'utf8');
    const fixed = xml
      .replace(/(<string name="app_name">)[^<]*(<\/string>)/, `$1${cfg.appName}$2`)
      .replace(/(<string name="title_activity_main">)[^<]*(<\/string>)/, `$1${cfg.appName}$2`);
    if (fixed !== xml) {
      fs.writeFileSync(stringsXml, fixed, 'utf8');
      ok(`应用名写为「${cfg.appName}」`);
    }
  }
}

// 4.5 图标 + 启动屏（Capacitor 默认给的是它自己的 logo，必须换掉）step('4.5', '替换应用图标与启动屏');
{
  // (1) 生成我们自己的图标（纯 JS 出 PNG）
  execFileSync(process.execPath, [path.join(root, 'scripts', 'make-icons.mjs')], { stdio: 'inherit' });
  const iconSrc = path.join(mobileDir, 'icons', 'res');
  if (fs.existsSync(iconSrc)) {
    let n = 0;
    for (const dir of fs.readdirSync(iconSrc)) {
      const from = path.join(iconSrc, dir);
      const to = path.join(androidDir, 'app', 'src', 'main', 'res', dir);
      if (!fs.statSync(from).isDirectory()) continue;
      fs.mkdirSync(to, { recursive: true });
      for (const f of fs.readdirSync(from)) {
        fs.copyFileSync(path.join(from, f), path.join(to, f));
        n++;
      }
    }
    ok(`已替换 ${n} 个图标文件`);
  }

  const resDir = path.join(androidDir, 'app', 'src', 'main', 'res');

  // (2) 自适应图标底色：跟着素材边缘色走（make-icons 已经算好写在这），
  //     没有素材时兜底主题黑 —— 反正不能留 Capacitor 的默认白。
  const bgXml = path.join(resDir, 'values', 'ic_launcher_background.xml');
  let bgColor = '#0B0B0B';
  const bgJson = path.join(mobileDir, 'icons', 'adaptive-background.json');
  if (fs.existsSync(bgJson)) {
    try {
      bgColor = JSON.parse(fs.readFileSync(bgJson, 'utf8')).color || bgColor;
    } catch { /* 用兜底色 */ }
  }
  if (fs.existsSync(bgXml)) {
    fs.writeFileSync(
      bgXml,
      `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${bgColor}</color>\n</resources>\n`,
      'utf8',
    );
    ok(`图标底色 → ${bgColor}`);
  }

  // (3) 清掉 Capacitor 自带的矢量图标（mipmap-anydpi-v26 用的是我们的 PNG 前景 + 颜色底，
  //     那两个 vector 是死文件，留着容易以后又被误用）
  for (const dead of [
    path.join(resDir, 'drawable', 'ic_launcher_background.xml'),
    path.join(resDir, 'drawable-v24', 'ic_launcher_foreground.xml'),
  ]) {
    if (fs.existsSync(dead)) {
      fs.rmSync(dead);
      ok(`清掉没用的矢量图标 ${path.relative(androidDir, dead)}`);
    }
  }

  // (4) 启动屏：Capacitor 默认拿一张 PNG 拉伸铺满，所以会"被拉长"。
  //     改成 Android 12+ 的启动屏 API：纯色底 + 居中图标，任何屏幕比例都不变形。
  const stylesXml = path.join(resDir, 'values', 'styles.xml');
  if (fs.existsSync(stylesXml)) {
    let s = fs.readFileSync(stylesXml, 'utf8');
    s = s.replace(
      /<style name="AppTheme\.NoActionBarLaunch"[\s\S]*?<\/style>/,
      [
        '<style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">',
        '        <!-- 纯黑底、不放任何图标：直接进 App，不闪 logo -->',
        '        <item name="windowSplashScreenBackground">#0B0B0B</item>',
        '        <item name="windowSplashScreenAnimatedIcon">@android:color/transparent</item>',
        '        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>',
        '    </style>',
      ].join('\n'),
    );
    fs.writeFileSync(stylesXml, s, 'utf8');
    ok('启动屏改为纯色 + 居中图标（不再拉伸）');
  }

  // (4) 删掉那堆会被拉伸的启动位图
  let removed = 0;
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p2 = path.join(dir, e.name);
      if (e.isDirectory()) walk(p2);
      else if (e.name === 'splash.png') {
        fs.rmSync(p2, { force: true });
        removed++;
      }
    }
  };
  walk(resDir);
  if (removed) ok(`删掉 ${removed} 张会变形的启动位图`);

  // (5) 关掉 WebView 缓存。
  //     安卓 WebView 会把 http://localhost 的资源缓存起来，改完界面装上「新包」
  //     看到的还是旧界面 —— 这个坑踩过一次，直接在入口关死。
  const mainActivity = path.join(
    androidDir, 'app', 'src', 'main', 'java',
    ...String(cfg.appId || 'cn.zjy.assistant').split('.'), 'MainActivity.java',
  );
  if (fs.existsSync(mainActivity)) {
    const src = [
      `package ${cfg.appId || 'cn.zjy.assistant'};`,
      '',
      'import android.os.Bundle;',
      'import android.webkit.WebSettings;',
      'import android.webkit.WebView;',
      '',
      'import com.getcapacitor.BridgeActivity;',
      '',
      'public class MainActivity extends BridgeActivity {',
      '    @Override',
      '    public void onCreate(Bundle savedInstanceState) {',
      '        super.onCreate(savedInstanceState);',
      '        // 本地资源每次都重新读：否则改了界面、装了新包，看到的还是缓存的旧界面',
      '        WebView webView = getBridge() != null ? getBridge().getWebView() : null;',
      '        if (webView != null) {',
      '            webView.clearCache(true);',
      '            webView.getSettings().setCacheMode(WebSettings.LOAD_NO_CACHE);',
      '        }',
      '    }',
      '}',
      '',
    ].join('\n');
    if (fs.readFileSync(mainActivity, 'utf8') !== src) {
      fs.writeFileSync(mainActivity, src, 'utf8');
      ok('已关闭 WebView 缓存（避免装了新包还是旧界面）');
    }
  }
}
if (initOnly) {
  console.log('\n[--init-only] 壳工程已就绪，未编译。');
  console.log(`  手动编译：cd mobile/android && ${isWin ? 'gradlew.bat' : './gradlew'} assembleDebug\n`);
  process.exit(0);
}

/* ------------------------------------------------------------ 5. 编译 */

step(5, `编译 ${release ? 'release' : 'debug'} APK`);
if (!fs.existsSync(path.join(androidDir, 'gradlew')) && !fs.existsSync(path.join(androidDir, 'gradlew.bat'))) {
  die(
    '没有 gradlew，无法编译。\n' +
      '  可选路径：\n' +
      '   A) 装 JDK + Android SDK 后重跑 npm run apk\n' +
      '   B) git push，GitHub Actions 自动出包\n' +
      '   C) 用 Android Studio 打开 mobile/android 手动出包',
  );
}

const gradleTask = release ? 'assembleRelease' : 'assembleDebug';
run(gradlew, [gradleTask, '--console=plain'], { cwd: androidDir });

const apkDir = path.join(androidDir, 'app', 'build', 'outputs', 'apk', release ? 'release' : 'debug');
const found = fs.existsSync(apkDir) ? fs.readdirSync(apkDir).filter((f) => f.endsWith('.apk')) : [];
if (!found.length) die(`没有在 ${apkDir} 找到 APK，请检查上面的 gradle 输出`);

fs.mkdirSync(distDir, { recursive: true });
for (const f of found) {
  const dest = path.join(distDir, `zjy-assistant-${release ? 'release' : 'debug'}.apk`);
  fs.copyFileSync(path.join(apkDir, f), dest);
  ok(`${f} → dist/${path.basename(dest)}  (${(fs.statSync(dest).size / 1048576).toFixed(2)} MB)`);
}

/**
 * 6. 出厂自检：把刚出的 APK 解开来，确认里面的界面**就是当前源码**。
 *
 * 这一步是吃过亏才加的：Gradle 的 assets 合并任务有时候会判成 UP-TO-DATE，
 * 于是"我明明改了界面，装上新包还是旧的"。这里直接读 APK 里的文件比对版本号 +
 * 几个关键结构，不一致就**让打包失败**，而不是悄悄给你一个旧包。
 */
step(6, 'APK 内容自检');
{
  const apk = path.join(distDir, `zjy-assistant-${release ? 'release' : 'debug'}.apk`);
  const entries = execFileSync('powershell', [
    '-NoProfile', '-Command',
    `Add-Type -AssemblyName System.IO.Compression.FileSystem;` +
    `$z=[System.IO.Compression.ZipFile]::OpenRead('${apk}');` +
    `$z.Entries | Where-Object { $_.FullName -like 'assets/public/*' } | ForEach-Object { $_.FullName };` +
    `$z.Dispose()`,
  ], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);

  const need = ['assets/public/index.html', 'assets/public/app.js', 'assets/public/style.css', 'assets/public/core/platforms/icve.mjs'];
  for (const n of need) if (!entries.includes(n)) die(`APK 里缺 ${n}`);

  // 用 PowerShell 解 zip 太啰嗦，直接拿 node 的 zlib 读不了 zip；改用 Expand-Archive 到临时目录
  const tmp = path.join(distDir, '.apkcheck');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  execFileSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${apk}' -DestinationPath '${tmp}' -Force`]);

  const apkHtml = fs.readFileSync(path.join(tmp, 'assets', 'public', 'index.html'), 'utf8');
  const apkJsj = fs.readFileSync(path.join(tmp, 'assets', 'public', 'app.js'), 'utf8');
  const srcHtml = fs.readFileSync(path.join(root, 'web', 'index.html'), 'utf8');
  const srcJs = fs.readFileSync(path.join(root, 'web', 'app.js'), 'utf8');
  const version = /APP_VERSION\s*=\s*'([^']+)'/.exec(srcJs)?.[1] || '?';

  const problems = [];
  if (apkHtml !== srcHtml) problems.push('index.html 与源码不一致');
  if (apkJsj !== srcJs) problems.push('app.js 与源码不一致');
  if (!apkJsj.includes(`APP_VERSION = '${version}'`)) problems.push(`app.js 里的版本号不是 ${version}`);
  for (const [label, re] of [
    ['我的课程默认折叠', /<details[^>]*id="coursesCard"(?![^>]*\bopen\b)/],
    ['刷课参数默认折叠', /<details[^>]*id="paramsCard"(?![^>]*\bopen\b)/],
    ['讨论默认不勾', /id="autoDiscuss"[^>]*type="checkbox"(?![^>]*\bchecked\b)/],
    ['课程只显示名字+进度', /course-pct/],
  ]) {
    if (!re.test(apkHtml) && !re.test(apkJsj)) problems.push(`缺少「${label}」`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });

  if (problems.length) {
    console.error('\n  ✗ APK 内容自检没过：');
    for (const p of problems) console.error(`     · ${p}`);
    die('APK 里的界面不是当前源码，装上去会看到旧界面。请删除 mobile/android/app/build 后重打。');
  }
  ok(`APK 里的界面 = 当前源码（${version}）`);
}

console.log('\n──────────────────────────────────────────────');
console.log('  打包完成');
console.log('──────────────────────────────────────────────');
console.log(`  APK      : dist/zjy-assistant-${release ? 'release' : 'debug'}.apk`);
console.log('  安装     : adb install -r ' + path.join('dist', `zjy-assistant-${release ? 'release' : 'debug'}.apk`));
console.log('  首次启动 : 在登录框里输智慧职教账号密码、自己滑一下滑块即可（无需任何配置）');
if (!release) console.log('  注意     : debug 包用 Android 调试证书签名，装到别人手机上需要先卸载同包名应用');
console.log('');
