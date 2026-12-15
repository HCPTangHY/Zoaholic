import { useState } from 'react';
import * as Switch from '@radix-ui/react-switch';
import { ChevronDown, ChevronRight, Pencil, Play, Plus, Puzzle, Trash2, X } from 'lucide-react';
import { PlaneSelect, type PlaneOption } from '../../../components/PlaneSelect';
import { parseEnabledPluginValue, type EnabledPluginValue } from '../../../lib/pluginEntries';
import type { UseChannelEditorResult } from '../hooks/useChannelEditor';
import type { ChannelOption, SubChannelFormData } from '../types';
import { ChannelModels } from './ChannelModels';
import { PlaneUnion } from './PlaneUnion';

interface Props {
  state: UseChannelEditorResult;
  onPlugins: (index: number) => void;
  onEdit: (index: number) => void;
}

export function EngineSelect({ types, value, onChange, child = false }: {
  types: ChannelOption[]; value: string; onChange: (engine: string) => void; child?: boolean;
}) {
  const options: PlaneOption[] = [{ value: '', label: child ? '选择引擎' : '默认（自动推断）' }];
  if (value && !types.some(type => type.id === value)) {
    options.push({ value, label: value, detail: '不在当前引擎列表中' });
  }
  ['内置通用', '内置 OAuth', '插件渠道'].forEach((group, index) => {
    const items = types.filter(t => (t.source === 'plugin' ? 2 : t.is_oauth ? 1 : 0) === index);
    items.sort((a, b) => a.id === 'openai' ? -1 : b.id === 'openai' ? 1 : (a.description || a.id).localeCompare(b.description || b.id));
    for (const type of items) {
      options.push({ value: type.id, label: type.description || type.id, group, keywords: [type.id, type.type_name].join(' ') });
    }
  });
  return <PlaneSelect label={child ? '子渠道引擎' : '核心引擎'} searchable value={value} options={options}
    invalid={child && !value} onChange={onChange} />;
}

function BodyOverride({ value, update }: { value: unknown; update: (body: unknown) => void }) {
  const [text, setText] = useState(() => typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value, null, 2));
  const invalid = typeof value === 'string';
  return <label>请求体覆写（JSON）
    <textarea rows={2} value={text} spellCheck={false} placeholder="继承主渠道" aria-invalid={invalid} onChange={event => {
      const raw = event.target.value;
      setText(raw);
      if (!raw.trim()) return update(undefined);
      try {
        const parsed = JSON.parse(raw);
        update(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : raw);
      } catch { update(raw); }
    }} />
    {invalid && <span role="alert">请填写有效的 JSON 对象</span>}
  </label>;
}

