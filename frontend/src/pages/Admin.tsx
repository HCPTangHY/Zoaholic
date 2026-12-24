import { useState, useEffect, useMemo, useCallback, type ReactNode, type ComponentProps } from 'react';
import { useAuthStore } from '../store/authStore';
import { apiFetch } from '../lib/api';
import { ownKeyFields, retainKeyOverrides, inheritedKeyValue, splitKeyQuota } from '../lib/keyHierarchy.mjs';
import { buildEnabledPluginValue as buildPluginEntryValue, parseEnabledPluginValue, type EnabledPluginValue } from '../lib/pluginEntries';
import { toastSuccess, toastError, toastWarning } from '../components/Toast';
import {
  Key, Plus, RefreshCw, Save, X, Search, ChevronRight, Trash2,
  Wand2, Wallet, Download, Check, Ban, ShieldCheck, Puzzle,
  ArrowRight, PackageCheck, Eye, EyeOff,
} from 'lucide-react';
import * as Dialog from '@radix-ui/react-dialog';
import { KeyAnalyticsSheet } from '../components/KeyAnalyticsSheet';
import { KeyBranchUsage } from '../components/KeyBranchUsage';
import { InheritedKeyField } from '../components/InheritedKeyField';
import { ScrollPages } from './channels/components/ChannelPages';
import { KeyList } from './admin/KeyList';
import { maskKey, nameOf, type EditorPage } from './admin/keyRows';
import { InterceptorSheet } from '../components/InterceptorSheet';
import { PlaneUnion } from './channels/components/PlaneUnion';
import { KeyTags } from './admin/KeyTags';
import './admin/KeyEditor.css';
import { PluginParamsForm } from '../components/PluginParamsForm';
import { PlaneSelect } from '../components/PlaneSelect';

// ========== Types ==========
export interface ApiKeyData {
  id?: string;
  parent_id?: string;
  api: string;
  name?: string;
  role?: string;
  groups?: string[];
  group?: string;
  model?: string[];
  ip_blacklist?: string[];
  // 修改原因：新增 Key 级启用开关，禁用时不删除配置即可拒绝该 Key 的全部请求。
  // 修改方式：enabled 为可选字段，缺省视为启用，与后端 is_api_key_disabled 判定一致。
  // 目的：类型层面支持后台列表的禁用/启用切换。
  enabled?: boolean;
  preferences?: {
    credits?: number;
    created_at?: string;
    rate_limit?: string | Record<string, string>;
    // 修改原因：Phase 2 统一配额前端需要编辑 preferences.quota，而旧类型只声明了 credits 和 rate_limit。
    // 修改方式：在 preferences 类型中增加 quota 字段，并保留索引签名兼容其它旧配置项。
    // 目的：让 Admin 编辑器能以类型安全的方式读写统一配额规则。
    quota?: Record<string, string>;
    quota_rules?: DimensionalQuotaRule[];
    name?: string;
    group?: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
  };
}

export interface ApiKeyState {
  enabled: boolean;
  credits: number | null;
  total_cost: number;
  created_at: string;
}

type KeyPlugin = ComponentProps<typeof InterceptorSheet>['allPlugins'][number] & { name?: string };

interface QuotaStatus {
  group_by?: string[];
  measure?: string;
  label?: string;
  current: number;
  remaining: number;
  limit: number;
  period?: string | number;
  window?: string;
  reset_at?: number;
}

export interface QuotaDisplayItem {
  label: string;
  current: number;
  limit: number;
  remaining: number;
  scope: string;
  metric: string;
  qualifier: string;
  groupLabel: string;
}

const editorPages: EditorPage[] = ['基础', '权限', '配额', '访问控制', '插件'];

type QuotaScopeValue = 'key' | 'ip';
type QuotaMetricValue = 'request' | 'cost' | 'token' | 'token_in' | 'token_out' | 'unique_ip';
type QuotaDimensionValue = 'ip' | 'model';
type DimensionalMeasureValue = 'request' | 'cost' | 'token' | 'token_in' | 'token_out' | 'ip';
type DimensionalAggregateValue = 'count' | 'sum' | 'count_distinct';

interface DimensionalQuotaRule {
  id: string;
  group_by: QuotaDimensionValue[];
  where: Partial<Record<QuotaDimensionValue, string>>;
  measure: DimensionalMeasureValue;
  aggregate: DimensionalAggregateValue;
  limit: string;
  label?: string;
}

const DIMENSION_OPTIONS: { value: QuotaDimensionValue; label: string }[] = [
  { value: 'ip', label: 'IP' },
  { value: 'model', label: '模型' },
];

const DIMENSIONAL_MEASURE_OPTIONS: { value: DimensionalMeasureValue; label: string; aggregate: DimensionalAggregateValue }[] = [
  { value: 'request', label: '请求次数', aggregate: 'count' },
  { value: 'cost', label: '金额', aggregate: 'sum' },
  { value: 'token', label: '总 Token', aggregate: 'sum' },
  { value: 'token_in', label: '输入 Token', aggregate: 'sum' },
  { value: 'token_out', label: '输出 Token', aggregate: 'sum' },
  { value: 'ip', label: '不同 IP 数', aggregate: 'count_distinct' },
];

