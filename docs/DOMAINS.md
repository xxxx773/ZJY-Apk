# 三个板块 · 真实接口对照

智慧职教不是「一个网站」，而是**多个独立板块**，但——**登录态是通的**：
一个账号密码登录一次，`auth/passLogin` 就能给每个板块各换一个 `access_token`。
所以适配器是「一份凭证、三套域名、三个 access_token」。

这里记的全是**已经跑通**的接口，不是抓包猜的。代码对应 `engine/platforms/icve.mjs` 的 `DOMAIN_SPECS`。

## 域名

| 板块 | key | 真实域名 | 进度语义 | 备注 |
|---|---|---|---|---|
| SPOC / 职教云课堂 | `spoc` | `zjy2.icve.com.cn` | 交学习记录 | 主力板块 |
| MOOC 学院 | `mooc` | `ai.icve.com.cn` | 交学习记录 | **课程列表反而在 `zjy2` 上** |
| 资源库 | `resource` | `zyk.icve.com.cn` | 交学习记录 | 要带 `Referer: https://zyk.icve.com.cn/icve-study/courseDetailed` |
| 统一登录 | — | `sso.icve.com.cn` | — | `data/userLoginV2` + `user/userInfo` |

> 早期写过的 `passport2.icve.com.cn` / `zy.icve.com.cn` / `dbook.icve.com.cn` 都是**不存在的域名**，已删。

### 为什么没有数字教材

`szjc.icve.com.cn`（数字教材）**不在这个体系里**：

- 平台**没给它开** `auth/passLogin`，所以账号密码登录换不到它的 token，
  它必须**单独绑一个数字教材账号**；
- 它那边的接口是教材**作业 / 考试**（`ct.hep.com.cn/ct-api-online/...` +
  `szjc` 的 `insertSpocExamAnswerRecord`），不是课件学习记录。

跟「刷课」不是一回事，所以**整个移除**，不留半成品。

## 登录（两段式 token）

```
POST https://sso.icve.com.cn/prod-api/data/userLoginV2
     { type:1, userName, password, webPageSource:1, captchaVerifyParam, sceneId }
     → { code:200, data:{ token } }            loginToken（第一段）

GET  {origin}/prod-api/auth/passLogin?token=<loginToken>
     → { code:200, data:{ access_token } }     access_token（JWT，第二段）

POST https://sso.icve.com.cn/prod-api/user/userInfo?token=<loginToken>
     Authorization: Bearer <loginToken>
     → 用户资料
```

`ai.icve.com.cn` 上除 `Authorization: Bearer <access_token>` 外还要两个头：

```
Token: Inco-<access_token>
X-AI-Token: Bearer <access_token>
```

## 课程列表

| 板块 | 请求 | 列表在哪 |
|---|---|---|
| spoc | `GET {spoc}/spoc/courseInfoStudent/myCourseList?pageNum=1&pageSize=100` | `rows` |
| mooc | `GET {zjy2}/spoc/course/mooc/getMyCourseList?pageNum=1&pageSize=9999&selectType=0&courseType=0` | `rows` |
| resource | `GET {zyk}/teacher/courseInfoStudent/myCourseList?pageNum=1&pageSize=9999` | `rows` |

⚠️ **SPOC 的三个 id 缺一不可**：`courseId` / `courseInfoId` / `classId`。
提交时少一个，平台就报「课程不存在」。

## 章节 / 课件

**SPOC 形状**：三层递归，`level` 从 1 到 3。

```
GET {spoc}/spoc/courseDesign/study/record
    ?courseId=&courseInfoId=&parentId=&level=1|2|3&classId=
```

- 第 1 层拿目录 → 用 `id` 当 `parentId` 取第 2 层 → 再取第 3 层
- `fileType === '文件夹'` 的继续往下钻（`children`）
- 带 `examId` 的是考试节点，**跳过**
- 叶子上的 `speed` / `progress` / `studyProgress` **≥ 100 即已完成**，跳过

**MOOC 形状**：design → cell。

