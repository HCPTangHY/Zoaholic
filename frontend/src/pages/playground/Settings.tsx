import { useState, type CSSProperties } from 'react';
import { Activity, ArrowUpRight, Blocks, PanelRightClose, Pencil, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { IconButton } from './Controls';
import { defaults, maxOutput, promptOf, setPrompt, statusText, type Exchange } from './request';
import { replaceBody, type Client, type Patch, type Session } from './session';

function NumberField({ value, min, max, step, label, disabled, change }: {
  value: unknown; min: number; max: number; step: number; label: string; disabled: boolean; change: (n: number) => void;
}) {
  const [draft, setDraft] = useState<string>();
  return <input className={`ctl ${step < 1 ? 'temp push' : ''}`} aria-label={label} type="number" min={min} max={max} step={step}
    value={draft ?? (typeof value === 'number' ? value : '')} disabled={disabled} placeholder="默认" onBlur={() => setDraft(undefined)}
    onChange={e => {
      const input = e.currentTarget;
      setDraft(input.value);
      if (input.value && input.validity.valid) change(input.valueAsNumber);
    }} />;
}
function Toggle({ label, checked, disabled, change }: { label: string; checked: boolean; disabled?: boolean; change: () => void }) {
  return <div className="row setting"><span>{label}</span><button className="plane-switch" role="switch" aria-checked={checked}
    aria-label={label} disabled={disabled} onClick={change}><span /></button></div>;
}
function Stats({ log, show, busy }: { log?: Exchange; show: () => void; busy: boolean }) {
  if (!log) return <div className="stats"><small>发送后显示用量和响应时间。</small></div>;
  const { input, output, total } = log;
  return <div className="stats">
    <div className="row stats-head"><Activity className="blue" />最近请求<span className={`mono push ${log.error || log.stopped ? 'bad' : 'good'}`}>{statusText(log)}</span></div>
    {input !== undefined && output !== undefined ? <>
      <div className="bar"><i style={{ width: `${100 * input / (input + output || 1)}%` }} /><i /></div>
      <div className="legend row"><span className="row"><i className="dot blue" />输入 <b>{input}</b></span><span className="row"><i className="dot good" />输出 <b>{output}</b></span><span>{total} tokens</span></div>
    </> : <small>{log.error ? '请查看原始响应中的错误信息。' : log.stopped ? '请求未完成。' : total === undefined ? '此响应未返回用量。' : `${total} tokens`}</small>}
    <div className="more"><span className="cut mono muted" title={log.requestId}>{log.stamp} · {log.ms} ms</span><button disabled={busy} onClick={show}>查看详情 <ArrowUpRight /></button></div>
  </div>;
}
export function Settings({ s, patch, toggleStream, clients, openClient, close, mobile, show }: {
  s: Session; patch: Patch; toggleStream: () => void; clients: Client[]; openClient: (client: Client) => void;
  close: () => void; mobile: boolean; show: () => void;
}) {
  const b = s.body, disabled = !!(s.invalid || s.job);
  const temp = typeof b.temperature === 'number' ? b.temperature : 1;
  const prompt = promptOf(b)?.content;
  function reset() {
    const body = setPrompt({ ...b, ...defaults }, '');
    patch({ ...replaceBody(body), markdown: true });
  }
  return <section className="pg-settings">
    <div className="row param-head"><SlidersHorizontal className="blue" /><h2>参数配置</h2>
      <div className="push row"><IconButton icon={RotateCcw} title="重置参数" disabled={disabled} onClick={reset} />
        <IconButton icon={mobile ? X : PanelRightClose} title="收起参数" onClick={close} /></div>
    </div>
    <div className="form">
      <label className="field"><span className="row">系统提示词 <Pencil className="tiny muted" /></span>
        <textarea className="box" value={typeof prompt === 'string' ? prompt : ''} disabled={disabled || (prompt != null && typeof prompt !== 'string')}
          placeholder={prompt && typeof prompt !== 'string' ? '请在请求体中编辑多段提示词' : '设置模型的角色和回答方式'} onChange={e => patch(replaceBody(setPrompt(b, e.target.value)))} />
      </label>
      <div className="field"><label className="row">Temperature<NumberField value={temp} min={0} max={2} step={0.05} label="Temperature 数值" disabled={disabled}
        change={temperature => patch(replaceBody({ ...b, temperature }))} /></label>
        <input type="range" aria-label="Temperature" value={temp} min={0} max={2} step={0.05} disabled={disabled}
          style={{ '--pc': `${Math.min(100, Math.max(0, temp * 50))}%` } as CSSProperties}
          onChange={e => patch(replaceBody({ ...b, temperature: e.target.valueAsNumber }))} />
      </div>
      <label className="row setting">最大输出<NumberField label="最大输出" min={1} max={maxOutput} step={1} value={b.max_tokens} disabled={disabled}
        change={max_tokens => patch(replaceBody({ ...b, max_tokens }))} /></label>
      <div className="settings-block"><Toggle label="流式输出" checked={b.stream === true} change={toggleStream} disabled={disabled} />
        <Toggle label="Markdown" checked={s.markdown} change={() => patch({ markdown: !s.markdown })} /></div>
      {!!clients.length && <details className="settings-block"><summary><Blocks />第三方客户端</summary>
        {clients.map((c, i) => <button key={i} onClick={() => openClient(c)}>{c.icon}<span className="cut">{c.name}</span></button>)}
      </details>}
      <Stats log={s.logs[0]} busy={!!s.job} show={show} />
    </div>
  </section>;
}
