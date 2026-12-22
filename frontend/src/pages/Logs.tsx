import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowDown, ChevronDown, ChevronRight, Clock, FileText, Flag, Globe, KeyRound, RefreshCw,
  RotateCcw, Search, Server, SlidersHorizontal, X, Zap } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { PlaneUnion } from './channels/components/PlaneUnion';
import { PayloadView, RetryPath } from './logs/PayloadView';
import { appendLogs, emptyFilters, keyLabel, metrics, pageSize, searchParams, statusClass, statuses, type Filters, type LogEntry } from './logs/records';
import './logs/Logs.css';

const presets = [[1, '1 小时'], [6, '6 小时'], [24, '24 小时'], [72, '3 天'], [168, '7 天']] as const;
const number = new Intl.NumberFormat('zh-CN');
const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const day = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit' });
const seconds = (value?: number | null) => value == null || value < 0 ? '—' : `${value.toFixed(2)} s`;
const keyName = (log: LogEntry) => log.api_key_name || log.api_key_prefix || '—';
const channel = (log: LogEntry) => [log.provider || log.provider_id || '未知渠道', keyLabel(log.provider_key_index)].filter(Boolean).join(' · ');

function LogDetails({ detailLog }: { detailLog: LogEntry }) {
  const m = metrics(detailLog);
  const expiry = detailLog.raw_data_expires_at;
  const facts = [
    ['日志 ID', String(detailLog.id)], ['请求时间', new Date(detailLog.timestamp).toLocaleString('zh-CN')],
    ['请求路径', detailLog.endpoint], ['客户端 IP', detailLog.client_ip],
    ['渠道', channel(detailLog)], ['渠道 ID', detailLog.provider_id], ['调用方密钥', keyName(detailLog)], ['分组', detailLog.api_key_group],
    ['输入', `${number.format(m.input)}（未命中 ${number.format(m.uncached)}）`], ['输出', number.format(m.output), 'lg-output'],
    ['缓存命中', [number.format(m.cached), m.hitRate].filter(Boolean).join(' · '), m.cached ? 'lg-hit' : undefined],
    ['缓存写入', number.format(detailLog.cache_creation_tokens ?? 0)],
    ['总耗时 / 首响', `${seconds(detailLog.process_time)} / ${seconds(detailLog.first_response_time)}`], ['输出速度', m.speed, m.speedClass],
    ['总 Token', number.format(detailLog.total_tokens ?? (m.input + m.output))], ['费用', m.cost, m.cost === '—' ? undefined : 'lg-fee'],
  ];
  return <>
    <dl className="lg-facts">{facts.map(([label, value, tone]) => <div key={label}><dt>{label}</dt><dd className={tone ?? undefined}>{value || '—'}</dd></div>)}</dl>
    {detailLog.retry_path && <RetryPath log={detailLog} />}
    {expiry && <p className="lg-note">原始数据过期时间 {new Date(expiry).toLocaleString('zh-CN')}</p>}
    <PayloadView log={detailLog} />
  </>;
}

async function readLog<T>(url: string, signal: AbortSignal): Promise<T> {
  const res = await apiFetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const LogRow = memo(function LogRow({ log }: { log: LogEntry }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<LogEntry>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open || detail || failed) return;
    const controller = new AbortController();
    const { signal } = controller;
    readLog<LogEntry>(`/v1/logs/${log.id}`, signal).then(data => {
      if (!signal.aborted) setDetail(data);
    }).catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [log.id, open, detail, failed]);

  const date = new Date(log.timestamp);
  const m = metrics(log);
  const model = log.model || '未知模型';
  const key = [keyName(log), log.api_key_group].filter(Boolean).join(' · ');
  const status = log.success ? '成功' : '失败';
  const header = <button className="lg-grid lg-open" aria-expanded={open} aria-controls={open ? `log-${log.id}` : undefined}
    onClick={() => { setOpen(!open); setFailed(false); }}>
    <span className="lg-identity" data-plane-active={open || undefined}>
      {open ? <ChevronDown /> : <ChevronRight />}
      <span className={statusClass(log.success, log.status_code)} title={status}><span className="sr-only">{status}</span>{log.status_code || status}</span>
      <span className="lg-model">
        <span><strong title={model}>{model}</strong>
          {log.is_flagged && <Flag aria-label="已标记" />}
          {m.retries > 0 && <span className="lg-count" title={`重试 ${m.retries} 次`}><RotateCcw aria-label="重试" />{m.retries}</span>}
        </span>
        <small title={channel(log)}>{channel(log)}</small>
      </span>
    </span>
    <span className="lg-time" title={date.toLocaleString('zh-CN')}>{time.format(date)}<small>{day.format(date)}</small></span>
    <span className="lg-key" title={key}>
      <span><KeyRound aria-hidden="true" />{key}</span>
      <small title={log.client_ip || ''}><Globe aria-hidden="true" />{log.client_ip || '—'}</small>
    </span>
    <span className="lg-tokens" title={`输入 ${m.input}，缓存命中 ${m.cached}，写入 ${log.cache_creation_tokens || 0}，输出 ${m.output}`}>
      <span>{number.format(m.input)} → <span className="lg-output">{number.format(m.output)}</span></span>
      <small className={m.cached ? 'lg-hit' : undefined}>{m.cached ? `命中 ${number.format(m.cached)} ${m.hitRate}` : `总计 ${number.format(log.total_tokens ?? (m.input + m.output))}`}</small>
    </span>
    <span className="lg-duration"><Clock aria-hidden="true" />{seconds(log.process_time)}<small>首响 {seconds(log.first_response_time)}</small></span>
    <span className="lg-cost" title={`输入 $${log.prompt_price ?? 0}/M · 输出 $${log.completion_price ?? 0}/M`}>
      <span className={m.speedClass}>{m.speed !== '—' && <Zap aria-hidden="true" />}{m.speed}</span>
      <small className={m.cost === '—' ? undefined : 'lg-fee'}>{m.cost}</small>
    </span>
  </button>;
  return <PlaneUnion className={`lg-row${open ? ' lg-expanded' : ''}`} header={header}>
    {open && <div id={`log-${log.id}`} className="lg-details">
      {detail ? <LogDetails detailLog={detail} /> : failed ? <div className="lg-error" role="alert">详情加载失败
        <button onClick={() => setFailed(false)}><RefreshCw />重试</button></div> : <p role="status">正在加载详情…</p>}
    </div>}
  </PlaneUnion>;
});