```
GET {ai}/course/courseDesign/getDesignList?courseInfoId=&courseId=
GET {ai}/course/courseDesign/getCellList?courseInfoId=&courseId=&parentId=<design.id>
GET {ai}/course/studyRecord/completed/courseware?courseInfoId=&courseId=   ← 已完成清单
```

- cell 递归 `children` 到叶子，叶子记下 `parentId`
- `fileType` 是「作业 / 考试 / 测验 / 子节点 / 文件夹 / 讨论」的**不是课件，不提交**

## 进度上报

真实平台**不是一秒一秒上报**，而是**一个课件交一条记录**。
引擎里对应的 `kind` 是 `record`（一次性提交），不是 `video`（分批秒数）。

**SPOC —— body 是加密的**：

```
POST {spoc}/spoc/studyRecord/update
     { "param": URLEncode( Base64( AES-128-ECB( JSON, key ) ) ) }

明文 = { courseInfoId, classId, studyTime:999, sourceId:<课件id>,
         totalNum:999, actualNum:999, lastNum:999 }
key  = md5(access_token) 的前 16 个字符（当 ASCII 用，不是 hex 解码）
```

加密实现在 `engine/runtime/aes.mjs`（纯 JS，浏览器里没有 `node:crypto`），
由 `scripts/verify-runtime.mjs` 对着 `node:crypto` 逐条校验，含 NIST FIPS-197 向量。

**MOOC —— 明文 JSON**：

```
POST {ai}/course/studyRecord
{ actualNum, courseId, courseInfoId, id:<大写UUID>, lastNum, params:{},
  resourceTotalNum, sourceId, speed:100, studentId:<JWT.sub>,
  studyDuration, totalNum, classId? }
```

`actualNum` / `lastNum` / `totalNum` 三个值必须一致（都填总时长）；
图片类课件 `totalNum = 1`、`studyDuration ≥ 30`。

**提交后要回读验证**：平台有同步延迟，等 700ms 再拉一次清单确认真的写进去了；
没写进去的标成「等待官方同步」，**不假装成功**。

## 讨论

讨论**不在章节树里**，是独立的话题列表：

```
GET  {spoc}/spoc/courseInfoDiscuss/list
     ?pageNum=1&pageSize=9999&orderValue=1&courseInfoId=&classId=&courseId=
POST {spoc}/spoc/courseInfoReply
     { content, courseInfoId, classId, courseId, replyId:<话题id>, typeId:<discussType> }
```

`replyId` 是**话题的 id**（不是课件 id），`typeId` 取自话题的 `discussType`。

## 刷课流程（照平台自己的实现走）

`brushCourseware()` 一步不改地复刻了平台侧流程：

```
SPOC：进入 SPOC 模式 → 三层取树（共 N 个课件）
      → 逐个：已完成(speed>=100)跳过 / 未完成 → AES 提交 → 「提交成功/失败」日志
      → 二次验证（回读确认）
      → 讨论：列话题 → 逐个回帖
      → 统计：总计/原本已完成/提交成功/提交失败/跳过/二次验证通过/等待官方同步

MOOC：进入 MOOC 模式 → 已完成清单 → design/cell 树（N 个节点）
      → 逐个：已完成跳过 / 非课件跳过 / 提交
      → MOOC 处理完成，共耗时 Xms → 二次验证
```

引擎**不再自己发明分批上报那套**：`brushCourse()` 发现适配器有 `brushCourseware()`
就直接交给它跑；通用分批引擎只留给没有原生流程的适配器。

## 还没实测的部分

| 板块 | 状态 |
|---|---|
| spoc | 全链路实测 |
| mooc | 全链路实测 |
| resource | 课程列表实测；章节/上报/讨论是按 SPOC 形状推的 |

没实测的路径可以用环境变量覆盖，不用改代码：

```bash
ICVE_EP_RES_COURSES=/teacher/courseInfoStudent/myCourseList
```

拿到真实 token 后跑一次 `node scripts/login-live.mjs --token <token>` 扫一遍即可确定。
