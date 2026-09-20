/**
 * 刷课引擎（板块无关）。
 *
 * 适配器只提供「列课程 / 列章节 / 上报一次进度」三个原语，
 * 播放节奏、分批上报、断点续刷、放弃测验、限速抖动都在这里统一处理，
 * 所以 MOOC / SPOC / 资源库 / 数字教程 共用同一套刷课逻辑，只是上报语义不同。
 *
 * 关键工程点：
 *  - 分批上报：每批 tickSeconds 秒内容发一次，不是一次性灌满（一次性必被风控）
 *  - 断点续刷：已经有进度就从 progress 接着刷
 *  - 人味节奏：每批之间随机停顿，速度倍率可控
 *  - 可中止：AbortSignal 贯穿全程，随时能停
 */
import { sleep } from '../runtime/env.mjs';

export const DEFAULT_BRUSH_OPTIONS = {
  tickSeconds: 30,        // 每批上报多少「内容秒」
  paceMs: [600, 1800],    // 每批之间的真实等待区间
  speed: 1,               // 倍率：2 表示上报速度翻倍（内容秒/批 不变，等待更短）
  discussText: '这个章节的内容讲得比较清楚，重点已经记到笔记里了。',
  discussEnabled: false,  // **默认不发讨论**，用户勾了才自动发
  maxMinutes: 0,          // 0 = 不限制；>0 表示整个任务的时间预算
  onlyIncomplete: true,   // 只刷未完成的章节
  minChunk: 15,           // 单批最少上报秒数
};

function randBetween([a, b]) {
  return a + Math.floor(Math.random() * Math.max(1, b - a));
}

function pct(done, total) {
  if (!total) return 0;
  return Math.round((done / total) * 1000) / 10;
}

/** 把「内容秒」翻译成人能看懂的一句话 */
function describeTarget(lesson) {
  if (lesson.kind === 'record') return '学习记录';
  if (lesson.kind === 'page') return `${lesson.totalPages || 20} 页`;
  if (lesson.kind === 'resource') return `${Math.round(lesson.duration / 60)} 分钟资源`;
  if (lesson.kind === 'discussion') return '讨论';
  return `${Math.round(lesson.duration / 60)} 分钟视频`;
}

/** 这个单元刷完了吗 */
function isDone(lesson) {
  if (lesson.kind === 'record') return !!lesson.progress;   // 平台给的就是「已学/未学」
  if (lesson.kind === 'discussion') return !!lesson.progress;
  if (lesson.kind === 'page') return (lesson.progress || 0) >= (lesson.totalPages || 20);
  return (lesson.progress || 0) >= (lesson.duration || 600);
}

/**
 * 刷一门课。
 * @param {object} args
 * @param {import('../platforms/base.mjs').BaseAdapter} args.adapter
 * @param {{domain:string, courseId:string, title?:string}} args.ref
 * @param {object} args.options
 * @param {{signal: AbortSignal, report: Function, onProgress: Function}} args.ctx
 */
