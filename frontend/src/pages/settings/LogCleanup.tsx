import { useState } from 'react';
import { Search, Trash2 } from 'lucide-react';
import { PlaneSelect } from '../../components/PlaneSelect';
import { apiFetch } from '../../lib/api';
import { cleanupFields, cleanupPayload, initialCleanup, type CleanupDraft } from './fields';

interface CleanupResult {
  dry_run: boolean;
  matched_rows: number;
  affected_rows: number;
  non_null_counts: Record<string, number>;
}

export function LogCleanup() {
  const [draft, setDraft] = useState(initialCleanup);
  const [confirm, setConfirm] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<CleanupResult>();
  const [error, setError] = useState('');
  const deleting = draft.action === 'delete_rows';
  const phrase = deleting ? 'DELETE' : 'CLEAR';
  const confirmed = confirm.trim().toUpperCase() === phrase;

  function update(patch: Partial<CleanupDraft>) {
    setDraft({ ...draft, ...patch });
    setError('');
    setResult(undefined);
    setConfirm('');
  }

  async function run(preview: boolean) {
    if (running || (!preview && !confirmed)) return;
    try {
      const payload = cleanupPayload(draft, preview);
      if (!preview && !window.confirm(`确定${deleting ? '删除符合条件的整条日志' : '清空符合条件的日志字段'}吗？此操作无法撤销。`)) return;
      setRunning(true);
      setResult(undefined);
      setError('');
      const response = await apiFetch('/v1/logs/cleanup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || data.message || `HTTP ${response.status}`);
      setResult(data);
      setConfirm('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '请求失败，请稍后重试');
    } finally {
      setRunning(false);
    }
  }

  return <fieldset className="sy-cleanup" disabled={running}>
    <div className="sy-heading"><div><h2>手动清理日志</h2>
      <p>独立于页面顶部的配置保存操作。建议先预览匹配范围，清理后无法恢复。</p>
    </div></div>
    <div className="sy-filters">
      <label>清理方式<PlaneSelect label="清理方式" value={draft.action}
        options={[{ value: 'clear_fields', label: '清空指定字段，保留日志' }, { value: 'delete_rows', label: '删除整条日志' }]}
        onChange={action => update({ action: action as CleanupDraft['action'] })} /></label>
      <label>时间范围<PlaneSelect label="时间范围" value={draft.time}
        options={[{ value: 'older_than_hours', label: '早于指定小时数' }, { value: 'custom_range', label: '自定义时间范围' }, { value: 'all', label: '不限时间' }]}
        onChange={time => update({ time: time as CleanupDraft['time'] })} /></label>
      {draft.time === 'older_than_hours' && <label>早于多少小时<input type="number" min={1} max={87600} value={draft.hours} onChange={e => update({ hours: e.target.value })} /></label>}
      {draft.time === 'custom_range' && <>
        <label>开始时间<input type="datetime-local" value={draft.start} onChange={e => update({ start: e.target.value })} /></label>
        <label>结束时间<input type="datetime-local" value={draft.end} onChange={e => update({ end: e.target.value })} /></label>
      </>}
      <label>渠道<input value={draft.provider} onChange={e => update({ provider: e.target.value })} placeholder="名称或 ID" /></label>
      <label>模型<input value={draft.model} onChange={e => update({ model: e.target.value })} placeholder="模型名称或片段" /></label>
      <label>API Key<input value={draft.api_key} onChange={e => update({ api_key: e.target.value })} placeholder="名称、分组或前缀" /></label>
      <label>状态码<input value={draft.codes} onChange={e => update({ codes: e.target.value })} placeholder="400, 401, 429" /></label>
      <label>请求结果<PlaneSelect label="请求结果" value={draft.result}
        options={[{ value: 'all', label: '全部请求' }, { value: 'success', label: '仅成功' }, { value: 'failed', label: '仅失败' }]}
        onChange={result => update({ result: result as CleanupDraft['result'] })} /></label>
      <label className="sy-check"><input type="checkbox" checked={draft.flagged} onChange={e => update({ flagged: e.target.checked })} />仅清理已标记的日志</label>
    </div>
    {deleting ? <p className="sy-danger">本次操作会删除符合条件的整条日志，包括基础统计信息。</p> : <fieldset className="sy-fields">
      <legend>要清空的字段</legend>
      {Object.entries(cleanupFields).map(([key, label]) => <label className="sy-check" key={key}>
        <input type="checkbox" checked={draft.fields.includes(key)} onChange={e => update({ fields: e.target.checked
          ? [...draft.fields, key] : draft.fields.filter(field => field !== key) })} />{label}
      </label>)}
    </fieldset>}
    <div className="sy-actions">
      <button type="button" onClick={() => run(true)}><Search />预览匹配结果</button>
      <input aria-label="清理确认词" placeholder={`执行前请输入 ${phrase}`} value={confirm} autoComplete="off" onChange={e => setConfirm(e.target.value)} />
      <button type="button" className="sy-danger" disabled={!confirmed} onClick={() => run(false)}><Trash2 />执行清理</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {running && <p role="status">正在处理…</p>}
    {result && <div className="sy-result" role="status">
      <strong>{result.dry_run ? '预览结果，未修改数据' : '清理完成'}</strong>
      <span>匹配 {result.matched_rows.toLocaleString()} 条</span><span>实际影响 {result.affected_rows.toLocaleString()} 条</span>
      {Object.keys(result.non_null_counts || {}).length > 0 && <dl aria-label="字段非空统计">
        {Object.entries(result.non_null_counts).map(([key, count]) => <div key={key}>
          <dt>{cleanupFields[key as keyof typeof cleanupFields] ?? key}</dt><dd>{count.toLocaleString()}</dd>
        </div>)}
      </dl>}
    </div>}
  </fieldset>;
}
