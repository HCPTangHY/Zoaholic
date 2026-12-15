import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Menu from '@radix-ui/react-dropdown-menu';
import {
  AlertCircle, AlertTriangle, ArrowDown, ArrowUp, ArrowUpDown, AudioLines, Cable, Check,
  ChevronDown, ChevronRight, Copy, FileCode2, FileText, Focus, Folder, Info, KeyRound,
  Loader2, MoreHorizontal, Package, RefreshCw, RotateCcw, ScanLine, Search, ShieldCheck,
  SlidersHorizontal, Trash2, Upload, Workflow, X,
} from 'lucide-react';
import { ProviderLogo } from '../components/ProviderLogos';
import { fmtErr, toastError, toastSuccess } from '../components/Toast';
import { apiFetch } from '../lib/api';
import { PlaneUnion } from './channels/components/PlaneUnion';
import {
  actionFailure, emptyFilters, facets, orders, pluginEntry, pluginList, stages, statuses,
  type Filters, type Order, type Plugin, type Status,
} from './plugins/catalog';
import './plugins/Plugins.css';

type Operation = 'enable' | 'disable' | 'reload';
type Panel = { type: 'info' | 'upload' } | { type: 'uninstall'; name: string };
type SystemStatus = { initialized: boolean; loader?: { plugin_dirs?: string[] } };
type Registered = { plugin_name: string; balance_enrichers?: unknown[] };
const endpoint = (name: string) => `/v1/plugins/${encodeURIComponent(name)}`;

async function request(url: string, options?: RequestInit) {
  const response = await apiFetch(url, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(fmtErr(data || {}, `请求失败（HTTP ${response.status}）`));
  return data;
}

async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); toastSuccess('已复制'); }
  catch { toastError('无法访问剪贴板，请手动复制'); }
}

function More({ label, children, disabled }: { label: string; children: ReactNode; disabled?: boolean }) {
  return <Menu.Root>
    <Menu.Trigger className="pl-icon" aria-label={label} title="更多操作" disabled={disabled}><MoreHorizontal /></Menu.Trigger>
    <Menu.Portal>
      <Menu.Content className="pl-menu" align="end" sideOffset={4} collisionPadding={8}
        onCloseAutoFocus={event => { if (document.querySelector('.pl-dialog')) event.preventDefault(); }}>
        {children}
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>;
}

function PluginIcon({ p }: { p: Plugin }) {
  if (p.error) return <span className="pl-chip pl-bad"><AlertTriangle /></span>;
  if (/^(claude|deepseek|gemini|oai|openai)_/i.test(p.name)) {
    return <span className="pl-logo" aria-hidden="true"><ProviderLogo name={p.name} engine={p.name.startsWith('oai_') ? 'openai' : ''} /></span>;
  }
  const Icon = p.types.includes('渠道扩展') ? Cable : p.active.includes('密钥入站') ? ShieldCheck
    : p.name.includes('file') ? FileText : p.name.includes('stream') ? AudioLines
    : p.name.includes('image') ? Focus : p.params.length ? SlidersHorizontal : Package;
  return <span className="pl-chip"><Icon /></span>;
}

