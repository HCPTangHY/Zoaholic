import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatDateTime, formatTokens } from '../lib/analytics';
import { maskKey } from '../pages/admin/keyRows';
import { formatCost } from '../pages/dashboard/model';
import { AnalyticsDetails, AnalyticsErrors, AnalyticsMetrics, AnalyticsSheet, AnalyticsTrend, type ErrorEntry } from './AnalyticsSheet';
import './KeyAnalyticsSheet.css';

interface KeyAnalyticsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  apiKeyValue: string;
  apiKeyName?: string;
}

interface SummaryData {
  key_hash: string;
  api_key_prefix: string;
  api_key_name?: string | null;
  api_key_group?: string | null;
  total_requests: number;
  success_count: number;
  success_rate: number;
  total_prompt_tokens: number;
  total_completion_tokens: number;
  total_cost: number;
  unique_ips: number;
  unique_models: number;
  last_used?: string | null;
}

interface SummaryResponse {
  data?: SummaryData[];
}

interface IpQuotaSummary {
  remaining_ratio: number;
  exhausted: boolean;
  rule_count: number;
  bucket_count: number;
  label?: string;
  measure?: string;
  current?: number;
  limit?: number;
  remaining?: number;
}

interface QuotaLimitStatus {
  measure: string;
  aggregate: string;
  current: number;
  limit: number;
  remaining: number;
  remaining_ratio: number;
  period: number | string;
  window: string;
  label: string;
  reset_at?: number;
}

interface QuotaBucketStatus {
  dimensions: Record<string, string>;
  current: number;
  limit: number;
  remaining: number;
  remaining_ratio: number;
  limits: QuotaLimitStatus[];
}

interface QuotaRuleStatus {
  id: string;
  group_by: string[];
  where: Record<string, string>;
  measure: string;
  aggregate: string;
  label?: string;
  buckets: QuotaBucketStatus[];
}

interface IpEntry {
  ip?: string | null;
  request_count: number;
  last_used?: string | null;
  blocked?: boolean;
  quota_summary?: IpQuotaSummary | null;
}

interface ModelEntry {
  model?: string | null;
  request_count: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens?: number;
  cost: number;
}

interface IpTrendEntry {
  timestamp: string;
  request_count: number;
  prompt_tokens: number;
  completion_tokens: number;
  cost: number;
}

interface IpDetail {
  ip: string;
  request_count: number;
  prompt_tokens: number;
  completion_tokens: number;
  cost: number;
  last_used?: string | null;
  model_distribution: ModelEntry[];
  trend: IpTrendEntry[];
  quota_rules: QuotaRuleStatus[];
}

interface TrendEntry {
  timestamp?: string;
  time_bucket?: string;
  model?: string;
  request_count?: number;
  total_requests?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  tokens?: number;
}

interface TrendPoint {
  timestamp: string;
  requests: number;
  tokens: number;
}

interface DetailResponse {
  ip_distribution?: IpEntry[];
  model_distribution?: ModelEntry[];
  model_trend?: TrendEntry[];
  recent_errors?: ErrorEntry[];
}

const toNumber = (value: unknown) => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
};

const QUOTA_MEASURE_LABELS: Record<string, string> = {
  request: '请求次数',
  cost: '金额',
  token: '总 Token',
  token_in: '输入 Token',
  token_out: '输出 Token',
  ip: '不同 IP 数',
};

const formatQuotaValue = (measure: string, value: number) => (
  measure === 'cost' ? formatCost(value) : formatTokens(value)
);

const formatQuotaReset = (timestamp?: number) => {
  if (!timestamp) return '';
  const date = new Date(timestamp * 1000);
  return Number.isNaN(date.getTime()) ? '' : formatDateTime(date.toISOString());
};

const getModelTokens = (entry: ModelEntry) => {
  const explicitTotal = toNumber(entry.total_tokens);
  if (explicitTotal > 0) return explicitTotal;
  return toNumber(entry.prompt_tokens) + toNumber(entry.completion_tokens);
};

