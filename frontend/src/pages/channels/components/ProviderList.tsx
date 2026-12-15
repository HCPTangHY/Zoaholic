import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  ArrowUpDown, BarChart3, Boxes, CheckSquare, ChevronDown, ChevronRight, Edit, Files,
  MoreHorizontal, Play, Puzzle, RotateCcw, Search, SlidersHorizontal, Trash2, X,
} from 'lucide-react';
import { PlaneSelect } from '../../../components/PlaneSelect';
import { ProviderLogo } from '../../../components/ProviderLogos';
import { getProviderWeight } from '../../../lib/virtualModels';
import type { UseChannelsCoreResult } from '../hooks/useChannelsCore';
import type { UseChannelEditorResult } from '../hooks/useChannelEditor';
import { selectedProviderNames } from '../lib/batchProviders';
import { countProviderModels } from '../lib/modelMappings';
import type { ProviderListItem } from '../types';
import { PlaneUnion } from './PlaneUnion';
import { ProviderBatchActions } from './ProviderBatchActions';

type CoreProps = Pick<UseChannelsCoreResult,
  'providers' | 'token' | 'refreshProviders' | 'loading' | 'totalListItemCount' | 'visibleListItemCount' |
  'filterKeyword' | 'filterEngine' | 'setFilterEngine' | 'filterGroup' | 'setFilterGroup' |
  'filterStatus' | 'setFilterStatus' | 'filterHealth' | 'setFilterHealth' | 'statusCounts' | 'keySummaries' |
  'providerOrder' | 'setProviderOrder' | 'availableEngines' | 'availableGroups' | 'hasActiveFilters' |
  'segments' | 'expandedInactiveGroups' | 'toggleInactiveGroup' | 'getMatchedModels' | 'getProviderAnalyticsName'
>;

type EditorProps = Pick<UseChannelEditorResult,
  'setAnalyticsProvider' | 'setAnalyticsOpen' | 'openTestDialog' | 'handleToggleProvider' | 'handleCopyProvider' |
  'openModal' | 'handleDeleteProvider' | 'handleUpdateWeight' | 'buildSubChannelProvider' | 'handleToggleSubChannel' |
  'openSubChannelEdit' | 'handleDeleteSubChannel'
>;

export interface ProviderListProps extends CoreProps, EditorProps {
  setFilterKeyword: (value: string) => void;
  renderMobileVirtualRoutesAccordion: () => ReactNode;
  renderDesktopVirtualRoutesAccordionRows: () => ReactNode;
}

const statuses = [['', '全部渠道'], ['enabled', '已启用'], ['disabled', '已停用']] as const;
type Panel = 'filters' | 'batch' | null;

