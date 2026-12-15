import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { PlaneUnion } from '../pages/channels/components/PlaneUnion';
import './TimeoutSettings.css';
import {
  CODE_TIMEOUT_DEFAULTS, TIMEOUT_KEYS, readTimeoutValue, serializeTimeoutDraft,
  timeoutDraft, validateTimeoutDraft, writeTimeoutValue, resolveTimeoutPreview,
  type TimeoutDefaults, type TimeoutDraft, type TimeoutKey, type TimeoutMode, type TimeoutRow,
} from '../lib/timeoutSettings';

export interface TimeoutSettingsProps {
  preferences: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  scope: 'global' | 'channel';
  globalPreferences?: Record<string, unknown>;
  parentPreferences?: Record<string, unknown>;
  defaults?: TimeoutDefaults;
  modelSuggestions?: string[];
  onValidityChange?: (valid: boolean) => void;
  inheritanceLabel?: string;
}

const fieldInfo: Record<TimeoutKey, { title: string; off: string }> = {
  stream_header_timeout: {
    title: '首包等待上限',
    off: '关闭首包限制',
  },
  model_timeout: {
    title: '网络读取超时',
    off: '',
  },
  keepalive_interval: {
    title: 'SSE 心跳间隔',
    off: '关闭心跳',
  },
};
const inputClass = 'min-w-0 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary';
const buttonClass = 'inline-flex items-center justify-center gap-2 rounded-lg border border-border px-3 py-2 text-sm transition-all duration-150 hover:bg-muted active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50';

