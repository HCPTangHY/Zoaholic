import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ChevronDown, CircleAlert, Pause, Play, RefreshCw, RotateCcw, Save, Search, Settings2, SlidersHorizontal, Terminal, X } from 'lucide-react';
import { useAuthStore } from '../store/authStore';
import { apiFetch } from '../lib/api';
import { PlaneUnion } from './channels/components/PlaneUnion';
import './BackendLogs.css';

const LEVELS = [
  ['', '全部'], ['DEBUG', '调试'], ['INFO', '信息'], ['WARNING', '警告'], ['ERROR', '错误'], ['CRITICAL', '严重'],
] as const;
const POLL_INTERVAL_MS = 3000;
const DEFAULT_SIZE = 200;
const PAGE_SIZES = [50, 100, 200, 400, 800];
const BUFFER_SIZES = [200, 400, 800, 1200, 2000, 5000];
const LOGGER_LIMIT = 12;
const timestamp = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

type Level = (typeof LEVELS)[number][0];
interface BackendLogEntry {
  id: number;
  captured_at: string;
  stream: 'stdout' | 'stderr';
  level?: Level | null;
  logger_name?: string | null;
  source: 'stream' | 'logger';
  message: string;
}

interface BackendLogsResponse {
  items: BackendLogEntry[];
  total: number;
  max_id: number;
  buffer_size: number;
}

type Result = { query: string; revision: number; data?: BackendLogsResponse; error?: string };
type Settings = { page: number; buffer?: number };

function sizeSetting(value: unknown, min: number, max: number) {
  const size = Number.parseInt(String(value), 10);
  return Number.isFinite(size) ? Math.max(min, Math.min(max, size)) : undefined;
}

async function checkResponse(response: Response) {
  if (response.ok) return;
  const problem = await response.json().catch(() => null);
  throw new Error(problem?.detail || `请求失败（HTTP ${response.status}）`);
}

function SizeField({ label, options, value, disabled, onChange }: {
  label: string; options: number[]; value: number; disabled: boolean; onChange: (size: number) => void;
}) {
  return <label>{label}
    <span className="bl-select">
      <select disabled={disabled} value={value} onChange={event => onChange(Number(event.target.value))}>
        {!options.includes(value) && <option value={value}>{value} 行</option>}
        {options.map(size => <option key={size} value={size}>{size} 行</option>)}
      </select>
      <ChevronDown />
    </span>
  </label>;
}

const LogRows = memo(function LogRows({ items, selectLogger }: {
  items: BackendLogEntry[]; selectLogger: (name: string) => void;
}) {
  return <>{items.map(item => {
    const date = new Date(item.captured_at);
    const logger = item.logger_name?.trim();
    return <div key={item.id} className="bl-grid bl-row">
      <time dateTime={item.captured_at} title={`ID ${item.id}`}>{Number.isNaN(date.getTime()) ? item.captured_at : timestamp.format(date)}</time>
      <span className="bl-level" data-level={item.level}>{item.level || 'STREAM'}</span>
      <span className="bl-stream">{item.stream}</span>
      {logger ? <button className="bl-source" title={`筛选记录器 ${logger}`} onClick={() => selectLogger(logger)}>{logger}</button>
        : <span className="bl-source">{item.source === 'logger' ? 'logger' : '原始输出'}</span>}
      <div className="bl-message">{item.message}</div>
    </div>;
  })}</>;
});

