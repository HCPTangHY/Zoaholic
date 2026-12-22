import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Bot, Braces, Check, ChevronDown, ChevronRight, Code2, Copy, FileText, KeyRound,
  Lightbulb, Maximize2, PanelTop, Route, Settings2, UserRound, Wrench, X, type LucideIcon } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { PlaneUnion } from '../channels/components/PlaneUnion';
import { attempts, statusClass, type LogEntry } from './records';
import { parsePayload, pretty, type Payload } from './payload';
import './PayloadView.css';

type Mode = '解析' | '格式化' | '原文';
type Variant = 'request' | 'response' | 'headers';
const fields = [
  ['request_headers', '客户端请求头', 'headers'],
  ['request_body', '客户端请求体', 'request'],
  ['upstream_request_headers', '上游请求头', 'headers'],
  ['upstream_request_body', '上游请求体', 'request'],
  ['upstream_response_headers', '上游响应头', 'headers'],
  ['upstream_response_body', '上游响应体', 'response'],
  ['response_body', '客户端响应体', 'response'],
] as const;

function CopyButton({ text, label }: { text: string; label: string }) {
  const [feedback, setFeedback] = useState('');
  async function copy() {
    try { await navigator.clipboard.writeText(text); setFeedback('已复制'); }
    catch { setFeedback('请手动复制'); }
    window.setTimeout(() => setFeedback(''), 1600);
  }
  return <button className="lg-mini lg-copy" title={`复制${label}`} aria-label={`复制${label}`} onClick={copy}>
    {feedback === '已复制' ? <Check /> : <Copy />}{feedback && <span role="status">{feedback}</span>}
  </button>;
}

function highlight(line: string) {
  return line.split(/("(?:\\.|[^"\\])*"\s*:?|\b(?:null|true|false|\d+(?:\.\d+)?|function|return|const|if)\b)/g)
    .map((part, i) => i % 2 === 0 ? part : <span key={i} className={part.endsWith(':') ? 'lg-prop' : part.startsWith('"') ? 'lg-str' : 'lg-literal'}>{part}</span>);
}

function Source({ text, language }: { text: string; language?: string }) {
  // 大段 SSE 或内嵌文件直接渲染文本，避免创建数十万个高亮节点。
  const lines = text.length <= 65536 ? text.split('\n') : [];
  return <div className="lg-source">
    {language && <div className="lg-codebar"><span><Code2 />{language}</span><CopyButton text={text} label="代码" /></div>}
    <pre tabIndex={0}>{lines.length && lines.length <= 1500 ? lines.map((line, i) =>
      <span key={i} data-line={i + 1}>{highlight(line)}{i < lines.length - 1 ? '\n' : ''}</span>) : text}</pre>
  </div>;
}

function RichText({ text }: { text: string }) {
  if (text.length > 65536) return <Source text={text} />;
  // 日志来自外部输入。仅展示内容，不解析 HTML，不加载远程图片或链接。
  return <div className="lg-markdown"><Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
    img: ({ alt }) => <span>〔图片 {alt}〕</span>, a: ({ children }) => <span>{children}</span>,
    table: ({ children }) => <div className="lg-scroll"><table>{children}</table></div>,
    pre: ({ node }) => {
      const code = node?.children[0];
      if (code?.type !== 'element') return null;
      const name = String(code.properties.className || '').replace(/^language-/, '');
      const value = code.children.map(item => item.type === 'text' ? item.value : '').join('');
      return <Source text={value.replace(/\n$/, '')} language={name || 'text'} />;
    },
  }}>{text}</Markdown></div>;
}

type FoldProps = {
  title: string; icon: LucideIcon; open: boolean; onToggle: () => void; children: ReactNode;
  summary?: string; count?: number; actions?: ReactNode; nested?: boolean;
};
function Fold({ title, icon: Icon, open, onToggle, children, summary, count, actions, nested }: FoldProps) {
  const id = useId();
  const header = <>
    <button className="lg-handle" aria-expanded={open} aria-controls={open ? id : undefined}
      data-plane-active={open || undefined} onClick={onToggle}>
      {open ? <ChevronDown /> : <ChevronRight />}<Icon /><span>{title}</span>
      {count != null && <b title={`${count} 条消息`}>{count > 99 ? '99+' : count}</b>}
    </button>
    {open && actions ? <div className="lg-actions">{actions}</div> : <small>{summary}</small>}
  </>;
  return <PlaneUnion header={header} notch={open && count != null ? (count > 99 ? 30 : 22) : 0}
    className={`lg-fold ${nested ? 'lg-internal' : 'lg-field'}`}>
    {open && <div className="lg-inside" id={id}>{children}</div>}
  </PlaneUnion>;
}