const normalizeIpTrendData = (rows: IpTrendEntry[]): TrendPoint[] => rows.map(row => ({
  timestamp: row.timestamp,
  requests: toNumber(row.request_count),
  tokens: toNumber(row.prompt_tokens) + toNumber(row.completion_tokens),
}));

const normalizeTrendData = (rows: TrendEntry[]) => {
  // 修改原因：详情接口当前按时间和模型返回趋势，后续也可能直接返回包含 Token 的时间桶。
  // 修改方式：前端按 timestamp 聚合请求量，并兼容 total_tokens、tokens、prompt_tokens 和 completion_tokens 字段。
  // 目的：让折线图稳定展示“请求量 + Token”双线，同时兼容不同后端版本的数据形状。
  const bucketMap = new Map<string, TrendPoint>();

  for (const row of rows) {
    const timestamp = row.timestamp || row.time_bucket;
    if (!timestamp) continue;

    const existing = bucketMap.get(timestamp) || { timestamp, requests: 0, tokens: 0 };
    const requests = toNumber(row.request_count ?? row.total_requests);
    const tokens = toNumber(row.total_tokens ?? row.tokens) || toNumber(row.prompt_tokens) + toNumber(row.completion_tokens);

    existing.requests += requests;
    existing.tokens += tokens;
    bucketMap.set(timestamp, existing);
  }

  return Array.from(bucketMap.values()).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
};

async function keyHash(apiKey: string): Promise<string> {
  // 修改原因：后端详情接口只接收 key_hash，不能把完整 API Key 作为查询参数传给后端。
  // 修改方式：按需求使用浏览器 SubtleCrypto 计算 SHA-256，并截取前 16 位十六进制字符串。
  // 目的：让 Admin 页能够从本地 Key 值定位分析目标，同时减少 URL 中的敏感信息。
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(apiKey));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

function ModelTable({ models }: { models: ModelEntry[] }) {
  if (!models.length) return null;
  return <table className="ka-models">
    <thead><tr><th>模型</th><th>请求量</th><th>Token</th><th>费用</th></tr></thead>
    <tbody>{models.map((model, i) => <tr key={i}>
      <th scope="row">{model.model || '—'}</th>
      <td>{toNumber(model.request_count).toLocaleString()}</td>
      <td title={`输入 ${toNumber(model.prompt_tokens).toLocaleString()} · 输出 ${toNumber(model.completion_tokens).toLocaleString()}`}>{formatTokens(getModelTokens(model))}</td>
      <td>{formatCost(toNumber(model.cost))}</td>
    </tr>)}</tbody>
  </table>;
}

function Remaining({ ratio, exhausted }: { ratio: number; exhausted?: boolean }) {
  const left = exhausted ? 0 : Math.max(0, Math.min(1, toNumber(ratio)));
  return <span className="ka-left" data-low={left < .3 || undefined}>
    <span className="ka-track"><span style={{ width: `${left * 100}%` }} /></span>
    {left > 0 && left < .01 ? '<1' : Math.round(left * 100)}%
  </span>;
}

function QuotaBuckets({ rules }: { rules: QuotaRuleStatus[] }) {
  if (!rules.length) return null;
  return <section className="ka-limits">
    <div className="ka-line"><strong>当前窗口配额</strong><span>不随统计时段变化</span></div>
    {rules.map(rule => <div key={rule.id}>
      <div className="ka-line"><span>{rule.label || QUOTA_MEASURE_LABELS[rule.measure] || rule.measure}</span>
        <span>{rule.aggregate === 'count_distinct' ? '去重计数' : rule.aggregate === 'count' ? '计数' : rule.aggregate === 'sum' ? '累计' : rule.aggregate}</span>
      </div>
      {!rule.buckets?.length && <p>当前窗口尚无分桶记录</p>}
      {rule.buckets?.map((bucket, i) => <div key={i}>
        <code>{Object.entries(bucket.dimensions || {}).map(([key, value]) => `${key === 'model' ? '模型' : key === 'ip' ? 'IP' : key} ${value}`).join(' · ')}</code>
        {bucket.limits?.map((limit, j) => <div className="ka-limit" key={j}>
          <div>{limit.label} · {limit.window === 'fixed' ? '固定窗口' : '滑动窗口'}{limit.reset_at ? ` · ${formatQuotaReset(limit.reset_at)} 刷新` : ''}</div>
          <div className="ka-line">
            <b>已用 {formatQuotaValue(rule.measure, toNumber(limit.current))} / {formatQuotaValue(rule.measure, toNumber(limit.limit))}</b>
            <span>剩余 <Remaining ratio={limit.remaining_ratio} /></span>
          </div>
        </div>)}
      </div>)}
    </div>)}
  </section>;
}

