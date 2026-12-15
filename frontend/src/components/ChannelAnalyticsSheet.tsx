import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';
import { channelSuccessPercent, rateTone, type ChannelRate } from '../lib/analytics';
import { maskKey } from '../pages/admin/keyRows';
import { formatCost } from '../pages/dashboard/model';
import { AnalyticsDetails, AnalyticsErrors, AnalyticsMetrics, AnalyticsSheet, AnalyticsTrend, type ErrorEntry } from './AnalyticsSheet';

interface ChannelAnalyticsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  providerName: string;
}

interface TokenUsage {
  total_prompt_tokens: number;
  total_completion_tokens: number;
  total_tokens: number;
}

interface UsageEntry extends TokenUsage {
  provider: string;
  model: string;
  request_count: number;
  total_cost: number;
}

interface KeyRanking extends TokenUsage {
  api_key: string;
  success_count: number;
  total_requests: number;
  success_rate: number;
}

interface Stats {
  channel_success_rates?: ChannelRate[];
}

interface Trend {
  data: object[];
  tokens_data?: object[];
  models?: string[];
}

interface Report {
  rate?: number | null;
  usage?: UsageEntry[];
  trend?: Trend;
  rankings?: KeyRanking[];
  errors?: ErrorEntry[];
}

// 各部分独立返回。请求失败时保留其他明细，并用 undefined 区别于空列表。
async function readStats<T>(path: string, signal: AbortSignal): Promise<T | undefined> {
  try {
    const response = await apiFetch(`/v1/${path}`, { signal });
    if (response.ok) return await response.json();
  } catch {
    return undefined;
  }
}

async function loadReport(providerName: string, hours: number, signal: AbortSignal): Promise<Report> {
  const end = new Date();
  const start = new Date(end.getTime() - hours * 3600_000);
  const providers = new Set(providerName.split(',').map(name => name.trim()).filter(Boolean));
  const provider = encodeURIComponent(providerName);
  // 日志接口按名称模糊查找，不能传入逗号分隔的渠道列表。按主渠道查找后排除同名前缀的其他渠道。
  const logs = new URLSearchParams({
    provider: providerName.split(',')[0], success: 'false', page_size: '10',
    start_time: start.toISOString(), end_time: end.toISOString(),
  });
  const [stats, usage, trend, keys, failures] = await Promise.all([
    readStats<Stats & { stats?: Stats }>(`stats?hours=${hours}`, signal),
    readStats<{ data: UsageEntry[] }>(`stats/usage_analysis?provider=${provider}&hours=${hours}`, signal),
    readStats<Trend>(`stats/model_trend?provider=${provider}&hours=${hours}`, signal),
    readStats<{ rankings: KeyRanking[] }>(`channel_key_rankings?provider_name=${provider}&start_datetime=${start.toISOString()}&end_datetime=${end.toISOString()}`, signal),
    readStats<{ items: ErrorEntry[] }>(`logs?${logs}`, signal),
  ]);
  return {
    rate: stats && channelSuccessPercent((stats.stats ?? stats).channel_success_rates ?? [], providers),
    usage: usage?.data,
    trend,
    rankings: keys?.rankings,
    errors: failures?.items?.filter(log => !log.provider || providers.has(log.provider)),
  };
}

function TokenColumns({ row }: { row: TokenUsage }) {
  return <>
    <td data-token="输入">{(row.total_prompt_tokens ?? 0).toLocaleString()}</td>
    <td data-token="输出">{(row.total_completion_tokens ?? 0).toLocaleString()}</td>
    <td data-token="总计">{(row.total_tokens ?? 0).toLocaleString()}</td>
  </>;
}

