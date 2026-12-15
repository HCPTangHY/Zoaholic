import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';
import { PlaneUnion } from '../pages/channels/components/PlaneUnion';
import { PlaneSelect } from './PlaneSelect';

interface Props { id: string; token: string; name: string }
interface UsageRow { request_count?: number; total_tokens?: number; recorded_cost?: number }

export function KeyBranchUsage({ id, token, name }: Props) {
  const [scope, setScope] = useState<'direct' | 'branch'>('direct');
  const [hours, setHours] = useState(24);
  const query = new URLSearchParams({ api_key_id: id, key_scope: scope, hours: String(hours) }).toString();
  const [result, setResult] = useState<{ query: string; rows: UsageRow[]; error?: string }>();
  const current = result?.query === query ? result : undefined;
  const rows = current?.rows ?? [];
  const error = current?.error;
  const loading = !current;
  useEffect(() => {
    const controller = new AbortController();
    apiFetch(`/v1/stats/usage_analysis?${query}`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal })
      .then(async response => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.detail || '读取用量失败');
        if (!controller.signal.aborted) setResult({ query, rows: result.data || [] });
      })
      .catch(cause => { if (!controller.signal.aborted) setResult({ query, rows: [], error: String(cause.message || cause) }); });
    return () => controller.abort();
  }, [query, token]);
  const totals = rows.reduce((sum, row) => ({ requests: sum.requests + (row.request_count || 0), tokens: sum.tokens + (row.total_tokens || 0), cost: sum.cost + (row.recorded_cost || 0) }), { requests: 0, tokens: 0, cost: 0 });
  return <PlaneUnion className="ke-branch" animate header={<>
    {(['direct', 'branch'] as const).map(mode => <button key={mode} type="button" aria-pressed={scope === mode}
      data-plane-active={scope === mode || undefined} onClick={() => setScope(mode)}>{mode === 'direct' ? '直接调用' : '包含全部下级'}</button>)}
  </>}>
    <div className="ke-between"><strong>{name}</strong>
      <PlaneSelect compact label="统计时间" value={String(hours)} onChange={value => setHours(Number(value))} options={[
        { value: '24', label: '24 小时' }, { value: '168', label: '7 天' }, { value: '720', label: '30 天' },
      ]} />
    </div>
    {loading ? <p role="status">正在读取…</p> : error ? <p role="alert">{error}</p> : <dl>
      <div><dt>请求量</dt><dd>{totals.requests.toLocaleString()}</dd></div>
      <div><dt>Token 总量</dt><dd>{totals.tokens.toLocaleString()}</dd></div>
      <div><dt>记录费用</dt><dd>${totals.cost.toFixed(6)}</dd></div>
    </dl>}
    <p className="ke-note">按调用时的归属统计。分支汇总已包含直接调用，请勿重复相加。</p>
  </PlaneUnion>;
}
