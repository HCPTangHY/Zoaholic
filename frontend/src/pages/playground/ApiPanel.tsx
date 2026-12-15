import { memo, useLayoutEffect, useMemo, useRef } from 'react';
import { AlignLeft, ArrowUpRight, Braces, Check, ChevronDown, Copy, CornerDownRight, Loader2, Play, Plus, Square, Undo2, WrapText, X } from 'lucide-react';
import { PlaneUnion } from '../channels/components/PlaneUnion';
import { IconButton } from './Controls';
import { byteSize, displayHeaders, endpoint, masked, pretty, speed, statusText, type Exchange, type Header } from './request';
import { parseDraft, replaceBody, type Patch, type Session } from './session';

function fields(log: Exchange): Header[] {
  const rate = speed(log);
  return [
    ['请求 ID', log.requestId || '—'], ['状态', statusText(log)], ['模型', log.model], ['总耗时', `${log.ms} ms`],
    ['首字延迟', log.stream && log.first !== undefined ? `${log.first} ms` : '—'], ['生成速度', rate ? `${rate} tokens/s` : '—'],
    ['输入 / 输出', `${log.input ?? '—'} / ${log.output ?? '—'} tokens`], ['响应大小', `${byteSize(log.raw)} B`], ['身份', log.identity],
  ];
}
const headerText = (items: Header[]) => items.map(h => h.join(': ')).join('\n');
function HeadersEditor({ s, patch }: { s: Session; patch: Patch }) {
  const rows = displayHeaders(s.headers);
  function edit(row: number, col: number, value: string) {
    const headers = s.headers.slice();
    headers[row] = [...headers[row]];
    headers[row][col] = value;
    patch({ headers });
  }
  return <div className="hlist">
    {rows.map((pair, i) => <div className="pair" key={i}>
      {pair.map((v, j) => <input key={j} aria-label={`请求头${j ? '值' : '名称'} ${i + 1}`} value={v} autoComplete="off" spellCheck={false}
        placeholder={j ? '值' : '名称'} readOnly={i < 2 || !!s.job} onChange={e => edit(i - 2, j, e.target.value)} />)}
      {i >= 2 && <IconButton icon={X} title="删除请求头" disabled={!!s.job} onClick={() => patch({ headers: s.headers.filter((_, index) => index !== i - 2) })} />}
    </div>)}
    <button disabled={!!s.job} onClick={() => patch({ headers: [...s.headers, ['', '']] })}><Plus />添加请求头</button>
    <small>鉴权由所选身份提供。自定义请求头也会用于对话，请勿填写密钥。</small>
  </div>;
}

const Raw = memo(function Raw({ text, wrap, live }: { text: string; wrap: boolean; live: boolean }) {
  const ref = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current!.parentElement!;
    function scroll() { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 44; }
    el.addEventListener('scroll', scroll);
    return () => el.removeEventListener('scroll', scroll);
  }, []);
  useLayoutEffect(() => {
    const el = ref.current!.parentElement!;
    if (live && follow.current) el.scrollTop = el.scrollHeight;
  }, [text, live]);
  const content = useMemo(() => {
    if (live || text.length > 64000) return text;
    return text.split(/("(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?\b)/g).map((v, i, parts) => {
      if (i % 2 === 0) return v;
      const color = v.startsWith('"') ? (/^\s*:/.test(parts[i + 1]) ? 'key' : 'str') : /^[-0-9]/.test(v) ? 'num' : 'val';
      return <span className={color} key={i}>{v}</span>;
    });
  }, [text, live]);
  return <pre ref={ref} className={`syntax raw ${wrap ? '' : 'nowrap'}`}>{content}</pre>;
});