export function ChannelChildren({ state, onPlugins, onEdit }: Props) {
  const { formData, updateFormData, openKeyTestDialog, channelTypes, openFetchModelsDialog, fetchingModels } = state;
  if (!formData) return null;
  const subs = formData.sub_channels;
  function expand(index: number) {
    updateFormData('sub_channels', subs.map((sub, i) => ({ ...sub, _collapsed: i !== index || !sub._collapsed })));
  }
  function add() {
    const next = subs.map(sub => ({ ...sub, _collapsed: true }));
    next.push({ engine: formData!.engine || 'openai', models: [], mappings: [], preferences: {}, _collapsed: false });
    updateFormData('sub_channels', next);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.channel-child-form input')?.focus());
  }
  return <section className="channel-children">
    <div className="ce-row ce-heading">
      <h3>子渠道 <small>{subs.length || ''}</small></h3>
      <button type="button" onClick={add}><Plus />添加子渠道</button>
    </div>
    {subs.map((sub, i) => {
      const open = !sub._collapsed;
      const label = sub.remark || sub.engine || '未命名';
      const own: EnabledPluginValue[] = sub.preferences.enabled_plugins || [];
      const patch = (changes: Partial<SubChannelFormData>) => updateFormData('sub_channels', subs.map((s, j) => i === j ? { ...s, ...changes } : s));
      const preference = (key: string, value: unknown) => patch({ preferences: { ...sub.preferences, [key]: value } });
      const header = <div className="ce-row ce-subhead" data-child={i}>
        <button type="button" className="ce-child-name" aria-expanded={open} data-plane-active={open || undefined} onClick={() => expand(i)}>
          {open ? <ChevronDown /> : <ChevronRight />}<span>{label}</span>
        </button>
        <small>{sub.engine} · {sub.models.length} 个模型</small>
        <div className="ce-row ce-child-tools">
          <button type="button" title="测试共享密钥" aria-label="测试共享密钥" disabled={!sub.engine || !formData.api_keys.length} onClick={() => openKeyTestDialog(null, {
            engine: sub.engine, base_url: sub.base_url || formData.base_url, models: sub.models, title: `测试共享密钥 · ${label}`,
          })}><Play /></button>
          <button type="button" title="完整编辑" aria-label="完整编辑" onClick={() => onEdit(i)}><Pencil /></button>
          <button type="button" className="ce-remove" title="删除子渠道" aria-label="删除子渠道" onClick={() => {
            if (window.confirm(`删除子渠道「${label}」？`)) updateFormData('sub_channels', subs.filter((_, j) => i !== j));
          }}><Trash2 /></button>
          <Switch.Root className="ce-switch plane-switch" aria-label={`启用子渠道 ${label}`} checked={sub.enabled !== false} onCheckedChange={enabled => patch({ enabled })}><Switch.Thumb /></Switch.Root>
        </div>
      </div>;
      return <div key={`${i}-${subs.length}`} className="ce-child">
        {!open ? header : <PlaneUnion header={header}>
          <div className="channel-child-form">
            <div className="ce-fields">
              <label>子渠道名称<input value={sub.remark || ''} placeholder="名称" onChange={e => patch({ remark: e.target.value })} /></label>
              <label>引擎<EngineSelect child types={channelTypes} value={sub.engine} onChange={engine => patch({ engine })} /></label>
            </div>
            <ChannelModels value={sub} onChange={patch} input={sub._modelInput || ''} onInput={_modelInput => {
              state.setFormData(prev => prev && ({ ...prev, sub_channels: prev.sub_channels.map((s, j) => i === j ? { ...s, _modelInput } : s) }));
            }} onFetch={() => openFetchModelsDialog(i)} fetching={fetchingModels} />
            <div className="ce-fields">
              <label className="ce-wide">API 地址<input value={sub.base_url || ''} placeholder={formData.base_url || '继承主渠道'} onChange={e => patch({ base_url: e.target.value })} /></label>
              {channelTypes.some(t => t.id === sub.engine && t.is_oauth) && <label className="ce-wide">Token URL<input value={sub.token_url || ''} placeholder={formData.token_url || '继承主渠道'} onChange={e => patch({ token_url: e.target.value })} /></label>}
              <label>模型前缀<input value={sub.model_prefix || ''} placeholder={formData.model_prefix || '继承主渠道'} onChange={e => patch({ model_prefix: e.target.value })} /></label>
              <label>权重<input type="number" value={sub.preferences.weight ?? ''} placeholder={`继承 ${formData.preferences.weight ?? 10}`} onChange={e => preference('weight', e.target.value === '' ? undefined : e.target.valueAsNumber)} /></label>
            </div>
            <div className="ce-row ce-child-plugins">
              <span>插件</span>
              {!own.length && <small>继承主渠道 · {formData.preferences.enabled_plugins?.length || 0} 个插件</small>}
              {own.map((plugin, p) => {
                const name = parseEnabledPluginValue(plugin).name;
                return <button key={p} title={`移除 ${name}`} onClick={() => preference('enabled_plugins', own.length > 1 ? own.filter((_, j) => p !== j) : undefined)}>{name}<X /></button>;
              })}
              <button type="button" onClick={() => onPlugins(i)}><Puzzle />配置</button>
            </div>
            <BodyOverride value={sub.preferences.post_body_parameter_overrides} update={v => preference('post_body_parameter_overrides', v)} />
          </div>
        </PlaneUnion>}
      </div>;
    })}
  </section>;
}