const paramTypes = { select: '选项', 'multi-select': '多选', text: '文本', textarea: '多行文本', number: '数字', toggle: '开关' };
function PluginDetails({ p, summary }: { p: Plugin; summary: string }) {
  const { config, error } = p;
  const example = typeof config?.example === 'string' ? config.example : JSON.stringify(config?.example, null, 2);
  const copyButton = (text: string) => <button className="pl-link" onClick={() => copy(text)}><Copy />复制</button>;
  return <div className="pl-details">
    <div className="pl-mobile-meta">{summary}</div>
    {error && <div className="pl-error"><div className="pl-heading"><h3>加载失败</h3>{copyButton(error)}</div><pre>{error}</pre></div>}
    {p.description && <p>{p.description}</p>}
    {p.active.length > 0 && <section>
      <h3>作用阶段</h3>
      <div className="pl-track" role="img" aria-label={p.active.join('、')}>
        {stages.map(([key, label]) => <span key={key} data-active={p.active.includes(label) || undefined}><i />{label}</span>)}
      </div>
    </section>}
    {(p.params.length > 0 || p.hint) && <section>
      <h3>参数说明 <small>只读</small></h3>
      {p.params.length > 0 && <div className="pl-params">
        <div><span>参数</span><span>类型</span><span>默认值</span><span>说明</span></div>
        {p.params.map(param => {
          const options = Array.isArray(param.options) ? param.options.map(o => o.value || '默认').join(' / ') : '';
          const limits = param.min != null && param.max != null ? `${param.min}–${param.max}` : '';
          return <div key={param.key}>
            <code>{param.key}</code><span>{paramTypes[param.type] || param.type}</span>
            <code>{param.default == null || param.default === '' ? '—' : String(param.default)}</code>
            <span>{[param.label, options || param.description || limits].filter(Boolean).join(' · ')}</span>
          </div>;
        })}
      </div>}
      {p.hint && <p className="pl-note">{p.hint}</p>}
    </section>}
    {config && <section>
      <div className="pl-heading"><h3>渠道配置 {config.title && <small>{config.title}</small>}</h3>{example && copyButton(example)}</div>
      <code>{config.key} · {config.type || 'json'}</code>
      {config.description && <p className="pl-note">{config.description}</p>}
      {example && <pre>{example}</pre>}
    </section>}
    <div className="pl-facts">
      <section>
        <h3>扩展点与依赖</h3>
        <dl>
          <dt>扩展点</dt><dd>{p.extensions.length ? p.extensions.map(name => <code key={name}>{name}</code>) : '未声明'}</dd>
          <dt>依赖</dt><dd>{p.dependencies.join('、') || '无'}</dd>
          <dt>分类</dt><dd>{p.metadata?.category || p.types.join('、')}</dd>
          {!!p.tags.length && <><dt>标签</dt><dd>{p.tags.join(' · ')}</dd></>}
        </dl>
      </section>
      <section>
        <h3>文件与加载信息</h3>
        <dl>
          <dt>作者</dt><dd>{p.author || '—'}</dd>
          <dt>来源</dt><dd>{p.source || '—'}</dd>
          <dt>路径</dt><dd><code>{p.path || '—'}</code></dd>
          <dt>加载时间</dt><dd>{p.loaded ? new Date(p.loaded).toLocaleString() : '—'}</dd>
          <dt>状态</dt><dd>{p.status}</dd>
        </dl>
      </section>
    </div>
  </div>;
}

function PluginRow({ p, open, toggle, busy, perform, uninstall }: {
  p: Plugin; open: boolean; toggle: () => void; busy: boolean;
  perform: (op: Operation) => void; uninstall: () => void;
}) {
  const entryPoint = p.source === 'entry_point';
  const version = p.version && p.version !== 'unknown' ? `v${p.version.replace(/^v/, '')}` : '';
  const label = p.error ? '加载失败' : p.labels.join(' · ');
  const summary = [version, label].filter(Boolean).join(' · ');
  const StageIcon = p.error ? AlertCircle : p.active.length > 1 ? Workflow : p.active.includes('密钥入站') ? KeyRound
    : p.active.includes('响应拦截') ? ArrowDown : p.active.length ? ArrowUp : p.types.includes('渠道扩展') ? Cable : Package;
  const description = p.error || p.description || p.metadata?.category || p.types.join(' · ');
  const header = <>
    <button className="pl-open" aria-expanded={open} aria-label={`${open ? '收起' : '展开'} ${p.name}`} onClick={toggle}
      onKeyDown={event => { if (open && event.key === 'Escape') toggle(); }}>
      <span className="pl-identity" data-plane-active={open || undefined}>
        {open ? <ChevronDown /> : <ChevronRight />}<PluginIcon p={p} />
        <span className="pl-text">
          <span className="pl-title"><strong title={p.name}>{p.name}</strong>{version && <code>{version}</code>}</span>
          {!open && <><span className="pl-description" title={description}>{description}</span><span className="pl-mobile-meta">{summary}</span></>}
        </span>
      </span>
      <span className="pl-stages" title={label}><StageIcon /><span>{label}</span></span>
    </button>
    {busy ? <Loader2 role="status" aria-label="操作中" className="animate-spin" />
      : p.error ? <button className="pl-retry" disabled={entryPoint} onClick={() => perform('reload')}><RotateCcw />重试</button>
      : <button className="plane-switch" role="switch" aria-checked={p.enabled} aria-label={`全局启用 ${p.name}`}
          disabled={entryPoint && !p.enabled} title={p.enabled ? '禁用并保留文件' : '启用插件'}
          onClick={() => perform(p.enabled ? 'disable' : 'enable')}><span /></button>}
    <More label={`${p.name} 的更多操作`} disabled={busy}>
      {!entryPoint && <Menu.Item onSelect={() => perform('reload')}><RotateCcw />{p.error ? '重试加载' : p.enabled ? '重新加载' : '加载并启用'}</Menu.Item>}
      <Menu.Item onSelect={() => copy(p.name)}><Copy />复制名称</Menu.Item>
      {p.path && <Menu.Item onSelect={() => copy(p.path!)}><Folder />复制路径</Menu.Item>}
      {!entryPoint && <><Menu.Separator /><Menu.Item className="pl-bad" onSelect={uninstall}><Trash2 />卸载插件</Menu.Item></>}
    </More>
  </>;
  return <PlaneUnion className={`pl-row${open ? ' pl-expanded' : ''}${p.error ? ' pl-failed' : !p.enabled ? ' pl-off' : ''}`} header={header}>
    {open && <PluginDetails p={p} summary={summary} />}
  </PlaneUnion>;
}