// 整个数值输入完成后只提交一次，避免逐位保存触发列表重排。
function ProviderWeight({ name, value, onSave }: { name: string; value: number; onSave: (weight: number) => Promise<void> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  return (
    <input type="number" aria-label={`${name} 权重`} value={draft ?? value} disabled={saving}
      onChange={event => setDraft(event.target.value)}
      onKeyDown={event => {
        if (event.key === 'Escape') event.currentTarget.value = String(value);
        if (event.key === 'Escape' || event.key === 'Enter') event.currentTarget.blur();
      }}
      onBlur={async event => {
        const weight = event.currentTarget.valueAsNumber;
        if (!Number.isSafeInteger(weight) || weight === value) { setDraft(null); return; }
        setSaving(true);
        try { await onSave(weight); } finally { setDraft(null); setSaving(false); }
      }}
    />
  );
}

function ProviderKeys({ name, keys, onClick }: {
  name: string; keys: CoreProps['keySummaries'][number]; onClick: () => void;
}) {
  const { available, total, configured, automatic, temporary, byok } = keys;
  const state = !total ? 'neutral' : !available ? 'empty' : available < total ? 'partial' : 'full';
  const label = byok ? 'BYOK' : '未配置';
  const detail = total ? [`可用密钥 ${available} / ${total}`, configured && `配置禁用 ${configured}`,
    automatic && `自动禁用 ${automatic}`, temporary && `冷却 ${temporary}`].filter(Boolean).join(' · ')
    : byok ? '用户自带密钥（BYOK）' : '未配置密钥';
  return <button type="button" className="provider-keys" data-availability={state}
    title={detail} aria-label={`${name} ${detail}`} onClick={onClick}>
    {total ? <><strong>{available}</strong>/<span>{total}</span></> : label}
  </button>;
}

export function ProviderList(props: ProviderListProps) {
  const {
    providers, token, refreshProviders, loading, totalListItemCount, visibleListItemCount,
    filterKeyword, setFilterKeyword, filterEngine, setFilterEngine, filterGroup, setFilterGroup,
    filterHealth, setFilterHealth, filterStatus, setFilterStatus, providerOrder, setProviderOrder,
    availableEngines, availableGroups, hasActiveFilters, statusCounts, keySummaries, segments,
    expandedInactiveGroups, toggleInactiveGroup, getMatchedModels, getProviderAnalyticsName,
    setAnalyticsProvider, setAnalyticsOpen, openTestDialog, handleToggleProvider, handleCopyProvider,
    openModal, handleDeleteProvider, handleUpdateWeight, buildSubChannelProvider, handleToggleSubChannel,
    openSubChannelEdit, handleDeleteSubChannel, renderMobileVirtualRoutesAccordion, renderDesktopVirtualRoutesAccordionRows,
  } = props;
  const search = useRef<HTMLInputElement>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const selecting = panel === 'batch';
  const filtering = panel === 'filters';
  const filterCount = [filterEngine, filterGroup, filterHealth].filter(Boolean).length;
  const visibleNames = useMemo(() => segments.flatMap(segment => segment.type === 'active'
    ? [segment.item.p.provider] : segment.items.map(item => item.p.provider)), [segments]);
  const selectedNames = selectedProviderNames(visibleNames, selected);
  const allSelected = visibleNames.length > 0 && selectedNames.length === visibleNames.length;

  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (!search.current || event.defaultPrevented || event.key !== '/' || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,[contenteditable],[role=dialog],[role=menu],[role=combobox],[role=listbox]')) return;
      if (document.querySelector('[role=dialog][data-state=open],[role=alertdialog],[aria-modal=true]')) return;
      event.preventDefault();
      search.current.focus();
    };
    document.addEventListener('keydown', focusSearch);
    return () => document.removeEventListener('keydown', focusSearch);
  }, []);

  const clearSelection = () => setSelected(new Set());
  const togglePanel = (next: Panel) => {
    setPanel(next === panel ? null : next);
    clearSelection();
  };
  const changeSearch = (value: string) => {
    setFilterKeyword(value);
    clearSelection();
  };
  const clearFilters = () => {
    changeSearch(''); setFilterEngine(''); setFilterGroup(''); setFilterHealth(''); setFilterStatus('');
  };
  const toggleSelected = (name: string) => {
    setSelected(previous => {
      const next = new Set(previous);
      if (next.has(name)) next.delete(name); else next.add(name);
      return next;
    });
  };

  // 桌面与手机共用同一行。筛选、排序只改变显示顺序，操作始终使用原始渠道下标。
  const renderRow = ({ p, idx }: ProviderListItem, subIdx?: number) => {
    const sub = subIdx === undefined ? null : p.sub_channels[subIdx];
    const item = sub ?? p;
    const name = sub ? sub.remark || sub.engine || '子渠道' : p.provider;
    const enabled = item.enabled !== false;
    const engine = item.engine || p.engine || 'openai';
    const groups = Array.isArray(p.groups) ? p.groups : [p.group || 'default'];
    const group = sub ? '继承' : groups.join('、');
    const weight = getProviderWeight(p);
    const models = countProviderModels(item.model ?? item.models);
    const inherited = sub && !Array.isArray(sub.preferences?.enabled_plugins);
    const plugins = ((inherited ? p : item).preferences?.enabled_plugins || []).length;
    const matched = getMatchedModels(item);
    const summary = [engine, !sub && p.remark].filter(Boolean).join(' · ');
    const edit = (tab: 'basic' | 'keys' | 'models' | 'routing' = 'basic') => subIdx === undefined
      ? openModal(p, idx, tab) : openSubChannelEdit(idx, subIdx, tab);
    const test = () => {
      const target = subIdx === undefined ? p : buildSubChannelProvider(idx, subIdx);
      if (target) openTestDialog(target);
    };
    const checked = selecting && !sub && selected.has(p.provider);
    return (
      <div className="provider-entry" key={sub ? `sub-${subIdx}` : 'main'} data-sub={!!sub || undefined}
        data-disabled={!enabled || undefined} data-selected={checked || undefined}>
        <div className="provider-identity">
          {selecting && !sub && <input type="checkbox" aria-label={`选择渠道 ${name}`} checked={checked} disabled={batchBusy} onChange={() => toggleSelected(p.provider)} />}
          {sub ? <span className="provider-elbow" aria-hidden="true" /> : <ProviderLogo name={p.provider} engine={p.engine} baseUrl={p.base_url} />}
          <div className="min-w-0">
            <button type="button" className="provider-name truncate" title={name} onClick={() => edit()}>{name}</button>
            <small className="block truncate" title={summary}>{summary}<span className="provider-compact-group"> · {sub ? `${models} 模型` : group}</span></small>
            {!!matched.length && <small className="provider-hit block truncate" title={matched.join('、')}>{matched.slice(0, 2).join('、')}{matched.length > 2 ? ` +${matched.length - 2}` : ''}</small>}
          </div>
        </div>
        <span className="provider-group truncate" title={group}>{group}</span>
        {sub ? <span className="provider-keys">共享</span> : (
          <ProviderKeys name={name} keys={keySummaries[idx]} onClick={() => edit('keys')} />
        )}
        <div className="provider-features">
          <button type="button" title="模型" aria-label={`${name} 模型 ${models}`} onClick={() => edit('models')}>
            <Boxes /><span>模型</span>{models}
          </button>
          <button type="button" title={inherited ? '继承主渠道插件' : '请求处理流水线'} aria-label={`${name} 插件 ${plugins}`} onClick={() => edit('routing')}>
            <Puzzle /><span>插件</span>{plugins || '–'}
          </button>
        </div>
        <div className="provider-weight">
          <span>权重</span>
          {sub ? sub.preferences?.weight ?? weight : <ProviderWeight name={name} value={weight} onSave={n => handleUpdateWeight(idx, n)} />}
        </div>
        <button type="button" className="provider-toggle plane-switch" role="switch" aria-checked={enabled} aria-label={`${name} 启用状态`}
          title={enabled ? '禁用' : '启用'} onClick={() => subIdx === undefined ? handleToggleProvider(idx) : handleToggleSubChannel(idx, subIdx)}><span /></button>
        <div className="provider-actions">
          {!sub && <button type="button" title="分析" aria-label={`分析 ${name}`} onClick={() => {
            setAnalyticsProvider(getProviderAnalyticsName(p)); setAnalyticsOpen(true);
          }}><BarChart3 /></button>}
          <button type="button" title={sub ? '测试子渠道' : '测试'} aria-label={`测试 ${name}`} onClick={test}><Play /></button>
          <button type="button" title={sub ? '编辑子渠道' : '编辑'} aria-label={`编辑 ${name}`} onClick={() => edit()}><Edit /></button>
          {!sub && <button type="button" className="provider-copy" title="复制为新渠道" aria-label={`复制 ${name} 为新渠道`}
            onClick={() => handleCopyProvider(p)}><Files aria-hidden="true" /></button>}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger title="更多操作" aria-label={`${name} 更多操作`}><MoreHorizontal /></DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content align="end" sideOffset={4} collisionPadding={8} className="provider-menu">
                <DropdownMenu.Item className="provider-delete" onSelect={() => subIdx === undefined ? handleDeleteProvider(idx) : handleDeleteSubChannel(idx, subIdx)}>
                  <Trash2 />{sub ? '删除子渠道' : '删除渠道'}
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </div>
    );
  };
  const renderProvider = (item: ProviderListItem) => (
    <div key={`channel-${item.p.provider}`} className="provider-family">
      {renderRow(item)}
      {item.p.sub_channels?.map((_: unknown, index: number) => renderRow(item, index))}
    </div>
  );

  if (loading) return <div className="provider-message" role="status">加载中…</div>;
  if (!totalListItemCount) return <div className="provider-message">暂无渠道配置</div>;

  const tools = (
    <>
      <div className="provider-search">
        <Search aria-hidden="true" />
        <input ref={search} type="search" aria-label="搜索渠道、备注、模型或路由" placeholder="搜索渠道、备注、模型或路由" value={filterKeyword}
          onChange={event => changeSearch(event.target.value)} />
        {hasActiveFilters && <output aria-label="筛选结果">{visibleListItemCount} / {totalListItemCount}</output>}
        {filterKeyword ? <button type="button" aria-label="清空搜索" onClick={() => { changeSearch(''); search.current?.focus(); }}><X /></button> : <kbd>/</kbd>}
      </div>
      <button type="button" aria-label="筛选" aria-expanded={filtering} data-plane-active={filtering || undefined} disabled={batchBusy}
        onClick={() => togglePanel('filters')}><SlidersHorizontal /><span>筛选</span>{filterCount > 0 && <b>{filterCount}</b>}</button>
      <button id="provider-selection-toggle" type="button" aria-label="批量操作" aria-pressed={selecting} aria-expanded={selecting}
        data-plane-active={selecting || undefined} disabled={batchBusy || (!selecting && !visibleNames.length)} onClick={() => togglePanel('batch')}>
        <CheckSquare /><span>批量操作</span>
      </button>
    </>
  );
  const tabs = (
    <>
      {statuses.map(([value, label]) => (
        <button key={value} type="button" data-plane-active={value === filterStatus || undefined} aria-pressed={value === filterStatus}
          onClick={() => { if (value !== filterStatus) { setFilterStatus(value); clearSelection(); } }}>
          {label}<span>{statusCounts[value]}</span>
        </button>
      ))}
      <label className="provider-sort"><ArrowUpDown aria-hidden />
        <PlaneSelect compact label="渠道排序" value={providerOrder}
          onChange={value => setProviderOrder(value === 'name' ? 'name' : 'weight')}
          options={[{ value: 'weight', label: '权重优先' }, { value: 'name', label: '名称排序' }]} />
      </label>
    </>
  );
  const showVirtual = !filterHealth && visibleListItemCount > visibleNames.length;
  return (
    <>
      <PlaneUnion className="provider-tools" header={tools} notch={filtering && filterCount ? 22 : 0}>
        {filtering && <div className="provider-filters">
          <label>引擎<PlaneSelect searchable label="引擎" value={filterEngine} onChange={setFilterEngine}
            options={[{ value: '', label: '全部引擎' }, ...availableEngines]} /></label>
          <label>分组<PlaneSelect searchable label="分组" value={filterGroup} onChange={setFilterGroup}
            options={[{ value: '', label: '全部分组' }, ...availableGroups]} /></label>
          <label>密钥状态<PlaneSelect label="密钥状态" value={filterHealth} onChange={value => setFilterHealth(value as CoreProps['filterHealth'])}
            options={[{ value: '', label: '全部密钥状态' }, { value: 'ok', label: '正常' }, { value: 'issue', label: '异常' }]} /></label>
          <button type="button" onClick={clearFilters} disabled={!hasActiveFilters}><RotateCcw />重置</button>
        </div>}
        {/* 关闭面板后保留结果对话框和焦点回退目标。 */}
        <div className={selecting ? 'provider-batch' : 'hidden'}>
          <span aria-live="polite">已选 {selectedNames.length} / {visibleNames.length}</span>
          <button type="button" aria-label={allSelected ? '全不选' : '全选当前筛选渠道'} title="包含折叠渠道" disabled={batchBusy || !visibleNames.length}
            onClick={() => allSelected ? clearSelection() : setSelected(new Set(visibleNames))}>{allSelected ? '全不选' : '全选'}</button>
          <button type="button" aria-label="取消渠道选择" disabled={batchBusy} onClick={() => togglePanel(null)}>取消</button>
          <ProviderBatchActions providers={providers} selectedNames={selectedNames} token={token} refresh={refreshProviders} busy={batchBusy} setBusy={setBatchBusy} clearSelection={clearSelection} />
        </div>
      </PlaneUnion>
      {showVirtual && <div className="provider-virtual">
        <div className="md:hidden">{renderMobileVirtualRoutesAccordion()}</div>
        <table className="hidden md:table w-full table-fixed"><tbody>{renderDesktopVirtualRoutesAccordionRows()}</tbody></table>
      </div>}
      <div id="channel-provider-list">
        <PlaneUnion className="provider-table" header={tabs} animate>
          {visibleNames.length > 0 ? (
            <>
              <div className="provider-columns" aria-hidden="true">
                <span>渠道名称</span><span>分组</span><span>可用密钥</span><span>模型 / 插件</span><span>权重</span><span>状态</span><span>操作</span>
              </div>
              {segments.map(segment => {
                if (segment.type === 'active') return renderProvider(segment.item);
                const expanded = expandedInactiveGroups.has(segment.startIndex);
                return <div key={`inactive-${segment.startIndex}`} className="provider-inactive">
                  <button type="button" aria-expanded={expanded} onClick={() => toggleInactiveGroup(segment.startIndex)}>
                    {expanded ? <ChevronDown /> : <ChevronRight />}不活跃渠道 ({segment.items.length})
                  </button>
                  {expanded && segment.items.map(renderProvider)}
                </div>;
              })}
            </>
          ) : <div className="provider-message">{showVirtual ? '仅匹配到虚拟模型' : '没有符合筛选条件的渠道'}
            {hasActiveFilters && <button type="button" onClick={clearFilters}>清除筛选</button>}
          </div>}
        </PlaneUnion>
      </div>
    </>
  );
}