function ModelUsage({ rows, provider }: { rows: UsageEntry[]; provider: string }) {
  return <div className="ka-table-wrap" tabIndex={0}>
    <table className="ka-usage" aria-label="模型用量明细">
      <thead><tr><th>模型</th><th>请求量</th><th>输入 Token</th><th>输出 Token</th><th>总 Token</th><th>费用</th></tr></thead>
      <tbody>{rows.map((row, i) => <tr key={i}>
        <th scope="row">{row.model || '—'}{row.provider && row.provider !== provider && <small>{row.provider}</small>}</th>
        <td data-requests="">{row.request_count.toLocaleString()}</td>
        <TokenColumns row={row} />
        <td>{row.total_cost > 0 ? formatCost(row.total_cost) : '—'}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

function KeyHealth({ rows }: { rows: KeyRanking[] }) {
  return <div className="ka-table-wrap" tabIndex={0}>
    <table className="ka-usage" aria-label="上游 Key 用量与健康度">
      <thead><tr><th>上游 Key</th><th>成功 / 请求</th><th>成功率</th><th>输入 Token</th><th>输出 Token</th><th>总 Token</th></tr></thead>
      <tbody>{rows.map((row, i) => <tr key={i}>
        <th scope="row">{row.api_key ? maskKey(row.api_key) : '—'}</th>
        <td>{row.success_count.toLocaleString()} / {row.total_requests.toLocaleString()}</td>
        <td data-rate={rateTone(row.success_rate * 100)}>{(row.success_rate * 100).toFixed(1)}%</td>
        <TokenColumns row={row} />
      </tr>)}</tbody>
    </table>
  </div>;
}

function ChannelReport({ providerName, hours }: { providerName: string; hours: number }) {
  const [report, setReport] = useState<Report>();
  const [metric, setMetric] = useState<'count' | 'tokens'>('count');
  useEffect(() => {
    const controller = new AbortController();
    loadReport(providerName, hours, controller.signal).then(data => {
      if (!controller.signal.aborted) setReport(data);
    });
    return () => controller.abort();
  }, [providerName, hours]);

  if (!report) return <p className="ka-empty" role="status">正在读取用量…</p>;
  const { rate, usage, trend, rankings, errors } = report;
  const failed = <p className="ka-empty" role="alert">数据读取失败，请刷新重试。</p>;
  if (Object.values(report).every(value => value === undefined)) return failed;
  if (rate === null && usage?.length === 0 && trend?.data?.length === 0 && rankings?.length === 0 && errors?.length === 0) {
    return <p className="ka-empty">所选时段内没有调用记录</p>;
  }
  const rows = metric === 'tokens' ? trend?.tokens_data : trend?.data;
  return <>
    {(rate === undefined || !usage) && <p className="ka-notice" role="alert">部分汇总数据读取失败，请刷新重试。</p>}
    <AnalyticsMetrics upstream rate={rate} requests={usage?.reduce((n, row) => n + row.request_count, 0)}
      tokens={usage?.reduce((n, row) => n + row.total_tokens, 0)} cost={usage?.reduce((n, row) => n + (row.total_cost || 0), 0)} />
    <section>
      <div className="ka-trend-head">
        <h3>时间趋势</h3>
        <div role="group" aria-label="趋势指标">
          <button type="button" aria-pressed={metric === 'count'} onClick={() => setMetric('count')}>请求次数</button>
          <button type="button" aria-pressed={metric === 'tokens'} onClick={() => setMetric('tokens')}>Token</button>
        </div>
      </div>
      {trend ? <AnalyticsTrend rows={rows ?? []} hours={hours} models={trend.models ?? []} /> : failed}
    </section>
    <AnalyticsDetails tabs={[
      { label: '模型用量', count: usage?.length, content: usage ? <ModelUsage rows={usage} provider={providerName.split(',')[0]} /> : failed },
      { label: '上游 Key', count: rankings?.length, content: rankings ? <KeyHealth rows={rankings} /> : failed },
      { label: '最近失败', count: errors?.length, content: errors ? <AnalyticsErrors errors={errors} /> : failed },
    ]} />
  </>;
}

export function ChannelAnalyticsSheet({ open, onOpenChange, providerName }: ChannelAnalyticsSheetProps) {
  const name = providerName.split(',')[0];
  return <AnalyticsSheet open={open} onOpenChange={onOpenChange} title="渠道分析" description={<span title={name}>{name}</span>}>
    {hours => providerName && <ChannelReport key={providerName} providerName={providerName} hours={hours} />}
  </AnalyticsSheet>;
}
