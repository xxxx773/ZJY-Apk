/**
 * 适配器注册表。
 *
 * App 只做智慧职教。将来要接别的平台，就在这里加一个类，
 * 引擎层（刷课 / 队列 / 存储）完全不用动。
 */
import { IcveAdapter, DOMAIN_SPECS, PROGRESS_KIND } from './icve.mjs';

const REGISTRY = new Map();

function register(cls) {
  REGISTRY.set(cls.platform, cls);
}

register(IcveAdapter);

export function getAdapterClass(platform) {
  const cls = REGISTRY.get(platform);
  if (!cls) throw new Error(`未注册的平台适配器: ${platform}（可用: ${[...REGISTRY.keys()].join(', ')}）`);
  return cls;
}

export function createAdapter({ account = {}, config = {}, onEvent = null } = {}) {
  const cls = getAdapterClass(account.platform || config.platform || 'icve');
  return new cls({ account, config, onEvent });
}

export function listPlatforms() {
  return [...REGISTRY.values()].map((cls) => ({
    platform: cls.platform,
    label: cls.label,
    needsCaptcha: !!cls.needsCaptcha,
    domains: cls.describeDomains ? cls.describeDomains() : [],
  }));
}

export { REGISTRY, DOMAIN_SPECS, PROGRESS_KIND };
