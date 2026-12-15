import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import * as Dialog from '@radix-ui/react-dialog';
import {
  BarChart3, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Copy, Files,
  GitBranch, KeyRound, Layers, MoreHorizontal, Pencil, Plus, RefreshCw, Search, ShieldCheck,
  SlidersHorizontal, Trash2, Wallet, X,
} from 'lucide-react';
import { toastError, toastSuccess } from '../../components/Toast';
import { PlaneSelect } from '../../components/PlaneSelect';
import { PlaneUnion } from '../channels/components/PlaneUnion';
import { emptyFilter, filterRows, keyRows, statuses, type EditorPage, type KeyRow, type KeySource } from './keyRows';
import type { ApiKeyData, QuotaDisplayItem } from '../Admin';
import './KeyList.css';

type Props = KeySource & {
  loading: boolean;
  configUnavailable: boolean;
  reload: () => Promise<void>;
  edit: (index?: number | null, source?: ApiKeyData | null, parent?: string, page?: EditorPage) => void;
  toggle: (index: number) => Promise<void>;
  remove: (index: number) => Promise<void>;
  clear: () => Promise<void>;
  credit: (api: string) => void;
  usage: (key: ApiKeyData) => void;
  branch: (key: ApiKeyData) => void;
};
type Confirmation = { kind: 'toggle' | 'delete'; row: KeyRow } | { kind: 'clear' };

function formatAmount(value: number, metric: string) {
  if (metric === 'cost') return `$${value.toFixed(2)}`;
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}
function quotaLine(item: QuotaDisplayItem) {
  return `${item.groupLabel} · ${item.label} · 剩余 ${formatAmount(item.remaining, item.metric)} / ${formatAmount(item.limit, item.metric)}`;
}
function Actions({ name, children, disabled }: { name: string; children: ReactNode; disabled: boolean }) {
  return <Menu.Root>
    <Menu.Trigger className="ak-icon" aria-label={`${name}更多操作`} disabled={disabled}><MoreHorizontal /></Menu.Trigger>
    <Menu.Portal><Menu.Content align="end" sideOffset={4} collisionPadding={8} className="ak-menu"
      onCloseAutoFocus={e => { if (document.querySelector('[role=dialog][data-state=open]')) e.preventDefault(); }}>
      {children}
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}
async function copyKey(key: string) {
  try { await navigator.clipboard.writeText(key); toastSuccess('已复制密钥'); }
  catch { toastError('无法访问剪贴板，请在编辑面板中手动复制'); }
}