async function fetchStats<T>(path: string, signal: AbortSignal, noRecords?: T): Promise<T> {
  const response = await apiFetch(`/v1/stats/key_analytics/${path}`, { signal });
  // 后端只在所选时段内查找 Key。仅将明确的无记录响应视为空明细。
  if (response.status === 404 && noRecords !== undefined) {
    const problem = await response.json();
    if (problem.detail === 'API key analytics target not found in the selected time range.') return noRecords;
  }
  if (!response.ok) throw new Error(`统计请求失败（HTTP ${response.status}）`);
  return response.json();
}

function IpRow({ entry, hash, hours, expanded, toggleIpDetail }: {
  entry: IpEntry; hash: string; hours: number; expanded: boolean; toggleIpDetail: () => void;
}) {
  const ip = entry.ip || '';
  const quota = entry.quota_summary;
  const [detail, setDetail] = useState<IpDetail>();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!expanded || !ip || detail || error) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ ip, hours: String(hours), granularity: hours > 48 ? 'day' : 'hour' });
    fetchStats<IpDetail>(`${hash}/ip?${params.toString()}`, controller.signal)
      .then(data => { if (!controller.signal.aborted) setDetail(data); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [expanded, ip, detail, error, hash, hours]);

  return <div className="ka-ip" data-expanded={expanded || undefined}>
    <button type="button" className="ka-ip-row" disabled={!ip} aria-expanded={expanded} onClick={toggleIpDetail}>
      <span className="ka-address"><ChevronRight /><code>{ip || '—'}</code>{entry.blocked && <b>已拦截</b>}</span>
      <span className="ka-count">{toNumber(entry.request_count).toLocaleString()}</span>
      <span className="ka-quota" title={quota ? `已用 ${quota.current} / ${quota.limit} · ${quota.rule_count} 条规则` : undefined}>
        {quota ? <Remaining ratio={quota.remaining_ratio} exhausted={quota.exhausted} /> : '未配置'}
      </span>
      <time>{formatDateTime(entry.last_used)}</time>
    </button>
    {expanded && <div className="ka-ip-detail">
      {error ? <p role="alert">无法读取 IP 明细 <button onClick={() => setError(false)}>重试</button></p>
        : !detail ? <p role="status">正在加载 IP 明细…</p> : <>
          <dl className="ka-metrics">
            <div><dt>请求量</dt><dd>{toNumber(detail.request_count).toLocaleString()}</dd></div>
            <div><dt>Token 总量</dt><dd>{formatTokens(toNumber(detail.prompt_tokens) + toNumber(detail.completion_tokens))}</dd></div>
            <div><dt>费用</dt><dd>{formatCost(toNumber(detail.cost))}</dd></div>
          </dl>
          <QuotaBuckets rules={detail.quota_rules || []} />
          {!!detail.trend?.length && <AnalyticsTrend rows={normalizeIpTrendData(detail.trend)} hours={hours} />}
          <ModelTable models={detail.model_distribution || []} />
        </>}
    </div>}
  </div>;
}

interface Report {
  hash: string;
  summary?: SummaryData;
  detail?: DetailResponse;
  summaryFailed: boolean;
}

