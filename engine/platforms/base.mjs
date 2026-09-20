/**
 * 平台适配器基类。
 *
 * App 只做两件事：登录、刷课。引擎的调度逻辑写在 tasks/brush.mjs 里，对所有平台通用。
 * 新增平台 = 继承 BaseAdapter 实现 4 个方法，然后在 registry 里注册。
 */
import { HttpClient, CookieJar } from '../http.mjs';

export class BaseAdapter {
  /** @type {string} 平台标识 */
  static platform = 'base';
  static label = '基础适配器';
  /** 平台是否需要验证码 */
  static needsCaptcha = false;

  constructor({ account = {}, config = {}, onEvent = null } = {}) {
    this.account = account;
    this.config = config;
    this.onEvent = onEvent;
    this.http = new HttpClient({
      baseUrl: config.baseUrl || this.constructor.defaultBaseUrl || '',
      jar: CookieJar.fromJSON(account.session?.jar),
      qps: Number(config.qps || 3),
      defaultHeaders: config.headers || {},
    });
    this.uid = account.session?.uid || null;
    this.profile = account.session?.profile || null;
  }

  /** 把当前会话序列化，交给 store 保存，下次免登录 */
  serializeSession() {
    return {
      ...(this.http.snapshot()),
      uid: this.uid,
      profile: this.profile,
      savedAt: Date.now(),
    };
  }

  /* ------------------------------------------------------- 需要实现的方法 */

  /** @returns {Promise<{uid:string, name:string, school?:string, studentNo?:string, raw?:any}>} */
  async login(_credentials) {
    throw new Error(`${this.constructor.platform}: login() 未实现`);
  }

  /** @returns {Promise<Array<{courseId:string,title:string,teacher?:string,lessonCount?:number,percent?:number}>>} */
  async listCourses() {
    throw new Error(`${this.constructor.platform}: listCourses() 未实现`);
  }

  /**
   * 章节树。每项必须带 kind：video / page / resource / quiz
   * 引擎按 kind 决定上报什么字段。
   */
  async getCourseDetail(_courseId) {
    throw new Error(`${this.constructor.platform}: getCourseDetail() 未实现`);
  }

  /** 上报播放进度，返回平台确认后的进度 */
  async reportProgress(_args) {
    throw new Error(`${this.constructor.platform}: reportProgress() 未实现`);
  }

  /* ------------------------------------------------- 可选实现（带默认值） */

  /** 会话是否仍然有效 */
  async checkSession() {
    try {
      await this.listCourses();
      return true;
    } catch {
      return false;
    }
  }
}
