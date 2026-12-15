import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowRight, Check, Copy, Plus, RefreshCw, Search, X } from 'lucide-react';
import { toastWarning } from '../../../components/Toast';
import { getAliasMapFromMappings, removeProviderModelChip, selectedProviderModels } from '../lib/modelMappings';
import type { UseChannelEditorResult } from '../hooks/useChannelEditor';
import { PlaneUnion } from './PlaneUnion';
import type { ModelMapping, ProviderFormData } from '../types';
import './ChannelModels.css';

type ModelFields = Pick<ProviderFormData, 'models' | 'mappings'>;

interface ChannelModelsProps {
  value: ModelFields;
  onChange: (next: ModelFields) => void;
  input: string;
  onInput: (text: string) => void;
  onFetch: () => void;
  fetching: boolean;
}

export function ChannelModels({ value, onChange, input, onInput, onFetch, fetching }: ChannelModelsProps) {
  const { models, mappings } = value;
  const aliases = getAliasMapFromMappings(mappings);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState<string | true | null>(null);
  const feedbackTimer = useRef<number>();
  const [dialog, setDialog] = useState<'clear' | { text: string } | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => () => window.clearTimeout(feedbackTimer.current), []);

  async function copy(button: HTMLButtonElement, model?: string) {
    // 单项复制对外名称；批量复制原始名称，便于粘贴到其他渠道。
    const text = model === undefined ? models.join(', ') : aliases.get(model) || model;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      if (button.isConnected) {
        trigger.current = button;
        setDialog({ text });
      }
      return;
    }
    if (!button.isConnected) return;
    setCopied(model ?? true);
    window.clearTimeout(feedbackTimer.current);
    feedbackTimer.current = window.setTimeout(() => setCopied(null), 1800);
  }

  function addModels() {
    const names = input.split(/[,，\s]+/).filter(Boolean);
    const next = [...new Set([...models, ...names])];
    if (next.length === models.length) {
      toastWarning('请输入新的模型名');
      field.current?.focus();
      return;
    }
    onChange({ models: next, mappings });
    onInput('');
    requestAnimationFrame(() => {
      if (list.current) list.current.scrollTop = list.current.scrollHeight;
      field.current?.focus({ preventScroll: true });
      field.current?.scrollIntoView({ block: 'nearest' });
    });
  }

  function clearModels() {
    const removed = new Set(models);
    onChange({ models: [], mappings: mappings.filter(m => !removed.has(m.to.trim())) });
    setDialog(null);
  }

  function editMapping(index: number, key: keyof ModelMapping, text: string) {
    const next = mappings.slice();
    next[index] = { ...next[index], [key]: text };
    onChange({ models, mappings: next });
  }

  return (
    <section className="channel-models" aria-label="模型配置">
      <div className="cm-heading">
        <h3>支持的模型 <span>{models.length}</span></h3>
        <div className="cm-tools">
          <button type="button" title="复制全部原始模型名" disabled={!models.length} data-copied={copied === true}
            onClick={event => void copy(event.currentTarget)}>
            {copied === true ? <><Check />已复制</> : <><Copy />复制</>}
          </button>
          <button type="button" className="cm-clear" disabled={!models.length}
            onClick={event => { trigger.current = event.currentTarget; setDialog('clear'); }}>清空</button>
          <button type="button" className="cm-fetch" disabled={fetching} aria-busy={fetching} onClick={() => onFetch()}>
            <RefreshCw className={fetching ? 'animate-spin' : undefined} />获取
          </button>
        </div>
      </div>
      <div className="cm-box">
        <div className="cm-list" ref={list} data-model-scroll>
          {!models.length && <span className="cm-empty">暂无模型</span>}
          {models.map(model => {
            const display = aliases.get(model) || model;
            const original = display !== model ? model : '';
            return (
              <span key={model} className="cm-chip">
                <button type="button" className="cm-name" data-copied={copied === model} aria-label={`复制 ${display}`}
                  title={copied === model ? `已复制：${display}` : `点击复制：${display}${original ? `（原名：${original}）` : ''}`}
                  onClick={event => void copy(event.currentTarget, model)}>
                  <span className="truncate">{display}</span>
                  {original && <small className="truncate">({original})</small>}
                </button>
                <button type="button" className="cm-remove" aria-label={`移除 ${display}`}
                  onClick={() => onChange(removeProviderModelChip(models, mappings, model))}><X /></button>
              </span>
            );
          })}
        </div>
        <div className="cm-add">
          <input type="text" ref={field} aria-label="模型名称" placeholder="输入模型名，按回车添加" spellCheck={false}
            value={input} onChange={event => onInput(event.currentTarget.value)}
            onPaste={event => {
              // 单行输入框会直接去掉换行符，先将多行列表转换为逗号分隔。
              const text = event.clipboardData.getData('text/plain');
              if (!/[\r\n]/.test(text)) return;
              event.preventDefault();
              event.currentTarget.setRangeText(text.replace(/[\r\n]+/g, ', '), event.currentTarget.selectionStart ?? 0, event.currentTarget.selectionEnd ?? 0, 'end');
              onInput(event.currentTarget.value);
            }}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              addModels();
            }} />
          <button type="button" onClick={addModels}><Plus />添加</button>
        </div>
      </div>
      <div className="cm-heading">
        <h3>模型重定向</h3>
        <button type="button" onClick={() => onChange({ models, mappings: [...mappings, { from: '', to: '' }] })}>
          <Plus />添加映射
        </button>
      </div>
      <div className="cm-mappings">
        {!mappings.length && <div className="cm-empty">未配置重定向</div>}
        {mappings.map((mapping, index) => (
          <div className="cm-mapping" key={index}>
            <input aria-label="请求模型" placeholder="请求模型" spellCheck={false} value={mapping.from}
              onChange={event => editMapping(index, 'from', event.currentTarget.value)} />
            <ArrowRight aria-hidden="true" />
            <input aria-label="上游模型" placeholder="上游模型" spellCheck={false} value={mapping.to}
              onChange={event => editMapping(index, 'to', event.currentTarget.value)} />
            <button type="button" className="cm-remove" aria-label={`移除映射 ${index + 1}`}
              onClick={() => onChange({ models, mappings: mappings.filter((_, i) => i !== index) })}><X /></button>
          </div>
        ))}
      </div>
      <Dialog.Root open={dialog !== null} onOpenChange={open => { if (!open) setDialog(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/40" />
          <Dialog.Content className="cm-dialog" onCloseAutoFocus={event => {
            event.preventDefault();
            const target = trigger.current;
            (target?.isConnected && !target.disabled ? target : field.current)?.focus({ preventScroll: true });
          }}>
            <Dialog.Title>{dialog === 'clear' ? '清空支持的模型？' : '请手动复制'}</Dialog.Title>
            <Dialog.Description>{dialog === 'clear'
              ? `移除 ${models.length} 个模型及其关联的重定向。`
              : '浏览器未允许写入剪贴板。'}</Dialog.Description>
            {dialog && dialog !== 'clear' && <textarea aria-label="待复制的模型名" rows={4} value={dialog.text} readOnly onFocus={event => event.currentTarget.select()} />}
            <div>
              <Dialog.Close>{dialog === 'clear' ? '取消' : '关闭'}</Dialog.Close>
              {dialog === 'clear' && <button type="button" onClick={clearModels}>清空</button>}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}

type FetchModelsProps = NonNullable<UseChannelEditorResult['modelDialog']> & {
  onClose: () => void;
  onConfirm: (next: ModelFields) => void;
};

export function FetchModelsDialog({ owner, fetched, trigger, onClose, onConfirm }: FetchModelsProps) {
  const aliases = getAliasMapFromMappings(owner.mappings);
  const existing = new Set([...owner.models, ...aliases.keys()]);
  const upstream = new Set(fetched);
  const [selected, setSelected] = useState(() => new Set(fetched.filter(id => existing.has(id))));
  const [tab, setTab] = useState<'上游模型' | '已选' | '待移除'>('上游模型');
  const [query, setQuery] = useState('');
  const title = useRef<HTMLHeadingElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const name = ('provider' in owner ? owner.provider : owner.remark || owner.engine) || '未命名渠道';
  const order = [...new Set([...fetched, ...existing])];
  const next = selectedProviderModels(order, owner.mappings, selected);
  const removed = [...existing].filter(id => !selected.has(id));
  const groups = { 上游模型: fetched, 已选: next.models, 待移除: removed };
  const term = query.trim().toLowerCase();
  const visible = groups[tab].filter(id => !term || id.toLowerCase().includes(term) || aliases.get(id)?.toLowerCase().includes(term));
  const all = visible.length > 0 && visible.every(id => selected.has(id));
  // 保存时与别名同名的裸模型会被去重，提前提示用户，避免确认后静默丢项。
  const conflict = next.mappings.find(m => selected.has(m.from.trim()) && !aliases.has(m.from.trim()));
  const clearing = !selected.size && existing.size > 0;
  function choose(ids: string[], checked: boolean) {
    setSelected(previous => {
      const value = new Set(previous);
      for (const id of ids) {
        if (checked) value.add(id); else value.delete(id);
      }
      return value;
    });
  }
  const tabs = <nav className="channel-tabs" aria-label="模型范围">
    {(Object.keys(groups) as (keyof typeof groups)[]).map(key => (
      <button type="button" key={key} data-plane-active={key === tab || undefined} aria-pressed={key === tab}
        onClick={() => { setTab(key); setQuery(''); }}>{key}<span>{groups[key].length}</span></button>
    ))}
  </nav>;
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[10000] ce-overlay" />
      <Dialog.Content className="cm-picker" onOpenAutoFocus={event => {
        event.preventDefault();
        const initialFocus = matchMedia('(pointer: coarse)').matches ? title : search;
        initialFocus.current?.focus({ preventScroll: true });
      }} onCloseAutoFocus={event => {
        if (trigger instanceof HTMLElement && trigger.isConnected) {
          event.preventDefault();
          trigger.focus({ preventScroll: true });
        }
      }}>
        <header className="ce-row ce-header">
          <Dialog.Title ref={title} tabIndex={-1} className="ce-title truncate" title={name}>选择模型 <span>· {name}</span></Dialog.Title>
          <Dialog.Close aria-label="关闭模型选择"><X /></Dialog.Close>
        </header>
        <PlaneUnion className="channel-pages cm-picker-plane" header={tabs} animate>
          <div className="ce-row cm-picker-tools">
            <label className="ce-row"><Search aria-hidden="true" />
              <input type="search" ref={search} aria-label="搜索模型或别名" placeholder="搜索模型或别名" spellCheck={false}
                value={query} onChange={event => setQuery(event.target.value)} />
            </label>
            <button type="button" disabled={!visible.length} onClick={() => choose(visible, !all)}>
              {all ? '全不选' : '全选'}{term && ` (${visible.length})`}
            </button>
          </div>
          <div className="cm-options" key={tab + term}>
            {!visible.length && <p>{term ? '没有匹配的模型' : tab === '已选' ? '尚未选择模型' : '没有待移除的模型'}</p>}
            {visible.map(id => {
              const alias = aliases.get(id);
              return <label key={id} className="ce-row cm-option">
                <input type="checkbox" checked={selected.has(id)} onChange={e => choose([id], e.target.checked)} />
                <span>{alias || id}{alias && alias !== id && <span> ({id})</span>}</span>
                {!upstream.has(id) ? <small>未返回</small> : existing.has(id) && <small>已配置</small>}
              </label>;
            })}
          </div>
        </PlaneUnion>
        <footer className="ce-row ce-footer">
          <Dialog.Description aria-live="polite">{conflict ? `「${conflict.from}」与已选别名重复，请取消一项` :
            removed.length ? `将移除 ${removed.length} 个模型` : '仅更新当前草稿'}</Dialog.Description>
          <Dialog.Close>取消</Dialog.Close>
          <button type="button" className="ce-save" disabled={!!conflict || (!existing.size && !selected.size)}
            onClick={() => onConfirm(next)}>{clearing ? '确认清空' : `确认覆盖 (${next.models.length})`}</button>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
