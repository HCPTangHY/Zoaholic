import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, ChevronUp, Puzzle, Settings2, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { buildEnabledPluginValue, parseEnabledPluginValue, type EnabledPluginValue } from '../lib/pluginEntries';
import { PlaneUnion } from '../pages/channels/components/PlaneUnion';
import { PluginParamsForm, type ParamSchema } from './PluginParamsForm';
import { PlaneSelect } from './PlaneSelect';
import './InterceptorSheet.css';

interface PluginOption {
  plugin_name: string;
  version: string;
  description?: string | null;
  enabled: boolean;
  inbound_interceptors?: unknown[];
  channel_inbound_interceptors?: unknown[];
  request_interceptors: unknown[];
  response_interceptors: unknown[];
  channel_outbound_interceptors?: unknown[];
  key_outbound_interceptors?: unknown[];
  balance_enrichers?: unknown[];
  metadata?: {
    params_hint?: string;
    params_schema?: ParamSchema[];
    provider_config?: {
      key: string;
      type?: 'json' | 'text';
      title?: string;
      description?: string;
      example?: unknown;
    };
  };
}

type ProviderConfig = NonNullable<NonNullable<PluginOption['metadata']>['provider_config']>;
type InterceptorTab = 'all' | 'channel_inbound' | 'request' | 'response' | 'channel_outbound' | 'key_outbound';

interface InterceptorSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  allPlugins: PluginOption[];
  enabledPlugins: EnabledPluginValue[];
  providerPreferences: Record<string, unknown>;
  title?: string;
  description?: string;
  returnLabel?: string;
  channelName?: string;
  initialStage?: InterceptorTab;
  inherited?: boolean;
  onRestoreInheritance?: () => void;
  onValidityChange?: (valid: boolean) => void;
  onUpdate: (payload: { enabled_plugins: EnabledPluginValue[]; preferences_patch: Record<string, unknown>; preferences_delete: string[] }) => void;
}

const INTERCEPTOR_TABS: Array<{ value: InterceptorTab; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'channel_inbound', label: '渠道入站' },
  { value: 'request', label: '请求拦截' },
  { value: 'response', label: '响应拦截' },
  { value: 'channel_outbound', label: '渠道出站' },
  { value: 'key_outbound', label: 'Key 出站' },
];

function formatConfig(meta: ProviderConfig, value: unknown) {
  if (value == null) return '';
  return meta.type === 'text' ? String(value) : JSON.stringify(value, null, 2);
}

// 只提交本次编辑过的字段。未加载的插件、继承值和其他偏好保持原样。
type ProviderDraft = { meta: ProviderConfig; text: string };
function configChanges(drafts: Map<string, ProviderDraft>) {
  const preferences_patch: Record<string, unknown> = {};
  const preferences_delete: string[] = [];
  const errors = new Set<string>();
  for (const { meta, text } of drafts.values()) {
    const t = text.trim();
    if (!t) preferences_delete.push(meta.key);
    else if (meta.type === 'text') preferences_patch[meta.key] = text;
    else {
      try { preferences_patch[meta.key] = JSON.parse(t); }
      catch { errors.add(meta.key); }
    }
  }
  return { preferences_patch, preferences_delete, errors };
}

// 关闭时卸载本次面板，避免重新打开时残留筛选、JSON 草稿或隐藏的可聚焦元素。
export function InterceptorSheet(props: InterceptorSheetProps) {
  return props.open ? <PluginShelf {...props} /> : null;
}

