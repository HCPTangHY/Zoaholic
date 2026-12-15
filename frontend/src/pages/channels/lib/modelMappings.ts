import type { ModelMapping } from '../types';

export function getAliasMapFromMappings(mappings: ModelMapping[] = []): Map<string, string> {
  const map = new Map<string, string>();
  mappings.forEach(m => {
    const from = m.from.trim();
    const to = m.to.trim();
    if (from && to) map.set(to, from);
  });
  return map;
}

export function getDisplayModelName(model: string, mappings: ModelMapping[] = []): string {
  return getAliasMapFromMappings(mappings).get(model) || model;
}

/**
 * 解析持久化 model 数组为编辑器表单态：
 * - 字典条目 {upstream: alias} 同时还原到 mappings 与 models（保证芯片用重定向替换原名渲染，且“获取模型”弹窗识别为已选）。
 * - 过滤与非同名映射 alias 重复的历史残留裸字符串，避免出现重复芯片。
 */
export function parseProviderModels(rawModels: unknown): { models: string[]; mappings: ModelMapping[] } {
  const items = Array.isArray(rawModels) ? rawModels : [];
  const plainModels: string[] = [];
  const mappings: ModelMapping[] = [];

  items.forEach((item: unknown) => {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed) plainModels.push(trimmed);
    } else if (item && typeof item === 'object') {
      Object.entries(item as Record<string, unknown>).forEach(([upstream, alias]) => {
        const to = String(upstream || '').trim();
        const from = String(alias || '').trim();
        if (from && to) mappings.push({ from, to });
      });
    }
  });

  const nonIdentityAliases = new Set(
    mappings.filter(m => m.from !== m.to).map(m => m.from),
  );
  const models: string[] = [];
  const seen = new Set<string>();
  const pushModel = (name: string) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    models.push(name);
  };

  plainModels.forEach(name => {
    if (!nonIdentityAliases.has(name)) pushModel(name);
  });
  mappings.forEach(m => pushModel(m.to));

  return { models, mappings };
}

/**
 * 将编辑器表单态序列化回持久化 model 数组：
 * - 前端重定向语义为“替换原名模型”，已被 mappings 接管的上游原名不再重复写入裸字符串。
 * - 如需同一渠道同时暴露原名与别名，可在 YAML 中手工并列配置，后端按字面暴露。
 */
export function serializeProviderModels(
  models: string[] = [],
  mappings: ModelMapping[] = [],
): Array<string | Record<string, string>> {
  const validMappings = mappings
    .map(m => ({ from: m.from.trim(), to: m.to.trim() }))
    .filter(m => m.from && m.to);

  const redirectedUpstreams = new Set(validMappings.map(m => m.to));
  const redirectedAliases = new Set(validMappings.map(m => m.from));

  const result: Array<string | Record<string, string>> = [];
  const seenPlain = new Set<string>();
  models.forEach(raw => {
    const name = raw.trim();
    if (!name || seenPlain.has(name)) return;
    if (redirectedUpstreams.has(name) || redirectedAliases.has(name)) return;
    seenPlain.add(name);
    result.push(name);
  });

  validMappings.forEach(m => {
    result.push({ [m.to]: m.from });
  });

  return result;
}

/** 已选预览与保存顺序一致。重定向按原配置排列，取消选择时一并移除。 */
export function selectedProviderModels(order: string[], mappings: ModelMapping[], selected: ReadonlySet<string>) {
  const kept = mappings.filter(m => selected.has(m.to.trim()));
  const targets = getAliasMapFromMappings(kept);
  const models = order.filter(model => selected.has(model) && !targets.has(model));
  models.push(...targets.keys());
  return { models, mappings: kept };
}

/** 删除芯片时同步移除绑定到该上游模型的重定向映射，避免保存时从 mappings 复活。 */
export function removeProviderModelChip(
  models: string[],
  mappings: ModelMapping[],
  targetModel: string,
): { models: string[]; mappings: ModelMapping[] } {
  return {
    models: models.filter(m => m !== targetModel),
    mappings: mappings.filter(m => m.to.trim() !== targetModel),
  };
}

/** 统计渠道/子渠道对外暴露的去重模型数量（兼容纯映射字典配置）。 */
export function countProviderModels(rawModels: unknown): number {
  if (!Array.isArray(rawModels)) return 0;
  const exposed = new Set<string>();
  const redirectedUpstreams = new Set<string>();
  rawModels.forEach((item: unknown) => {
    if (item && typeof item === 'object') {
      Object.entries(item as Record<string, unknown>).forEach(([upstream, alias]) => {
        const u = String(upstream || '').trim();
        const a = String(alias || '').trim();
        if (u && a && u !== a) redirectedUpstreams.add(u);
        if (a) exposed.add(a);
      });
    }
  });
  rawModels.forEach((item: unknown) => {
    if (typeof item === 'string') {
      const s = item.trim();
      if (s && !redirectedUpstreams.has(s)) exposed.add(s);
    }
  });
  return exposed.size;
}