function createDimensionalQuotaRule(): DimensionalQuotaRule {
  return {
    id: `qr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    group_by: [],
    where: {},
    measure: 'request',
    aggregate: 'count',
    limit: '',
  };
}

function normalizeDimensionalQuotaRules(value: unknown): DimensionalQuotaRule[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw, index) => {
    if (!raw || typeof raw !== 'object') return [];
    const item = raw as Record<string, unknown>;
    const measure = DIMENSIONAL_MEASURE_OPTIONS.some(option => option.value === item.measure)
      ? item.measure as DimensionalMeasureValue
      : 'request';
    const measureInfo = DIMENSIONAL_MEASURE_OPTIONS.find(option => option.value === measure)!;
    const groupBy = Array.isArray(item.group_by)
      ? item.group_by.filter((dimension): dimension is QuotaDimensionValue => dimension === 'ip' || dimension === 'model')
      : [];
    const whereSource = item.where && typeof item.where === 'object' ? item.where as Record<string, unknown> : {};
    const where: Partial<Record<QuotaDimensionValue, string>> = {};
    if (typeof whereSource.ip === 'string' && whereSource.ip.trim()) where.ip = whereSource.ip.trim();
    if (typeof whereSource.model === 'string' && whereSource.model.trim()) where.model = whereSource.model.trim();
    return [{
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `qr_imported_${index}`,
      group_by: [...new Set(groupBy)].filter(dimension => !(measure === 'ip' && dimension === 'ip')),
      where,
      measure,
      aggregate: measureInfo.aggregate,
      limit: typeof item.limit === 'string' ? item.limit : '',
      label: typeof item.label === 'string' ? item.label : undefined,
    }];
  });
}

const QUOTA_METRIC_OPTIONS: { value: QuotaMetricValue; label: string; scopes: QuotaScopeValue[] }[] = [
  { value: 'request', label: '请求次数', scopes: ['key', 'ip'] },
  { value: 'cost', label: '金额', scopes: ['key', 'ip'] },
  { value: 'token', label: '总 Token', scopes: ['key', 'ip'] },
  { value: 'token_in', label: '输入 Token', scopes: ['key', 'ip'] },
  { value: 'token_out', label: '输出 Token', scopes: ['key', 'ip'] },
  { value: 'unique_ip', label: '不同 IP 数量', scopes: ['key'] },
];

const QUOTA_SCOPE_LABELS: Record<string, string> = {
  key: 'Key 级',
  ip: 'Per-IP',
  model: '模型',
};

const QUOTA_METRIC_LABELS: Record<string, string> = {
  request: '请求次数',
  cost: '金额',
  token: '总 Token',
  token_in: '输入 Token',
  token_out: '输出 Token',
  unique_ip: '不同 IP',
};

function parseQuotaConfigKey(key: string): { scope: QuotaScopeValue; metric: QuotaMetricValue; qualifier: string } {
  // 修改原因：quota 配置已经从扁平 key 迁移到 Scope × Metric，但旧 default、ip:rate、ip:max 仍要能打开编辑。
  // 修改方式：把配置 key 归一为前端表单使用的 scope、metric、qualifier，再由 buildQuotaConfigKey 写回新格式。
  // 目的：让旧配置自动进入新选择器界面，同时保存后生成后端 parser 可识别的正交规则。
  const raw = (key || '').trim();
  if (raw === 'ip:max') return { scope: 'key', metric: 'unique_ip', qualifier: 'default' };
  if (raw.startsWith('ip:')) {
    const metric = raw.slice(3) === 'rate' ? 'request' : raw.slice(3);
    return { scope: 'ip', metric: (metric || 'request') as QuotaMetricValue, qualifier: 'default' };
  }
  if (raw === 'default' || raw === 'request' || raw === '') return { scope: 'key', metric: 'request', qualifier: 'default' };
  const [metric, qualifier] = raw.split(':', 2);
  if (['cost', 'token', 'token_in', 'token_out'].includes(metric)) {
    return { scope: 'key', metric: metric as QuotaMetricValue, qualifier: qualifier || 'default' };
  }
  return { scope: 'key', metric: 'request', qualifier: raw || 'default' };
}

function buildQuotaConfigKey(scope: QuotaScopeValue, metric: QuotaMetricValue, qualifier = 'default'): string {
  // 修改原因：编辑器现在由 scope 和 metric 两个选择器驱动，不能再让用户手写容易出错的内部 key。
  // 修改方式：按后端 parser 的约定生成 request、cost、ip:request、ip:cost、ip:max 等配置 key。
  // 目的：保证 UI 选择结果与 Scope × Metric 配置格式一致。
  const q = (qualifier || 'default').trim() || 'default';
  if (metric === 'unique_ip') return 'ip:max';
  if (scope === 'ip') return `ip:${metric}`;
  if (metric === 'request') return q === 'default' ? 'request' : q;
  return q === 'default' ? metric : `${metric}:${q}`;
}

function parseQuotaStatusKey(key: string): { scope: string; metric: string; qualifier: string } {
  // 修改原因：后端新状态 key 是 scope:metric:qualifier，但旧运行时曾返回 request:default、ip_max:default 等格式。
  // 修改方式：优先解析三段式新 key，无法匹配时回退到旧 key 映射。
  // 目的：让 Admin 列表在后端升级期间兼容新旧响应。
  const parts = key.split(':');
  if (parts.length >= 3 && ['key', 'ip', 'model'].includes(parts[0])) {
    return { scope: parts[0], metric: parts[1], qualifier: parts.slice(2).join(':') || 'default' };
  }
  if (key.startsWith('ip_max:')) return { scope: 'key', metric: 'unique_ip', qualifier: 'default' };
  if (key.startsWith('ip_rate:')) return { scope: 'ip', metric: 'request', qualifier: 'default' };
  const [metric, qualifier] = key.split(':', 2);
  return { scope: 'key', metric: metric || 'request', qualifier: qualifier || 'default' };
}

function getQuotaStatusKeyFromConfig(key: string): string {
  const parsed = parseQuotaConfigKey(key);
  const metric = parsed.metric === 'unique_ip' ? 'unique_ip' : parsed.metric;
  return `${parsed.scope}:${metric}:${parsed.scope === 'ip' ? 'default' : parsed.qualifier}`;
}

function supportsStage(plugin: KeyPlugin | undefined, stage: 'inbound' | 'outbound') {
  if (stage === 'outbound') return Boolean(plugin?.key_outbound_interceptors?.length);
  return !plugin || Boolean(plugin.inbound_interceptors?.length || plugin.channel_inbound_interceptors?.length);
}

function KeyPipeline({ plugins, entries, onOpenPluginSheet, onAdd, onRemove, onChange }: {
  plugins: KeyPlugin[];
  entries: EnabledPluginValue[];
  onOpenPluginSheet: () => void;
  onAdd: (name: string) => void;
  onRemove: (index: number) => void;
  onChange: (index: number, name: string, options: string) => void;
}) {
  const [stage, setStage] = useState<'inbound' | 'outbound'>('inbound');
  const selected = entries.map((value, index) => {
    const item = parseEnabledPluginValue(value);
    const info = plugins.find(plugin => (plugin.plugin_name || plugin.name) === item.name);
    return { ...item, index, info };
  });
  const inbound = selected.filter(item => supportsStage(item.info, 'inbound'));
  const outbound = selected.filter(item => supportsStage(item.info, 'outbound'));
  const current = stage === 'inbound' ? inbound : outbound;
  const candidates = plugins.flatMap(plugin => {
    const name = plugin.plugin_name || plugin.name;
    if (!name || !supportsStage(plugin, stage) || selected.some(item => item.name === name)) return [];
    return [{ value: name, label: name, detail: plugin.description || undefined }];
  });
  return <PlaneUnion className="ke-pipeline" animate header={<>
    <button aria-pressed={stage === 'inbound'} data-plane-active={stage === 'inbound'} onClick={() => setStage('inbound')}>
      <ShieldCheck />入站<span>{inbound.length}</span>
    </button>
    <ArrowRight aria-hidden="true" />
    <button aria-pressed={stage === 'outbound'} data-plane-active={stage === 'outbound'} onClick={() => setStage('outbound')}>
      <PackageCheck />出站<span>{outbound.length}</span>
    </button>
    <button className="ke-link" onClick={onOpenPluginSheet}><Puzzle />插件配置</button>
  </>}>
    <p className="ke-note">{stage === 'inbound' ? '鉴权后、分配渠道前执行。' : '渠道返回后、响应客户端前执行。'}</p>
    {current.map(item => {
      const schema = item.info?.metadata?.params_schema;
      return <div className="ke-plugin" key={`${item.index}-${item.name}`}>
        <div className="ke-between"><code>{item.name}</code><span>{item.info?.description}</span>
          <button className="ke-remove" aria-label={`移除插件 ${item.name}`} onClick={() => onRemove(item.index)}><X /></button>
        </div>
        {(schema?.length || item.hasOpts) ? <PluginParamsForm size="compact" schema={schema} options={item.opts || ''}
          paramsHint={item.info?.metadata?.params_hint} onChange={options => onChange(item.index, item.name, options)} /> : null}
      </div>;
    })}
    {!current.length && <p className="ke-note">此阶段尚未启用插件。</p>}
    <PlaneSelect label="添加插件" action={candidates.length ? '添加插件' : undefined} value="" placeholder="无可添加的插件"
      disabled={!candidates.length} searchable onChange={onAdd} options={candidates} />
  </PlaneUnion>;
}

// 仅在首次挂载时决定展开状态，输入限额或删除前一条规则不会收起当前表单。
function RuleDetails({ initialOpen, children }: { initialOpen: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(initialOpen);
  return <details className="ke-rule" open={open} onToggle={e => setOpen(e.currentTarget.open)}>{children}</details>;
}

export default function Admin() {
  const { token } = useAuthStore();
  const [keys, setKeys] = useState<ApiKeyData[]>([]);
  const [effectiveKeys, setEffectiveKeys] = useState<Record<string, ApiKeyData>>({});
  const [initialPage, setInitialPage] = useState<EditorPage>('基础');
  const [revealed, setRevealed] = useState(false);
  const [formParentId, setFormParentId] = useState('');
  const [overrideFields, setOverrideFields] = useState<Set<string>>(new Set());
  const [overrideDrafts, setOverrideDrafts] = useState<Record<string, string>>({});
  const [keyStates, setKeyStates] = useState<Record<string, ApiKeyState>>({});
  // 修改原因：列表额度展示要优先使用 Phase 2 统一配额运行时状态，而不是旧 credits 余额状态。
  // 修改方式：单独保存 /v1/api_keys_states 返回的 quota_states，按 API Key 查询展示。
  // 目的：让配置了 quota 的 Key 可以显示 cost、request、token 等统一维度的剩余额度。
  const [quotaStates, setQuotaStates] = useState<Record<string, Record<string, QuotaStatus>>>({});
  const [stateUnavailable, setStateUnavailable] = useState(false);
  const [configUnavailable, setConfigUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [analyticsKey, setAnalyticsKey] = useState<{api: string; name?: string} | null>(null);
  // 修改原因：Key Analytics 需要与 Channel Analytics 一样由列表按钮打开侧滑 Sheet，而不是用 analyticsKey 是否为空隐式控制。
  // 修改方式：增加独立 open 状态，关闭 Sheet 时再清空当前 Key。
  // 目的：让打开、关闭和切换 Key 的状态更清晰，避免后续增加关闭动画或复用组件时互相影响。
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [branchUsageKey, setBranchUsageKey] = useState<ApiKeyData | null>(null);


  // Edit Sheet
  const [isSheetOpen, setIsSheetOpen] = useState(false);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);

  // Form State
  const [formApi, setFormApi] = useState('');
  const [formName, setFormName] = useState('');
  const [formRole, setFormRole] = useState('');
  const [formGroups, setFormGroups] = useState<string[]>(['default']);
  const [formModels, setFormModels] = useState<string[]>([]);
  // 修改原因：credits、全局 rate_limit 和模型 rate_limit 已统一迁移到 preferences.quota。
  // 修改方式：编辑表单只维护 key/value 规则列表，保存时组装为 quota 对象。
  // 目的：让一个入口同时覆盖请求数、金额、Token 和 IP 等统一配额维度。
  const [formQuotaRules, setFormQuotaRules] = useState<{key: string; value: string}[]>([]);
  const [formModelLimits, setFormModelLimits] = useState<{key: string; value: string}[]>([]);
  const [formDimensionalRules, setFormDimensionalRules] = useState<DimensionalQuotaRule[]>([]);
  const [formExcludedChannels, setFormExcludedChannels] = useState<string[]>([]);
  const [formExcludedModels, setFormExcludedModels] = useState<string[]>([]);
  const [formIpBlacklistText, setFormIpBlacklistText] = useState('');
  const [formEnabledPlugins, setFormEnabledPlugins] = useState<EnabledPluginValue[]>([]);
  const [formBasePreferences, setFormBasePreferences] = useState<Record<string, unknown>>({});
  const [formPluginPreferenceOverrides, setFormPluginPreferenceOverrides] = useState<Record<string, unknown>>({});
  const [formPluginPreferenceDeletes, setFormPluginPreferenceDeletes] = useState<string[]>([]);
  const [allPlugins, setAllPlugins] = useState<KeyPlugin[]>([]);
  const [showPluginSheet, setShowPluginSheet] = useState(false);
  const [resettingQuotaKey, setResettingQuotaKey] = useState<string | null>(null);

  // Credits Dialog
  const [isCreditsOpen, setIsCreditsOpen] = useState(false);
  const [creditsAmount, setCreditsAmount] = useState('');
  const [creditsTargetKey, setCreditsTargetKey] = useState('');

  // Fetch Models Dialog
  const [isFetchModelsOpen, setIsFetchModelsOpen] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [selectedModels, setSelectedModels] = useState<Set<string>>(new Set());
  const [modelSearchQuery, setModelSearchQuery] = useState('');
  const [fetchingModels, setFetchingModels] = useState(false);

  // ========== Data Loading ==========
  const parseIpBlacklistText = (text: string): string[] => {
    // 修改原因：IP 黑名单输入使用 textarea，每行一个规则，同时需要兼容用户粘贴逗号分隔内容。
    // 修改方式：按换行和逗号拆分，去除空白并去重后保存为字符串数组。
    // 目的：让前端提交结构与 api.yaml 中的 ip_blacklist 数组一致。
    return [...new Set(text.split(/[\n,]+/).map(s => s.trim()).filter(Boolean))];
  };

  const formatIpBlacklistText = (items: unknown): string => {
    // 修改原因：后端返回的 ip_blacklist 可能来自旧配置字符串或新配置数组。
    // 修改方式：数组按行展示，字符串原样展示，其他值视为空。
    // 目的：编辑时清晰展示一行一个 IP/CIDR，并保留旧配置兼容性。
    if (Array.isArray(items)) return items.map(item => String(item).trim()).filter(Boolean).join('\n');
    if (typeof items === 'string') return items.trim();
    return '';
  };

  const validateIpBlacklistEntries = (entries: string[]): boolean => {
    // 修改原因：浏览器端无法完整复用 Python ipaddress，过严校验会误伤 IPv6 压缩格式。
    // 修改方式：仅拦截空白、逗号和明显缺少 IP 主体的条目，严格校验交给后端 update_config。
    // 目的：避免前端拒绝合法 IPv6，同时仍减少一部分明显误输入。
    const invalid = entries.find(entry => /\s|,/.test(entry) || entry.startsWith('/') || entry.endsWith('/'));
    if (invalid) {
      toastWarning(`IP 黑名单条目格式不正确：${invalid}`);
      return false;
    }
    return true;
  };

  const fetchData = async () => {
    if (!token) return;
    setLoading(true);
    try {
      const headers = { Authorization: `Bearer ${token}` };
      const [configRes, statesRes, pluginsRes] = await Promise.all([
        apiFetch('/v1/api_config', { headers }),
        apiFetch('/v1/api_keys_states', { headers }).catch(() => null),
        // 修改原因：Key Pipeline 需要读取各阶段拦截器和 metadata.params_schema，普通 /v1/plugins 不含这些字段。
        // 修改方式：与渠道面板一样使用 /v1/plugins/interceptors 作为插件能力来源。
        // 目的：让 Key 面板的添加菜单、阶段过滤和参数表单与渠道 Pipeline 完全一致。
        apiFetch('/v1/plugins/interceptors', { headers }).catch(() => null)
      ]);

      // 保存会写回整份密钥列表。读取失败时保留旧列表供查看，刷新成功后才能继续写入。
      if (!configRes.ok) throw new Error('读取密钥配置失败');
      const config = await configRes.json();
      const apiConfig = config.api_config || config;
      if (!Array.isArray(apiConfig.api_keys)) throw new Error('未收到完整的密钥列表');
      setKeys(apiConfig.api_keys);
      setEffectiveKeys(config.effective_keys || {});
      setConfigUnavailable(false);
      if (statesRes?.ok) {
        const states = await statesRes.json();
        setKeyStates(states.api_keys_states || {});
        // 修改原因：后端现在会在旧 api_keys_states 外附加 quota_states，前端列表要同步缓存新状态。
        // 修改方式：读取 states.quota_states，不存在时回退为空对象，避免旧后端响应报错。
        // 目的：让列表展示可以优先使用统一配额运行时数据。
        setQuotaStates(states.quota_states || {});
        setStateUnavailable(false);
      } else {
        setKeyStates({});
        setQuotaStates({});
        setStateUnavailable(true);
      }
      if (pluginsRes?.ok) {
        const pd = await pluginsRes.json();
        setAllPlugins(Array.isArray(pd.interceptor_plugins) ? pd.interceptor_plugins : Array.isArray(pd.plugins) ? pd.plugins : Array.isArray(pd) ? pd : []);
      }
    } catch (err) {
      setConfigUnavailable(true);
      toastError(err, '加载密钥列表失败');
    } finally {
      setLoading(false);
    }
  };

  const refreshQuotaStates = async () => {
    if (!token) return;
    const res = await apiFetch('/v1/api_keys_states', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return;
    const data = await res.json();
    setQuotaStates(data.quota_states || {});
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { fetchData(); }, []);

  const currentKeyPluginPreferences = useMemo(() => {
    // 修改原因：完整插件配置面板会写入 metadata.provider_config 指定的 preferences 字段。
    // 修改方式：以打开编辑器时的 preferences 为基线，叠加本次插件面板修改，并应用删除列表。
    // 目的：在保存 API Key 前，插件面板和主编辑表单共享同一份待保存 preferences。
    const merged: Record<string, unknown> = { ...formBasePreferences, ...formPluginPreferenceOverrides };
    formPluginPreferenceDeletes.forEach(key => { delete merged[key]; });
    return merged;
  }, [formBasePreferences, formPluginPreferenceDeletes, formPluginPreferenceOverrides]);

  const handleKeyPluginSheetUpdate = (payload: { enabled_plugins: EnabledPluginValue[]; preferences_patch: Record<string, unknown>; preferences_delete: string[] }) => {
    // 修改原因：Key 面板现在复用完整插件配置 Sheet，需要把启用插件和插件级 preferences 先写回本地表单状态。
    // 修改方式：enabled_plugins 直接替换；preferences_patch 进入 override；preferences_delete 从 override 中清除并加入删除列表。
    // 目的：让用户点击「保存插件配置」后仍可继续编辑 Key，最终由 API Key 保存按钮统一落盘。
    setFormEnabledPlugins(payload.enabled_plugins);
    const patchedKeys = Object.keys(payload.preferences_patch || {});
    setOverrideFields(previous => {
      const next = new Set(previous);
      patchedKeys.forEach(key => next.add(`preferences.${key}`));
      (payload.preferences_delete || []).forEach(key => next.delete(`preferences.${key}`));
      return next;
    });
    setOverrideDrafts(previous => {
      const next = { ...previous };
      [...patchedKeys, ...(payload.preferences_delete || [])].forEach(key => delete next[`preferences.${key}`]);
      return next;
    });
    setFormPluginPreferenceOverrides(prev => {
      const next = { ...prev, ...(payload.preferences_patch || {}) };
      (payload.preferences_delete || []).forEach(key => { delete next[key]; });
      return next;
    });
    setFormPluginPreferenceDeletes(prev => {
      const next = new Set(prev.filter(key => !patchedKeys.includes(key)));
      (payload.preferences_delete || []).forEach(key => {
        if (!patchedKeys.includes(key)) next.add(key);
      });
      return Array.from(next);
    });
  };

  const handleEditSheetOpenChange = (open: boolean) => {
    if (saving) return;
    setIsSheetOpen(open);
    if (!open) {
      setShowPluginSheet(false);
    }
  };

  // ========== Sheet Handlers ==========
  const openSheet = (index: number | null = null, copyFrom: ApiKeyData | null = null, parentId = '', page: EditorPage = '基础') => {
    setInitialPage(page);
    setRevealed(false);
    setEditingIndex(index);
    setShowPluginSheet(false);
    setFormPluginPreferenceOverrides({});
    setFormPluginPreferenceDeletes([]);

    let source: ApiKeyData | null = null;
    if (copyFrom) {
      source = JSON.parse(JSON.stringify(copyFrom));
      source!.api = '';
      source!.name = `${source!.name || 'Key'}_Copy`;
      delete source!.id;
    } else if (index !== null) {
      source = keys[index];
    }

    setFormParentId(parentId || source?.parent_id || '');
    const sourceFields = ownKeyFields(source);
    if (source?.preferences?.quota === undefined && (source?.preferences?.credits !== undefined || source?.preferences?.rate_limit !== undefined)) sourceFields.add('preferences.quota');
    setOverrideFields(sourceFields);
    setOverrideDrafts({});

    const basePreferences = source?.preferences && typeof source.preferences === 'object'
      ? { ...source.preferences }
      : {};
    setFormBasePreferences(basePreferences);

    if (source) {
      setFormApi(source.api || '');
      setFormName(source.name || source.preferences?.name || '');
      setFormRole(source.role || '');

      // Parse groups
      let groups: string[] = ['default'];
      if (Array.isArray(source.groups)) {
        groups = source.groups;
      } else if (typeof source.group === 'string' && source.group.trim()) {
        groups = [source.group.trim()];
      } else if (source.preferences?.group) {
        groups = [source.preferences.group];
      }
      setFormGroups(groups);

      setFormModels(Array.isArray(source.model) ? [...source.model] : ['all']);
      // 修改原因：编辑时需要优先加载新 quota 配置，同时兼容旧 credits 和 rate_limit 配置。
      // 修改方式：preferences.quota 存在时直接转成规则列表；否则把旧 rate_limit 和 credits 映射成 quota 规则。
      // 目的：旧配置打开后也能在统一配额编辑器中继续调整，并在保存时写入 preferences.quota。
      const quota = source.preferences?.quota;
      const rateLimitLegacy = source.preferences?.rate_limit;
      const creditsLegacy = source.preferences?.credits;

      const QUOTA_KEYS = new Set(['default', 'request', 'cost', 'token', 'token_in', 'token_out', 'ip:max', 'ip:rate', 'ip:request', 'ip:cost', 'ip:token', 'ip:token_in', 'ip:token_out']);
      const quotaRules: {key: string; value: string}[] = [];
      const modelLimits: {key: string; value: string}[] = [];
      if (quota && typeof quota === 'object') {
        Object.entries(quota).forEach(([k, v]) => {
          if (typeof v === 'string') {
            // 修改原因：quota key 已扩展为 Scope × Metric，旧判断漏掉 ip:cost、ip:token_out 和 request。
            // 修改方式：显式识别 key scope metric、ip scope metric 和 key scope 带 qualifier 的 metric。
            // 目的：编辑旧配置时把正交 quota 规则放入配额编辑器，仍把模型名规则放入模型限速栏。
            const isQuota = QUOTA_KEYS.has(k) || k.startsWith('cost:') || k.startsWith('token:') || k.startsWith('token_in:') || k.startsWith('token_out:');
            if (isQuota) {
              quotaRules.push({ key: k, value: v });
            } else {
              modelLimits.push({ key: k, value: v });
            }
          }
        });
      } else {
        if (typeof rateLimitLegacy === 'string') {
          quotaRules.push({ key: 'default', value: rateLimitLegacy });
        } else if (typeof rateLimitLegacy === 'object' && rateLimitLegacy) {
          Object.entries(rateLimitLegacy).forEach(([k, v]) => {
            if (typeof v === 'string') {
              if (k === 'default') {
                quotaRules.push({ key: k, value: v });
              } else {
                modelLimits.push({ key: k, value: v });
              }
            }
          });
        }
        if (creditsLegacy !== undefined && creditsLegacy !== null && creditsLegacy >= 0) {
          quotaRules.push({ key: 'cost', value: `${creditsLegacy}/inf` });
        }
      }
      setFormQuotaRules(quotaRules);
      setFormModelLimits(modelLimits);
      setFormDimensionalRules(normalizeDimensionalQuotaRules(source.preferences?.quota_rules));
      // 黑名单
      const ec = source.preferences?.excluded_channels;
      setFormExcludedChannels(Array.isArray(ec) ? [...ec] : (typeof ec === 'string' && ec.trim() ? ec.split(',').map((s: string) => s.trim()).filter(Boolean) : []));
      const em = source.preferences?.excluded_models;
      setFormExcludedModels(Array.isArray(em) ? [...em] : (typeof em === 'string' && em.trim() ? em.split(',').map((s: string) => s.trim()).filter(Boolean) : []));
      setFormIpBlacklistText(formatIpBlacklistText(source.ip_blacklist));
      setFormEnabledPlugins(Array.isArray(source.preferences?.enabled_plugins) ? [...source.preferences.enabled_plugins] : []);
    } else {
      setFormApi('');
      setFormName('');
      setFormRole('');
      setFormGroups(['default']);
      setFormModels(['all']);
      setFormQuotaRules([]);
      setFormModelLimits([]);
      setFormDimensionalRules([]);
      setFormExcludedChannels([]);
      setFormExcludedModels([]);
      setFormIpBlacklistText('');
      setFormEnabledPlugins([]);
      setFormBasePreferences({});
    }

    setIsSheetOpen(true);
    // 打开面板时刷新 quota 状态
    refreshQuotaStates().catch(() => {});
  };

  // ========== Generate Key ==========
  const generateKey = async () => {
    try {
      const res = await apiFetch('/v1/generate-api-key', {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      if (data.api_key) {
        setFormApi(data.api_key);
      }
    } catch {
      toastError('生成密钥失败');
    }
  };

  const clearAllModels = () => {
    if (formModels.length === 0) return;
    if (confirm('确定要清空所有模型规则吗？')) {
      setFormModels([]);
    }
  };

  // ========== Fetch Models by Groups ==========
  const modelGroups = formParentId && !overrideFields.has('groups')
    ? effectiveKeys[formParentId]?.groups ?? ['default'] : formGroups;
  const openFetchModelsDialog = async () => {
    const groups = modelGroups;
    if (!groups.length) { toastWarning('当前没有授权分组'); return; }
    setFetchingModels(true);
    setModelSearchQuery('');

    try {
      const res = await apiFetch('/v1/channels/models_by_groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ groups })
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toastError(err, "获取模型失败");
        return;
      }

      const data = await res.json();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const models = (data.models || []).map((m: any) => m.id || m).filter(Boolean);

      if (models.length === 0) {
        toastError('当前分组下没有可用模型');
        return;
      }

      setFetchedModels(models);
      // Pre-select existing models
      const existing = new Set(formModels);
      setSelectedModels(new Set(models.filter((m: string) => existing.has(m))));
      setIsFetchModelsOpen(true);
    } catch {
      toastError('获取模型失败');
    } finally {
      setFetchingModels(false);
    }
  };

  const toggleModelSelect = (model: string) => {
    const newSet = new Set(selectedModels);
    if (newSet.has(model)) {
      newSet.delete(model);
    } else {
      newSet.add(model);
    }
    setSelectedModels(newSet);
  };

  const selectAllVisible = () => setSelectedModels(new Set([...selectedModels, ...filteredFetchedModels]));
  const deselectAllVisible = () => {
    const next = new Set(selectedModels);
    filteredFetchedModels.forEach(model => next.delete(model));
    setSelectedModels(next);
  };

  const confirmFetchModels = () => {
    const existingSet = new Set(formModels);
    selectedModels.forEach(m => existingSet.add(m));
    setFormModels(Array.from(existingSet));
    setIsFetchModelsOpen(false);
  };

  const filteredFetchedModels = fetchedModels.filter(m =>
    !modelSearchQuery || m.toLowerCase().includes(modelSearchQuery.toLowerCase())
  );

  // ========== Save ==========
  const handleSave = async () => {
    if (saving || loading) return;
    if (!formApi.trim()) {
      toastWarning('API Key 不能为空');
      return;
    }

    const keyIpBlacklist = parseIpBlacklistText(formIpBlacklistText);
    if (!validateIpBlacklistEntries(keyIpBlacklist)) return;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let target: any = { ...(editingIndex !== null ? keys[editingIndex] : {}), api: formApi.trim() };
    delete target.name;
    delete target.role;
    delete target.parent_id;
    if (formParentId) target.parent_id = formParentId;

    if (formName.trim()) target.name = formName.trim();
    if (formRole.trim()) target.role = formRole.trim();
    target.groups = formGroups;
    target.model = formModels;
    // 修改原因：Key 级 IP 黑名单需要保存在 api_keys 条目的顶层字段，而不是 preferences 中。
    // 修改方式：textarea 解析为数组后赋给 target.ip_blacklist，空数组也保留，方便清空旧配置。
    // 目的：让每个 API Key 独立的 IP 黑名单随 API Key 保存一起持久化并热更新。
    target.ip_blacklist = keyIpBlacklist;

    // Preferences
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const prefs: any = { ...currentKeyPluginPreferences };
    // 修改原因：Key 插件完整配置会修改 preferences 中的 provider_config 字段，保存时不能只写配额和黑名单。
    // 修改方式：以当前插件面板合并后的 preferences 为基线，再由主表单字段显式覆盖或删除受控字段。
    // 目的：同时支持完整插件配置、清空插件列表、清空 quota 和保留旧兼容字段。
    const allRules = [...formQuotaRules, ...formModelLimits].filter(r => r.key.trim() && r.value.trim());
    if (allRules.length > 0) {
      const quotaObj: Record<string, string> = {};
      allRules.forEach(r => { quotaObj[r.key.trim()] = r.value.trim(); });
      prefs.quota = quotaObj;
    } else {
      delete prefs.quota;
    }
    const dimensionalRules = formDimensionalRules
      .filter(rule => rule.limit.trim())
      .map(rule => ({
        ...rule,
        group_by: [...new Set(rule.group_by)],
        where: Object.fromEntries(Object.entries(rule.where).filter(([, value]) => Boolean(value?.trim()))),
        limit: rule.limit.trim(),
      }));
    if (dimensionalRules.length > 0) {
      prefs.quota_rules = dimensionalRules;
    } else {
      delete prefs.quota_rules;
    }
    if (formExcludedChannels.length > 0) {
      prefs.excluded_channels = formExcludedChannels;
    } else {
      delete prefs.excluded_channels;
    }
    if (formExcludedModels.length > 0) {
      prefs.excluded_models = formExcludedModels;
    } else {
      delete prefs.excluded_models;
    }
    if (formEnabledPlugins.length > 0) {
      prefs.enabled_plugins = formEnabledPlugins;
    } else {
      delete prefs.enabled_plugins;
    }
    target.preferences = prefs;
    if (formParentId) {
      delete prefs.credits;
      delete prefs.rate_limit;
      // 空数组/空对象是显式覆写，只有取消字段覆写才恢复继承。
      if (overrideFields.has('preferences.quota')) prefs.quota ??= {};
      if (overrideFields.has('preferences.quota_rules')) prefs.quota_rules ??= [];
      if (overrideFields.has('preferences.excluded_channels')) prefs.excluded_channels ??= [];
      if (overrideFields.has('preferences.excluded_models')) prefs.excluded_models ??= [];
      if (overrideFields.has('preferences.enabled_plugins')) prefs.enabled_plugins ??= [];
      target = retainKeyOverrides(target, overrideFields);
    }

    try {
      for (const [field, text] of Object.entries(overrideDrafts)) {
        if (!overrideFields.has(field)) continue;
        const value = JSON.parse(text);
        if (field.startsWith('preferences.')) {
          target.preferences ??= {};
          target.preferences[field.slice(12)] = value;
        } else target[field] = value;
      }
    } catch {
      toastWarning('覆写值必须是合法 JSON，例如 []、false、0 或带引号的字符串');
      return;
    }

    setSaving(true);
    const newKeys = [...keys];
    if (editingIndex !== null) {
      // 修改原因：target 由表单字段整体重建，不含原条目的 enabled 字段。
      // 修改方式：编辑已有 Key 时从原条目继承 enabled=false。
      // 目的：避免编辑保存被禁用的 Key 后意外将其重新启用。
      if (keys[editingIndex]?.enabled === false) target.enabled = false;
      newKeys[editingIndex] = target;
    } else {
      newKeys.push(target);
    }

    try {
      const res = await apiFetch('/v1/api_config/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ api_keys: newKeys })
      });
      if (res.ok) {
        setKeys(newKeys);
        setIsSheetOpen(false);
        fetchData();
      } else {
        const error = await res.json().catch(() => ({}));
        toastError(error, '保存失败');
      }
    } catch {
      toastError('网络错误');
    } finally {
      setSaving(false);
    }
  };



  // ========== Toggle Enabled ==========
  // 修改原因：后台缺少不删除配置即可停用一个 Key 的入口。
  // 修改方式：切换 api_keys 条目的 enabled 字段（禁用时写 false，启用时删除字段），整体提交 api_keys。
  // 目的：禁用后该 Key 请求被拒绝但配置与统计数据保留，可随时恢复。
  const handleToggleEnabled = async (index: number) => {
    const disabling = keys[index].enabled !== false;
    const newKeys = keys.map((k, i) => {
      if (i !== index) return k;
      const next: ApiKeyData = { ...k };
      if (disabling) {
        next.enabled = false;
      } else {
        delete next.enabled;
      }
      return next;
    });
    try {
      const res = await apiFetch('/v1/api_config/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ api_keys: newKeys })
      });
      if (res.ok) {
        setKeys(newKeys);
        fetchData();
      } else {
        toastError(disabling ? '禁用失败' : '启用失败');
      }
    } catch {
      toastError('网络错误');
    }
  };


  // ========== Delete ==========
  const handleDelete = async (index: number) => {
    const keyObj = keys[index];
    if (keys.some(key => key.parent_id && key.parent_id === keyObj.id)) {
      toastWarning('请先迁移或删除下级 Key，再删除此 Key');
      return;
    }
    const newKeys = keys.filter((_, i) => i !== index);
    try {
      const res = await apiFetch('/v1/api_config/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ api_keys: newKeys })
      });
      if (res.ok) {
        setKeys(newKeys);
        fetchData();
      } else {
        const error = await res.json().catch(() => ({}));
        toastError(error, '删除失败');
      }
    } catch {
      toastError('网络错误');
    }
  };


  // ========== Clear All Keys ==========
  const handleClearAllKeys = async () => {
    if (!token || !keys.length || keys.some(key => key.parent_id)) return;
    try {
      const res = await apiFetch('/v1/api_config/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ api_keys: [], replace_all: true })
      });
      if (res.ok) {
        setKeys([]);
        fetchData();
      } else {
        const data = await res.json().catch(() => ({}));
        toastError(data, "清空失败");
      }
    } catch {
      toastError('网络错误');
    }
  };

  // ========== Add Credits ==========
  const openCreditsDialog = (key: string) => {
    setCreditsTargetKey(key);
    setCreditsAmount('');
    setIsCreditsOpen(true);
  };

  const handleAddCredits = async () => {
    const amount = parseFloat(creditsAmount);
    if (isNaN(amount) || amount <= 0) {
      toastWarning('请输入大于 0 的有效数字');
      return;
    }

    try {
      const res = await apiFetch(`/v1/add_credits?paid_key=${encodeURIComponent(creditsTargetKey)}&amount=${amount}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        setIsCreditsOpen(false);
        fetchData();
      } else {
        const data = await res.json().catch(() => ({}));
        toastError(data, "充值失败");
      }
    } catch {
      toastError('网络错误');
    }
  };

  // ========== Helpers ==========
  const getQuotaInfo = useCallback((keyStr: string) => {
    // 修改原因：后端 quota_states 已从 request:default 迁移到 key:request:default，需要前端理解 scope、metric、qualifier 三段结构。
    // 修改方式：解析每个状态 key，按 scope 分组，并用所有维度的最低剩余百分比作为主弧线。
    // 目的：列表既能兼容旧状态格式，又能展示 Key 级、Per-IP 和模型级的正交配额状态。
    const qs = quotaStates[keyStr];
    if (!qs || Object.keys(qs).length === 0) {
      return { items: [] as QuotaDisplayItem[] };
    }

    const scopeOrder: Record<string, number> = { key: 0, ip: 1, model: 2 };
    const metricOrder: Record<string, number> = { cost: 0, request: 1, token_out: 2, token_in: 3, token: 4, unique_ip: 5 };
    const items: QuotaDisplayItem[] = [];
    for (const [statusKey, value] of Object.entries(qs)) {
      if (!value || typeof value !== 'object') continue;
      const dimensions = statusKey.startsWith('rule:') && Array.isArray(value.group_by) ? value.group_by : null;
      const parsed = dimensions
        ? {
            scope: dimensions.join('+') || 'key',
            metric: value.measure === 'ip' ? 'unique_ip' : value.measure || 'request',
            qualifier: value.label || 'default',
          }
        : parseQuotaStatusKey(statusKey);
      const current = Number(value.current ?? 0);
      const limit = Number(value.limit ?? 0);
      const remaining = Number(value.remaining ?? Math.max(0, limit - current));
      if (![current, limit, remaining].every(Number.isFinite)) continue;
      const groupLabel = dimensions?.length
        ? `按 ${dimensions.map(dimension => QUOTA_SCOPE_LABELS[dimension] || dimension).join(' × ')}`
        : (QUOTA_SCOPE_LABELS[parsed.scope] || parsed.scope);
      const metricLabel = QUOTA_METRIC_LABELS[parsed.metric] || parsed.metric;
      const qualifierLabel = parsed.qualifier && parsed.qualifier !== 'default' ? ` · ${parsed.qualifier}` : '';
      items.push({
        label: `${metricLabel}${qualifierLabel}`,
        current,
        limit,
        remaining,
        scope: parsed.scope,
        metric: parsed.metric,
        qualifier: parsed.qualifier,
        groupLabel,
      });
    }

    items.sort((a, b) => (scopeOrder[a.scope] ?? 99) - (scopeOrder[b.scope] ?? 99) || (metricOrder[a.metric] ?? 99) - (metricOrder[b.metric] ?? 99));
    return { items };
  }, [quotaStates]);

  const openKeyAnalytics = (keyObj: ApiKeyData) => {
    // 修改原因：分析入口需要从当前 Key 行传入完整 Key 和可读名称，Sheet 内部再计算 key_hash。
    // 修改方式：优先使用顶层 name，兼容 preferences.name，然后显式打开侧滑 Sheet。
    // 目的：保持 Admin 列表操作区只负责选择 Key，具体分析请求由 KeyAnalyticsSheet 负责。
    setAnalyticsKey({ api: keyObj.api, name: keyObj.name || keyObj.preferences?.name });
    setAnalyticsOpen(true);
  };

  const handleAnalyticsOpenChange = (open: boolean) => {
    // 修改原因：Radix Dialog 关闭时只会回传 open=false，需要同步清理已选 Key。
    // 修改方式：先更新 open 状态，关闭时再把 analyticsKey 置空。
    // 目的：防止下次打开前短暂显示上一次 Key 的标题或数据。
    setAnalyticsOpen(open);
    if (!open) setAnalyticsKey(null);
  };

  const removePluginAt = (entryIndex: number) => {
    setFormEnabledPlugins(prev => prev.filter((_, index) => index !== entryIndex));
  };

  const updatePluginOptsAt = (entryIndex: number, name: string, opts: string) => {
    setFormEnabledPlugins(prev => {
      const next = [...prev];
      next[entryIndex] = buildPluginEntryValue(name, opts);
      return next;
    });
  };

  const addPlugin = (pluginName: string) => {
    setFormEnabledPlugins(prev => [...prev, pluginName]);
  };

  // ── Quota 编辑器渲染辅助 ──
  // 修改原因：旧配额编辑器把 Key 级、Per-IP 和模型限速混成扁平列表，管理员难以理解规则作用域。
  // 修改方式：在保存结构不变的前提下，把 formQuotaRules 按 scope 分成卡片，并把 formModelLimits 合并到同一个 Quota section。
  // 目的：用可视分组表达 Scope × Metric 正交模型，同时继续输出原有 preferences.quota 对象。
  const fmtQuotaNumber = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : `${Math.round(n)}`;

  const formatQuotaResetTime = (value: unknown) => {
    const timestamp = Number(value);
    if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
    const date = new Date(timestamp > 1e12 ? timestamp : timestamp * 1000);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  };

  const getQuotaWindowText = (status: QuotaStatus) => {
    if (!status) return '';
    if (String(status.period) === 'inf') return '永久额度';
    if (status.window === 'fixed') return '固定窗口';
    if (status.window === 'sliding') return '滑动窗口';
    return '';
  };

  const getQuotaResetText = (status: QuotaStatus) => {
    if (!status || status.window !== 'fixed' || String(status.period) === 'inf') return '';
    const resetAt = formatQuotaResetTime(status.reset_at);
    return resetAt ? `刷新: ${resetAt}` : '刷新: 首次使用后计算';
  };

  const handleResetQuotaStatus = async (statusKey: string, label: string) => {
    if (!token || !formApi.trim()) return;
    const title = label || statusKey;
    if (!confirm(`确定要重置「${title}」的运行时额度吗？\n\n这只会清零当前内存中的 quota 计数，不会删除配置，也不会删除历史日志。`)) return;
    const resetId = `${formApi}:${statusKey}`;
    setResettingQuotaKey(resetId);
    try {
      const res = await apiFetch('/v1/api_keys/quota/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ api_key: formApi.trim(), status_key: statusKey }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toastError(data.detail || '重置额度失败');
        return;
      }
      setQuotaStates(prev => ({ ...prev, [formApi.trim()]: data.quota_state || {} }));
      toastSuccess('额度已重置');
    } catch (error) {
      console.error('Failed to reset quota status:', error);
      toastError('重置额度失败');
    } finally {
      setResettingQuotaKey(null);
    }
  };

  const renderQuotaStatusBlock = (status: QuotaStatus | null | undefined, metric: QuotaMetricValue, statusKey: string, label: string) => {
    if (!status) return null;
    const ratio = status.limit > 0 ? Math.max(0, Math.min(1, status.remaining / status.limit)) : 0;
    const amount = (value: number) => metric === 'cost' ? `$${Number(value).toFixed(2)}` : fmtQuotaNumber(value);
    const pending = resettingQuotaKey === `${formApi}:${statusKey}`;
    return <div className="ke-balance" data-low={ratio <= .2 || undefined}>
      <div className="ke-between">
        <span>剩余 <b>{amount(status.remaining)}</b> / {amount(status.limit)}</span>
        <span>{[getQuotaWindowText(status), getQuotaResetText(status)].filter(Boolean).join(' · ')}</span>
        <button type="button" className="ke-link" disabled={!!resettingQuotaKey || saving} onClick={() => handleResetQuotaStatus(statusKey, label)}>
          <RefreshCw className={pending ? 'animate-spin' : ''} />重置
        </button>
      </div>
      <div className="ke-track"><i style={{ width: `${ratio * 100}%` }} /></div>
    </div>;
  };

  const getQuotaRuleStatus = (configKey: string) => {
    const editStates = formApi ? (quotaStates[formApi] || {}) : {};
    const parsed = parseQuotaConfigKey(configKey);
    const exactKey = getQuotaStatusKeyFromConfig(configKey);
    if (editStates[exactKey]) return editStates[exactKey];
    return Object.entries(editStates).find(([statusKey]) => {
      const status = parseQuotaStatusKey(statusKey);
      return status.scope === parsed.scope && status.metric === parsed.metric && status.qualifier === (parsed.scope === 'ip' ? 'default' : parsed.qualifier);
    })?.[1];
  };

  const getModelLimitStatus = (modelKey: string) => {
    const model = modelKey.trim();
    if (!model) return null;
    const editStates = formApi ? (quotaStates[formApi] || {}) : {};
    const exactKey = `model:request:${model}`;
    if (editStates[exactKey]) return editStates[exactKey];
    return Object.entries(editStates).find(([statusKey]) => {
      const status = parseQuotaStatusKey(statusKey);
      return status.scope === 'model' && status.metric === 'request' && status.qualifier === model;
    })?.[1];
  };

  const quotaMetricCanRepeat = (scope: QuotaScopeValue, metric: QuotaMetricValue) => {
    // 修改原因：Key 级 cost 可以通过 qualifier 表达 default、daily 等多条规则，其它 metric 重复会互相覆盖或语义不清。
    // 修改方式：只允许 key/cost 重复；其它 scope × metric 组合在添加和切换时置灰。
    // 目的：防止保存时同名 quota key 被后一个规则覆盖。
    return scope === 'key' && metric === 'cost';
  };

  const isQuotaMetricTaken = (scope: QuotaScopeValue, metric: QuotaMetricValue, excludeIndex?: number) => {
    if (quotaMetricCanRepeat(scope, metric)) return false;
    return formQuotaRules.some((rule, index) => {
      if (excludeIndex !== undefined && index === excludeIndex) return false;
      const parsed = parseQuotaConfigKey(rule.key);
      return parsed.scope === scope && parsed.metric === metric;
    });
  };

  const nextCostQualifier = () => {
    const existing = new Set(formQuotaRules.map(rule => rule.key));
    if (!existing.has('cost')) return 'default';
    if (!existing.has('cost:daily')) return 'daily';
    let index = 2;
    while (existing.has(`cost:rule${index}`)) index += 1;
    return `rule${index}`;
  };

  const buildNewQuotaRuleKey = (scope: QuotaScopeValue, metric: QuotaMetricValue) => {
    const qualifier = scope === 'key' && metric === 'cost' ? nextCostQualifier() : 'default';
    return buildQuotaConfigKey(scope, metric, qualifier);
  };

  const updateQuotaRuleKeyAt = (entryIndex: number, scope: QuotaScopeValue, metric: QuotaMetricValue, qualifier: string) => {
    setFormQuotaRules(prev => {
      const next = [...prev];
      next[entryIndex] = { ...next[entryIndex], key: buildQuotaConfigKey(scope, metric, qualifier) };
      return next;
    });
  };

  const updateQuotaRuleValueAt = (entryIndex: number, value: string) => {
    setFormQuotaRules(prev => {
      const next = [...prev];
      next[entryIndex] = { ...next[entryIndex], value };
      return next;
    });
  };

  const addQuotaRule = (scope: QuotaScopeValue, metric: QuotaMetricValue) => {
    if (isQuotaMetricTaken(scope, metric)) return;
    setFormQuotaRules(prev => [...prev, { key: buildNewQuotaRuleKey(scope, metric), value: '' }]);
  };

  const removeQuotaRuleAt = (entryIndex: number) => {
    setFormQuotaRules(prev => prev.filter((_, index) => index !== entryIndex));
  };

  const updateDimensionalRule = (ruleId: string, patch: Partial<DimensionalQuotaRule>) => {
    setFormDimensionalRules(prev => prev.map(rule => rule.id === ruleId ? { ...rule, ...patch } : rule));
  };

  const toggleRuleDimension = (rule: DimensionalQuotaRule, dimension: QuotaDimensionValue) => {
    if (rule.measure === 'ip' && dimension === 'ip') return;
    const groupBy = rule.group_by.includes(dimension)
      ? rule.group_by.filter(item => item !== dimension)
      : [...rule.group_by, dimension];
    updateDimensionalRule(rule.id, { group_by: groupBy });
  };

  const selectRuleMeasure = (rule: DimensionalQuotaRule, measure: DimensionalMeasureValue) => {
    const option = DIMENSIONAL_MEASURE_OPTIONS.find(item => item.value === measure)!;
    updateDimensionalRule(rule.id, {
      measure,
      aggregate: option.aggregate,
      group_by: measure === 'ip' ? rule.group_by.filter(dimension => dimension !== 'ip') : rule.group_by,
    });
  };

  const renderDimensionalRules = () => <div className="ke-rules">
    {formDimensionalRules.map((rule, index) => {
      const statusKey = `rule:${rule.id}`;
      const status = quotaStates[formApi]?.[statusKey];
      const metric = rule.measure === 'ip' ? 'unique_ip' : rule.measure;
      const label = QUOTA_METRIC_LABELS[metric];
      const scope = rule.group_by.map(dimension => dimension === 'ip' ? 'IP' : '模型').join(' × ') || '整条密钥';
      const remaining = status?.limit > 0 ? Math.max(0, Math.min(100, status.remaining / status.limit * 100)) : null;
      return <RuleDetails key={rule.id} initialOpen={!index || !rule.limit}>
        <summary>
          <ChevronRight /><strong>{rule.label || label}</strong>
          <span>{scope}{rule.label ? ` · ${label}` : ''}</span>
          <code>{rule.limit || '待设置'}</code>
          {remaining !== null && <span className="ke-left" data-low={remaining <= 20 || undefined}>剩余 {remaining > 0 && remaining < 1 ? '<1' : Math.round(remaining)}%</span>}
        </summary>
        <div className="ke-rule-body">
          <div className="ke-between">
            <div className="ke-choice" role="group" aria-label="分组维度">
              <button aria-pressed={!rule.group_by.length} onClick={() => updateDimensionalRule(rule.id, { group_by: [] })}>整条密钥</button>
              {DIMENSION_OPTIONS.map(option => <button key={option.value} aria-pressed={rule.group_by.includes(option.value)}
                disabled={rule.measure === 'ip' && option.value === 'ip'} onClick={() => toggleRuleDimension(rule, option.value)}>{option.label}</button>)}
            </div>
            <PlaneSelect label="统计指标" value={rule.measure} options={DIMENSIONAL_MEASURE_OPTIONS}
              onChange={value => selectRuleMeasure(rule, value as DimensionalMeasureValue)} />
            <button className="ke-remove" aria-label="删除规则" onClick={() => setFormDimensionalRules(prev => prev.filter(item => item.id !== rule.id))}><Trash2 /></button>
          </div>
          <div className="ke-grid">
            <label>规则名称<input value={rule.label || ''} placeholder="可选" onChange={e => updateDimensionalRule(rule.id, { label: e.target.value })} /></label>
            <label>限额<input className="ke-mono" value={rule.limit} placeholder="20/min 或 1M/day:fixed" onChange={e => updateDimensionalRule(rule.id, { limit: e.target.value })} /></label>
            <label>模型过滤<input value={rule.where.model || ''} placeholder="全部模型" onChange={e => updateDimensionalRule(rule.id, { where: { ...rule.where, model: e.target.value } })} /></label>
            <label>IP 过滤<input value={rule.where.ip || ''} placeholder="IP 或 CIDR，可选" onChange={e => updateDimensionalRule(rule.id, { where: { ...rule.where, ip: e.target.value } })} /></label>
          </div>
          <p className="ke-note">{scope === '整条密钥' ? '按密钥统一' : `按 ${scope} 分别`}{rule.aggregate === 'count_distinct' ? '去重计数' : rule.aggregate === 'count' ? '计数' : '累计'}。</p>
          {renderQuotaStatusBlock(status, metric, statusKey, rule.label || label)}
        </div>
      </RuleDetails>;
    })}
    <button className="ke-link" onClick={() => setFormDimensionalRules(prev => [...prev, createDimensionalQuotaRule()])}><Plus />添加规则</button>
  </div>;

  const renderLegacyRules = (scope: QuotaScopeValue, title: string) => {
    const options = QUOTA_METRIC_OPTIONS.filter(option => option.scopes.includes(scope));
    const metricOptions = (index?: number) => options.map(({ value, label }) => {
      const disabled = isQuotaMetricTaken(scope, value, index);
      return { value, label, disabled, detail: disabled ? '已添加' : undefined };
    });
    const rules = formQuotaRules.map((rule, index) => ({ rule, index, parsed: parseQuotaConfigKey(rule.key) }))
      .filter(item => item.parsed.scope === scope);
    return <div className="ke-legacy">
      <div className="ke-between"><strong>{title}</strong>
        <PlaneSelect compact action="添加指标" label={`添加${title}`} value="" options={metricOptions()}
          onChange={value => addQuotaRule(scope, value as QuotaMetricValue)} />
      </div>
      {rules.map(({ rule, index, parsed }) => <div key={index}>
        <div className="ke-between">
          <PlaneSelect label={`${title}指标`} value={parsed.metric} options={metricOptions(index)} onChange={value => {
            const metric = value as QuotaMetricValue;
            updateQuotaRuleKeyAt(index, scope, metric, scope === 'key' && metric === 'cost' ? nextCostQualifier() : 'default');
          }} />
          {scope === 'key' && parsed.metric === 'cost' && <input aria-label="金额标签" placeholder="标签" value={parsed.qualifier === 'default' ? '' : parsed.qualifier}
            onChange={e => updateQuotaRuleKeyAt(index, scope, parsed.metric, e.target.value || 'default')} />}
          <input className="ke-mono" aria-label={`${title}限额`} value={rule.value} placeholder="100/5h:fixed" onChange={e => updateQuotaRuleValueAt(index, e.target.value)} />
          <button className="ke-remove" aria-label="删除兼容规则" onClick={() => removeQuotaRuleAt(index)}><X /></button>
        </div>
        {renderQuotaStatusBlock(getQuotaRuleStatus(rule.key), parsed.metric, getQuotaStatusKeyFromConfig(rule.key), `${title} ${QUOTA_METRIC_LABELS[parsed.metric]}`)}
      </div>)}
    </div>;
  };

  const renderModelLimits = () => <div className="ke-legacy">
    <div className="ke-between"><strong>模型限速</strong><button className="ke-link" onClick={() => setFormModelLimits([...formModelLimits, { key: '', value: '' }])}><Plus />添加模型</button></div>
    {formModelLimits.map((rule, index) => {
      const update = (patch: Partial<typeof rule>) => setFormModelLimits(prev => prev.map((item, i) => i === index ? { ...item, ...patch } : item));
      return <div key={index}>
        <div className="ke-between">
          <input aria-label="限速模型" value={rule.key} onChange={e => update({ key: e.target.value })} placeholder="模型名" />
          <input className="ke-mono" aria-label="模型限额" value={rule.value} onChange={e => update({ value: e.target.value })} placeholder="10/5h:fixed" />
          <button className="ke-remove" aria-label="删除模型限速" onClick={() => setFormModelLimits(formModelLimits.filter((_, i) => i !== index))}><X /></button>
        </div>
        {rule.key.trim() && renderQuotaStatusBlock(getModelLimitStatus(rule.key), 'request', `model:request:${rule.key.trim()}`, `模型限速 ${rule.key.trim()}`)}
      </div>;
    })}
  </div>;

  const parentOptions = keys.filter((key): key is ApiKeyData & { id: string } => {
    if (!key.id) return false;
    const editingId = editingIndex !== null ? keys[editingIndex]?.id : undefined;
    let current: ApiKeyData | undefined = key;
    const seen = new Set<string>();
    while (current?.id && !seen.has(current.id)) {
      if (current.id === editingId) return false;
      seen.add(current.id);
      current = keys.find(item => item.id === current?.parent_id);
    }
    return true;
  });
  const parentEffective = effectiveKeys[formParentId];
  const standardFields = new Set(['groups', 'model', 'ip_blacklist', 'preferences.quota', 'preferences.quota_rules', 'preferences.enabled_plugins', 'preferences.excluded_channels', 'preferences.excluded_models']);
  const extraFields = [...new Set([
    ...Object.keys(parentEffective?.preferences || {}).filter(field => !['created_at', 'name', 'group', 'credits', 'rate_limit'].includes(field)).map(field => `preferences.${field}`),
    ...overrideFields,
  ])].filter(field => field.startsWith('preferences.') && !standardFields.has(field) && !['preferences.created_at', 'preferences.name', 'preferences.group', 'preferences.credits', 'preferences.rate_limit'].includes(field));
  const isInherited = (field: string) => Boolean(formParentId) && !overrideFields.has(field);
  const initializeOverride = (field: string) => {
    const value = inheritedKeyValue(parentEffective, field);
    if (field === 'groups') setFormGroups(value ?? ['default']);
    else if (field === 'model') setFormModels(value ?? ['all']);
    else if (field === 'ip_blacklist') setFormIpBlacklistText(formatIpBlacklistText(value));
    else if (field === 'preferences.quota') {
      const split = splitKeyQuota(value);
      setFormQuotaRules(split.rules); setFormModelLimits(split.models);
    } else if (field === 'preferences.quota_rules') setFormDimensionalRules(normalizeDimensionalQuotaRules(value));
    else if (field === 'preferences.enabled_plugins') {
      setFormEnabledPlugins(value ?? []); setShowPluginSheet(false);
    } else if (field === 'preferences.excluded_channels' || field === 'preferences.excluded_models') {
      const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',').map(item => item.trim()).filter(Boolean) : [];
      if (field === 'preferences.excluded_channels') setFormExcludedChannels(items); else setFormExcludedModels(items);
    } else {
      setFormBasePreferences(previous => ({ ...previous, [field.slice(12)]: value ?? null }));
      setOverrideDrafts(previous => ({ ...previous, [field]: JSON.stringify(value ?? null) }));
    }
    setOverrideFields(previous => new Set([...previous, field]));
  };
  const restoreInheritance = (field: string) => {
    setOverrideFields(previous => { const next = new Set(previous); next.delete(field); return next; });
    setOverrideDrafts(previous => { const next = { ...previous }; delete next[field]; return next; });
    if (field === 'preferences.enabled_plugins') { setShowPluginSheet(false); }
  };
  const changeParent = (nextParent: string) => {
    // Detaching makes the currently inherited values explicit, not stale form defaults.
    if (formParentId && !nextParent) {
      for (const field of [...standardFields, ...extraFields]) {
        if (isInherited(field)) initializeOverride(field);
      }
    }
    setFormParentId(nextParent);
    setShowPluginSheet(false);
  };
  const inheritedField = (field: string, label: string, children: ReactNode) => <InheritedKeyField
    label={label} inherited={isInherited(field)} hasParent={Boolean(formParentId)} parentName={parentEffective?.name || '未命名 Key'}
    value={inheritedKeyValue(parentEffective, field)} onOverride={() => initializeOverride(field)} onInherit={() => restoreInheritance(field)}
  >{children}</InheritedKeyField>;

  return (
    <div>
      <KeyList keys={keys} states={keyStates} configUnavailable={configUnavailable} stateUnavailable={stateUnavailable}
        effective={effectiveKeys} quota={getQuotaInfo} loading={loading}
        reload={fetchData} edit={openSheet} toggle={handleToggleEnabled} remove={handleDelete} clear={handleClearAllKeys}
        credit={openCreditsDialog} usage={openKeyAnalytics} branch={setBranchUsageKey} />

      {/* ========== Edit Side Sheet ========== */}
      <Dialog.Root open={isSheetOpen} onOpenChange={handleEditSheetOpenChange}>
        <Dialog.Portal>
          <Dialog.Overlay className="ak-overlay" />
          <Dialog.Content className="ak-editor" aria-describedby={undefined}>
            <div className="ak-editor-title">
              <Dialog.Title>{editingIndex !== null ? '编辑密钥' : formParentId ? '创建子密钥' : '新增密钥'}</Dialog.Title>
              {editingIndex !== null && <span>{keys[editingIndex]?.name || maskKey(keys[editingIndex]?.api || '')}</span>}
              <Dialog.Close aria-label="关闭编辑"><X /></Dialog.Close>
            </div>
            <ScrollPages tabs={editorPages} initial={initialPage} label="密钥" blocked={saving || showPluginSheet || isFetchModelsOpen} panels={{
              基础: <div className="ke-section">
                <h3><Key />基础信息</h3>
                <label>密钥名称<input type="text" name="key-label" autoComplete="off" value={formName} onChange={e => setFormName(e.target.value)} placeholder="例如生产环境" /></label>
                <div className="ke-field">
                  <label htmlFor="ke-secret">API Key</label>
                  <div className="ke-secret">
                    <input id="ke-secret" name="key-secret" className="ke-mono" type={revealed ? 'text' : 'password'} autoComplete="new-password" aria-label="API Key"
                      value={formApi} onChange={e => setFormApi(e.target.value)} placeholder="zk-…" />
                    <button aria-label={revealed ? '隐藏密钥' : '显示密钥'} onClick={() => setRevealed(!revealed)}>{revealed ? <EyeOff /> : <Eye />}</button>
                    <button className="ke-link" onClick={generateKey}><Wand2 />生成</button>
                  </div>
                  <p className="ke-note">建议使用以 zk- 开头的随机密钥。BYOK 模板以 * 结尾，例如 byok-gemini-*。</p>
                </div>
                <div className="ke-grid">
                  <label>角色<input value={formRole} onChange={e => setFormRole(e.target.value)} placeholder="admin、paid 或 user" /></label>
                  <label>所属上级<PlaneSelect label="所属上级" searchable value={formParentId} onChange={changeParent}
                    options={[{ value: '', label: '独立密钥' }, ...parentOptions.map(key => ({
                      value: key.id, label: nameOf(key), detail: maskKey(key.api),
                    }))]} /></label>
                </div>
                <p className="ke-note">角色包含 admin 时具有管理权限。{formParentId && '权限和额度仍受上级限制。迁移不改变历史用量。'}</p>
                {extraFields.length > 0 && <details className="ke-extra">
                  <summary><ChevronRight />高级配置<span>{extraFields.length}</span></summary>
                  <p className="ke-note">以下设置使用 JSON 格式，保留 0、false 和空列表。</p>
                  {extraFields.map(field => <div key={field}>
                    {inheritedField(field, field.slice(12), <textarea className="ke-mono" rows={3} aria-label={`${field.slice(12)} JSON 覆写`}
                      value={overrideDrafts[field] ?? JSON.stringify(currentKeyPluginPreferences[field.slice(12)] ?? null, null, 2)}
                      onChange={event => setOverrideDrafts(previous => ({ ...previous, [field]: event.target.value }))} />)}
                  </div>)}
                </details>}
              </div>,
              权限: <div className="ke-section">
                <h3><ShieldCheck />访问权限</h3>
                {inheritedField('groups', '分组', <KeyTags label="分组" values={formGroups} onChange={setFormGroups} placeholder="输入分组名，按回车添加" />)}
                {inheritedField('model', '模型权限', <KeyTags label="模型规则" values={formModels} onChange={setFormModels}
                  placeholder="输入模型规则，空格或逗号分隔" split={/[,\s]+/} copyable>
                  <div className="ke-between">
                    <button className="ke-link" onClick={openFetchModelsDialog} disabled={fetchingModels}><Download />{fetchingModels ? '正在获取…' : '获取模型'}</button>
                    {formModels.length > 0 && <button className="ke-clear" onClick={clearAllModels}>清空全部</button>}
                  </div>
                  <p className="ke-note">{!formModels.length && '当前未授权任何模型。'}使用 all 授权全部模型，使用 渠道名/* 授权指定 BYOK 渠道。</p>
                </KeyTags>)}
              </div>,
              配额: <div className="ke-section">
                <h3><Wallet />配额</h3>
                <p className="ke-note">限额按“数量/时间”填写，支持 K、M 和 :fixed。例如 20/min 或 1M/day:fixed。IP 和模型可以同时选择。</p>
                {inheritedField('preferences.quota_rules', '配额规则', renderDimensionalRules())}
                {inheritedField('preferences.quota', '兼容配额', <details className="ke-extra">
                  <summary><ChevronRight />密钥、IP 和模型限速<span>{formQuotaRules.length + formModelLimits.length} 条</span></summary>
                  {renderLegacyRules('key', '密钥配额')}
                  {renderLegacyRules('ip', '单个 IP 配额')}
                  {renderModelLimits()}
                </details>)}
              </div>,
              访问控制: <div className="ke-section">
                <h3><Ban />访问控制</h3>
                {inheritedField('ip_blacklist', 'IP 黑名单', <>
                  <textarea className="ke-mono" rows={3} aria-label="IP 黑名单" placeholder={'每行填写一个 IP 或 CIDR\n例如 192.0.2.0/24'}
                    value={formIpBlacklistText} onChange={e => setFormIpBlacklistText(e.target.value)} />
                  <p className="ke-note">全局和上级的黑名单始终生效。</p>
                </>)}
                {inheritedField('preferences.excluded_channels', '排除渠道', <KeyTags label="排除渠道" values={formExcludedChannels}
                  onChange={setFormExcludedChannels} split={/,/} placeholder="输入渠道名，逗号分隔" />)}
                {inheritedField('preferences.excluded_models', '排除模型', <KeyTags label="排除模型" values={formExcludedModels}
                  onChange={setFormExcludedModels} split={/,/} placeholder="输入模型名，逗号分隔">
                  <p className="ke-note">支持模型名、模型前缀* 和 渠道名/模型名。指定渠道时也可使用前缀匹配。</p>
                </KeyTags>)}
              </div>,
              插件: <div className="ke-section">
                <h3><Puzzle />请求流水线</h3>
                {inheritedField('preferences.enabled_plugins', '请求插件', <KeyPipeline plugins={allPlugins} entries={formEnabledPlugins}
                  onOpenPluginSheet={() => setShowPluginSheet(true)} onAdd={addPlugin} onRemove={removePluginAt} onChange={updatePluginOptsAt} />)}
              </div>,
            }} />
            <div className="ak-editor-footer">
              <Dialog.Close className="ke-cancel">取消</Dialog.Close>
              <button disabled={saving || loading} onClick={handleSave} className="ak-main"><Save />{saving ? '保存中…' : '保存'}</button>
            </div>

            <InterceptorSheet
              open={showPluginSheet && !isInherited('preferences.enabled_plugins')}
              onOpenChange={open => setShowPluginSheet(open && !isInherited('preferences.enabled_plugins'))}
              allPlugins={allPlugins}
              enabledPlugins={formEnabledPlugins}
              providerPreferences={currentKeyPluginPreferences}
              title="Key 插件配置"
              description="勾选要在本 API Key 启用的插件拦截器。可为每个插件配置参数，保存后会先写回当前 Key 编辑表单。"
              returnLabel="返回 Key 编辑"
              onUpdate={handleKeyPluginSheetUpdate}
            />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={isFetchModelsOpen} onOpenChange={setIsFetchModelsOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="ak-overlay ke-overlay" />
          <Dialog.Content className="ke-dialog ke-models">
            <Dialog.Title>选择模型</Dialog.Title>
            <Dialog.Description className="ke-note">分组 {modelGroups.join('、')}</Dialog.Description>
            <label className="ke-search"><Search /><input aria-label="搜索模型" value={modelSearchQuery} onChange={e => setModelSearchQuery(e.target.value)} placeholder="搜索模型名称" /></label>
            <div className="ke-between"><span>显示 {filteredFetchedModels.length} / {fetchedModels.length}</span>
              <button className="ke-link" onClick={selectAllVisible}>全选</button>
              <button className="ke-clear" onClick={deselectAllVisible}>全不选</button>
            </div>
            <div className="ke-model-list">
              {filteredFetchedModels.map(model => <button key={model} aria-pressed={selectedModels.has(model)} onClick={() => toggleModelSelect(model)}>
                <Check />{model}{formModels.includes(model) && <span>已添加</span>}
              </button>)}
              {!filteredFetchedModels.length && <p className="ke-note">未找到匹配的模型</p>}
            </div>
            <div className="ke-actions"><Dialog.Close className="ke-cancel">取消</Dialog.Close>
              <button className="ak-main" onClick={confirmFetchModels}>确认选择（{selectedModels.size}）</button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={isCreditsOpen} onOpenChange={setIsCreditsOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="ak-overlay" />
          <Dialog.Content className="ke-dialog">
            <Dialog.Title>添加额度</Dialog.Title>
            <Dialog.Description className="ke-mono">{maskKey(creditsTargetKey)}</Dialog.Description>
            <label>增加额度<input type="number" value={creditsAmount} onChange={e => setCreditsAmount(e.target.value)} placeholder="例如 100" /></label>
            <p className="ke-note">请输入正数，单位与统计中的 credits 相同。</p>
            <div className="ke-actions"><Dialog.Close className="ke-cancel">取消</Dialog.Close>
              <button className="ak-main" onClick={handleAddCredits}>确认添加</button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={branchUsageKey !== null} onOpenChange={open => { if (!open) setBranchUsageKey(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="ak-overlay" />
          <Dialog.Content className="ak-editor ke-usage" aria-describedby={undefined}>
            <div className="ak-editor-title"><Dialog.Title>用量汇总</Dialog.Title><Dialog.Close aria-label="关闭用量汇总"><X /></Dialog.Close></div>
            {branchUsageKey?.id && token && <KeyBranchUsage id={branchUsageKey.id} token={token} name={branchUsageKey.name || '当前密钥'} />}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Key Analytics Sheet */}
      <KeyAnalyticsSheet
        open={analyticsOpen}
        onOpenChange={handleAnalyticsOpenChange}
        apiKeyValue={analyticsKey?.api || ''}
        apiKeyName={analyticsKey?.name}
      />
    </div>
  );
}
