import { GroupedPluginForm } from './GroupedPluginForm';
import { parseProviderConfig, type ConfigForm } from '../lib/pluginConfigForm';
import { useEffect, useState } from 'react';
import { formatConfig } from '../lib/pluginEntries';
import type { ParamSchema } from './PluginParamsForm';

export interface PluginProviderConfigMetadata {
  key: string;
  type?: 'json' | 'text';
  title?: string;
  description?: string;
  example?: unknown;
  form?: ConfigForm;
}

export interface PluginConfigMetadata {
  params_hint?: string;
  params_schema?: ParamSchema[];
  provider_config?: PluginProviderConfigMetadata;
}

export function PluginProviderConfigFields({ meta, raw, disabled, invalid, opened, onChange, options = '' }: {
  options?: string;
  meta: PluginProviderConfigMetadata;
  raw: string;
  disabled: boolean;
  invalid: boolean;
  opened: boolean;
  onChange: (text: string) => void;
}) {
  if (meta.form) return <GroupedPluginForm form={meta.form} raw={raw} disabled={disabled} options={options} onChange={onChange} />;
  return (
    <details className="ips-config" open={opened}>
      <summary>{meta.title || (meta.type === 'text' ? '渠道配置' : '渠道配置（JSON）')}</summary>
      {meta.description && <p className="ips-info">{meta.description}</p>}
      <textarea rows={meta.type === 'text' ? 3 : 5} disabled={disabled && !invalid}
        aria-label={meta.title || '渠道配置'} aria-invalid={invalid} spellCheck={false}
        value={raw} placeholder={meta.example != null ? formatConfig(meta, meta.example) : ''}
        onChange={event => onChange(event.target.value)} />
      {invalid && <p role="alert">配置不是有效的 JSON</p>}
      <div className="ips-actions">
        {meta.type !== 'text' && <button type="button" disabled={disabled || invalid || !raw.trim()}
          onClick={() => onChange(formatConfig(meta, JSON.parse(raw)))}>格式化</button>}
        {meta.example != null && <button type="button" disabled={disabled}
          onClick={() => onChange(formatConfig(meta, meta.example))}>填入示例</button>}
        <button type="button" disabled={disabled && !invalid} onClick={() => onChange('')}>清空</button>
      </div>
    </details>
  );
}

export function InlineProviderConfig({ meta, value, onChange, onValidityChange, options, clearOptions }: {
  options?: string;
  clearOptions?: () => void;
  meta: PluginProviderConfigMetadata;
  value: unknown;
  onChange: (key: string, value: unknown) => void;
  onValidityChange: (valid: boolean) => void;
}) {
  // Keep the user's whitespace/caret until another editor changes this preference.
  const [draft, setDraft] = useState({ value, raw: formatConfig(meta, value), invalid: false });
  if (!Object.is(value, draft.value)) setDraft({ value, raw: formatConfig(meta, value), invalid: false });
  useEffect(() => {
    onValidityChange(!draft.invalid);
    return () => onValidityChange(true);
  }, [draft.invalid, onValidityChange]);
  const update = (raw: string) => {
    let next: unknown;
    if (raw.trim()) {
      if (meta.type === 'text') next = raw;
      else {
        try { next = parseProviderConfig(raw, meta.form); }
        catch { setDraft({ value, raw, invalid: true }); return; }
      }
    }
    setDraft({ value: next, raw, invalid: false });
    if (meta.form && options) clearOptions?.();
    onChange(meta.key, next);
  };
  return <PluginProviderConfigFields meta={meta} raw={draft.raw} disabled={false} invalid={draft.invalid}
    opened options={draft.invalid ? '' : options} onChange={update} />;
}