export default function BackendLogs() {
  const token = useAuthStore(state => state.token);
  const [panel, setPanel] = useState<'loggers' | 'config' | null>(null);
  const [settings, setSettings] = useState<Settings>();
  const [saving, setSaving] = useState(false);
  const [configError, setConfigError] = useState('');
  const [configMessage, setConfigMessage] = useState('');
  const [search, setSearch] = useState('');
  const [level, setLevel] = useState<Level>('');
  const [stream, setStream] = useState('');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [logger, setLogger] = useState('');
  const [loggers, setLoggers] = useState<string[]>([]);
  const [loggerSearch, setLoggerSearch] = useState('');
  const [allLoggers, setAllLoggers] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<Result>();
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const trigger = useRef<HTMLButtonElement | null>(null);

  const pageSize = settings?.page ?? DEFAULT_SIZE;
  const params = new URLSearchParams({ limit: String(pageSize) });
  const keyword = search.trim();
  if (keyword) params.set('search', keyword);
  if (stream) params.set('stream', stream);
  if (level) params.set('level', level);
  if (errorsOnly) params.set('level_group', 'errors');
  if (logger) params.set('logger_name', logger);
  const query = params.toString();
  const current = result?.query === query ? result : undefined;
  const data = current?.data;
  const loading = current?.revision !== revision;
  const bufferSize = settings?.buffer ?? result?.data?.buffer_size ?? DEFAULT_SIZE;
  const active = !!(search || level || stream || errorsOnly || logger);
  const ready = !!settings;

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function loadSettings() {
      try {
        const response = await apiFetch('/v1/api_config', { signal });
        await checkResponse(response);
        const config = await response.json();
        const prefs = config.api_config?.preferences ?? config.preferences ?? {};
        if (!signal.aborted) setSettings({
          page: sizeSetting(prefs.backend_logs_page_size, 1, 2000) ?? DEFAULT_SIZE,
          buffer: sizeSetting(prefs.backend_log_buffer_size, 50, 50000),
        });
      } catch {
        if (signal.aborted) return;
        setSettings({ page: DEFAULT_SIZE });
        setConfigError('未能读取配置，当前使用默认显示行数。');
      }
    }
    void loadSettings();
    return () => controller.abort();
  }, [token]);

  useEffect(() => {
    if (!token || !ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const response = await apiFetch(`/v1/backend_logs?${query}`, { signal });
        await checkResponse(response);
        const snapshot: BackendLogsResponse = await response.json();
        if (signal.aborted) return;
        setResult({ query, revision, data: snapshot });
        // 按记录器筛选时保留上次的选项，方便直接切换到其他记录器。
        if (!logger) {
          const names = new Set(snapshot.items.map(item => item.logger_name?.trim() || ''));
          names.delete('');
          setLoggers([...names].sort((a, b) => a.localeCompare(b, 'zh-CN')));
        }
      } catch (error) {
        if (signal.aborted) return;
        setResult(previous => ({ query, revision, data: previous?.query === query ? previous.data : undefined,
          error: error instanceof Error ? error.message : '获取后台日志失败' }));
      }
    }
    const timer = window.setTimeout(load, keyword ? 200 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [token, ready, query, revision, logger, keyword]);

  // 上次请求结束后才开始计时。暂停不发起额外请求，手动刷新仍然有效。
  useEffect(() => {
    if (!autoRefresh || !token || loading) return;
    const timer = window.setTimeout(() => setRevision(n => n + 1), POLL_INTERVAL_MS);
    return () => window.clearTimeout(timer);
  }, [autoRefresh, token, loading, current]);

  useLayoutEffect(() => {
    follow.current = true;
  }, [query]);

  useLayoutEffect(() => {
    const el = scroller.current!;
    const sync = () => { if (follow.current) el.scrollTop = el.scrollHeight; };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, [data]);

  function refresh() {
    follow.current = true;
    setRevision(n => n + 1);
  }

  function changeSettings(next: Settings) {
    setConfigError('');
    setConfigMessage('');
    setSettings(next);
  }

  async function saveSettings() {
    if (!token || !ready || saving) return;
    setSaving(true);
    setConfigError('');
    setConfigMessage('');
    try {
      const response = await apiFetch('/v1/api_config/update', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferences: { backend_logs_page_size: pageSize, backend_log_buffer_size: bufferSize } }),
      });
      await checkResponse(response);
      setConfigMessage('显示配置已保存到服务端');
      setRevision(n => n + 1);
    } catch (error) {
      setConfigError(error instanceof Error ? error.message : '保存显示配置失败');
    } finally {
      setSaving(false);
    }
  }

  function clearFilters() {
    setLevel(''); setErrorsOnly(false); setStream(''); setSearch(''); setLogger('');
    setLoggerSearch(''); setAllLoggers(false);
  }

  const loggerKeyword = loggerSearch.trim().toLowerCase();
  const matches = loggers.filter(name => name.toLowerCase().includes(loggerKeyword));
  const tools = <>
    <div className="bl-search">
      <Search /><input type="search" aria-label="搜索日志内容" placeholder="搜索日志内容" value={search} onChange={event => setSearch(event.target.value)} />
      {search && <button aria-label="清空搜索" onClick={() => setSearch('')}><X /></button>}
    </div>
    <label className="bl-select">
      <select aria-label="输出流" value={stream} onChange={event => setStream(event.target.value)}>
        <option value="">全部输出</option><option value="stdout">stdout</option><option value="stderr">stderr</option>
      </select><ChevronDown />
    </label>
    <button className="bl-errors" aria-pressed={errorsOnly} title="仅显示 ERROR 和 CRITICAL" onClick={() => {
      if (!errorsOnly && level !== 'ERROR' && level !== 'CRITICAL') setLevel('');
      setErrorsOnly(!errorsOnly);
    }}><CircleAlert />仅错误</button>
    <button className="bl-filter" aria-expanded={panel === 'loggers'} data-plane-active={panel === 'loggers'}
      title={logger ? `当前记录器 ${logger}` : '筛选记录器'} onClick={event => {
        trigger.current = event.currentTarget;
        setPanel(panel === 'loggers' ? null : 'loggers');
      }}><SlidersHorizontal />记录器{logger && <span>{logger}</span>}<ChevronDown /></button>
    <button className="bl-config" aria-expanded={panel === 'config'} data-plane-active={panel === 'config'} onClick={event => {
      trigger.current = event.currentTarget;
      setPanel(panel === 'config' ? null : 'config');
    }}><Settings2 />显示配置</button>
  </>;
  const levels = <div className="bl-levels" role="group" aria-label="日志级别">
    {LEVELS.map(([key, label]) => <button key={key} title={key || '全部级别'} data-level={key} data-plane-active={level === key}
      aria-pressed={level === key} onClick={() => {
        setLevel(key);
        if (key && key !== 'ERROR' && key !== 'CRITICAL') setErrorsOnly(false);
      }}><span>{key || label}</span><span>{label}</span></button>)}
  </div>;

  return <div className="bl-page">
    <header className="bl-header">
      <div>
        <h1 className="hidden md:block">后台日志</h1>
        <p>{data ? <>显示 <b>{data.items.length}</b> 行，共匹配 <b>{data.total}</b> 行</> : loading ? '正在读取日志…' : '未能获取日志'}</p>
      </div>
      <div className="bl-actions">
        {active && <button className="bl-clear" title="清除条件" aria-label="清除条件" onClick={clearFilters}><RotateCcw /><span>清除条件</span></button>}
        <button className="bl-auto" aria-pressed={autoRefresh} title={autoRefresh ? '暂停自动刷新' : '恢复自动刷新'}
          onClick={() => setAutoRefresh(value => !value)}>
          {autoRefresh ? <Pause /> : <Play />}{autoRefresh ? '自动刷新中' : '已暂停'}
        </button>
        <button className="bl-refresh" title="立即刷新" aria-label="立即刷新" disabled={loading} onClick={refresh}>
          <RefreshCw className={loading ? 'animate-spin' : ''} /><span>刷新</span>
        </button>
      </div>
    </header>
    <PlaneUnion className="bl-tools" header={tools}>
      {panel && <div className="bl-panel" onKeyDown={event => {
        if (event.key === 'Escape') { setPanel(null); trigger.current?.focus(); }
      }}>
        {panel === 'loggers' ? <>
          <div className="bl-logger-tools">
            <div className="bl-search"><Search /><input type="search" placeholder="搜索记录器名称" aria-label="搜索记录器名称"
              value={loggerSearch} onChange={event => { setLoggerSearch(event.target.value); setAllLoggers(false); }} /></div>
            {matches.length > LOGGER_LIMIT && <button className="bl-expand" aria-expanded={allLoggers}
              onClick={() => setAllLoggers(!allLoggers)}>{allLoggers ? '收起' : `展开全部 (${matches.length})`}<ChevronDown /></button>}
          </div>
          <div className="bl-loggers" role="group" aria-label="记录器">
            <button aria-pressed={!logger} onClick={() => setLogger('')}>全部记录器</button>
            {(allLoggers ? matches : matches.slice(0, LOGGER_LIMIT)).map(name => <button key={name} aria-pressed={name === logger}
              onClick={() => setLogger(name)}>{name}</button>)}
            {!matches.length && <span>{loggerSearch ? '没有匹配的记录器' : '当前日志没有记录器'}</span>}
          </div>
        </> : <>
          <div className="bl-settings">
            <SizeField label="每页显示" value={pageSize} options={PAGE_SIZES} disabled={!ready || saving}
              onChange={page => changeSettings({ page, buffer: bufferSize })} />
            <SizeField label="后端保留" value={bufferSize} options={BUFFER_SIZES} disabled={!ready || saving}
              onChange={buffer => changeSettings({ page: pageSize, buffer })} />
            <button className="bl-save" disabled={!ready || saving} onClick={saveSettings}>
              {saving ? <RefreshCw className="animate-spin" /> : <Save />}保存配置
            </button>
          </div>
          <p>保存后对所有管理员生效。{bufferSize < pageSize && <strong>后端保留行数小于每页显示行数，最多只能显示 {bufferSize} 行。</strong>}</p>
          {configError && <p role="alert">{configError}</p>}
          {configMessage && <p role="status">{configMessage}</p>}
        </>}
      </div>}
    </PlaneUnion>
    <PlaneUnion className="bl-table" header={levels} animate>
      {current?.error && <div className="bl-warning" role="alert"><CircleAlert />{current.error}
        <button disabled={loading} onClick={refresh}>重试</button></div>}
      <div className="bl-grid bl-columns" aria-hidden="true">
        <span>时间</span><span>级别</span><span>输出流</span><span>记录器</span><span>日志内容</span>
      </div>
      <div ref={scroller} tabIndex={0} role="region" aria-label="后台日志内容" className="bl-scroll" onScroll={event => {
        const el = event.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}>
        {data?.items.length ? <LogRows items={data.items} selectLogger={setLogger} />
          : loading ? <div className="bl-skeleton" aria-hidden="true">{Array.from({ length: 5 }, (_, i) => <div key={i} />)}</div>
          : !current?.error && <div className="bl-empty"><Terminal />{active ? '没有符合条件的日志' : '暂无后台日志'}
            {active && <button onClick={clearFilters}>清除条件</button>}</div>}
      </div>
      <footer className="bl-footer">
        <span>后端保留 {data?.buffer_size ?? '—'} 行</span><span>最新 ID {data?.max_id ?? '—'}</span>
        <button className="bl-bottom" title="滚动到底部" aria-label="滚动到底部" disabled={!data?.items.length}
          onClick={() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; follow.current = true; }}>
          <ArrowDown /><span>滚动到底部</span>
        </button>
      </footer>
    </PlaneUnion>
  </div>;
}
