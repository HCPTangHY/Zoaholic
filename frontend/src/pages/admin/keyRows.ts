import { keyTreeRows } from '../../lib/keyHierarchy.mjs';
import type { ApiKeyData, ApiKeyState, QuotaDisplayItem } from '../Admin';

export const statuses = ['全部', '正常', '需关注', '已禁用'] as const;
export type KeyStatus = typeof statuses[number];
export type EditorPage = '基础' | '权限' | '配额' | '访问控制' | '插件';
export type QuotaInfo = { items: QuotaDisplayItem[] };
export type KeySource = {
  keys: ApiKeyData[];
  effective: Record<string, ApiKeyData>;
  states: Record<string, ApiKeyState>;
  stateUnavailable?: boolean;
  quota: (api: string) => QuotaInfo;
};
export const emptyFilter = { query: '', group: '', role: '', tier: '', status: '全部' as KeyStatus };
export const maskKey = (api: string) => api.length <= 12 ? '••••••••' : `${api.slice(0, 5)}••••${api.slice(-4)}`;
export const nameOf = (key: ApiKeyData) => key.name || key.preferences?.name || '未命名密钥';

// 摘要的数值、单位和进度都取自同一条规则。分 IP 和分模型额度只用于提醒。
export function quotaSummary({ items }: QuotaInfo) {
  let lowest: QuotaDisplayItem | undefined;
  let ratio = Infinity;
  for (const item of items) {
    if (item.limit > 0 && item.remaining / item.limit < ratio) {
      lowest = item;
      ratio = item.remaining / item.limit;
    }
  }
  if (!lowest) return null;
  const fraction = Math.max(0, Math.min(1, ratio));
  const percent = fraction > 0 && fraction < .01 ? '<1%' : `${Math.round(fraction * 100)}%`;
  return { item: lowest, fraction, percent };
}

export function keyRows({ keys, effective, states, stateUnavailable, quota }: KeySource) {
  const ancestors: { name: string; blocked: string }[] = [];
  return keyTreeRows(keys).map((row, position) => {
    const { key, index, depth } = row;
    const id = key.id || `#${index}`;
    const name = nameOf(key);
    const parent = depth ? ancestors[depth - 1] : undefined;
    const config = (key.id && effective[key.id]) || key;
    const groups = config.groups ?? [config.group || config.preferences?.group || 'default'];
    const models = config.model ?? ['all'];
    const modelLabel = models.length === 0 ? '无模型授权' : models.includes('all') ? '全部模型'
      : models.length === 1 ? models[0] : `${models.length} 条规则`;
    const role = key.role || 'user';
    const masked = maskKey(key.api);
    const state = states[key.api];
    const items = quota(key.api).items;
    const summary = quotaSummary({ items });
    const reason = key.enabled === false ? '已禁用' : parent?.blocked ? '上级停用'
      : !groups.length ? '无分组授权' : !models.length ? '无模型授权'
      : state?.enabled === false ? '运行时停用' : summary?.fraction === 0 ? '额度耗尽'
      : summary && summary.fraction <= .2 ? '额度偏低' : stateUnavailable ? '状态未知' : '';
    const status: KeyStatus = key.enabled === false ? '已禁用' : reason ? '需关注' : '正常';
    const blocked = parent?.blocked || (key.enabled === false || state?.enabled === false ? name : '');
    ancestors[depth] = { name, blocked };
    const search = [name, masked, role, modelLabel, reason, ...groups, ...models].join(' ').toLowerCase();
    return { ...row, position, id, name, groups, models, modelLabel, role, masked, state, items, summary, reason,
      status, search, parent: parent?.name, blockedBy: parent?.blocked, byok: key.api.endsWith('*') };
  });
}
export type KeyRow = ReturnType<typeof keyRows>[number];

// 先在完整树中匹配，再从下往上补齐路径。路径节点不计入结果，搜索结束时恢复原折叠状态。
export function filterRows(rows: KeyRow[], filters: typeof emptyFilter, collapsed: Set<string>) {
  const { group, role, tier, status } = filters;
  const query = filters.query.trim().toLowerCase();
  const searching = Boolean(query || group || role || tier || status !== '全部');
  const counts = { 全部: 0, 正常: 0, 需关注: 0, 已禁用: 0 };
  const matched = new Set<string>();
  const paths = new Set<string>();
  for (const row of rows) {
    if (!row.search.includes(query) || (group && !row.groups.includes(group)) || (role && row.role !== role)) continue;
    if (tier === 'root' && row.depth || tier === 'child' && !row.depth || tier === 'byok' && !row.byok) continue;
    counts.全部++;
    counts[row.status]++;
    if (status === '全部' || status === row.status) matched.add(row.id);
  }
  if (searching) {
    for (let i = rows.length - 1; i >= 0; i--) {
      const { id, key } = rows[i];
      if (key.parent_id && (matched.has(id) || paths.has(id))) paths.add(key.parent_id);
    }
  }
  let hiddenBelow = Infinity;
  const visible = rows.filter(row => {
    if (searching) return matched.has(row.id) || paths.has(row.id);
    if (row.depth > hiddenBelow) return false;
    hiddenBelow = collapsed.has(row.id) ? row.depth : Infinity;
    return true;
  });
  return { visible, counts, matched, searching };
}