function PluginShelf({
  onOpenChange, allPlugins, enabledPlugins, providerPreferences, onUpdate,
  title = '插件配置', description, returnLabel = '返回编辑', channelName,
  initialStage = 'all', inherited, onRestoreInheritance, onValidityChange,
}: InterceptorSheetProps) {
  // 渠道侧栏与流水线直接共用表单；API Key 管理页保留原有的显式保存和取消。
  const live = channelName !== undefined;
  const [pending, setPending] = useState(enabledPlugins);
  const entries = live ? enabledPlugins : pending;
  const selected = useMemo(() => {
    const result = new Map<string, { index: number; options: string }>();
    entries.forEach((entry, index) => {
      const { name, opts } = parseEnabledPluginValue(entry);
      if (name && !result.has(name)) result.set(name, { index, options: opts ?? '' });
    });
    return result;
  }, [entries]);
  const [localPlugins, setLocalPlugins] = useState<PluginOption[]>([]);
  const effectivePlugins = localPlugins.length > 0 ? localPlugins : allPlugins;
  const [activeTab, setActiveTab] = useState<InterceptorTab>(initialStage);
  const [searchQuery, setSearchQuery] = useState('');
  const [expanded, setExpanded] = useState('');
  const [providerConfigText, setProviderConfigText] = useState(() => new Map<string, ProviderDraft>());
  const changes = useMemo(() => configChanges(providerConfigText), [providerConfigText]);
  const valid = !changes.errors.size;
  const closeButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const normalizedSearch = searchQuery.trim().toLowerCase();

  useEffect(() => {
    const previous = document.activeElement;
    closeButton.current?.focus({ preventScroll: true });
    const controller = new AbortController();
    // 渠道列表可能没有插件数据；接口刷新不得覆盖正在编辑的选项。
    apiFetch('/v1/plugins/interceptors', { signal: controller.signal })
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (!controller.signal.aborted && data?.interceptor_plugins?.length) setLocalPlugins(data.interceptor_plugins);
      })
      .catch(() => { /* 继续使用父表单的插件列表 */ });
    return () => {
      controller.abort();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => { onValidityChange?.(valid); }, [onValidityChange, valid]);
  useEffect(() => () => onValidityChange?.(true), [onValidityChange]);

  const filteredPlugins = useMemo(() => {
    return effectivePlugins.filter(plugin => {
      if (activeTab === 'channel_inbound' && !plugin.channel_inbound_interceptors?.length) return false;
      if (activeTab === 'request' && !plugin.request_interceptors?.length) return false;
      if (activeTab === 'response' && !plugin.response_interceptors?.length) return false;
      if (activeTab === 'channel_outbound' && !plugin.channel_outbound_interceptors?.length) return false;
      if (activeTab === 'key_outbound' && !plugin.key_outbound_interceptors?.length) return false;
      if (!normalizedSearch) return true;
      const schema = plugin.metadata?.params_schema;
      return [plugin.plugin_name, plugin.description, plugin.metadata?.params_hint,
        plugin.metadata?.provider_config?.title, ...(Array.isArray(schema) ? schema.map(p => p?.label) : [])]
        .join(' ').toLowerCase().includes(normalizedSearch);
    });
  }, [activeTab, effectivePlugins, normalizedSearch]);

  const selectedPlugins: PluginOption[] = [];
  const unselectedPlugins: PluginOption[] = [];
  for (const plugin of filteredPlugins) {
    if (selected.has(plugin.plugin_name)) selectedPlugins.push(plugin);
    else unselectedPlugins.push(plugin);
  }
  selectedPlugins.sort((a, b) => selected.get(a.plugin_name)!.index - selected.get(b.plugin_name)!.index);

  const submit = (next: EnabledPluginValue[], edits = changes) => {
    onUpdate({ enabled_plugins: next, preferences_patch: edits.preferences_patch, preferences_delete: edits.preferences_delete });
  };
  const updateEntries = (next: EnabledPluginValue[]) => {
    if (live) onUpdate({ enabled_plugins: next, preferences_patch: {}, preferences_delete: [] });
    else setPending(next);
  };
  // 分组或展开后按钮会重新挂载，键盘焦点仍应留在原插件。
  const refocus = (name: string, control: 'name' | 'switch') => {
    requestAnimationFrame(() => {
      const button = list.current?.querySelector<HTMLButtonElement>(`[data-plugin="${CSS.escape(name)}"] .ips-${control}`);
      button?.focus({ preventScroll: true });
      button?.scrollIntoView({ block: 'nearest' });
    });
  };
  const toggleSelect = (pluginName: string) => {
    const active = selected.has(pluginName);
    updateEntries(active ? entries.filter(item => parseEnabledPluginValue(item).name !== pluginName) : [...entries, pluginName]);
    setExpanded(active ? '' : pluginName);
    refocus(pluginName, 'switch');
  };
  const handlePluginRowClick = (pluginName: string) => {
    if (!live && !selected.has(pluginName)) return toggleSelect(pluginName);
    setExpanded(expanded === pluginName ? '' : pluginName);
    refocus(pluginName, 'name');
  };
  const move = (index: number, target: number) => {
    // 筛选时只交换可见插件的槽位，隐藏项及其参数不变。
    const next = [...entries];
    [next[index], next[target]] = [next[target], next[index]];
    updateEntries(next);
  };
  const updateOptions = (name: string, index: number, options: string) => {
    const next = [...entries];
    next[index] = buildEnabledPluginValue(name, options);
    updateEntries(next);
  };
  const updateProviderConfigText = (meta: ProviderConfig, text: string) => {
    const drafts = new Map(providerConfigText);
    drafts.set(meta.key, { meta, text });
    setProviderConfigText(drafts);
    if (!live) return;
    const update = configChanges(new Map([[meta.key, { meta, text }]]));
    if (!update.errors.size) submit(entries, update);
  };
  const finish = () => {
    if (!valid) {
      const first = effectivePlugins.find(p => changes.errors.has(p.metadata?.provider_config?.key ?? ''));
      setActiveTab('all');
      setSearchQuery('');
      setExpanded(first?.plugin_name ?? '');
      requestAnimationFrame(() => {
        const field = list.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
        const details = field?.closest('details');
        if (details) details.open = true;
        field?.focus();
      });
      return;
    }
    if (!live) submit(entries);
    onOpenChange(false);
  };
  const close = () => live ? finish() : onOpenChange(false);

  const renderPlugin = (plugin: PluginOption, index: number) => {
    const name = plugin.plugin_name;
    const entry = selected.get(name);
    const opened = expanded === name;
    const meta = plugin.metadata?.provider_config;
    const schema = plugin.metadata?.params_schema;
    const options = entry?.options || '';
    const stages = INTERCEPTOR_TABS.filter(tab => tab.value !== 'all' && plugin[`${tab.value}_interceptors` as const]?.length)
      .map(tab => tab.label).join(' · ');
    const summary = options || stages;
    const raw = meta?.key ? providerConfigText.get(meta.key)?.text ?? formatConfig(meta, providerPreferences[meta.key]) : '';
    const invalid = !!meta?.key && changes.errors.has(meta.key);
    const line = (
      <div className="ips-line" data-sortable={entry && selectedPlugins.length > 1 ? '' : undefined}>
        <button type="button" className="ips-name" aria-expanded={opened} data-plane-active={opened}
          onClick={() => handlePluginRowClick(name)} title={name}>
          {opened ? <ChevronDown /> : <ChevronRight />}<span>{name}</span>
          {meta?.key && <span title="有渠道配置"><Settings2 /></span>}
        </button>
        <span className="ips-summary" title={summary}>{summary}</span>
        {entry && selectedPlugins.length > 1 && (<>
          <button type="button" disabled={!index} aria-label={`上移 ${name}`}
            onClick={() => move(entry.index, selected.get(selectedPlugins[index - 1].plugin_name)!.index)}><ChevronUp /></button>
          <button type="button" disabled={index === selectedPlugins.length - 1} aria-label={`下移 ${name}`}
            onClick={() => move(entry.index, selected.get(selectedPlugins[index + 1].plugin_name)!.index)}><ChevronDown /></button>
        </>)}
        <button className="ips-switch plane-switch" type="button" role="switch" aria-checked={!!entry} aria-label={`启用 ${name}`}
          onClick={() => toggleSelect(name)}><span /></button>
      </div>
    );
    return (
      <div key={name} className="ips-item" data-plugin={name}>
        {!opened ? line : (
          <PlaneUnion className="ips-open" header={line}>
            <div className="ips-info">{name} {plugin.version && `v${plugin.version}`}{stages && ` · ${stages}`}</div>
            {plugin.description && <p className="ips-info">{plugin.description}</p>}
            <div className="ips-params" role="group" aria-label="插件参数">
              <PluginParamsForm options={options} schema={schema} size="compact" disabled={!entry}
                paramsHint={plugin.metadata?.params_hint}
                onChange={value => { if (entry) updateOptions(name, entry.index, value); }} />
            </div>
            {meta?.key && (
              <details className="ips-config" open={!!raw || providerConfigText.has(meta.key)}>
                <summary>{meta.title || (meta.type === 'text' ? '渠道配置' : '渠道配置（JSON）')}</summary>
                {meta.description && <p className="ips-info">{meta.description}</p>}
                <textarea rows={meta.type === 'text' ? 3 : 5} disabled={!entry && !invalid}
                  aria-label={meta.title || '渠道配置'} aria-invalid={invalid} spellCheck={false}
                  value={raw} placeholder={meta.example != null ? formatConfig(meta, meta.example) : ''}
                  onChange={event => updateProviderConfigText(meta, event.target.value)} />
                {invalid && <p role="alert">配置不是有效的 JSON</p>}
                <div className="ips-actions">
                  {meta.type !== 'text' && <button type="button" disabled={!entry || invalid || !raw.trim()}
                    onClick={() => updateProviderConfigText(meta, formatConfig(meta, JSON.parse(raw)))}>格式化</button>}
                  {meta.example != null && <button type="button" disabled={!entry}
                    onClick={() => updateProviderConfigText(meta, formatConfig(meta, meta.example))}>填入示例</button>}
                  <button type="button" disabled={!entry && !invalid} onClick={() => updateProviderConfigText(meta, '')}>清空</button>
                </div>
              </details>
            )}
          </PlaneUnion>
        )}
      </div>
    );
  };

  return (
    <aside className="ips-shelf" data-channel-shelf={live ? '' : undefined} aria-label={title}>
      <div className="ips-head">
        <Puzzle /><h3>{title}</h3><span>{channelName}</span>
        <button type="button" ref={closeButton} aria-label={returnLabel} title={returnLabel} onClick={close}><X /></button>
      </div>
      <div className="ips-filters">
        <input type="search" value={searchQuery} placeholder="搜索名称或参数" aria-label="搜索插件"
          onChange={event => setSearchQuery(event.target.value)} />
        <PlaneSelect compact label="筛选阶段" value={activeTab} onChange={value => setActiveTab(value as InterceptorTab)}
          options={INTERCEPTOR_TABS.map(tab => tab.value === 'all' ? { ...tab, label: '全部阶段' } : tab)} />
      </div>
      <div className="ips-actions">
        <span>{filteredPlugins.length} / {effectivePlugins.length}</span>
        <button type="button" disabled={!unselectedPlugins.length}
          onClick={() => updateEntries([...entries, ...unselectedPlugins.map(p => p.plugin_name)])}>全选</button>
        <button type="button" disabled={!entries.length} onClick={() => updateEntries([])}>全不选</button>
      </div>
      <div className="ips-list" ref={list}>
        {description && <p className="ips-info">{description}</p>}
        {inherited && <div className="ips-info">继承主渠道 · {entries.length} 个插件</div>}
        {!inherited && onRestoreInheritance && <button type="button" onClick={() => {
          setProviderConfigText(new Map());
          setExpanded('');
          onRestoreInheritance();
        }}>恢复继承主渠道</button>}
        {selectedPlugins.length > 0 && <section><h4>已启用 <span>{selectedPlugins.length}</span></h4>{selectedPlugins.map(renderPlugin)}</section>}
        {unselectedPlugins.length > 0 && <section><h4>可用插件 <span>{unselectedPlugins.length}</span></h4>{unselectedPlugins.map(renderPlugin)}</section>}
        {!filteredPlugins.length && <p className="ips-empty">没有符合条件的插件</p>}
      </div>
      <div className="ips-footer">
        <span>已启用 <b>{entries.length}</b> 个</span>
        {!valid && <button type="button" className="ips-error" onClick={finish}>检查 JSON</button>}
        {!live && <button type="button" onClick={close}>取消</button>}
        <button type="button" className="ips-return" onClick={finish}>{live ? returnLabel : '保存插件配置'}</button>
      </div>
    </aside>
  );
}