export async function brushCourse({ adapter, ref, options = {}, ctx }) {
  const opt = { ...DEFAULT_BRUSH_OPTIONS, ...options };
  const { signal, report, onProgress, gate } = ctx;
  const tag = ref.title ? `《${ref.title}》` : ref.courseId;
  const domainLabel = adapter.cfg?.(ref.domain)?.label || ref.domain;

  /**
   * 平台自带刷课流程时，直接交给它跑。
   *
   * 真实平台（智慧职教）不是「一秒一秒上报」，而是一个课件交一条学习记录，
   * 流程也是固定的（取树 → 跳过已完成 → 提交 → 二次验证 → 讨论）。
   * 这套流程在适配器里复刻自平台自己的实现，引擎不再重新发明一遍。
   */
  if (typeof adapter.brushCourseware === 'function') {
    report(`[${domainLabel}] ${tag} 使用平台原生刷课流程`);
    const t0 = Date.now();
    try {
      const c = await adapter.brushCourseware({ courseRef: ref, options: opt, report, signal, gate });
      const minutes = Math.round((Date.now() - t0) / 6000) / 10;
      report(`[${domainLabel}] ${tag} 🎉 处理完毕：${c.total} 个课件，提交 ${c.success}，跳过已完成 ${c.completed}`
        + `${c.skipped ? `，跳过非课件 ${c.skipped}` : ''}，二次验证通过 ${c.verified}`
        + `${c.discussSuccess ? `，讨论 ${c.discussSuccess} 条` : ''}，耗时 ${minutes} 分钟`);
      onProgress?.({ current: `${tag} 完成`, percent: 100 });
      return {
        courseId: ref.courseId,
        domain: ref.domain,
        lessons: c.total,
        brushed: c.success,
        skipped: c.completed + c.skipped,
        reported: c.success,
        discuss: c.discussSuccess,
        minutes,
        done: true,
        counter: c,
      };
    } catch (err) {
      if (err?.name === 'AbortError' || /aborted|中止|stopped/i.test(String(err?.message))) throw err;
      report(`[${domainLabel}] ${tag} ❌ 原生流程失败：${err.message}`);
      throw err;
    }
  }

  const detail = await adapter.getCourseDetail(ref.courseId, {
    domain: ref.domain,
    courseInfoId: ref.courseInfoId || ref.courseId,
    classId: ref.classId || ref.clazzId || '',
  });
  const lessons = detail.lessons || [];
  report(`[${domainLabel}] ${tag} 章节共 ${lessons.length} 个，开始检查进度`);

  if (!lessons.length) {
    report(`[${domainLabel}] ${tag} ⚠️ 没有解析到章节，跳过（可能是接口结构变化）`);
    return { courseId: ref.courseId, domain: ref.domain, lessons: 0, reported: 0, skipped: lessons.length, done: true };
  }

  const todo = lessons.filter((l) => {
    if (!opt.onlyIncomplete) return true;
    return !isDone(l);
  });
  const skipped = lessons.length - todo.length;

  const videos = todo.filter((l) => l.kind !== 'discussion').length;
  const discusses = todo.length - videos;
  report(`[${domainLabel}] ${tag} 待处理 ${todo.length} 个（课件 ${videos}，讨论 ${discusses}），已完成跳过 ${skipped} 个`);

  let reportedBatches = 0;
  const startedAt = Date.now();
  const budgetMs = opt.maxMinutes ? opt.maxMinutes * 60_000 : 0;

  for (let i = 0; i < todo.length; i++) {
    signal?.throwIfAborted();
    if (gate?.paused) await gate.waitIfPaused();
    const lesson = todo[i];

    /* 讨论类：发一条就算完成，没有"看够时长"这回事 */
    if (lesson.kind === 'discussion') {
      report(`[${domainLabel}] ${tag} 💬 [${i + 1}/${todo.length}] ${lesson.title} · 发讨论`);
      try {
        await adapter.postDiscussion({
          courseId: ref.courseId,
          lessonId: lesson.lessonId,
          content: opt.discussText,
          title: lesson.title,
          extra: {
            domain: ref.domain,
            clazzId: ref.clazzId,
            classId: ref.classId || ref.clazzId,
            courseInfoId: ref.courseInfoId,
            lesson,
          },
        });
        reportedBatches++;
        report(`[${domainLabel}] ${tag}   ↳ 已提交讨论`);
        onProgress?.({ current: `${tag} · ${lesson.title}`, lesson: lesson.lessonId });
      } catch (err) {
        report(`[${domainLabel}] ${tag}   ✗ 讨论提交失败：${err.message}`);
      }
      await sleep(Math.max(60, Math.round(400 / Math.max(opt.speed, 0.1))), signal);
      continue;
    }

    /* 课件记录类：真实平台是一次性交一条学习记录（sourceId + studyTime），
       没有「一秒一秒上报」这回事，所以这里一次提交就完事。 */
    if (lesson.kind === 'record') {
      report(`[${domainLabel}] ${tag} ▶ [${i + 1}/${todo.length}] ${lesson.title} · 提交学习记录`);
      try {
        const res = await adapter.reportProgress({
          courseId: ref.courseId,
          lessonId: lesson.lessonId,
          playedSeconds: 1,
          extra: {
            domain: ref.domain,
            kind: 'record',
            clazzId: ref.clazzId || detail.raw?.clazzId,
            classId: ref.classId || ref.clazzId || detail.raw?.clazzId,
            courseInfoId: ref.courseInfoId,
            lesson,
            detail,
          },
        });
        reportedBatches++;
        report(`[${domainLabel}] ${tag}   ↳ 已提交学习记录 · ${lesson.title}`);
        onProgress?.({ current: `${tag} · ${lesson.title}`, percent: 100, lesson: lesson.lessonId, raw: res });
      } catch (err) {
        report(`[${domainLabel}] ${tag}   ✗ 提交失败：${err.message}`);
      }
      await sleep(Math.max(60, Math.round(randBetween(opt.paceMs) / Math.max(opt.speed, 0.1))), signal);
      continue;
    }

    const total = lesson.kind === 'page' ? lesson.totalPages || 20 : lesson.duration || 600;
    let done = lesson.progress || 0;
    const startFrom = done;

    report(
      `[${domainLabel}] ${tag} ▶ [${i + 1}/${todo.length}] ${lesson.title} · ${describeTarget(lesson)} · 当前进度 ${pct(done, total)}%`,
    );

    while (done < total) {
      signal?.throwIfAborted();
      // 暂停闸门：挂起时在这里等，恢复后原地继续（不发半截请求，也不丢进度）
      if (gate?.paused) {
        report(`[${domainLabel}] ${tag} ⏸ 已暂停，停在「${lesson.title}」${pct(done, total)}%`);
        onProgress?.({ current: `已暂停 · ${lesson.title} ${pct(done, total)}%`, paused: true });
        await gate.waitIfPaused();
        signal?.throwIfAborted();
        report(`[${domainLabel}] ${tag} ▶ 已继续，从「${lesson.title}」${pct(done, total)}% 接着刷`);
      }
      if (budgetMs && Date.now() - startedAt > budgetMs) {
        report(`[${domainLabel}] ${tag} ⏱ 达到时间预算 ${opt.maxMinutes} 分钟，本门课暂停，下次继续`);
        onProgress?.({ current: `${tag} 时间预算用尽`, aborted: false });
        return { courseId: ref.courseId, domain: ref.domain, lessons: todo.length, reported: reportedBatches, paused: true };
      }

      const remain = total - done;
      const chunk = Math.max(opt.minChunk, Math.min(opt.tickSeconds, remain));
      const next = Math.min(total, done + chunk);

      // 上报：不同板块语义由适配器内部消化（video/page/resource）
      const res = await adapter.reportProgress({
        courseId: ref.courseId,
        lessonId: lesson.lessonId,
        playedSeconds: next,
        extra: {
          domain: ref.domain,
          kind: lesson.kind,
          duration: lesson.duration,
          totalPages: lesson.totalPages,
          clazzId: ref.clazzId || detail.raw?.clazzId,
          classId: ref.classId || ref.clazzId,
          courseInfoId: ref.courseInfoId,
          progress: next,
        },
      });

      reportedBatches++;
      done = next;
      const numeric = lesson.kind === 'page' ? `${done}/${total} 页` : `${done}s/${total}s`;
      report(
        `[${domainLabel}] ${tag}   ↳ 上报 ${numeric} · 进度 ${pct(done, total)}% · ${lesson.title}`,
      );
      onProgress?.({
        current: `${tag} · ${lesson.title}`,
        percent: pct(done, total),
        lesson: lesson.lessonId,
        raw: res?.raw ? undefined : res,
      });

      // 人味节奏：批次之间停一下，倍率越高停得越短
      const wait = Math.max(60, Math.round(randBetween(opt.paceMs) / Math.max(opt.speed, 0.1)));
      await sleep(wait, signal);
    }

    if (startFrom > 0 && startFrom < total) {
      report(`[${domainLabel}] ${tag}   ✓ ${lesson.title} 续刷完成（从 ${pct(startFrom, total)}% 补到 100%）`);
    } else {
      report(`[${domainLabel}] ${tag}   ✓ ${lesson.title} 完成`);
    }
  }

  const usedMin = Math.round((Date.now() - startedAt) / 6000) / 10;
  report(`[${domainLabel}] ${tag} 🎉 全部处理完毕：${todo.length} 个章节，${reportedBatches} 次上报，耗时 ${usedMin} 分钟`);
  return {
    courseId: ref.courseId,
    domain: ref.domain,
    lessons: lessons.length,
    brushed: todo.length,
    skipped,
    reported: reportedBatches,
    minutes: usedMin,
    done: true,
  };
}

/**
 * 刷一批课。
 * @param {object} args
 * @param {Array<{domain:string,courseId:string,title?:string}>} args.refs
 */
export async function brushCourses({ adapter, refs, options = {}, ctx }) {
  const results = [];
  const errors = [];
  for (const ref of refs) {
    try {
      results.push(await brushCourse({ adapter, ref, options, ctx }));
    } catch (err) {
      if (err?.name === 'AbortError' || /aborted|中止|stopped/i.test(String(err?.message))) throw err;
      ctx.report?.(`❌ ${ref.title || ref.courseId} 处理失败：${err.message}`);
      errors.push({ ref, error: String(err?.message || err) });
    }
  }
  return { results, errors };
}