function MessagePart({ title, icon, initial = false, summary, actions, children }: Pick<FoldProps, 'title' | 'icon' | 'summary' | 'actions' | 'children'> & { initial?: boolean }) {
  const [open, setOpen] = useState(initial);
  return <Fold nested title={title} icon={icon} open={open} onToggle={() => setOpen(!open)} summary={summary} actions={actions}>{children}</Fold>;
}

function toolTable(text: string) {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  const plain = (v: unknown) => v === null || ['boolean', 'string', 'number'].includes(typeof v);
  const entries = Array.isArray(value) ? [['结果', value] as const] : value && typeof value === 'object' ? Object.entries(value) : [];
  const arrays = entries.filter(([, v]) => Array.isArray(v));
  const other = entries.filter(([, v]) => plain(v));
  if (arrays.length !== 1 || other.length + 1 !== entries.length) return null;
  const [name, rows] = arrays[0];
  if (!Array.isArray(rows) || !rows.length || rows.length > 200) return null;
  const keys = Object.keys(rows[0] || {});
  if (!keys.length || keys.length > 20 || !rows.every(row => row && typeof row === 'object' && !Array.isArray(row)
    && Object.keys(row).length === keys.length && keys.every(k => plain(row[k])))) return null;
  return { caption: [...other.map(([k, v]) => `${k} = ${String(v)}`), `${name} [${rows.length}]`].join(' · '), keys, rows };
}

function ToolOutput({ text }: { text: string }) {
  const [raw, setRaw] = useState(false);
  const table = useMemo(() => toolTable(text), [text]);
  if (!table) return <Source text={pretty(text)} />;
  return <div className="lg-tool-result"><div className="lg-codebar"><span>{table.caption}</span>
    <button aria-pressed={raw} onClick={() => setRaw(!raw)}>{raw ? '查看表格' : '查看 JSON'}</button></div>
    {raw ? <Source text={pretty(text)} /> : <div className="lg-scroll"><table>
      <thead><tr>{table.keys.map(key => <th key={key}>{key}</th>)}</tr></thead>
      <tbody>{table.rows.map((row, i) => <tr key={i}>{table.keys.map(key => <td key={key}>{String(row[key])}</td>)}</tr>)}</tbody>
    </table></div>}
  </div>;
}

const roles = new Map<string, [string, LucideIcon]>([
  ['system', ['系统', Settings2]], ['user', ['用户', UserRound]], ['assistant', ['助手', Bot]],
  ['model', ['助手', Bot]], ['tool', ['工具', Wrench]], ['info', ['提示', FileText]],
]);
function Message({ item, index }: { item: Payload['messages'][number]; index: number }) {
  const [label, Icon] = roles.get(item.role) ?? [item.role, FileText];
  return <article className="lg-message" data-role={item.role}>
    <div className="lg-role"><span><Icon /></span><strong>{label}</strong>{item.name && <code>{item.name}</code>}
      {item.id && <small>{item.id}</small>}<small>{String(index + 1).padStart(2, '0')}</small></div>
    {item.thinking && <MessagePart title="思考内容" icon={Lightbulb} summary={`${item.thinking.length} 字符`}><RichText text={item.thinking} /></MessagePart>}
    {item.text && (item.role === 'tool' ? <ToolOutput text={item.text} /> : <RichText text={item.text} />)}
    {item.calls?.map((call, i) => <MessagePart key={i} title={call.name || '工具调用'} icon={Wrench} initial summary={call.id}
      actions={<><code>{call.id}</code><CopyButton text={call.args} label="调用参数" /></>}>
      <Source text={pretty(call.args)} />
    </MessagePart>)}
  </article>;
}

function Parsed({ data, parsed, headers }: { data: string; parsed: Payload | null; headers: boolean }) {
  if (!parsed) {
    const formatted = pretty(data);
    let obj: unknown;
    try { obj = JSON.parse(formatted); } catch { return <Source text={data} />; }
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      if (headers) return <dl className="lg-headers">{Object.entries(obj).map(([name, value]) =>
        <div key={name}><dt>{name}</dt><dd>{typeof value === 'string' ? value : JSON.stringify(value)}</dd></div>)}</dl>;
      if ('error' in obj && obj.error && typeof obj.error === 'object' && 'message' in obj.error && typeof obj.error.message === 'string') {
        return <div className="lg-api-error"><strong>请求失败</strong><p>{obj.error.message}</p></div>;
      }
    }
    return <Source text={formatted} />;
  }
  return <><div className="lg-meta">{parsed.meta.filter(v => !v.startsWith('消息 ')).map(v =>
    <span key={v}>{v.replace('流式 true', '流式输出').replace('流式 false', '非流式输出')}</span>)}</div>
    {parsed.messages.map((item, i) => <Message key={i} item={item} index={i} />)}
  </>;
}