interface Props {
  s: Session; patch: Patch; run: () => void; copy: (v: string) => void; copyCurl: () => void;
  history: () => void; load: (log: Exchange) => void;
}
export function ApiPanel({ s, patch, run, copy, copyCurl, history, load }: Props) {
  const { body, invalid, job, requestTab, responseTab } = s;
  const source = useMemo(() => s.source ?? pretty(body), [body, s.source]);
  const size = useMemo(() => byteSize(source), [source]);
  const numbers = useRef<HTMLPreElement>(null);
  const log = job || s.logs[s.selected];
  const raw = responseTab === 'raw';
  const isBody = requestTab === 'body';
  const busy = !!job;
  const pairs = !log || busy || raw ? [] : responseTab === 'headers' ? log.responseHeaders : fields(log);
  const code = busy ? '运行中' : log ? statusText(log) : '未发送';
  const tone = busy ? 'blue' : !log ? 'muted' : log.stopped || log.error ? 'bad' : 'good';
  const status = <span className={`mono pill ${tone}`}>{code}</span>;
  const timing = log && !busy ? `${log.ms} ms` : '';
  const response = log?.raw || log?.error || (log?.stopped ? '已停止' : '');
  return <div className="pg-api">
    <div className="endpoint"><span className="method">POST</span><input aria-label="请求路径" readOnly value={endpoint} />
      <button className="curl" title="复制 cURL" aria-label="复制 cURL" onClick={copyCurl}><Copy /><span>cURL</span></button>
      <button className="primary" disabled={!busy && (!!invalid || !!s.reading)} onClick={run}>{busy ? <Square /> : <Play />}{busy ? '停止' : '运行'}</button>
    </div>
    <div className="dualnav">
      <button aria-pressed={s.side === 'request'} onClick={() => patch({ side: 'request' })}>请求</button>
      <button aria-pressed={s.side === 'response'} onClick={() => patch({ side: 'response' })}>响应 {status}</button>
      <span className="push muted mono">{timing}</span>
    </div>
    <div className="split">
      <section className={`pane ${s.side === 'request' ? 'shown' : ''}`} aria-label="请求">
        <div className="panetop row"><h3><ArrowUpRight className="blue" />请求</h3><small className="push">{busy ? '正在发送' : '编辑下一次请求'}</small></div>
        <PlaneUnion className="editor" header={<div className="etabs">
          <button data-plane-active={isBody} aria-pressed={isBody} onClick={() => patch({ requestTab: 'body' })}>请求体</button>
          <button data-plane-active={!isBody} aria-pressed={!isBody} onClick={() => patch({ requestTab: 'headers' })}>请求头 <span className="mono">{s.headers.length + 2}</span></button>
          <span className="push" />
          {isBody && <><IconButton title="请求体自动换行" aria-pressed={s.wrapBody} icon={WrapText} onClick={() => patch({ wrapBody: !s.wrapBody })} />
            <IconButton title="格式化 JSON" icon={AlignLeft} disabled={busy || !!invalid} onClick={() => patch(replaceBody(body))} /></>}
          <IconButton title="复制请求" icon={Copy} onClick={() => copy(isBody ? source : headerText(masked(displayHeaders(s.headers))))} />
        </div>}>
          {isBody ? <><textarea aria-label="请求体 JSON" spellCheck={false} className={`source ${s.wrapBody ? 'soft' : ''}`} value={source}
            readOnly={busy} wrap={s.wrapBody ? 'soft' : 'off'} onChange={e => patch(parseDraft(e.target.value))}
            onScroll={e => { if (numbers.current) numbers.current.scrollTop = e.currentTarget.scrollTop; }} />
            {!s.wrapBody && <pre className="linenums" aria-hidden="true" ref={numbers}>{source.split('\n').map((_, i) => i + 1).join('\n')}</pre>}</>
            : <HeadersEditor s={s} patch={patch} />}
        </PlaneUnion>
        <div className="row editorfoot">{invalid ? <><span className="bad cut" title={invalid}>{invalid}</span><button className="push" onClick={() => patch(replaceBody(body))}>还原</button></>
          : <><span className="row good tiny"><Check />{isBody ? 'JSON 有效' : `${s.headers.length + 2} 个字段`}</span><small className="mono push">{size} B</small></>}</div>
      </section>
      <section className={`pane ${s.side === 'response' ? 'shown' : ''}`} aria-label="响应">
        <div className="panetop row"><h3><CornerDownRight className="good" />响应</h3>{status}<small className="mono push">{timing}</small></div>
        <PlaneUnion className="editor" header={<div className="etabs">
          {(['raw', 'headers', 'stats'] as const).map((tab, i) => <button key={tab} data-plane-active={responseTab === tab} aria-pressed={responseTab === tab}
            onClick={() => patch({ responseTab: tab })}>{['原始响应', '响应头', '统计'][i]}</button>)}
          <span className="push" />
          {raw && <IconButton icon={WrapText} title="自动换行" aria-pressed={s.wrap} onClick={() => patch({ wrap: !s.wrap })} />}
          <IconButton icon={Copy} title="复制响应" disabled={!log || busy} onClick={() => copy(raw ? response : headerText(pairs))} />
        </div>}>
          {!log ? <div className="empty"><Braces />运行请求后在这里查看响应</div> : busy && (!raw || !response) ? <div className="empty"><Loader2 className="animate-spin blue" />等待响应…</div>
            : raw ? <Raw key={s.selected} text={response} wrap={s.wrap} live={busy} /> : <div className="details">
              {pairs.length ? pairs.map(([name, value]) => <div key={name} className="kv"><span>{name}</span><code>{value}</code></div>) : '无响应头'}
              {responseTab === 'stats' && <button className="blue" onClick={() => load(log)}><Undo2 />载入本次请求</button>}
            </div>}
        </PlaneUnion>
        <div className="row editorfoot">{log && !busy && <><span className="mono">{log.stream ? 'SSE' : '响应'} · {byteSize(log.raw)} B</span>
          <button className="push" onClick={history}>{log.stamp} <ChevronDown /></button><button onClick={() => load(log)}>载入请求</button></>}</div>
      </section>
    </div>
  </div>;
}
