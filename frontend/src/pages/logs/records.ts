export interface LogEntry {
  id: number;
  timestamp: string;
  success: boolean;
  is_flagged: boolean;
  status_code?: number | null;
  endpoint?: string | null;
  client_ip?: string | null;
  provider?: string | null;
  model?: string | null;
  provider_id?: string | null;
  provider_key_index?: number | null;
  api_key_prefix?: string | null;
  api_key_name?: string | null;
  api_key_group?: string | null;
  process_time?: number | null;
  first_response_time?: number | null;
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  total_tokens?: number | null;
  cached_tokens?: number | null;
  cache_creation_tokens?: number | null;
  prompt_price?: number | null;
  completion_price?: number | null;
  retry_count?: number | null;
  retry_path?: string | null;
  retry_rule_hints?: Record<number, { reason: string; duration: number }> | null;
  request_headers?: string | null;
  request_body?: string | null;
  upstream_request_headers?: string | null;
  upstream_request_body?: string | null;
  upstream_response_headers?: string | null;
  upstream_response_body?: string | null;
  response_body?: string | null;
  raw_data_expires_at?: string | null;
}

export const statuses = ['全部', '成功', '失败'] as const;
export type Filters = {
  model: string; provider: string; api_key: string;
  status: typeof statuses[number]; hours: number; start: string; end: string;
};
export const emptyFilters: Filters = { model: '', provider: '', api_key: '', status: '全部', hours: 0, start: '', end: '' };
export const pageSize = 50;

// 同一批结果分页时沿用首次查询的起点，刷新时才重新计算相对时间。
export function searchParams(filters: Filters, now = Date.now()) {
  const params = new URLSearchParams({ page_size: String(pageSize) });
  for (const key of ['model', 'provider', 'api_key'] as const) {
    const value = filters[key].trim();
    if (value) params.set(key, value);
  }
  if (filters.status !== '全部') params.set('success', String(filters.status === '成功'));
  if (filters.hours) {
    params.set('start_time', new Date(now - filters.hours * 3600_000).toISOString());
  } else {
    const start = filters.start && new Date(filters.start);
    const end = filters.end && new Date(filters.end);
    if (start && end && start > end) return null;
    if (start) params.set('start_time', start.toISOString());
    if (end) params.set('end_time', end.toISOString());
  }
  return params.toString();
}

export function appendLogs(previous: LogEntry[], items: LogEntry[]) {
  // 列表按时间倒序。翻页期间新增的日志可能让相邻页的记录重叠。
  const rows = new Map(previous.map(row => [row.id, row]));
  for (const row of items) rows.set(row.id, row);
  return [...rows.values()];
}

export function keyLabel(index: unknown) {
  return typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 ? `Key #${index + 1}` : '';
}

type Attempt = { provider: string; key: string; legacy?: boolean; code: number | null; error: string; success: boolean };

export function attempts(log: LogEntry): Attempt[] | null {
  let path: unknown;
  try { path = JSON.parse(log.retry_path || '[]'); } catch { return null; }
  if (!Array.isArray(path)) return null;
  const result: Attempt[] = [];
  for (const hop of path) {
    if (!hop || typeof hop !== 'object' || Array.isArray(hop)) return null;
    result.push({
      provider: typeof hop.provider === 'string' ? hop.provider : '未知渠道',
      key: keyLabel(hop.provider_key_index), legacy: !('provider_key_index' in hop),
      code: typeof hop.status_code === 'number' ? hop.status_code : null,
      error: typeof hop.error === 'string' ? hop.error : '', success: false,
    });
  }
  // retry_path 只存失败尝试。历史记录缺失的序号不能用最终渠道的序号代替。
  if (result.length && log.success) result.push({
    provider: log.provider || log.provider_id || '未知渠道', key: keyLabel(log.provider_key_index),
    code: log.status_code ?? null, error: '', success: true,
  });
  return result;
}

export function statusClass(success: boolean, code?: number | null) {
  if (success) return 'lg-code';
  return code != null && code >= 400 && code < 500 ? 'lg-code lg-warn' : 'lg-code lg-bad';
}

export function metrics(log: LogEntry) {
  const input = log.prompt_tokens ?? 0;
  const output = log.completion_tokens ?? 0;
  const cached = log.cached_tokens ?? 0;
  const seconds = (log.process_time ?? 0) - Math.max(0, log.first_response_time ?? 0);
  const rate = output > 0 && seconds > 0 ? output / seconds : 0;
  const cost = (input * (log.prompt_price ?? 0) + output * (log.completion_price ?? 0)) / 1_000_000;
  return {
    // 接口统计失败尝试。最终也失败时，其中一次是首次请求。
    retries: Math.max(0, (log.retry_count ?? 0) - (log.success ? 0 : 1)),
    input, output, cached, uncached: Math.max(0, input - cached),
    hitRate: input && cached ? `${(100 * cached / input).toFixed(1)}%` : '',
    speed: rate ? `${rate.toFixed(1)} t/s` : '—',
    speedClass: rate >= 80 ? 'lg-fast' : rate >= 40 ? 'lg-hit' : rate > 0 && rate < 15 ? 'lg-warn' : 'lg-neutral',
    cost: log.success && cost > 0 ? `$${cost.toFixed(cost >= 0.01 ? 4 : 6)}` : '—',
  };
}