export function KeyList(props: Props) {
  const { keys, states, stateUnavailable, effective, quota, loading, reload, edit, credit, branch, usage } = props;
  const [filters, setFilters] = useState(emptyFilter);
  const [showFilters, setShowFilters] = useState(false);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [detail, setDetail] = useState('');
  const [pending, setPending] = useState<Confirmation | null>(null);
  const [typed, setTyped] = useState('');
  const [saving, setSaving] = useState(false);
  const busy = loading || saving || props.configUnavailable;
  const search = useRef<HTMLInputElement>(null);
  const rows = useMemo(() => keyRows({ keys, states, stateUnavailable, effective, quota }), [keys, states, stateUnavailable, effective, quota]);
  const { visible, counts, matched, searching } = filterRows(rows, filters, collapsed);
  const groups = [...new Set(rows.flatMap(r => r.groups))].sort();
  const roles = [...new Set(rows.map(r => r.role))].sort();
  const parents = rows.filter(r => r.hasChildren);
  const folded = !!parents.length && parents.every(r => collapsed.has(r.id));
  const filterCount = [filters.group, filters.role, filters.tier].filter(Boolean).length;
  const normal = rows.filter(r => r.status === '正常').length;
  const attention = rows.filter(r => r.status === '需关注').length;
  const target = pending && pending.kind !== 'clear' ? pending.row : null;
  const disabling = target?.key.enabled !== false;
  const operation = pending?.kind === 'clear' ? '清空全部密钥' : pending?.kind === 'delete' ? '删除密钥' : disabling ? '禁用密钥' : '启用密钥';
  const clearFilters = () => { setFilters(emptyFilter); setShowFilters(false); };
  const closeConfirm = () => { setPending(null); setTyped(''); };
  const descendants = target?.hasChildren ? rows.slice(target.position + 1).findIndex(r => r.depth <= target.depth) : 0;
  const affected = descendants < 0 && target ? rows.length - target.position - 1 : descendants;
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      if (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,.ps-trigger,[contenteditable],[role=dialog],[role=menu],[role=listbox]')) return;
      event.preventDefault(); search.current?.focus();
    };
    document.addEventListener('keydown', shortcut);
    return () => document.removeEventListener('keydown', shortcut);
  }, []);

  async function confirmAction() {
    if (!pending || busy) return;
    setSaving(true);
    try {
      if (pending.kind === 'clear') {
        if (parents.length || typed !== '清空全部') return;
        await props.clear();
      } else {
        const { row } = pending;
        if (keys[row.index] !== row.key) { toastError('密钥列表已变化，请重新选择'); return; }
        if (pending.kind === 'delete') await props.remove(row.index);
        else await props.toggle(row.index);
      }
    } finally { closeConfirm(); setSaving(false); }
  }
  function collapse(id: string) {
    const next = new Set(collapsed);
    if (next.has(id)) next.delete(id); else next.add(id);
    setCollapsed(next);
  }
  const tools = <>
    <div className="ak-search"><Search />
      <input type="search" ref={search} aria-label="搜索密钥" placeholder="搜索名称、密钥尾号、分组或模型…" value={filters.query}
        onChange={e => setFilters({ ...filters, query: e.target.value })} onKeyDown={e => { if (e.key === 'Escape') setFilters({ ...filters, query: '' }); }} />
      {filters.query ? <button aria-label="清除搜索" className="ak-icon" onClick={() => { setFilters({ ...filters, query: '' }); search.current?.focus(); }}><X /></button> : <kbd>/</kbd>}
    </div>
    <button className="ak-filter" aria-expanded={showFilters} data-plane-active={showFilters || undefined} onClick={() => setShowFilters(!showFilters)}>
      <SlidersHorizontal />筛选{filterCount > 0 && <b>{filterCount}</b>}<ChevronDown />
    </button>
  </>;
  const tabs = <>
    {statuses.map(status => <button key={status} data-plane-active={status === filters.status || undefined} aria-pressed={status === filters.status}
      onClick={() => setFilters({ ...filters, status })}>{status}<span data-warn={status === '需关注' && counts[status] > 0 || undefined}>{counts[status]}</span></button>)}
    {parents.length > 0 && !searching && <button className="ak-fold" aria-label={folded ? '展开全部下级' : '收起全部下级'}
      onClick={() => setCollapsed(new Set(folded ? [] : parents.map(p => p.id)))}>
      {folded ? <ChevronsUpDown /> : <ChevronsDownUp />}<span>{folded ? '展开全部' : '收起全部'}</span>
    </button>}
  </>;
  function renderRow(row: KeyRow) {
    const { key, id, name, summary, index, depth, hasChildren, reason } = row;
    const context = !matched.has(id);
    const expanded = detail === id;
    const group = row.groups.join('、') || '无分组授权';
    const Icon = row.role === 'admin' ? ShieldCheck : hasChildren ? Layers : KeyRound;
    const openEditor = (page: EditorPage = '基础') => edit(index, null, '', page);
    return <div key={id} className="ak-entry" data-context={context || undefined} data-off={key.enabled === false || undefined} data-child={!!depth || undefined}>
      <div className="ak-row" style={{ '--depth': Math.min(depth, 5) } as CSSProperties}>
        <div className="ak-name">
          {hasChildren && !searching ? <button className="ak-tree" aria-expanded={!collapsed.has(id)} aria-label={`${collapsed.has(id) ? '展开' : '收起'}${name}的下级`} onClick={() => collapse(id)}>
            {collapsed.has(id) ? <ChevronRight /> : <ChevronDown />}</button> : <span className="ak-indent" />}
          <span className="ak-symbol" data-role={row.role}><Icon /></span>
          <div className="ak-id">
            <button className="ak-label" title={`${name} · 编辑`} disabled={busy} onClick={() => openEditor()}>{name}</button>
            <div><code>{row.masked}</code><button aria-label={`复制${name}的密钥`} title="复制密钥" onClick={() => copyKey(key.api)}><Copy /></button>
              {context ? <small>上级</small> : row.byok && <small>BYOK</small>}</div>
          </div>
        </div>
        <button className="ak-scope" disabled={busy} title={`${group} · ${row.models.join('、') || '无模型授权'}`} onClick={() => openEditor('权限')}>
          <span>{group}</span><small>{row.modelLabel}</small>
        </button>
        <button className="ak-quota" aria-expanded={expanded} aria-label={`${name}的配额明细`} title={summary ? quotaLine(summary.item) : '查看配额明细'}
          data-level={summary && summary.fraction <= .2 ? summary.fraction ? 'low' : 'none' : undefined}
          onClick={() => setDetail(expanded ? '' : id)}>
          {summary ? <><span><b>{summary.percent}</b><small>{summary.item.label}</small></span>
            <i><i style={{ width: `${100 * summary.fraction}%` }} /></i></> : <span>{stateUnavailable ? '读取失败' : row.items.length ? '已配置' : '无配额记录'}</span>}
        </button>
        <div className="ak-status" data-status={row.status} title={row.blockedBy ? `受上级「${row.blockedBy}」限制` : reason || '运行正常'}>
          <span>{reason || '正常'}</span><small>{row.role === 'admin' ? '管理员' : row.role === 'user' ? '普通用户' : row.role}</small>
        </div>
        <button className="plane-switch" aria-label={`启用${name}`} role="switch" aria-checked={key.enabled !== false} disabled={busy}
          title="只控制本级开关，上级权限和配额仍然生效" onClick={() => setPending({ kind: 'toggle', row })}><span /></button>
        <div className="ak-row-actions">
          <button className="ak-icon ak-stat" title="用量分析" aria-label={`${name}用量分析`} onClick={() => usage(key)}><BarChart3 /></button>
          <Actions name={name} disabled={busy}>
            <Menu.Item onSelect={() => openEditor()}><Pencil />编辑密钥</Menu.Item>
            <Menu.Item disabled={!key.id} onSelect={() => edit(null, null, key.id)}><GitBranch />创建子密钥</Menu.Item>
            <Menu.Item onSelect={() => edit(null, key)}><Files />复制为新密钥</Menu.Item>
            <Menu.Separator />
            <Menu.Item onSelect={() => openEditor('配额')}><SlidersHorizontal />配置额度</Menu.Item>
            <Menu.Item onSelect={() => credit(key.api)}><Wallet />添加额度</Menu.Item>
            <Menu.Item onSelect={() => usage(key)}><BarChart3 />用量分析</Menu.Item>
            <Menu.Item disabled={!key.id} onSelect={() => branch(key)}><Layers />用量汇总</Menu.Item>
            <Menu.Separator />
            <Menu.Item className="ak-danger" disabled={hasChildren} onSelect={() => setPending({ kind: 'delete', row })}><Trash2 />{hasChildren ? '有下级，无法删除' : '删除密钥'}</Menu.Item>
          </Actions>
        </div>
      </div>
      {expanded && <div className="ak-details">
        <div><strong>配额明细</strong><button onClick={() => openEditor('配额')} disabled={busy}>配置额度<ChevronRight /></button></div>
        {row.items.length ? row.items.map((item, i) => <p key={i}>{quotaLine(item)}</p>) : <p>{stateUnavailable ? '配额读取失败，请刷新重试。' : '当前没有运行时配额记录。'}</p>}
        <small>{row.parent && `上级为「${row.parent}」。`}列表显示本级剩余比例最低的一项。{row.parent && '调用同时受上级限制。'}</small>
        {row.state?.created_at && <small>创建于 {row.state.created_at}</small>}
      </div>}
    </div>;
  }

  return <div className="ak-page">
    <header><div><h1 className="hidden md:block">API 密钥管理</h1>
      <div className="ak-total"><span>正常 <b>{normal}</b> / {keys.length}</span>{attention > 0 && <button onClick={() => setFilters({ ...emptyFilter, status: '需关注' })}>{attention} 个需关注</button>}</div>
    </div><div className="ak-actions">
      <button className="ak-icon" aria-label="刷新密钥" disabled={loading || saving} onClick={reload}><RefreshCw className={loading ? 'animate-spin' : ''} /></button>
      <button className="ak-main" disabled={busy} onClick={() => edit()}><Plus />新增<span>密钥</span></button>
      <Actions name="页面" disabled={busy}>
        <Menu.Item className="ak-danger" disabled={!keys.length || !!parents.length} onSelect={() => setPending({ kind: 'clear' })}>
          <Trash2 />清空全部密钥
        </Menu.Item>
        {!!parents.length && <Menu.Label className="ak-hint">请先迁移或删除下级密钥</Menu.Label>}
      </Actions>
    </div></header>
    <PlaneUnion header={tools} className="ak-tools">
      {showFilters && <div className="ak-options">
        <label>分组<PlaneSelect label="分组" searchable value={filters.group} options={[{ value: '', label: '全部分组' }, ...groups]}
          onChange={group => setFilters({ ...filters, group })} /></label>
        <label>角色<PlaneSelect label="角色" searchable={roles.length > 8} value={filters.role} options={[{ value: '', label: '全部角色' }, ...roles]}
          onChange={role => setFilters({ ...filters, role })} /></label>
        <label>类型<PlaneSelect label="类型" value={filters.tier} onChange={tier => setFilters({ ...filters, tier })} options={[
          { value: '', label: '全部密钥' }, { value: 'root', label: '顶层密钥' },
          { value: 'child', label: '子密钥' }, { value: 'byok', label: 'BYOK 模板' },
        ]} /></label>
        <button onClick={() => setFilters(emptyFilter)}>重置筛选</button>
      </div>}
    </PlaneUnion>
    {props.configUnavailable && <p role="alert" className="ak-error">未能读取完整配置，已暂停修改。请刷新密钥列表。</p>}
    <PlaneUnion className="ak-table" header={tabs} animate>
      <div className="ak-columns"><span>名称 / 密钥</span><span>分组 / 模型</span><span>剩余额度</span><span>状态 / 角色</span><span>本级启用</span><span>操作</span></div>
      {visible.map(renderRow)}
      {!visible.length && !props.configUnavailable && <div className="ak-empty">{loading ? '正在加载密钥…' : searching ? <>没有符合条件的密钥<button onClick={clearFilters}>清除搜索与筛选</button></> : '暂无密钥'}</div>}
    </PlaneUnion>
    <Dialog.Root open={!!pending} onOpenChange={open => { if (!open && !saving) closeConfirm(); }}>
      <Dialog.Portal><Dialog.Overlay className="ak-overlay" /><Dialog.Content className="ak-confirm">
        <Dialog.Title>{operation}</Dialog.Title>
        <Dialog.Description>{pending?.kind === 'clear' ? `将删除全部 ${keys.length} 个密钥，包括当前隐藏的密钥。此操作无法撤销。`
          : pending?.kind === 'delete' ? `将删除「${target?.name}」。此操作无法撤销。` : `确认${disabling ? '禁用' : '启用'}「${target?.name}」？`}
          {pending?.kind === 'toggle' && disabling && affected > 0 && `同时会阻止 ${affected} 个下级密钥的请求。`}
          {pending?.kind === 'toggle' && !disabling && target?.blockedBy && `上级「${target.blockedBy}」仍处于停用状态。`}</Dialog.Description>
        {pending?.kind === 'clear' && <label>输入“清空全部”确认<input autoComplete="off" value={typed} onChange={e => setTyped(e.target.value)} /></label>}
        <div><Dialog.Close disabled={saving}>取消</Dialog.Close><button className={pending?.kind === 'toggle' && !disabling ? 'ak-main' : 'ak-remove'}
          disabled={busy || (pending?.kind === 'clear' && typed !== '清空全部')} onClick={confirmAction}>{saving ? '处理中…' : operation}</button></div>
      </Dialog.Content></Dialog.Portal>
    </Dialog.Root>
  </div>;
}
