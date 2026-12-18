import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  Activity, ChevronDown, ChevronRight, ChevronUp, GitBranch, GripVertical,
  List, Plus, Puzzle, Server, ShieldCheck, SlidersHorizontal, X,
} from 'lucide-react';
import { PlaneSelect } from '../../../components/PlaneSelect';
import { InlineProviderConfig } from '../../../components/PluginConfigFields';
import { PluginParamsForm } from '../../../components/PluginParamsForm';
import { buildEnabledPluginValue, parseEnabledPluginValue, type EnabledPluginValue } from '../../../lib/pluginEntries';
import {
  formatKeyRuleKeywordsInput, formatKeyRuleStatusInput, getKeyRuleError, getKeyRuleRetryMode,
  moveKeyRule, parseKeyRuleKeywordsInput, setKeyRuleRetryMode, type KeyRuleConfig, type KeyRuleRetryMode,
} from '../../../lib/keyRules';
import type { HeaderEntry, PluginOption, ProviderFormData } from '../types';
import { hasUiSlot } from '../utils';
import { UiSlot } from './KeyComponents';
import { PlaneUnion } from './PlaneUnion';
import './PipelineView.css';

interface PipelineViewProps {
  formData: ProviderFormData;
  allPlugins: PluginOption[];
  overridesJson: string;
  setOverridesJson: (v: string) => void;
  headerEntries: HeaderEntry[];
  setHeaderEntries: (v: HeaderEntry[]) => void;
  onOpenPluginSheet: () => void;
  onProviderConfigChange: (key: string, value: unknown) => void;
  onConfigValidityChange: (valid: boolean) => void;
  onPluginsChange: (plugins: EnabledPluginValue[]) => void;
  onSystemPromptChange?: (value: string) => void;
  keyRules?: KeyRuleConfig[];
  onKeyRulesChange?: (rules: KeyRuleConfig[]) => void;
  revealRules?: number;
  formatJsonOnBlur: (json: string, setter: (v: string) => void, label: string) => void;
}

const EMPTY_PLUGINS: EnabledPluginValue[] = [];
const stageFields = {
  channel_inbound: 'channel_inbound_interceptors',
  request: 'request_interceptors',
  response: 'response_interceptors',
  channel_outbound: 'channel_outbound_interceptors',
  key_outbound: 'key_outbound_interceptors',
} as const;
type PluginStage = keyof typeof stageFields;
const stages = [
  { id: 'channel_inbound', label: '渠道入站', icon: ShieldCheck },
  { id: 'overrides', label: '覆写', icon: SlidersHorizontal },
  { id: 'request', label: '请求拦截', icon: Puzzle },
  { id: 'upstream', label: '上游', icon: Server },
  { id: 'response', label: '响应', icon: Activity },
  { id: 'keyrules', label: '规则', icon: List },
  { id: 'channel_outbound', label: '渠道出站', icon: GitBranch },
  { id: 'key_outbound', label: '密钥出站', icon: ShieldCheck },
] as const;
type Stage = typeof stages[number]['id'];

const KEY_RULE_TEMPLATES: { label: string; rules: KeyRuleConfig[] }[] = [
  { label: '标准', rules: [
    { match: { status: [429] }, duration: 30 },
    { match: { status: [401, 403] }, duration: -1 },
    { match: 'default', duration: 60 },
  ] },
  { label: '激进', rules: [
    { match: { status: [429] }, duration: 10 },
    { match: { status: [401, 403, 500] }, duration: -1 },
    { match: 'default', duration: 30 },
  ] },
  { label: '宽松', rules: [
    { match: { status: [429] }, duration: 60 },
    { match: { status: [401, 403] }, duration: -1 },
  ] },
];
const retryChoices: [KeyRuleRetryMode, string, string][] = [
  ['default', '自动', '沿用内置重试策略'],
  ['force', '换 Key', '使用其他密钥重试'],
  ['disable', '报错', '不重试，直接返回错误'],
];

