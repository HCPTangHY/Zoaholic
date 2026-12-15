/**
 * 数据看板的数据类型、格式化、指标推导与小图绘制。
 *
 * 修改原因：看板一次性从 /v1/stats/dashboard 拿到汇总、趋势、渠道健康、分布和各维度明细，
 *           格式化与「由汇总值换算指标」的逻辑需要被图表、KPI、明细表共用。
 * 修改方式：把纯函数和 SVG 片段生成集中在本文件，页面组件只负责取数、状态与轮廓布局。
 * 目的：避免同一套数值口径在多处重复实现后出现不一致。
 */

export interface DashboardMetrics {
  requests: number;
  success: number;
  failed: number;
  success_rate: number | null;
  prompt_tokens: number;
  completion_tokens: number;
  cached_tokens: number;
  total_tokens: number;
  cost: number;
  avg_ttft: number | null;
  speed: number | null;
  cache_hit_rate: number | null;
}

export interface TimeseriesPoint extends DashboardMetrics {
  /** 分桶起点的 UTC 秒 */
  t: number;
}

export interface HealthRow {
  provider: string;
  requests: number;
  success: number;
  success_rate: number;
}

export interface EndpointRow {
  endpoint: string;
  count: number;
}

export interface ProviderModelRow extends DashboardMetrics {
  provider: string;
  model: string;
}

export interface ProviderRow extends DashboardMetrics {
  provider: string;
}

export interface ModelRow extends DashboardMetrics {
  model: string;
}

export interface KeyRow extends DashboardMetrics {
  key_hash: string;
  label: string;
  group: string | null;
  last_used: string | null;
}

export interface KeyModelRow extends DashboardMetrics {
  key_hash: string;
  label: string;
  group: string | null;
  model: string;
}

export interface KeyOption {
  key_hash: string;
  label: string;
  key_prefix: string;
  name: string | null;
  group: string | null;
}

export interface DashboardPayload {
  start_datetime: string;
  end_datetime: string;
  bucket_seconds: number;
  summary: DashboardMetrics & { p90_ttft: number | null };
  timeseries: TimeseriesPoint[];
  model_timeseries: { models: string[]; requests: Record<string, number[]> };
  health: HealthRow[];
  endpoints: EndpointRow[];
  breakdowns: {
    provider_model: ProviderModelRow[];
    provider: ProviderRow[];
    model: ModelRow[];
    key: KeyRow[];
    key_model: KeyModelRow[];
  };
  options: { providers: string[]; models: string[]; keys: KeyOption[] };
}

export type MetricKey = 'token' | 'requests' | 'speed' | 'cost';
export type DetailKey = 'provider_model' | 'model' | 'provider' | 'key' | 'key_model';
export type DistKey = 'model' | 'endpoint';

export const TIME_RANGES = [
  { label: '1 小时', hours: 1 },
  { label: '6 小时', hours: 6 },
  { label: '24 小时', hours: 24 },
  { label: '7 天', hours: 168 },
  { label: '30 天', hours: 720 },
];

export const METRICS: Record<MetricKey, { label: string; color: string }> = {
  token: { label: 'Token 消耗行情', color: 'var(--c3)' },
  requests: { label: '请求与成功率', color: 'var(--c1)' },
  speed: { label: '速度与首字耗时', color: 'var(--c4)' },
  cost: { label: '费用支出', color: 'var(--c5)' },
};

export const DETAILS: { key: DetailKey; label: string }[] = [
  { key: 'provider_model', label: '渠道 × 模型' },
  { key: 'model', label: '模型' },
  { key: 'provider', label: '渠道' },
  { key: 'key', label: 'Key' },
  { key: 'key_model', label: 'Key × 模型' },
];

export const formatCompact = (n: number): string => {
  const v = n || 0;
  if (Math.abs(v) >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(1)}B`;
  if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (Math.abs(v) >= 10_000) return `${(v / 1_000).toFixed(1)}K`;
  return Math.round(v).toLocaleString();
};

export const formatTokens = (n: number): string => formatCompact(n);

export const formatCost = (n: number): string => {
  const v = n || 0;
  if (v === 0) return '$0.00';
  if (Math.abs(v) >= 1) return `$${v.toFixed(2)}`;
  if (Math.abs(v) >= 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toFixed(6)}`;
};

export const formatPct = (v: number | null, digits = 1): string =>
  v === null || Number.isNaN(v) ? '—' : `${(v * 100).toFixed(digits)}%`;

export const formatSpeed = (v: number | null): string => (v === null ? '—' : v.toFixed(1));

export const formatSeconds = (v: number | null): string => (v === null ? '—' : `${v.toFixed(2)} s`);

/** 成功率分级，供健康列表和明细表共用 */
export const statusOf = (rate: number | null): ['ok' | 'warn' | 'bad', string] => {
  if (rate === null) return ['warn', '无数据'];
  if (rate >= 0.95) return ['ok', '良好'];
  if (rate >= 0.85) return ['warn', '警告'];
  return ['bad', '异常'];
};

