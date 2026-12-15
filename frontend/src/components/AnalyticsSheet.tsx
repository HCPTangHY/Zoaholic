import { useState, type ReactNode } from 'react';
import { RefreshCw, X } from 'lucide-react';
import * as Dialog from '@radix-ui/react-dialog';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatDateTime, formatTokens, formatTrendTick, rateTone } from '../lib/analytics';
import { PlaneUnion } from '../pages/channels/components/PlaneUnion';
import { formatCost, TIME_RANGES } from '../pages/dashboard/model';
import './AnalyticsSheet.css';

interface AnalyticsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  minHours?: number;
  children: (hours: number) => ReactNode;
}

export function AnalyticsSheet({ open, onOpenChange, title, description, minHours = 1, children }: AnalyticsSheetProps) {
  const [hours, setHours] = useState(24);
  const [revision, setRevision] = useState(0);
  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal>
      <Dialog.Overlay className="ka-overlay" />
      <Dialog.Content className="ka-sheet">
        <header>
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Description>{description}</Dialog.Description>
          <Dialog.Close aria-label="关闭分析"><X /></Dialog.Close>
        </header>
        <PlaneUnion className="ka-plane" animate header={<>
          <div className="ka-tabs" role="group" aria-label="统计时段">
            {TIME_RANGES.filter(range => range.hours >= minHours).map(range => (
              <button type="button" key={range.hours} data-plane-active={range.hours === hours} aria-pressed={range.hours === hours}
                onClick={() => setHours(range.hours)}>{range.label}</button>
            ))}
          </div>
          <button type="button" className="ka-refresh" aria-label="刷新分析" onClick={() => setRevision(n => n + 1)}><RefreshCw /></button>
        </>}>
          <div className="ka-scroll" tabIndex={0} key={`${hours}-${revision}`}>
            {open && children(hours)}
          </div>
        </PlaneUnion>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

interface MetricsProps {
  requests?: number;
  rate?: number | null;
  tokens?: number;
  cost?: number;
  upstream?: boolean;
}

export function AnalyticsMetrics({ requests, rate, tokens, cost, upstream }: MetricsProps) {
  return <dl className="ka-metrics">
    <div><dt>请求总量</dt><dd>{requests?.toLocaleString() ?? '—'}</dd></div>
    <div><dt>{upstream ? '上游成功率' : '成功率'}</dt><dd data-rate={rateTone(rate)}>{rate == null ? '—' : `${rate.toFixed(upstream ? 1 : 2)}%`}</dd></div>
    <div><dt>Token 总量</dt><dd title={tokens?.toLocaleString()}>{tokens == null ? '—' : formatTokens(tokens)}</dd></div>
    <div><dt>总费用</dt><dd>{cost == null ? '—' : formatCost(cost)}</dd></div>
  </dl>;
}

const colors = ['var(--cp-accent)', 'var(--cp-ok)', 'var(--ka-amber)', 'var(--ka-violet)', '#1595a8', '#cb5687', '#86a439', '#cb6656'];
const axis = { stroke: 'var(--cp-muted)', axisLine: false, tickLine: false, fontSize: 12 };

// 渠道按模型分线，共用一个纵轴。Key 和 IP 的请求量与 Token 分别使用左右轴。
export function AnalyticsTrend({ rows, hours, models }: { rows: object[]; hours: number; models?: string[] }) {
  if (!rows.length || models?.length === 0) return <p className="ka-empty">暂无趋势数据</p>;
  const series = models ?? ['请求量', 'Token'];
  return <>
    <div className="ka-trend">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={rows} margin={{ top: 8, right: models ? 12 : 0, left: 0, bottom: 0 }}>
          <CartesianGrid stroke="var(--cp-subtle)" vertical={false} />
          <XAxis {...axis} dataKey={models ? 'hour' : 'timestamp'} minTickGap={24} tickMargin={8}
            tickFormatter={value => formatTrendTick(String(value), hours)} />
          <YAxis {...axis} allowDecimals={false} width={48} tickFormatter={formatTokens} />
          {!models && <YAxis {...axis} yAxisId={1} orientation="right" width={48} tickFormatter={formatTokens} />}
          <Tooltip labelFormatter={value => hours > 48 ? formatTrendTick(String(value), hours) : formatDateTime(String(value))}
            formatter={value => Number(value).toLocaleString()}
            contentStyle={{ background: 'var(--cp-paper)', border: '1px solid var(--cp-line)', borderRadius: 'var(--ctrl-r)', fontSize: 12 }} />
          {series.map((name, i) => <Line key={name} name={name} yAxisId={models ? 0 : i}
            dataKey={models ? name : i === 0 ? 'requests' : 'tokens'} stroke={colors[i % colors.length]}
            type="monotone" strokeWidth={2} dot={rows.length === 1} activeDot={{ r: 3 }} connectNulls isAnimationActive={false} />)}
        </LineChart>
      </ResponsiveContainer>
    </div>
    <div className="ka-legend">
      {series.map((name, i) => <span key={name}><i style={{ background: colors[i % colors.length] }} />{name}</span>)}
    </div>
  </>;
}

interface DetailTab {
  label: string;
  count?: number;
  content: ReactNode;
}

export function AnalyticsDetails({ tabs }: { tabs: DetailTab[] }) {
  const [selected, setSelected] = useState(0);
  const active = tabs[selected];
  return <PlaneUnion className="ka-details" animate header={
    <div className="ka-tabs" role="group" aria-label="分析明细">
      {tabs.map(({ label, count }, i) => <button type="button" key={label} aria-pressed={selected === i}
        data-plane-active={selected === i} onClick={() => setSelected(i)}>
        {label}{count != null && <span>{count}</span>}
      </button>)}
    </div>
  }>
    {active.count === 0 ? <p className="ka-empty">暂无{active.label}记录</p> : active.content}
  </PlaneUnion>;
}

export interface ErrorEntry {
  timestamp?: string | null;
  model?: string | null;
  status_code?: number | null;
  provider?: string | null;
}

export function AnalyticsErrors({ errors }: { errors: ErrorEntry[] }) {
  return <div className="ka-errors">
    {errors.map((entry, i) => <div key={i}>
      <b>{entry.status_code ?? '—'}</b><span>{entry.model || '—'}</span><span>{entry.provider || '—'}</span><time>{formatDateTime(entry.timestamp)}</time>
    </div>)}
  </div>;
}