function OrderActions({ first, last, onMove, onRemove, removeLabel }: {
  first: boolean;
  last: boolean;
  onMove: (step: number) => void;
  onRemove: () => void;
  removeLabel: string;
}) {
  return (
    <div className="cp-order">
      <button type="button" disabled={first} onClick={() => onMove(-1)} title="上移" aria-label="上移"><ChevronUp /></button>
      <button type="button" disabled={last} onClick={() => onMove(1)} title="下移" aria-label="下移"><ChevronDown /></button>
      <button type="button" className="cp-remove" onClick={onRemove} title={removeLabel} aria-label={removeLabel}><X /></button>
    </div>
  );
}

function KeyRulesPanel({ rules, onChange }: { rules: KeyRuleConfig[]; onChange?: PipelineViewProps['onKeyRulesChange'] }) {
  const list = useRef<HTMLDivElement>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const fallback = rules.findIndex(rule => rule?.match === 'default');

  const reveal = (index: number, field?: string) => {
    requestAnimationFrame(() => {
      const row = list.current?.querySelector<HTMLElement>(`[data-rule="${index}"]`);
      row?.scrollIntoView({ block: 'nearest' });
      if (!field) return;
      const target = row?.querySelector<HTMLInputElement>(`[data-rfield="${field}"]`);
      target?.focus({ preventScroll: true });
      target?.select();
    });
  };
  const addRule = () => {
    const index = fallback < 0 ? rules.length : fallback;
    const next = [...rules];
    next.splice(index, 0, { match: { status: [429] }, duration: 30 });
    onChange?.(next);
    reveal(index, 'status');
  };
  const move = (from: number, to: number) => {
    onChange?.(moveKeyRule(rules, from, to));
    reveal(to);
  };
  const clearDrag = () => {
    setDragIndex(null);
    setDropIndex(null);
  };

  return (
    <div className="cp-key-rules">
      <div className="cp-pipe-heading">
        <h3>密钥冷却规则</h3>
        <div className="cp-segment cp-presets" role="group" aria-label="规则预设">
          {KEY_RULE_TEMPLATES.map(({ label, rules: preset }) => (
            <button key={label} type="button" title={`应用${label}规则`} onClick={() => {
              if (rules.length && !window.confirm(`应用「${label}」预设？这会替换当前草稿中的冷却规则。`)) return;
              onChange?.(structuredClone(preset));
              reveal(0);
            }}>{label}</button>
          ))}
        </div>
      </div>
      <div className="cp-rule-list" ref={list}>
        {!rules.length && <div className="cp-pipe-empty">暂无规则</div>}
        {rules.map((rule, index) => {
          const replace = (next: KeyRuleConfig) => onChange?.(rules.map((item, i) => i === index ? next : item));
          const update = (patch: Partial<KeyRuleConfig>) => replace({ ...rule, ...patch });
          const match = rule?.match;
          const fields: Exclude<KeyRuleConfig['match'], 'default'> = match === 'default' ? {} : match;
          // 后端允许旧规则同时匹配状态码和关键词，修改其中一项时保留另一项。
          const combined = fields?.status != null && fields?.keyword != null;
          const kind = match === 'default' ? 'default' : combined ? 'either' : fields?.keyword != null ? 'keyword' : 'status';
          const duration = rule?.duration ?? 0;
          const action = duration === -1 ? '-1' : duration === 0 ? '0' : 'cd';
          const retry = getKeyRuleRetryMode(rule ?? {});
          const error = getKeyRuleError(rule);
          const matchInput = (field: 'status' | 'keyword') => {
            const status = field === 'status';
            return (
              <input type="text" aria-label={status ? '匹配状态码' : '匹配关键词'} data-rfield={field}
                aria-invalid={error?.field === field} placeholder={status ? '429, 503' : 'quota, rate limit'}
                value={status ? formatKeyRuleStatusInput(fields?.status) : fields?._keywordDraft ?? formatKeyRuleKeywordsInput(fields?.keyword)}
                onChange={e => {
                  const text = e.target.value;
                  update({ match: status ? { ...fields, status: text } : { ...fields, keyword: parseKeyRuleKeywordsInput(text), _keywordDraft: text } });
                }} />
            );
          };
          return (
            <div key={index} data-rule={index} role="group" aria-label={`规则 ${index + 1}`}
              className="cp-rule" data-dragging={dragIndex === index || undefined}
              data-drop={dropIndex === index && dragIndex !== index || undefined}
              onDragOver={e => {
                if (dragIndex === null) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                setDropIndex(index);
              }}
              onDragLeave={e => {
                if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDropIndex(null);
              }}
              onDrop={e => {
                if (dragIndex === null) return;
                e.preventDefault();
                if (dragIndex !== index) move(dragIndex, index);
                clearDrag();
              }}>
              <div className="cp-condition">
                <span className="cp-rule-grip" title="拖动调整顺序" draggable onDragStart={e => {
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', String(index));
                  setDragIndex(index);
                }} onDragEnd={clearDrag}><GripVertical />{index + 1}</span>
                <PlaneSelect compact label="匹配方式" value={kind}
                  options={[
                    { value: 'status', label: '状态码' }, { value: 'keyword', label: '关键词' },
                    ...(combined ? [{ value: 'either', label: '任一' }] : []), { value: 'default', label: '兜底' },
                  ]}
                  onChange={value => {
                    if (value === kind) return;
                    update({ match: value === 'default' ? 'default' : value === 'keyword' ? { keyword: [] } : { status: [429] } });
                    if (value !== 'default') reveal(index, value);
                  }} />
                {kind === 'default' ? <span className="cp-rule-rest">其余错误</span> : (
                  <div className="cp-condition-values">
                    {kind !== 'keyword' && matchInput('status')}
                    {kind !== 'status' && matchInput('keyword')}
                  </div>
                )}
              </div>
              <OrderActions first={index === 0} last={index === rules.length - 1} removeLabel="删除规则"
                onMove={step => move(index, index + step)} onRemove={() => onChange?.(rules.filter((_, i) => i !== index))} />
              <div className="cp-rule-effects">
                <div className="cp-rule-action" data-action={action}>
                  <PlaneSelect compact label="密钥处理" value={action}
                    options={[
                      { value: 'cd', label: '冷却' }, { value: '-1', label: '永久禁用' }, { value: '0', label: '不处理' },
                    ]}
                    onChange={value => {
                      if (value === action) return;
                      update({ duration: value === 'cd' ? 60 : Number(value) });
                      if (value === 'cd') reveal(index, 'duration');
                    }} />
                  {action === 'cd' && <label className="cp-rule-time">
                    <input type="text" inputMode="numeric" aria-label="冷却秒数" data-rfield="duration" value={duration}
                      aria-invalid={error?.field === 'duration'} onChange={e => update({ duration: e.target.value })} />秒
                  </label>}
                </div>
                <div className="cp-rule-options">
                  <div className="cp-segment" role="group" aria-label="重试策略">
                    {retryChoices.map(([mode, label, title]) => (
                      <button key={mode} type="button" title={title} data-policy={mode} aria-pressed={mode === retry}
                        onClick={() => replace(setKeyRuleRetryMode(rule, mode))}>{label}</button>
                    ))}
                  </div>
                  {rule?.remap == null ? (
                    <button type="button" className="cp-add-map" title="添加状态码映射" onClick={() => {
                      update({ remap: '' });
                      reveal(index, 'remap');
                    }}><Plus />映射</button>
                  ) : (
                    <div className="cp-remap">
                      <label>映射<input type="text" inputMode="numeric" data-rfield="remap" aria-label="映射状态码"
                        value={rule.remap} placeholder="状态码" aria-invalid={error?.field === 'remap'}
                        onChange={e => update({ remap: e.target.value })} /></label>
                      <button type="button" className="cp-remove" aria-label="移除映射" title="移除映射" onClick={() => {
                        const next = { ...rule };
                        delete next.remap;
                        replace(next);
                      }}><X /></button>
                    </div>
                  )}
                </div>
              </div>
              {error && <div className="cp-rule-error" role="alert">{error.message}</div>}
            </div>
          );
        })}
      </div>
      <div className="cp-rule-end">
        <button type="button" className="cp-pipe-link" onClick={addRule}><Plus />添加规则</button>
        {fallback >= 0 && fallback < rules.length - 1 && <span role="alert">兜底规则之后的规则不会生效</span>}
      </div>
    </div>
  );
}

