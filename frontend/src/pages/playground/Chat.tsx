import { memo, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, Braces, ChevronDown, ChevronUp, Clock3, Code2, Copy, Gauge, Layers,
  Lightbulb, Paperclip, Pencil, Play, Radio, RefreshCw, Square, Trash2, X, Zap,
} from 'lucide-react';
import { MarkdownRenderer } from '../../components/MarkdownRenderer';
import { toastError } from '../../components/Toast';
import {
  formatAttachmentSize, isSupportedPlaygroundAttachment, MAX_PLAYGROUND_ATTACHMENT_COUNT,
  MAX_PLAYGROUND_ATTACHMENT_SIZE, readPlaygroundAttachment, type PlaygroundAttachment,
} from '../../lib/playgroundAttachments';
import { PlaneUnion } from '../channels/components/PlaneUnion';
import { IconButton, Logo, Modal, Outline } from './Controls';
import { modelOf, speed, statusText, turnText, type Exchange, type Turn } from './request';
import type { Patch, Session } from './session';

const Answer = memo(function Answer({ text }: { text: string }) {
  const content = text.trimStart().startsWith('{') ? `\`\`\`json\n${text}\n\`\`\`` : text;
  return <MarkdownRenderer content={content} className="pg-markdown" />;
});
function Reason({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const summary = text.trim();
  if (!summary) return null;
  const button = <button data-plane-active={open} aria-expanded={open} onClick={() => setOpen(!open)}><Lightbulb className="amber" />思考摘要{open ? <ChevronUp /> : <ChevronDown />}</button>;
  return open ? <PlaneUnion className="reason open" header={button}><p>{summary}</p></PlaneUnion> : <div className="reason">{button}</div>;
}
function Metrics({ log, show }: { log: Exchange; show: () => void }) {
  const rate = speed(log);
  return <button className="metrics muted" title="查看本次请求" onClick={show}>
    {log.stream && log.first !== undefined ? <span><Zap />首字 {log.first} ms</span> : <span><Clock3 />耗时 {log.ms} ms</span>}
    {!!rate && <span><Gauge />{rate} t/s</span>}{log.total !== undefined && <span><Layers />{log.total} tokens</span>}
  </button>;
}
interface Props {
  s: Session; patch: Patch; send: (at?: number, text?: string) => void; copy: (text: string) => void;
  edit: (index: number) => void; remove: (index: number) => void; toggleStream: () => void; show: (log: Exchange) => void;
  scroll: React.MutableRefObject<Map<number, number>>;
}
export function Chat({ s, patch, send, copy, edit, remove, toggleStream, show, scroll }: Props) {
  const [preview, setPreview] = useState<PlaygroundAttachment>();
  const [drag, setDrag] = useState(false);
  const timeline = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const down = useRef<HTMLButtonElement>(null);
  const busy = !!s.job, locked = busy || !!s.reading;
  const model = modelOf(s.body);
  function latest() {
    const el = timeline.current!;
    el.scrollTop = el.scrollHeight;
    down.current!.hidden = true;
  }
  useLayoutEffect(() => {
    const el = timeline.current!;
    el.scrollTop = scroll.current.get(s.id) ?? el.scrollHeight;
    down.current!.hidden = el.scrollHeight - el.clientHeight - el.scrollTop < 52;
  }, [scroll, s.id]);
  useLayoutEffect(() => {
    const field = input.current!;
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight}px`;
    if (down.current!.hidden) latest();
  }, [s.draft, s.files, s.turns, s.job]);
  async function attach(files: File[]) {
    if (locked || !files.length) return;
    if (s.files.length + files.length > MAX_PLAYGROUND_ATTACHMENT_COUNT) return toastError(`最多添加 ${MAX_PLAYGROUND_ATTACHMENT_COUNT} 个附件。`);
    for (const file of files) {
      if (!isSupportedPlaygroundAttachment(file)) return toastError(`不支持 ${file.name}，请添加图片、PDF 或文本文件。`);
      if (file.size > MAX_PLAYGROUND_ATTACHMENT_SIZE) return toastError(`${file.name} 超过 ${formatAttachmentSize(MAX_PLAYGROUND_ATTACHMENT_SIZE)} 限制。`);
    }
    patch({ reading: true });
    try {
      const added = await Promise.all(files.map(readPlaygroundAttachment));
      patch(prev => ({ files: [...prev.files, ...added], reading: false }));
    } catch (err) {
      patch({ reading: false });
      toastError(err instanceof Error ? err.message : String(err), '读取附件失败');
    }
  }
  const fileButton = (file: PlaygroundAttachment) => <button className="pg-file" key={file.id} title={`预览 ${file.name}`} onClick={() => setPreview(file)}>
    {file.kind === 'image' ? <img src={file.dataUrl} alt="" /> : <Paperclip />}<span className="cut">{file.name}</span>
  </button>;
  function renderTurn(t: Turn, i: number) {
    const { message, log } = t, text = turnText(t);
    const user = message.role === 'user', failed = message.role === 'error';
    const reason = log?.reasoning || (typeof message.reasoning_content === 'string' ? message.reasoning_content : '');
    const tools = <>
      <IconButton icon={Copy} title="复制消息" onClick={() => copy(text)} />
      {!failed && (typeof message.content === 'string' || t.files) && <IconButton icon={Pencil} title={user ? '编辑并重发' : '编辑回复'} disabled={locked} onClick={() => edit(i)} />}
      <IconButton icon={RefreshCw} title={user ? '重发' : '重新生成'} disabled={locked} onClick={() => { latest(); send(i); }} />
      <IconButton icon={Trash2} title="删除此条及以下消息" disabled={locked} onClick={() => remove(i)} />
    </>;
    if (user) return <article className="msg" key={i}><div className="question">{text}{t.files?.map(fileButton)}</div><div className="qtools">{tools}</div></article>;
    return <article className="msg" key={i}>
      <div className="by row"><Logo model={log?.model || model} /><span className="cut">{log?.model || model}</span>
        {log && <span className="stamp mono">{log.stamp}</span>}{failed && log && <small className="bad">{statusText(log)}</small>}</div>
      {!failed && reason && <Reason text={reason} />}
      {failed ? <div className="error">{text}</div> : s.markdown ? <Answer text={text} /> : <div className="answer">{text}</div>}
      <div className="receipt">{log && !failed && <Metrics log={log} show={() => show(log)} />}
        <div className="message-tools row">{tools}{log && <button className="rawlink" disabled={busy} onClick={() => show(log)}><Code2 />原始响应</button>}</div>
      </div>
    </article>;
  }
  function submit() { latest(); send(); }
  return <div className="pg-chat" onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrag(!locked); } }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false); }}
    onDrop={e => { e.preventDefault(); setDrag(false); void attach(Array.from(e.dataTransfer.files)); }}>
    <div className="pg-timeline" ref={timeline} tabIndex={0} aria-label="消息记录" onScroll={e => {
      const el = e.currentTarget;
      down.current!.hidden = el.scrollHeight - el.clientHeight - el.scrollTop < 52;
      if (down.current!.hidden) scroll.current.delete(s.id);
      else scroll.current.set(s.id, el.scrollTop);
    }}>
      <div className="pg-thread">{s.turns.map(renderTurn)}
        {s.job ? <article className="msg"><div className="by row"><Logo model={s.job.model} /><span className="cut">{s.job.model}</span><small>生成中</small></div>
          {s.job.reasoning && <Reason text={s.job.reasoning} />}<div className="answer typing">{s.job.text}</div></article>
          : !s.turns.length && <div className="empty"><Logo model={model} /><h2>{model || '选择模型'}</h2><p>发送一条消息，或直接编辑请求体。</p>
            <div className="row"><button onClick={() => { patch({ draft: '给我一个最小的流式请求示例，如何判断回复结束？' }); input.current?.focus(); }}><Play />载入示例</button>
              <button onClick={() => patch({ view: 'api' })}><Braces />API 调试</button></div></div>}
      </div>
    </div>
    <div className="pg-bottom"><button ref={down} className="pg-down" aria-label="回到最新消息" hidden onClick={latest}><ArrowDown /></button>
      <div className="pg-composer"><Outline />
        <input type="file" hidden multiple accept="image/*,.pdf,.txt,.md,.markdown,.json,.csv,.xml,.yaml,.yml" ref={upload}
          onChange={e => { void attach(Array.from(e.target.files || [])); e.target.value = ''; }} />
        <div className="pg-files row">{s.files.map(file => <span className="file" key={file.id}>{fileButton(file)}
          <IconButton icon={X} title="移除附件" onClick={() => patch({ files: s.files.filter(f => f !== file) })} /></span>)}</div>
        <textarea ref={input} className="pg-input" rows={1} aria-label="输入消息" value={s.draft} placeholder={s.invalid ? '请先在 API 调试中修正 JSON' : '输入消息，或将文件拖到这里…'}
          onChange={e => patch({ draft: e.target.value })} onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!locked) submit(); }
          }} />
        <div className="pg-tools row">
          <button disabled={locked} title="添加附件" onClick={() => upload.current?.click()}><Paperclip /><span className="hint">{s.reading ? '读取中' : '附件'}</span></button><span className="divider" />
          <button disabled={busy || !!s.invalid} title="切换流式输出" onClick={toggleStream}><Radio className={s.body.stream ? 'blue' : ''} />{s.body.stream ? '流式' : '非流式'}</button>
          <small className="shortcut push">Enter 发送 · Shift + Enter 换行</small>
        </div>
        <button className="pg-send primary" aria-label={busy ? '停止' : '发送'} onClick={submit} disabled={!busy && (s.reading || (!s.draft.trim() && !s.files.length))}>
          {busy ? <Square /> : <ArrowUp />}<span>{busy ? '停止' : '发送'}</span>
        </button>
      </div>
    </div>
    {drag && <div className="pg-drop">松开即可添加附件</div>}
    {preview && <Modal title={preview.name} variant="pg-preview" close={() => setPreview(undefined)}>
      <p>{preview.mimeType} · {formatAttachmentSize(preview.size)}</p>
      {preview.kind === 'image' ? <img src={preview.dataUrl} alt={preview.name} /> : preview.mimeType === 'application/pdf'
        ? <iframe src={preview.dataUrl} title={preview.name} /> : <pre>{preview.previewText}</pre>}
    </Modal>}
  </div>;
}