function Field({ title, data, variant }: { title: string; data: string; variant: Variant }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>('解析');
  const dialog = useRef<HTMLDialogElement>(null);
  const [reading, setReading] = useState(false);
  const parsed = useMemo(() => open && variant !== 'headers' ? parsePayload(data, variant) : null, [data, variant, open]);
  const isStream = /^\s*data:/m.test(data);
  const formatted = useMemo(() => {
    if (!open || mode !== '格式化') return data;
    return isStream ? data.replace(/^(data:\s*)([^\r\n]+)/gm, (_, prefix, body) => prefix + pretty(body)) : pretty(data);
  }, [data, isStream, mode, open]);
  const modes = <div className="lg-modes">{(['解析', '格式化', '原文'] as const).map(m =>
    <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>{m}</button>)}</div>;
  const copy = <CopyButton text={formatted} label={mode === '格式化' ? '格式化内容' : '原文'} />;
  const content = <div className="lg-payload" key={mode}>
    {mode === '解析' ? <Parsed data={data} parsed={parsed} headers={variant === 'headers'} /> : <Source text={formatted} />}
  </div>;
  return <Fold title={title} icon={variant === 'headers' ? PanelTop : Braces} open={open} onToggle={() => setOpen(!open)}
    count={variant === 'request' ? parsed?.messages.length : undefined}
    summary={`${variant === 'headers' ? 'HTTP' : isStream ? 'SSE' : '正文'} · ${data.length.toLocaleString('zh-CN')} 字符`}
    actions={<>{modes}{copy}<button className="lg-mini" title="放大阅读" aria-label={`放大${title}`}
      onClick={() => { setReading(true); dialog.current?.showModal(); }}><Maximize2 /></button></>}>
    {content}
    <dialog className="lg-reader" ref={dialog} aria-label={title} onClose={() => setReading(false)}>
      <div className="lg-actions"><strong>{title}</strong>{modes}{copy}
        <button className="lg-mini" aria-label="关闭阅读" onClick={() => dialog.current?.close()}><X /></button></div>
      {reading && content}
    </dialog>
  </Fold>;
}

export function PayloadView({ log }: { log: LogEntry }) {
  if (!fields.some(([key]) => log[key])) return <p className="lg-note">没有可用的请求和响应原文。</p>;
  return <div className="lg-flows">{fields.map(([key, title, variant]) => {
    const data = log[key];
    return data ? <Field key={key} title={title} data={data} variant={variant} />
      : <p className="lg-missing" key={key}>{title}<span>未记录</span></p>;
  })}</div>;
}

export function RetryPath({ log }: { log: LogEntry }) {
  const path = attempts(log);
  if (!path) return <Source text={log.retry_path || ''} />;
  if (!path.length) return null;
  return <section className="lg-retry"><h3><Route />重试路径<small>{path.length} 次尝试 · {path.length - 1} 次重试</small></h3>
    <ol>{path.map((hop, i) => {
      const hint = !hop.success && log.retry_rule_hints?.[i];
      return <li key={i}>
        <i>{i + 1}</i><div><strong>{hop.provider}</strong><span className="lg-up-key"><KeyRound />{hop.key || (hop.legacy ? '旧日志未记录 Key 编号' : '无可用 Key 编号')}</span></div>
        <div><code className={statusClass(hop.success, hop.code)}>{hop.code ?? '—'}</code>
          <span>{hop.success ? '请求成功' : hop.error || '请求失败'}</span></div>
        {hint && <small className="lg-rule-hint">
          按当前规则推断 · {hint.reason === 'default' ? '默认规则' : hint.reason} · {' '}
          <strong className={hint.duration === -1 ? 'lg-bad' : 'lg-warn'}>
            {hint.duration === -1 ? '预计永久禁用' : `预计冷却 ${hint.duration} 秒`}
          </strong>
        </small>}
      </li>;
    })}</ol>
  </section>;
}