const pad = (v: number) => String(v).padStart(2, '0');

export const toDate = (t: number | string): Date => (typeof t === 'number' ? new Date(t * 1000) : new Date(t));

export const formatTick = (t: number, bucketSeconds: number): string => {
  const d = toDate(t);
  if (bucketSeconds >= 86400) return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
  if (d.getHours() === 0 && d.getMinutes() === 0) return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export const formatFull = (t: number): string => {
  const d = toDate(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export const formatWindow = (seconds: number): string => {
  if (seconds >= 86400) return `${Math.round(seconds / 86400)} 天聚合`;
  if (seconds >= 3600) return `${Math.round(seconds / 3600)} 小时聚合`;
  return `${Math.round(seconds / 60)} 分钟聚合`;
};

/** 数据点为空时各指标的统一展示 */
export const EMPTY_METRICS: DashboardMetrics = {
  requests: 0,
  success: 0,
  failed: 0,
  success_rate: null,
  prompt_tokens: 0,
  completion_tokens: 0,
  cached_tokens: 0,
  total_tokens: 0,
  cost: 0,
  avg_ttft: null,
  speed: null,
  cache_hit_rate: null,
};

export const fx = (v: number) => v.toFixed(1);

/** 顶部对齐的圆角柱：只在最后一层用，避免堆叠缝隙里出现圆角 */
export function topRoundedBar(x: number, y: number, w: number, h: number, r: number): string {
  if (h <= 0.3) return '';
  const rr = Math.min(r, w / 2, h);
  return `M${fx(x)},${fx(y + h)}V${fx(y + rr)}A${rr},${rr} 0 0 1 ${fx(x + rr)},${fx(y)}`
    + `H${fx(x + w - rr)}A${rr},${rr} 0 0 1 ${fx(x + w)},${fx(y + rr)}V${fx(y + h)}Z`;
}

export function linePath(vals: (number | null)[], xOf: (i: number) => number, yOf: (v: number) => number): string {
  let d = '', started = false;
  vals.forEach((v, i) => {
    if (v === null || Number.isNaN(v)) { started = false; return; }
    d += `${started ? 'L' : 'M'}${fx(xOf(i))},${fx(yOf(v))}`;
    started = true;
  });
  return d;
}

export function niceMax(v: number): number {
  const raw = v > 0 ? v : 1;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return step * mag;
}

/** 折线 + 渐变面积，用于 KPI 卡脚部的迷你走势 */
export function sparkline(values: number[], color: string, w = 200, h = 26): string {
  if (!values.length) return '';
  const mx = Math.max(...values, 0.0001);
  const mn = Math.min(...values, 0);
  const span = Math.max(mx - mn, mx * 0.12, 0.0001);
  const pts = values.map((v, i) => [
    (i / Math.max(1, values.length - 1)) * w,
    Math.max(3, Math.min(h - 3, h - 3 - ((v - mn) / span) * (h - 6))),
  ]);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  const gid = `sg${Math.random().toString(36).slice(2, 8)}`;
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${color}" stop-opacity=".26"/>
      <stop offset="100%" stop-color="${color}" stop-opacity="0"/>
    </linearGradient></defs>
    <path d="${line} L${w},${h} L0,${h} Z" fill="url(#${gid})"/>
    <path d="${line}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
  </svg>`;
}

/** 环形图扇区，从 12 点方向顺时针 */
export function arcPath(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  const p = (r: number, a: number) => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const [x0, y0] = p(r1, a0), [x1, y1] = p(r1, a1), [x2, y2] = p(r0, a1), [x3, y3] = p(r0, a0);
  return `M${x0},${y0}A${r1},${r1} 0 ${large} 1 ${x1},${y1}L${x2},${y2}A${r0},${r0} 0 ${large} 0 ${x3},${y3}Z`;
}

export const PALETTE = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)', 'var(--c6)', 'var(--c7)', 'var(--c8)'];

/** 明细表的行总数与合计，供顶部合计条使用 */
export function sumRows(rows: DashboardMetrics[]) {
  const sum = rows.reduce(
    (acc, r) => ({
      requests: acc.requests + r.requests,
      success: acc.success + (r.success_rate === null ? 0 : r.success_rate * r.requests),
      tokens: acc.tokens + r.total_tokens,
      cost: acc.cost + r.cost,
    }),
    { requests: 0, success: 0, tokens: 0, cost: 0 },
  );
  return { ...sum, success_rate: sum.requests ? sum.success / sum.requests : null };
}

export const escapeHtml = (v: string): string =>
  String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 时间轴刻度标签的抽样间隔 */
export const tickEvery = (n: number, maxTicks = 8): number => Math.max(1, Math.ceil(n / maxTicks));