type Query = { params: string | null; page: number };
type Result = { items: LogEntry[]; total: number; request: Query; error?: boolean; more?: boolean };

export default function Logs() {
  const [filters, setFilters] = useState(emptyFilters);
  const [showFilters, setShowFilters] = useState(false);
  const [query, setQuery] = useState<Query>(() => ({ params: searchParams(emptyFilters), page: 1 }));
  const [result, setResult] = useState<Result>();
  const search = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const debounce = useRef<number>();
  const invalid = query.params === null;
  const loading = !invalid && query !== result?.request;
  const failed = !loading && result?.error;
  const items = result?.items || [];
  const count = [filters.provider.trim(), filters.api_key.trim(), filters.hours || filters.start || filters.end].filter(Boolean).length;
  const active = count > 0 || !!filters.model.trim() || filters.status !== '全部';

  function update(patch: Partial<Filters>, delay = false) {
    const next = { ...filters, ...patch };
    setFilters(next);
    window.clearTimeout(debounce.current);
    const submit = () => {
      setResult(undefined);
      setQuery({ params: searchParams(next), page: 1 });
    };
    if (delay) debounce.current = window.setTimeout(submit, 500);
    else submit();
  }
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      if (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,[contenteditable],[role=dialog],[role=menu]')) return;
      event.preventDefault();
      search.current?.focus();
    }
    document.addEventListener('keydown', shortcut);
    return () => { window.clearTimeout(debounce.current); document.removeEventListener('keydown', shortcut); };
  }, []);
  useEffect(() => {
    if (query.params === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    readLog<Pick<Result, 'items' | 'total'>>(`/v1/logs?${query.params}&page=${query.page}`, signal).then(data => {
      if (signal.aborted) return;
      if (!Array.isArray(data.items) || !Number.isFinite(data.total)) throw new Error('无效的日志列表');
      setResult(prev => ({ request: query, items: appendLogs(prev?.items ?? [], data.items),
        total: data.items.length ? data.total : prev?.total ?? data.total,
        more: data.items.length > 0 && query.page * pageSize < data.total }));
    }).catch(() => {
      if (!signal.aborted) setResult(prev => ({ request: query, items: prev?.items ?? [], total: prev?.total ?? 0, error: true }));
    });
    return () => controller.abort();
  }, [query]);

  const loadMore = useCallback(() => {
    // 手动点击和滚动通知可能同时到达，只允许当前页前进一次。
    setQuery(current => current === query ? { ...current, page: current.page + 1 } : current);
  }, [query]);

  useEffect(() => {
    const button = moreButton.current;
    if (!button || loading || !result?.more || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadMore();
    }, { root: button.closest('main'), rootMargin: '0px 0px 300px 0px' });
    observer.observe(button);
    return () => observer.disconnect();
  }, [loadMore, loading, result?.more]);

  function field(name: 'model' | 'provider' | 'api_key', label: string, Icon: typeof Search) {
    return <div className="lg-search"><Icon />
      <input type="search" aria-label={label} placeholder={label} autoComplete="off" ref={name === 'model' ? search : undefined}
        value={filters[name]} onChange={event => update({ [name]: event.target.value }, !!event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') update({}); }} />
      {filters[name] ? <button aria-label={`清除${label}`} onClick={event => {
        event.currentTarget.parentElement?.querySelector('input')?.focus(); update({ [name]: '' });
      }}><X /></button> : name === 'model' && <kbd>/</kbd>}
    </div>;
  }
  const tools = <>
    {field('model', '搜索模型名称', Search)}
    <button ref={trigger} className="lg-filter" aria-expanded={showFilters} aria-controls={showFilters ? 'log-filters' : undefined}
      data-plane-active={showFilters || undefined} onClick={() => setShowFilters(!showFilters)}>
      <SlidersHorizontal />筛选<ChevronDown />{!!count && <b>{count}</b>}
    </button>
  </>;
  const tabs = <>
    {statuses.map(status => <button key={status} data-plane-active={status === filters.status || undefined} aria-pressed={status === filters.status}
      onClick={() => { if (status !== filters.status) update({ status }); }}>{status}</button>)}
    <span className="lg-sort">按时间倒序<ArrowDown /></span>
  </>;
  return <div className="logs-page">
    <header className="lg-header">
      <div><h1 className="hidden md:block">系统日志</h1>
        <div className="lg-summary" aria-live="polite">
          {result && (!failed || items.length > 0) ? <span>共 <b>{number.format(result.total)}</b> 条{items.length < result.total && ` · 已显示 ${items.length} 条`}</span>
            : loading ? '正在查询…' : '请求日志'}
        </div>
      </div>
      <div>{active && <button className="lg-clear" onClick={() => update(emptyFilters)}><RotateCcw />清除条件</button>}
        <button className="lg-refresh" disabled={loading || invalid} onClick={() => update({})}>
          <RefreshCw className={loading ? 'animate-spin' : ''} />刷新</button></div>
    </header>
    <PlaneUnion className="lg-tools" header={tools} notch={showFilters && count ? 22 : 0}>
      {showFilters && <div className="lg-filters" id="log-filters" onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); setShowFilters(false); trigger.current?.focus(); }
      }}>
        <div className="lg-pair">{field('provider', '渠道名称或 ID（含重试）', Server)}{field('api_key', '密钥名称或分组', KeyRound)}</div>
        <div className="lg-range" role="group" aria-label="最近时间"><span>最近</span>
          {presets.map(([hours, label]) => <button key={hours} aria-pressed={filters.hours === hours}
            onClick={() => update({ hours: hours === filters.hours ? 0 : hours, start: '', end: '' })}>{label}</button>)}
          <button className="lg-reset" disabled={!count} onClick={() => update({ provider: '', api_key: '', hours: 0, start: '', end: '' })}>
            <RotateCcw />重置筛选</button>
        </div>
        <div className="lg-pair">{(['start', 'end'] as const).map(key => <label key={key}>{key === 'start' ? '开始时间' : '结束时间'}
          <input type="datetime-local" value={filters[key]} aria-invalid={invalid} onChange={event => update({ [key]: event.target.value, hours: 0 })} />
        </label>)}</div>
      </div>}
    </PlaneUnion>
    <PlaneUnion className="lg-table" header={tabs} animate>
      <div className="lg-grid lg-columns" aria-hidden="true"><span>状态 · 模型 / 渠道</span><span>时间</span><span className="lg-key">密钥 / IP</span>
        <span>输入 → 输出</span><span>耗时</span><span className="lg-cost">速度 / 费用</span></div>
      <div aria-busy={loading}>
        {items.map(log => <LogRow key={log.id} log={log} />)}
        {invalid ? <div role="alert" className="lg-error"><AlertCircle />开始时间不能晚于结束时间
          <button onClick={() => update({ start: '', end: '' })}>清除时间</button></div>
          : failed ? <div role="alert" className="lg-error"><AlertCircle />{items.length ? '后续记录加载失败' : '日志加载失败'}
            <button onClick={() => setQuery({ ...query })}><RefreshCw />重试</button></div>
          : !items.length ? loading ? <div className="lg-skeleton" aria-hidden="true">{Array.from({ length: 6 }, (_, i) => <div key={i} />)}</div>
            : <div className="lg-empty"><FileText />{active ? '没有符合条件的日志' : '暂无请求日志'}
              {active && <button onClick={() => update(emptyFilters)}>清除条件</button>}</div>
          : result && (loading || result.more) ? <button ref={moreButton} className="lg-more" disabled={loading} onClick={loadMore}>
            <ChevronDown />{loading ? '正在加载…' : `加载更多（${items.length} / ${number.format(result.total)}）`}</button>
          : <p className="lg-note text-center" role="status">已加载全部日志</p>}
      </div>
    </PlaneUnion>
  </div>;
}