function Breakdown({ report, hours }: { report: Report; hours: number }) {
  const { summary, detail, hash } = report;
  const [expandedIp, setExpandedIp] = useState('');
  const ips = [...(detail?.ip_distribution || [])].sort((a, b) => b.request_count - a.request_count);
  const models = [...(detail?.model_distribution || [])].sort((a, b) => b.request_count - a.request_count);
  const trend = normalizeTrendData(detail?.model_trend || []);
  const errors = detail?.recent_errors || [];
  const requests = summary?.total_requests ?? models.reduce((n, m) => n + toNumber(m.request_count), 0);
  const tokens = summary ? toNumber(summary.total_prompt_tokens) + toNumber(summary.total_completion_tokens)
    : models.reduce((n, m) => n + getModelTokens(m), 0);
  const cost = summary?.total_cost ?? models.reduce((n, m) => n + toNumber(m.cost), 0);
  const rate = summary?.success_rate;
  if (!requests && !ips.length && !models.length && !trend.length && !errors.length && detail && !report.summaryFailed) {
    return <p className="ka-empty">所选时段内没有调用记录</p>;
  }
  return <>
    {!summary && <p className="ka-notice">{report.summaryFailed ? '汇总读取失败。' : '汇总中未找到此密钥。'}以下总量仅统计已返回的模型。</p>}
    <AnalyticsMetrics requests={requests} rate={rate} tokens={tokens} cost={cost} />
    {!detail ? <p role="alert">明细读取失败，请刷新重试。</p> : <>
      <section>
        <div className="ka-trend-head"><h3>时间趋势</h3></div>
        <AnalyticsTrend rows={trend} hours={hours} />
      </section>
      <AnalyticsDetails tabs={[
        { label: 'IP 分布', count: ips.length, content: <>
          <div className="ka-ip-head ka-ip-row"><span>来源 IP</span><span>请求量</span><span>实时剩余配额</span><span>最近使用</span></div>
          {ips.map((entry, i) => <IpRow key={entry.ip || i} entry={entry} hours={hours} hash={hash} expanded={expandedIp === entry.ip && !!entry.ip}
            toggleIpDetail={() => setExpandedIp(expandedIp === entry.ip ? '' : entry.ip || '')} />)}
        </> },
        { label: '模型分布', count: models.length, content: <ModelTable models={models} /> },
        { label: '最近错误', count: errors.length, content: <AnalyticsErrors errors={errors} /> },
      ]} />
    </>}
  </>;
}

// 时段和刷新次数变化时重新挂载，旧请求和已展开的 IP 数据只属于原来那次查询。
function AnalyticsReport({ apiKey, hours }: { apiKey: string; hours: number }) {
  const [report, setReport] = useState<Report>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const hash = await keyHash(apiKey);
      if (signal.aborted) return;
      const [overview, detail] = await Promise.allSettled([
        fetchStats<SummaryResponse>(`summary?hours=${hours}&limit=500`, signal),
        fetchStats<DetailResponse>(`${hash}?hours=${hours}&granularity=${hours > 48 ? 'day' : 'hour'}`, signal, {}),
      ]);
      if (signal.aborted) return;
      const summary = overview.status === 'fulfilled' ? overview.value.data?.find(item => item.key_hash === hash) : undefined;
      if (!summary && detail.status === 'rejected') setFailed(true);
      else setReport({ hash, summary, detail: detail.status === 'fulfilled' ? detail.value : undefined, summaryFailed: overview.status === 'rejected' });
    }
    load().catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [apiKey, hours]);
  if (failed) return <p className="ka-empty" role="alert">分析数据加载失败，请刷新重试。</p>;
  if (!report) return <p className="ka-empty" role="status">正在读取用量…</p>;
  return <Breakdown report={report} hours={hours} />;
}

export function KeyAnalyticsSheet({ open, onOpenChange, apiKeyValue, apiKeyName }: KeyAnalyticsSheetProps) {
  return <AnalyticsSheet open={open} onOpenChange={onOpenChange} title="Key 分析" minHours={24}
    description={<><span>{apiKeyName || '未命名密钥'}</span><code>{maskKey(apiKeyValue)}</code></>}>
    {hours => apiKeyValue && <AnalyticsReport key={apiKeyValue} apiKey={apiKeyValue} hours={hours} />}
  </AnalyticsSheet>;
}
