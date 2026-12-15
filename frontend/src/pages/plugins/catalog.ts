import type { ParamSchema } from '../../components/PluginParamsForm';

export const stages = [
  ['inbound_interceptors', '密钥入站'],
  ['channel_inbound_interceptors', '渠道入站'],
  ['request_interceptors', '请求拦截'],
  ['response_interceptors', '响应拦截'],
  ['channel_outbound_interceptors', '渠道出站'],
  ['key_outbound_interceptors', '密钥出站'],
] as const;

export const statuses = ['全部', '已启用', '已禁用', '异常'] as const;
export const orders = ['默认排序', '按名称排序', '异常优先', '最近加载'] as const;
export const facets = {
  插件类型: ['拦截器', '渠道扩展', '其他'],
  作用阶段: stages.map(([, label]) => label),
  配置能力: ['支持参数', '渠道配置', '余额补充'],
};
export type Status = typeof statuses[number];
export type Order = typeof orders[number];
export type Filters = Record<keyof typeof facets, string[]>;
export const emptyFilters: Filters = { 插件类型: [], 作用阶段: [], 配置能力: [] };

type StageField = typeof stages[number][0];
type PluginInfo = Partial<Record<StageField | 'balance_enrichers', unknown[]>> & {
  name: string;
  enabled: boolean;
  version?: string;
  author?: string;
  path?: string;
  source?: string;
  description?: string;
  error?: string | null;
  loaded_at?: string | null;
  dependencies?: string[];
  extensions?: string[];
  metadata?: {
    category?: string;
    tags?: string[];
    params_hint?: string;
    params_schema?: (ParamSchema & { description?: string })[];
    provider_config?: { key: string; title?: string; description?: string; type?: string; example?: unknown };
  };
};

const strings = (values: unknown): string[] => Array.isArray(values) ? values.filter(v => typeof v === 'string') : [];

export function pluginEntry(info: PluginInfo, hasBalance = false) {
  const meta = info.metadata;
  const extensions = strings(info.extensions);
  const tags = strings(meta?.tags);
  const params = Array.isArray(meta?.params_schema) ? meta.params_schema.filter(p => typeof p?.key === 'string') : [];
  const config = meta?.provider_config;
  const hint = meta?.params_hint;
  const active = stages.filter(([field]) => info[field]?.length).map(([, label]) => label);
  // 禁用时注册项会被移除。仅在没有运行时阶段时，使用旧版扩展点声明。
  if (!active.length) {
    if (extensions.some(e => /^interceptors:.*_request$/.test(e))) active.push('请求拦截');
    if (extensions.some(e => /^interceptors:.*_response$/.test(e))) active.push('响应拦截');
  }
  const balance = hasBalance || !!info.balance_enrichers?.length || extensions.some(e => e.startsWith('balance_enrichers:'));
  const channel = meta?.category === 'channel' || extensions.some(e => e.startsWith('channels:'));
  const interceptor = active.length > 0 || /^interceptors?$/.test(meta?.category || '') || extensions.some(e => e.startsWith('interceptors:'));
  const types = [interceptor && '拦截器', channel && '渠道扩展'].filter(Boolean) as string[];
  if (!types.length) types.push('其他');
  const features = [(params.length || hint) && '支持参数', config && '渠道配置', balance && '余额补充'].filter(Boolean) as string[];
  const labels: string[] = [...active];
  if (channel) labels.push('渠道扩展');
  if (balance) labels.push('余额补充');
  if (!labels.length) labels.push(...types);
  const status: Status = info.error ? '异常' : info.enabled ? '已启用' : '已禁用';
  const search = [info.name, info.version, info.author, info.description, info.source, info.path, info.error,
    meta?.category, ...tags, ...types, ...labels, ...features, ...extensions, hint, config?.key, config?.title,
    ...params.flatMap(p => [p.key, p.label])].join(' ').toLowerCase();
  return { ...info, extensions, tags, dependencies: strings(info.dependencies), params, config, hint, active,
    types, features, labels, status, search, loaded: Date.parse(info.loaded_at || '') || 0 };
}
export type Plugin = ReturnType<typeof pluginEntry>;

export function pluginList(entries: Plugin[], query: string, filters: Filters, status: Status, order: Order) {
  const term = query.trim().toLowerCase();
  const matches = entries.filter(p => p.search.includes(term)
    && (!filters.插件类型.length || p.types.some(t => filters.插件类型.includes(t)))
    && (!filters.作用阶段.length || p.active.some(s => filters.作用阶段.includes(s)))
    && filters.配置能力.every(f => p.features.includes(f)));
  const counts = { 全部: matches.length, 已启用: 0, 已禁用: 0, 异常: 0 };
  for (const p of matches) counts[p.status]++;
  const rows = status === '全部' ? matches : matches.filter(p => p.status === status);
  if (order === '按名称排序') rows.sort((a, b) => a.name.localeCompare(b.name));
  if (order === '异常优先') rows.sort((a, b) => Number(!!b.error) - Number(!!a.error));
  if (order === '最近加载') rows.sort((a, b) => b.loaded - a.loaded);
  return { rows, counts };
}

export function actionFailure(data: { success?: boolean; message?: string; plugin?: PluginInfo; result?: Record<string, PluginInfo[]> }) {
  if (data.plugin?.error) return data.plugin.error;
  if (data.success === false) return data.message || '插件操作失败';
  const errors = Object.values(data.result || {}).flat().filter(p => p.error);
  if (errors.length) return `扫描结束，${errors.length} 个插件加载失败。${errors.map(p => p.name).join('、')}`;
  return '';
}