function PluginDialog({ panel, plugins, close, refresh }: {
  panel: Panel; plugins: Plugin[]; close: () => void; refresh: () => Promise<void>;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [adminPassword, setAdminPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [system, setSystem] = useState<SystemStatus>();
  const uploading = panel.type === 'upload';
  const info = panel.type === 'info';
  useEffect(() => {
    if (!info) return;
    const controller = new AbortController();
    request('/v1/plugins/status', { signal: controller.signal }).then(setSystem).catch(e => {
      if (!controller.signal.aborted) setError(e.message);
    });
    return () => controller.abort();
  }, [info]);

  function selectFile(files: FileList) {
    const candidate = files[0];
    const problem = files.length !== 1 || !/\.(py|zip)$/.test(candidate.name) ? '请选择一个 .py 或 .zip 文件。'
      : !candidate.size || candidate.size > 16 * 1024 * 1024 ? '文件不能为空，大小不得超过 16 MiB。' : '';
    setError(problem);
    setFile(problem ? null : candidate);
    setAdminPassword('');
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting || !adminPassword || info || (uploading && !file)) return;
    setSubmitting(true);
    setError('');
    try {
      if (panel.type === 'uninstall') {
        const result = await request(endpoint(panel.name), {
          method: 'DELETE', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ admin_password: adminPassword }),
        });
        const failure = actionFailure(result);
        if (failure) throw new Error(failure);
        toastSuccess(`已卸载 ${panel.name}`);
      } else if (file) {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('admin_password', adminPassword);
        const result = await request('/v1/plugins/upload', { method: 'POST', body: fd });
        const failure = actionFailure(result);
        if (failure) throw new Error(failure);
        toastSuccess(`已上传并加载 ${result.plugin?.name || file.name}`);
      }
      close();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败');
      setAdminPassword('');
      setSubmitting(false);
    }
  }

  return <Dialog.Root open onOpenChange={open => { if (!open && !submitting) close(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="pl-overlay" />
      <Dialog.Content className="pl-dialog">
        <div className="pl-heading"><Dialog.Title>{info ? '插件系统信息' : uploading ? '上传插件' : '卸载插件'}</Dialog.Title>
          <Dialog.Close className="pl-icon" disabled={submitting} aria-label="关闭"><X /></Dialog.Close></div>
        {info ? <>
          {system ? <dl><dt>初始化状态</dt><dd>{system.initialized ? '已初始化' : '未初始化'}</dd>
            <dt>插件目录</dt><dd>{system.loader?.plugin_dirs?.join('、') || '—'}</dd>
            <dt>插件数量</dt><dd>{plugins.length}</dd></dl> : !error && <p>正在读取插件系统信息…</p>}
          <Dialog.Description>全局开关控制插件是否加载。禁用会保留文件，服务重启后可能重新加载。参数由渠道和密钥分别设置。</Dialog.Description>
        </> : <form onSubmit={submit}>
          {uploading && <>
            <input hidden type="file" ref={picker} accept=".py,.zip" disabled={submitting}
              onChange={e => { if (e.target.files?.length) selectFile(e.target.files); e.target.value = ''; }} />
            <button type="button" className="pl-drop" disabled={submitting} onClick={() => picker.current?.click()}
              onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (!submitting) selectFile(e.dataTransfer.files); }}>
              {file ? <FileCode2 /> : <Upload />}<strong>{file?.name || '点击选择或拖入插件文件'}</strong>
              <small>{file ? `${(file.size / 1024).toFixed(1)} KiB · 点击重新选择` : '.py 或 .zip，最大 16 MiB'}</small>
            </button>
          </>}
          <Dialog.Description>{panel.type === 'uninstall' ? `确定卸载并删除插件 “${panel.name}” 的文件吗？如需保留文件，请使用禁用开关。`
            : '上传后将覆盖同名文件并在服务进程中运行插件。请确认来源可信。'}</Dialog.Description>
          <label htmlFor="plugin-admin-password">管理员密码</label>
          <input id="plugin-admin-password" type="password" autoComplete="current-password" required disabled={submitting}
            placeholder="请输入管理员登录密码" value={adminPassword} onChange={e => setAdminPassword(e.target.value)} />
          <div className="pl-buttons"><Dialog.Close type="button" disabled={submitting}>取消</Dialog.Close>
            <button type="submit" className={uploading ? 'pl-primary' : 'pl-delete'} disabled={submitting || !adminPassword || (uploading && !file)}>
              {submitting ? '正在处理…' : uploading ? '上传并加载' : '确认卸载'}
            </button></div>
        </form>}
        {error && <p role="alert" className="pl-bad">{error}</p>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

export default function Plugins() {
  const [entries, setEntries] = useState<Plugin[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string[]>([]);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<Status>('全部');
  const [order, setOrder] = useState<Order>('默认排序');
  const [expanded, setExpanded] = useState<string[]>([]);
  const [filtering, setFiltering] = useState(false);
  const [filters, setFilters] = useState(emptyFilters);
  const search = useRef<HTMLInputElement>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const latest = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    latest.current?.abort();
    const controller = new AbortController();
    latest.current = controller;
    const { signal } = controller;
    try {
      // 拦截器接口补充余额能力。该接口不可用时仍可管理未注册和加载失败的插件。
      const [list, registry] = await Promise.all([
        request('/v1/plugins', { signal }),
        request('/v1/plugins/interceptors', { signal }).catch(() => null),
      ]);
      if (signal.aborted) return;
      if (!Array.isArray(list.plugins)) throw new Error('插件列表格式错误');
      const registered: Registered[] = registry?.interceptor_plugins || [];
      const balance = new Set(registered.filter(p => p.balance_enrichers?.length).map(p => p.plugin_name));
      const next: Plugin[] = list.plugins.map((p: Parameters<typeof pluginEntry>[0]) => pluginEntry(p, balance.has(p.name)));
      setEntries(next);
      setExpanded(prev => prev.filter(name => next.some(p => p.name === name)));
      setLoadError('');
    } catch (e) {
      if (!signal.aborted) setLoadError(e instanceof Error ? e.message : '加载插件列表失败');
    } finally {
      if (!signal.aborted) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const shortcut = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,[contenteditable],[role=dialog],[role=menu]')) return;
      event.preventDefault(); search.current?.focus();
    };
    document.addEventListener('keydown', shortcut);
    return () => { latest.current?.abort(); document.removeEventListener('keydown', shortcut); };
  }, [refresh]);

  const plugins = entries || [];
  const enabled = plugins.filter(p => p.status === '已启用').length;
  const errors = plugins.filter(p => p.status === '异常').length;
  const { rows, counts } = pluginList(plugins, query, filters, status, order);
  const filterCount = Object.values(filters).flat().length;
  const scanning = busy.includes('');
  function clear(next: Status) {
    setFilters(emptyFilters); setQuery(''); setStatus(next); setFiltering(false);
  }
  async function perform(name: string, op: Operation | 'scan') {
    if (scanning || busy.includes(name)) return;
    setBusy(prev => [...prev, name]);
    try {
      const data = await request(op === 'scan' ? '/v1/plugins/load-all' : `${endpoint(name)}/${op}`, { method: 'POST' });
      const failure = actionFailure(data);
      if (failure) toastError(failure);
      else toastSuccess(({ scan: '已重新扫描并加载插件', enable: `已启用 ${name}`, disable: `已禁用 ${name}，文件已保留`, reload: `已重载 ${name}` })[op]);
    } catch (e) { toastError(e); }
    finally {
      // 即使重载返回错误，原插件也可能已卸载，仍需重新读取实际状态。
      await refresh();
      setBusy(prev => prev.filter(item => item !== name));
    }
  }

  const tools = <>
    <div className="pl-search"><Search />
      <input ref={search} type="search" value={query} aria-label="搜索插件" placeholder="搜索插件名称、描述、参数…"
        onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setQuery(''); }} />
      {query ? <button className="pl-icon" aria-label="清除搜索" onClick={() => { setQuery(''); search.current?.focus(); }}><X /></button> : <kbd>/</kbd>}
    </div>
    <button ref={filterButton} className="pl-filter" data-plane-active={filtering || undefined} aria-expanded={filtering}
      aria-controls={filtering ? 'plugin-filters' : undefined} onClick={() => setFiltering(!filtering)}>
      <SlidersHorizontal />筛选<ChevronDown />{!!filterCount && <b>{filterCount}</b>}
    </button>
  </>;
  const tabs = <>
    {statuses.map(s => <button key={s} aria-pressed={status === s} data-plane-active={status === s || undefined} onClick={() => setStatus(s)}>
      {s}<span className={s === '异常' && counts[s] ? 'pl-bad' : ''}>{counts[s]}</span>
    </button>)}
    <Menu.Root>
      <Menu.Trigger className="pl-sort" aria-label={`插件排序，${order}`}><ArrowUpDown /><span>{order}</span><ChevronDown /></Menu.Trigger>
      <Menu.Portal><Menu.Content className="pl-menu" align="end" sideOffset={4} collisionPadding={8}>
        {orders.map(value => <Menu.Item key={value} onSelect={() => setOrder(value)}>{order === value ? <Check /> : <ArrowUpDown />}{value}</Menu.Item>)}
      </Menu.Content></Menu.Portal>
    </Menu.Root>
  </>;
  return <div className="plugins-page">
    <header className="pl-header">
      <div><h1 className="hidden md:block">插件管理</h1>
        <div className="pl-summary">{entries ? <span>已启用 <b>{enabled}</b> / {plugins.length}</span> : <span>插件列表</span>}
          {!!errors && <button className="pl-bad" onClick={() => clear('异常')}><AlertCircle />{errors} 个异常</button>}
        </div>
      </div>
      <div className="pl-actions">
        <button className="pl-icon" aria-label="刷新列表" title="刷新列表" disabled={refreshing || scanning} onClick={() => { setRefreshing(true); void refresh(); }}>
          <RefreshCw className={refreshing || scanning ? 'animate-spin' : ''} />
        </button>
        <button className="pl-primary" aria-label="上传插件" disabled={!!busy.length} onClick={() => setPanel({ type: 'upload' })}><Upload /><span>上传<span>插件</span></span></button>
        <More label="更多操作">
          <Menu.Item disabled={!!busy.length} onSelect={() => perform('', 'scan')}><ScanLine />重新扫描并加载</Menu.Item>
          <Menu.Item onSelect={() => setPanel({ type: 'info' })}><Info />插件系统信息</Menu.Item>
        </More>
      </div>
    </header>
    <PlaneUnion className="pl-tools" header={tools} notch={filtering && filterCount ? 22 : 0}>
      {filtering && <div id="plugin-filters" className="pl-filters" onKeyDown={e => {
        if (e.key === 'Escape') { setFiltering(false); filterButton.current?.focus(); }
      }}>
        {(Object.keys(facets) as (keyof Filters)[]).map(group => <div key={group} role="group" aria-label={group}>
          <span>{group}</span><div>{['全部', ...facets[group]].map((item, index) => {
            const current = filters[group];
            const selected = index ? current.includes(item) : !current.length;
            return <button key={item} aria-pressed={selected} onClick={() => setFilters({ ...filters,
              [group]: !index ? [] : selected ? current.filter(value => value !== item) : [...current, item],
            })}>{item}</button>;
          })}</div>
        </div>)}
        <div className="pl-filter-footer">符合条件的插件共 {rows.length} 个<button className="pl-link" onClick={() => setFilters(emptyFilters)}><RotateCcw />重置筛选</button></div>
      </div>}
    </PlaneUnion>
    {loadError && <div role="alert" className="pl-bad">{entries ? '刷新失败，仍显示上次结果。' : '加载失败。'}{loadError}
      <button className="pl-link" onClick={refresh}>重试</button></div>}
    <PlaneUnion className="pl-table" header={tabs} animate>
      <div className="pl-columns"><span>插件名称<span>作用阶段 / 能力</span></span><span>全局启用</span><span>操作</span></div>
      {!entries ? !loadError && <div className="pl-empty" role="status"><Loader2 className="animate-spin" />正在加载插件…</div>
        : !rows.length ? <div className="pl-empty"><Package />{plugins.length ? '没有符合条件的插件' : '尚未安装插件'}
          {!!plugins.length && <button className="pl-link" onClick={() => clear('全部')}>清除搜索与筛选</button>}
        </div> : rows.map(p => <PluginRow key={p.name} p={p} open={expanded.includes(p.name)} busy={scanning || busy.includes(p.name)}
          toggle={() => setExpanded(prev => prev.includes(p.name) ? prev.filter(name => name !== p.name) : [...prev, p.name])}
          perform={op => perform(p.name, op)} uninstall={() => setPanel({ type: 'uninstall', name: p.name })} />)}
    </PlaneUnion>
    {panel && <PluginDialog panel={panel} plugins={plugins} refresh={refresh} close={() => setPanel(null)} />}
  </div>;
}
