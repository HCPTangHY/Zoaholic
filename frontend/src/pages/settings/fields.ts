export type PriceRow = { prefix: string; input: string; output: string; cached: string };

export function readPrices(prices?: Record<string, string> | null): PriceRow[] {
  return Object.entries(prices ?? {}).map(([prefix, value]) => {
    const [input = '', output = '', cached = ''] = String(value).split(',').map(part => part.trim());
    return { prefix, input, output, cached };
  });
}

// 前缀可编辑，草稿不能以它为键，否则同名行和新加的空行会互相覆盖。
export function serializePrices(rows: PriceRow[]) {
  const prices = new Map<string, string>();
  for (const [index, row] of rows.entries()) {
    const prefix = row.prefix.trim();
    const [input, output, cached] = [row.input, row.output, row.cached].map(part => part.trim());
    if (!prefix && !input && !output && !cached) continue;
    if (!prefix) throw new Error(`请填写第 ${index + 1} 行的模型前缀`);
    if (prices.has(prefix)) throw new Error(`第 ${index + 1} 行的模型前缀「${prefix}」重复`);
    if ([input, output, cached].some(value => value && (!Number.isFinite(Number(value)) || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value)))) {
      throw new Error(`模型「${prefix}」的价格必须是有效数字`);
    }
    prices.set(prefix, [input || '0', output || '0', ...(cached ? [cached] : [])].join(','));
  }
  return prices.size ? Object.fromEntries(prices) : null;
}

export const cleanupFields = {
  request_headers: '用户请求头', request_body: '用户请求体', upstream_request_headers: '上游请求头',
  upstream_request_body: '上游请求体', upstream_response_headers: '上游响应头', upstream_response_body: '上游响应体',
  response_body: '用户响应体', retry_path: '重试路径', text: '文本摘要',
};

export type CleanupDraft = {
  action: 'clear_fields' | 'delete_rows';
  time: 'older_than_hours' | 'custom_range' | 'all';
  hours: string;
  start: string;
  end: string;
  provider: string;
  model: string;
  api_key: string;
  codes: string;
  result: 'all' | 'success' | 'failed';
  flagged: boolean;
  fields: string[];
};

export const initialCleanup: CleanupDraft = {
  action: 'clear_fields', time: 'older_than_hours', hours: '168', start: '', end: '', provider: '', model: '',
  api_key: '', codes: '', result: 'all', flagged: false, fields: Object.keys(cleanupFields).filter(key => key !== 'text'),
};

// 预览和执行共用校验。输入无效时不能省略过滤条件，以免扩大清理范围。
export function cleanupPayload(draft: CleanupDraft, preview: boolean) {
  const payload: Record<string, unknown> = { dry_run: preview, action: draft.action, flagged_only: draft.flagged };
  if (draft.action === 'clear_fields') {
    if (!draft.fields.length) throw new Error('请至少选择一个要清空的字段');
    payload.fields = draft.fields;
  }
  if (draft.time === 'older_than_hours') {
    const hours = Number(draft.hours);
    if (!Number.isInteger(hours) || hours < 1 || hours > 87600) throw new Error('小时数应为 1 到 87600 的整数');
    payload.older_than_hours = hours;
  } else if (draft.time === 'custom_range') {
    if (!draft.start && !draft.end) throw new Error('请选择开始时间或结束时间');
    if (draft.start && draft.end && new Date(draft.start) > new Date(draft.end)) throw new Error('开始时间不能晚于结束时间');
    if (draft.start) payload.start_time = new Date(draft.start).toISOString();
    if (draft.end) payload.end_time = new Date(draft.end).toISOString();
  }
  for (const key of ['provider', 'model', 'api_key'] as const) {
    if (draft[key].trim()) payload[key] = draft[key].trim();
  }
  if (draft.codes.trim()) {
    const codes = draft.codes.split(/[,，]/).map(code => code.trim());
    if (codes.some(code => !/^[1-5]\d{2}$/.test(code))) throw new Error('请用逗号分隔 100 到 599 之间的状态码');
    payload.status_codes = [...new Set(codes.map(Number))];
  }
  if (draft.result !== 'all') payload.success = draft.result === 'success';
  return payload;
}