function TimeoutControl({ setting, label, mode, seconds, inherited, errorId, onMode, onSeconds }: {
  setting: TimeoutKey; label: string; mode: TimeoutMode; seconds: string;
  inherited?: { label: string; value: string }; errorId?: string;
  onMode: (mode: TimeoutMode) => void; onSeconds: (seconds: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const info = fieldInfo[setting];
  const modes: TimeoutMode[] = inherited ? ['inherit', 'value'] : ['value'];
  if (info.off) modes.push('off');
  const value = mode === 'value' ? <>
    <input ref={input} aria-label={`${label}秒数`} aria-invalid={!!errorId} aria-describedby={errorId}
      type="number" step={setting === 'keepalive_interval' ? '1' : 'any'} min={setting === 'model_timeout' ? undefined : 0}
      value={seconds} onChange={event => onSeconds(event.target.value)} />
    <span aria-hidden="true">秒</span>
  </> : <>
    <span>{mode === 'off' ? `已${info.off}` : inherited?.label}</span>
    <strong>{mode === 'off' ? '0 秒' : inherited?.value}</strong>
  </>;

  // 网络读取超时的模型规则只有秒数可填，无需单选项。
  if (modes.length === 1) return <div className="tm-single">{value}</div>;
  return <PlaneUnion className="tm-control" animate header={
    <div className="tm-modes" role="radiogroup" aria-label={`${label}${inherited ? '设置' : '方式'}`}>
      {modes.map((item, index) => <button key={item} type="button" role="radio" data-mode={item}
        data-plane-active={mode === item} aria-checked={mode === item} tabIndex={mode === item ? 0 : -1}
        title={item === 'inherit' ? inherited?.label : item === 'off' ? info.off : undefined}
        onClick={() => {
          if (mode !== item) onMode(item);
          if (item === 'value') requestAnimationFrame(() => {
            input.current?.focus();
            input.current?.select();
          });
        }}
        onKeyDown={event => {
          const next = { ArrowLeft: index - 1, ArrowUp: index - 1, ArrowRight: index + 1, ArrowDown: index + 1,
            Home: 0, End: modes.length - 1 }[event.key];
          if (next === undefined) return;
          event.preventDefault();
          const target = (next + modes.length) % modes.length;
          event.currentTarget.parentElement?.querySelectorAll('button')[target]?.focus();
          if (mode !== modes[target]) onMode(modes[target]);
        }}>
        {item === 'inherit' ? '默认' : item === 'value' ? '指定秒数' : '关闭'}
      </button>)}
    </div>
  }>{value}</PlaneUnion>;
}

function TimeoutField({ setting, value, globalValue, defaultSeconds, scope, suggestions, inheritanceLabel, onUpdate, onValidity }: {
  setting: TimeoutKey; value: unknown; globalValue: unknown; defaultSeconds: number;
  scope: 'global' | 'channel'; suggestions: string[]; inheritanceLabel: string;
  onUpdate: (draft: TimeoutDraft) => void; onValidity: (key: TimeoutKey, valid: boolean) => void;
}) {
  const [draft, setDraft] = useState(() => timeoutDraft(value, setting));
  const observed = useRef(JSON.stringify(value));
  const id = useId();
  const section = useRef<HTMLElement>(null);
  const info = fieldInfo[setting];
  const validation = validateTimeoutDraft(draft, setting);
  const signature = JSON.stringify(value);
  useEffect(() => {
    if (observed.current !== signature) {
      observed.current = signature;
      // External reloads must reset this field; controlled echoes retain its unfinished text.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDraft(timeoutDraft(value, setting));
    }
  }, [signature, value, setting]);
  useEffect(() => { onValidity(setting, validation.valid); }, [setting, validation.valid, onValidity]);
  const edit = (next: TimeoutDraft) => {
    const updated = { ...next, loadError: undefined };
    setDraft(updated);
    const valid = validateTimeoutDraft(updated, setting).valid;
    onValidity(setting, valid);
    if (valid) {
      // Ignore the controlled-value echo: preserve in-progress text such as "1.".
      observed.current = JSON.stringify(serializeTimeoutDraft(updated, setting));
      onUpdate(updated);
    }
  };
  const secondsFor = (mode: TimeoutMode, seconds: string) =>
    mode === 'value' && (!seconds || Number(seconds) <= 0) ? String(defaultSeconds) : seconds;
  const updateRow = (index: number, patch: Partial<TimeoutRow>) => edit({
    ...draft, rows: draft.rows.map((row, i) => i === index ? { ...row, ...patch } : row),
  });
  const focusRow = (index: number) => requestAnimationFrame(() => {
    const details = section.current?.querySelector('details');
    if (!details) return;
    const target = details.open ? details.querySelectorAll('input[list]')[index] ?? details.querySelector('.tm-add') : details.querySelector('summary');
    if (target instanceof HTMLElement) target.focus();
  });
  const inherited = timeoutDraft(globalValue, setting);
  const inheritedDefault = inherited.mode === 'off' ? 0 : inherited.mode === 'value' ? Number(inherited.seconds) : defaultSeconds;
  const defaultDescription = inheritedDefault <= 0 && setting !== 'model_timeout' ? fieldInfo[setting].off : `${inheritedDefault} 秒`;
  return <section ref={section} className="tm-field space-y-3 rounded-xl border border-border bg-background/50 p-3.5">
    <h4 className="text-sm font-medium text-foreground">{info.title}</h4>
    <TimeoutControl setting={setting} label={`${info.title}默认`} mode={draft.mode} seconds={draft.seconds}
      inherited={{ label: scope === 'channel' ? inheritanceLabel : '使用服务默认', value: defaultDescription }}
      errorId={validation.defaultError ? `${id}-error` : undefined}
      onMode={mode => edit({ ...draft, mode, seconds: secondsFor(mode, draft.seconds) })}
      onSeconds={seconds => edit({ ...draft, seconds })} />
    {validation.defaultError && <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
      {validation.defaultError} <button type="button" className="rounded-lg px-2 py-1 underline underline-offset-2" onClick={() => {
        edit({ mode: 'inherit', seconds: '', rows: [] });
        section.current?.querySelector<HTMLButtonElement>('[data-mode="inherit"]')?.focus();
      }}>清除此项配置</button>
    </p>}
    <details open={draft.rows.length > 0 || undefined} className="border-t border-border pt-2.5">
      <summary className="cursor-pointer rounded-lg text-xs font-medium text-muted-foreground transition-all duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">按模型覆盖{draft.rows.length > 0 ? ` (${draft.rows.length})` : ''}</summary>
      <div className="mt-2.5 space-y-2.5">
        <datalist id={`${id}-models`}>{suggestions.map(model => <option key={model} value={model} />)}</datalist>
        {draft.rows.map((row, index) => {
          const label = `${info.title}模型规则 ${index + 1}`;
          const error = validation.rowErrors[index];
          const errorId = error ? `${id}-error-${index}` : undefined;
          return <div key={index} className="tm-rule space-y-2">
            <div className="flex items-center gap-2">
              <input aria-label={label} aria-invalid={!!error} aria-describedby={errorId}
                list={`${id}-models`} placeholder="模型名或子串（不含 *）" value={row.name} className={inputClass}
                onChange={event => updateRow(index, { name: event.target.value })} />
              <button type="button" className={`${buttonClass} shrink-0 px-2`} aria-label={`删除${label}`} onClick={() => {
                edit({ ...draft, rows: draft.rows.filter((_, i) => i !== index) });
                focusRow(index);
              }}><Trash2 className="h-4 w-4" aria-hidden="true" /></button>
            </div>
            <TimeoutControl setting={setting} label={label} mode={row.mode} seconds={row.seconds} errorId={errorId}
              onMode={mode => { if (mode !== 'inherit') updateRow(index, { mode, seconds: secondsFor(mode, row.seconds) }); }}
              onSeconds={seconds => updateRow(index, { seconds })} />
            {error && <p id={errorId} role="alert" className="text-xs text-destructive">{error}</p>}
          </div>;
        })}
        <button type="button" className={`tm-add ${buttonClass}`} onClick={() => {
          edit({ ...draft, rows: [...draft.rows, { name: '', mode: 'value', seconds: String(defaultSeconds) }] });
          focusRow(draft.rows.length);
        }}><Plus className="h-4 w-4" aria-hidden="true" />添加模型规则</button>
      </div>
    </details>
  </section>;
}

export function TimeoutSettings({ preferences, onChange, scope, globalPreferences = {}, parentPreferences = {}, defaults, modelSuggestions = [], onValidityChange, inheritanceLabel = '沿用全局配置' }: TimeoutSettingsProps) {
  const fallback = defaults ?? CODE_TIMEOUT_DEFAULTS;
  const [previewModel, setPreviewModel] = useState('');
  const [upstreamModel, setUpstreamModel] = useState('');
  const [validity, setValidity] = useState<Record<TimeoutKey, boolean>>({ stream_header_timeout: true, model_timeout: true, keepalive_interval: true });
  const updateValidity = useCallback((key: TimeoutKey, valid: boolean) => setValidity(previous => previous[key] === valid ? previous : { ...previous, [key]: valid }), []);
  const valid = TIMEOUT_KEYS.every(key => validity[key]);
  useEffect(() => { onValidityChange?.(valid); }, [valid, onValidityChange]);
  const suggestions = [...new Set(modelSuggestions)].filter(Boolean);
  const inheritedDefaultValue = (key: TimeoutKey) => {
    // A child model map replaces the parent map, including its default.
    if (readTimeoutValue(preferences, key) != null) return readTimeoutValue(globalPreferences, key);
    const parent = readTimeoutValue(parentPreferences, key);
    if (typeof parent === 'number') return parent;
    if (parent && typeof parent === 'object' && !Array.isArray(parent) && 'default' in parent) return parent.default;
    return readTimeoutValue(globalPreferences, key);
  };
  return <div className="space-y-3">
    {TIMEOUT_KEYS.map(key => <TimeoutField key={key} setting={key} value={readTimeoutValue(preferences, key)} globalValue={inheritedDefaultValue(key)} defaultSeconds={fallback[key]} scope={scope} suggestions={suggestions} inheritanceLabel={Object.keys(parentPreferences).length > 0 && readTimeoutValue(preferences, key) != null ? '沿用全局（本项已独立）' : inheritanceLabel} onValidity={updateValidity} onUpdate={draft => onChange(writeTimeoutValue(preferences, key, serializeTimeoutDraft(draft, key)))} />)}
    <details className="rounded-xl border border-border p-3.5">
      <summary className="cursor-pointer rounded-lg text-xs font-medium text-muted-foreground transition-all duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">生效值预览</summary>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="text-xs text-muted-foreground">请求模型名<input aria-label="预览请求模型名" value={previewModel} onChange={event => setPreviewModel(event.target.value)} className={`${inputClass} mt-1`} placeholder="客户端请求模型名" /></label>
        <label className="text-xs text-muted-foreground">上游模型名（可选）<input aria-label="预览上游模型名" value={upstreamModel} onChange={event => setUpstreamModel(event.target.value)} className={`${inputClass} mt-1`} placeholder="映射后的模型名" /></label>
      </div>
      {!valid ? <p className="mt-3 text-xs text-destructive">请先修正上方输入项。</p> : previewModel.trim() ? (() => {
        const result = Object.fromEntries(TIMEOUT_KEYS.map(key => [key, resolveTimeoutPreview(key, preferences, globalPreferences, fallback, scope, previewModel.trim(), upstreamModel.trim() || previewModel.trim(), parentPreferences)])) as Record<TimeoutKey, ReturnType<typeof resolveTimeoutPreview>>;
        const read = result.model_timeout.value;
        const header = result.stream_header_timeout.value;
        const heartbeat = result.keepalive_interval.value;
        const sources = { channel: '本渠道', parent: '主渠道', global: '全局', default: '默认' };
        return <div className="mt-3 space-y-2">
          <dl className="space-y-1.5 text-xs">{TIMEOUT_KEYS.map(key => <div key={key} className="flex flex-wrap justify-between gap-2"><dt>{fieldInfo[key].title}</dt><dd className="min-w-0 break-all text-muted-foreground">{result[key].value <= 0 && key !== 'model_timeout' ? '关闭' : `${result[key].value} 秒`} · {sources[result[key].source]} · {result[key].rule === 'default' ? '默认' : result[key].rule}</dd></div>)}</dl>
          {header > 0 && read > 0 && header > read && <p className="text-xs text-muted-foreground">首包上限受网络超时限制，实际按 {read} 秒执行。</p>}
          {heartbeat > 0 && read > 0 && heartbeat >= read && <p className="text-xs text-destructive">心跳间隔不小于网络超时，当前不会启用心跳。</p>}
        </div>;
      })() : null}
    </details>
  </div>;
}
