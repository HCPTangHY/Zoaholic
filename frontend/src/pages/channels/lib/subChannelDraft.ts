import type { HeaderEntry, ProviderFormData, SubChannelFormData } from '../types';
import { TIMEOUT_KEYS } from '../../../lib/timeoutSettings';

type Preferences = ProviderFormData['preferences'];
const TIMEOUT_FIELDS: readonly string[] = [...TIMEOUT_KEYS, 'header_timeout'];

export function ownSubChannelTimeouts(merged: Preferences, own: Preferences): Preferences {
  const next = { ...merged };
  for (const field of TIMEOUT_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(own, field)) next[field] = own[field];
    else delete next[field];
  }
  return next;
}

/** 保留显式设置的值，包括与父渠道暂时相同的超时和插件列表。 */
export function serializeSubChannelPreferences(merged: Preferences, parent: Preferences, own: Preferences = {}): Preferences {
  return Object.fromEntries(Object.entries(merged).filter(([field, value]) =>
    value !== undefined && (TIMEOUT_FIELDS.includes(field) || own[field] !== undefined || JSON.stringify(value) !== JSON.stringify(parent[field]))
  ));
}

export function readHeaders(headers: Record<string, unknown> = {}): HeaderEntry[] {
  return Object.entries(headers).flatMap(([key, value]) =>
    (Array.isArray(value) ? value : [value]).map(item => ({ key, value: String(item).trim() }))
  );
}

export function writeHeaders(entries: HeaderEntry[]) {
  const headers: Record<string, string | string[]> = Object.create(null);
  for (const entry of entries) {
    const key = entry.key.trim();
    if (!key) continue;
    const value = entry.value.trim();
    const previous = headers[key];
    if (previous === undefined) headers[key] = value;
    else if (Array.isArray(previous)) previous.push(value);
    else headers[key] = [previous, value];
  }
  return Object.keys(headers).length ? headers : undefined;
}

export function effectiveSubPreferences(parent: Preferences, own: Preferences): Preferences {
  const next = { ...parent };
  for (const [key, value] of Object.entries(own)) {
    if (value !== undefined) next[key] = value;
  }
  return next;
}

/** 表单已经解析过密钥与映射，直接复用其形状，避免按后端格式再次解析。 */
export function childEditorForm(parent: ProviderFormData, sub: SubChannelFormData): ProviderFormData {
  const preferences = effectiveSubPreferences(parent.preferences, sub.preferences);
  return structuredClone({
    provider: `${parent.provider}:${sub.engine || 'sub'}`,
    engine: sub.engine,
    remark: sub.remark || '',
    enabled: sub.enabled !== false,
    base_url: sub.base_url || parent.base_url,
    token_url: sub.token_url || parent.token_url,
    model_prefix: sub.model_prefix || parent.model_prefix,
    models: sub.models,
    mappings: sub.mappings,
    api_keys: parent.api_keys,
    groups: parent.groups,
    preferences: ownSubChannelTimeouts(preferences, sub.preferences),
    sub_channels: [],
  });
}

/** 仅写回选中的子渠道。主渠道标识、密钥、分组、其他子渠道均沿用原草稿。 */
export function applyDraftChild(
  parent: ProviderFormData, index: number, child: ProviderFormData, preferences: Preferences, modelInput: string,
): ProviderFormData {
  const sub = parent.sub_channels[index];
  const override = (key: 'base_url' | 'token_url' | 'model_prefix') =>
    !sub[key] && child[key] === parent[key] ? '' : child[key];
  const updated: SubChannelFormData = {
    ...sub,
    engine: child.engine,
    remark: child.remark,
    enabled: child.enabled,
    models: child.models,
    mappings: child.mappings,
    base_url: override('base_url'),
    token_url: override('token_url'),
    model_prefix: override('model_prefix'),
    preferences,
    _modelInput: modelInput,
    _collapsed: false,
  };
  const subChannels = [...parent.sub_channels];
  subChannels[index] = updated;
  return { ...parent, sub_channels: subChannels };
}