function PluginAddDropdown({ stage, allPlugins, enabledPluginNames, onAdd, onOpenPluginSheet }: {
  stage: PluginStage;
  allPlugins: PluginOption[];
  enabledPluginNames: Set<string>;
  onAdd: (pluginName: string) => void;
  onOpenPluginSheet: () => void;
}) {
  const candidates = allPlugins.filter(plugin => plugin.plugin_name && !enabledPluginNames.has(plugin.plugin_name)
    && plugin[stageFields[stage]]?.length);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className="cp-pipe-link"><Plus />添加插件</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content data-plugin-add-menu className="cp-plugin-menu" align="end" sideOffset={4} collisionPadding={8}>
          {!candidates.length && <DropdownMenu.Label>没有可添加的插件</DropdownMenu.Label>}
          {candidates.map(plugin => (
            <DropdownMenu.Item key={plugin.plugin_name} textValue={plugin.plugin_name} onSelect={() => onAdd(plugin.plugin_name)}>
              {plugin.plugin_name}
              {plugin.description && <small>{plugin.description}</small>}
            </DropdownMenu.Item>
          ))}
          <DropdownMenu.Item className="cp-configure" onSelect={onOpenPluginSheet}>完整配置 →</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

interface PluginEntry {
  index: number;
  name: string;
  opts?: string;
  info?: PluginOption;
}

function StagePlugins({ formData, onProviderConfigChange, onConfigValidityChange, stage, entries, enabled, allPlugins, onPluginsChange, onOpenPluginSheet }: {
  stage: PluginStage;
  entries: PluginEntry[];
  enabled: EnabledPluginValue[];
} & Pick<PipelineViewProps, 'formData' | 'onProviderConfigChange' | 'onConfigValidityChange' | 'allPlugins' | 'onPluginsChange' | 'onOpenPluginSheet'>) {
  const [expanded, setExpanded] = useState<number | null>(null);
  const names = new Set(enabled.map(value => parseEnabledPluginValue(value).name));
  const move = (from: number, to: number) => {
    // 仅交换同一阶段的两个位置，保留其他阶段及多实例插件的原始配置。
    const next = [...enabled];
    [next[from], next[to]] = [next[to], next[from]];
    onPluginsChange(next);
    if (expanded === from) setExpanded(to);
    if (expanded === to) setExpanded(from);
  };
  return (
    <>
      <div className="cp-pipe-heading">
        <h3>{stages.find(item => item.id === stage)?.label}</h3>
        <PluginAddDropdown stage={stage} allPlugins={allPlugins} enabledPluginNames={names} onOpenPluginSheet={onOpenPluginSheet}
          onAdd={name => { setExpanded(enabled.length); onPluginsChange([...enabled, name]); }} />
      </div>
      {!entries.length && <div className="cp-pipe-empty">此阶段尚未配置</div>}
      {entries.map(({ index, name, opts, info }, position) => {
        const open = expanded === index;
        const schema = info?.metadata?.params_schema;
        const config = info?.metadata?.provider_config;
        const row = (
          <div className="cp-plugin-row">
            <button type="button" data-plane-active={open || undefined} aria-expanded={open} title={name}
              onClick={() => setExpanded(open ? null : index)}>
              {open ? <ChevronDown /> : <ChevronRight />}<span>{name}</span>
            </button>
            <span className="cp-plugin-value" title={info?.description}>{opts || info?.description}</span>
            <OrderActions first={!position} last={position === entries.length - 1} removeLabel="移除插件"
              onMove={step => move(index, entries[position + step].index)}
              onRemove={() => {
                if (expanded !== null && expanded >= index) setExpanded(open ? null : expanded - 1);
                onPluginsChange(enabled.filter((_, i) => i !== index));
              }} />
          </div>
        );
        return open ? (
          <PlaneUnion className="cp-plugin-open" header={row} key={index}>
            {!config?.form && <PluginParamsForm options={opts || ''} schema={Array.isArray(schema) ? schema : []}
              paramsHint={info?.metadata?.params_hint} size="compact" onChange={value => {
                const next = [...enabled];
                next[index] = buildEnabledPluginValue(name, value);
                onPluginsChange(next);
              }} />}
            {config?.key && <InlineProviderConfig key={config.key} meta={config} value={formData.preferences[config.key]}
              options={opts || ''} clearOptions={() => onPluginsChange(enabled.map((item, i) => i === index ? name : item))}
              onChange={onProviderConfigChange} onValidityChange={onConfigValidityChange} />}
            {config?.key && <button type="button" className="cp-pipe-link" onClick={onOpenPluginSheet}>
              {config.title || '渠道配置（JSON）'} →
            </button>}
          </PlaneUnion>
        ) : <Fragment key={index}>{row}</Fragment>;
      })}
    </>
  );
}

function Overrides({ formData, enabled, overridesJson, setOverridesJson, headerEntries, setHeaderEntries, formatJsonOnBlur }: {
  enabled: EnabledPluginValue[];
} & Pick<PipelineViewProps, 'formData' | 'overridesJson' | 'setOverridesJson' | 'headerEntries' | 'setHeaderEntries' | 'formatJsonOnBlur'>) {
  const [headers, setHeaders] = useState(false);
  return (
    <>
      <div className="cp-segment cp-presets" role="group" aria-label="覆写与请求头">
        <button type="button" onClick={() => setHeaders(false)} aria-pressed={!headers}>参数覆写</button>
        <button type="button" onClick={() => setHeaders(true)} aria-pressed={headers}>请求头</button>
      </div>
      {headers ? (
        <div className="cp-headers">
          {headerEntries.map((entry, index) => (
            <div key={index}>
              {(['key', 'value'] as const).map(field => (
                <input key={field} value={entry[field]} aria-label={field === 'key' ? '请求头名称' : '请求头值'}
                  placeholder={field === 'key' ? 'Header-Name' : 'Value'} onChange={e => {
                    const next = [...headerEntries];
                    next[index] = { ...entry, [field]: e.target.value };
                    setHeaderEntries(next);
                  }} />
              ))}
              <button type="button" className="cp-remove" aria-label="移除请求头"
                onClick={() => setHeaderEntries(headerEntries.filter((_, i) => i !== index))}><X /></button>
            </div>
          ))}
          <button type="button" className="cp-pipe-link" onClick={() => setHeaderEntries([...headerEntries, { key: '', value: '' }])}>
            <Plus />添加请求头
          </button>
        </div>
      ) : (
        <>
          <textarea aria-label="请求体覆写" className="cp-pipe-text" value={overridesJson} spellCheck={false} rows={5}
            title="all 或 * 作用于全部模型。也可指定模型名。null 删除字段，+ 前缀追加数组。"
            onChange={e => setOverridesJson(e.target.value)} placeholder='{"all": {"temperature": 0.1}}'
            onBlur={() => formatJsonOnBlur(overridesJson, setOverridesJson, '请求体覆写')} />
          {hasUiSlot(formData.engine, 'override_hint', enabled) && (
            <UiSlot engine={formData.engine} slot="override_hint" data={null} element="div" className="mt-1 text-xs text-amber-600 dark:text-amber-400" enabledPlugins={enabled} />
          )}
        </>
      )}
    </>
  );
}

export function PipelineView({
  formData, allPlugins, overridesJson, setOverridesJson, headerEntries, setHeaderEntries, onOpenPluginSheet,
  onProviderConfigChange, onConfigValidityChange, onPluginsChange, onSystemPromptChange, keyRules, onKeyRulesChange, revealRules = 0, formatJsonOnBlur,
}: PipelineViewProps) {
  const root = useRef<HTMLElement>(null);
  const [choice, setChoice] = useState<{ stage: Stage; reveal: number }>({ stage: 'request', reveal: 0 });
  const active = revealRules > choice.reveal ? 'keyrules' : choice.stage;
  const rules = Array.isArray(keyRules) ? keyRules : [];
  const enabled: EnabledPluginValue[] = formData.preferences.enabled_plugins ?? EMPTY_PLUGINS;
  const prompt = formData.preferences.system_prompt || '';
  const groups = useMemo(() => {
    const byStage: Record<PluginStage, PluginEntry[]> = {
      channel_inbound: [], request: [], response: [], channel_outbound: [], key_outbound: [],
    };
    const catalog = new Map(allPlugins.map(plugin => [plugin.plugin_name, plugin]));
    enabled.forEach((value, index) => {
      const { name, opts } = parseEnabledPluginValue(value);
      const info = catalog.get(name);
      const entry = { index, name, opts, info };
      if (!info) byStage.request.push(entry);
      else for (const stage of Object.keys(stageFields) as PluginStage[]) {
        if (info[stageFields[stage]]?.length) byStage[stage].push(entry);
      }
    });
    return byStage;
  }, [enabled, allPlugins]);

  const overrideCount = useMemo(() => {
    try {
      const values: unknown[] = Object.values(JSON.parse(overridesJson || '{}'));
      let count = 0;
      for (const value of values) if (value && typeof value === 'object') count += Object.keys(value).length;
      return count;
    } catch { return 0; }
  }, [overridesJson]);
  const badges: Record<Stage, number> = {
    channel_inbound: groups.channel_inbound.length, request: groups.request.length,
    response: groups.response.length, channel_outbound: groups.channel_outbound.length,
    key_outbound: groups.key_outbound.length, keyrules: rules.length,
    upstream: prompt.trim() ? 1 : 0, overrides: overrideCount + headerEntries.filter(entry => entry.key.trim()).length,
  };

  useLayoutEffect(() => {
    const bar = root.current?.querySelector<HTMLElement>('.cp-stages');
    const node = bar?.querySelector<HTMLElement>('[data-plane-active]');
    if (!bar || !node) return;
    const center = () => {
      if (!bar.clientWidth) return;
      const rect = node.getBoundingClientRect();
      bar.scrollLeft += rect.left + rect.width / 2 - bar.getBoundingClientRect().left - bar.clientWidth / 2;
    };
    center();
    const resize = new ResizeObserver(center);
    resize.observe(bar);
    return () => resize.disconnect();
  }, [active, revealRules]);

  useLayoutEffect(() => {
    if (!revealRules) return;
    const frame = requestAnimationFrame(() => {
      const target = root.current?.querySelector<HTMLElement>('.cp-rule [aria-invalid="true"]');
      target?.focus({ preventScroll: true });
      target?.closest('.cp-rule')?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [revealRules]);

  const header = (
    <div className="cp-stages" role="group" aria-label="流水线节点">
      {stages.map(({ id, label, icon: Icon }, index) => {
        if (id === 'key_outbound' && !groups.key_outbound.length && active !== id) return null;
        const selected = active === id;
        const count = badges[id];
        return (
          <Fragment key={id}>
            {index > 0 && <span className="cp-wire" aria-hidden="true" />}
            <button type="button" onClick={() => setChoice({ stage: id, reveal: revealRules })}
              data-stage={id} data-plane-active={selected || undefined} aria-pressed={selected}>
              <Icon /><span>{label}</span>
              {count > 0 && <b>{count > 99 ? '99+' : count}</b>}
            </button>
          </Fragment>
        );
      })}
    </div>
  );

  return (
    <section ref={root} className="cp-pipeline" aria-label="请求处理流水线">
      <div className="cp-pipe-heading">
        <h3>请求处理流水线</h3>
        <button type="button" className="cp-pipe-link" onClick={onOpenPluginSheet}><Puzzle />插件配置</button>
      </div>
      <PlaneUnion className="cp-pipe-plane" header={header} notch={badges[active] ? 21 : 0} animate>
        {active === 'keyrules' ? (
          <KeyRulesPanel rules={rules} onChange={onKeyRulesChange} />
        ) : active === 'overrides' ? (
          <Overrides formData={formData} enabled={enabled} overridesJson={overridesJson} setOverridesJson={setOverridesJson}
            headerEntries={headerEntries} setHeaderEntries={setHeaderEntries} formatJsonOnBlur={formatJsonOnBlur} />
        ) : active === 'upstream' ? (
          <>
            <div className="cp-pipe-heading"><h3>系统提示词</h3>
              <span className="cp-plugin-value" title={formData.base_url}>{formData.engine} · {formData.base_url || '默认地址'}</span>
            </div>
            <textarea className="cp-pipe-text" aria-label="系统提示词" value={prompt} rows={4} placeholder="未设置"
              onChange={e => onSystemPromptChange?.(e.target.value)} />
          </>
        ) : (
          <StagePlugins formData={formData} onProviderConfigChange={onProviderConfigChange} onConfigValidityChange={onConfigValidityChange}
            key={active} stage={active} enabled={enabled} entries={groups[active]} allPlugins={allPlugins}
            onPluginsChange={onPluginsChange} onOpenPluginSheet={onOpenPluginSheet} />
        )}
      </PlaneUnion>
    </section>
  );
}
