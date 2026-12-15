import { useState } from 'react';
import { Copy, Eraser, History, KeyRound, Pencil, Plus, RefreshCw, Terminal, X } from 'lucide-react';
import { IconButton, Logo, Modal, Option } from './Controls';
import { modelOf, statusText, type Exchange } from './request';
import { labelOf, type Identity, type Session } from './session';

export function Picker({ model, models, keys, s, loading, refresh, close, pickModel, pickKey }: {
  model: boolean; models: string[]; keys: Identity[]; s: Session; loading: boolean;
  refresh: () => void; close: () => void; pickModel: (m: string) => void; pickKey: (key: number | null) => void;
}) {
  const [filter, setFilter] = useState('');
  const term = filter.trim();
  const matches = (v: string) => v.toLowerCase().includes(term.toLowerCase());
  const candidates = models.filter(matches);
  const options = [undefined, ...keys].filter(k => matches(labelOf(k)));
  return <Modal title={model ? '选择模型' : '选择密钥'} close={close}>
    <div className="row"><input className="box" aria-label="搜索" data-focus placeholder={model ? '搜索模型或输入自定义模型名' : '搜索密钥名称'}
      value={filter} onChange={e => setFilter(e.target.value)} onKeyDown={e => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          if (model && (term || candidates.length)) pickModel(candidates[0] || term);
          else if (!model && options.length) pickKey(options[0]?.index ?? null);
        }
      }} />
      {model && <IconButton icon={RefreshCw} title="刷新模型列表" disabled={loading} onClick={refresh} />}
    </div>
    <div className="optlist">
      {model ? <>
        {loading && <small>正在读取模型…</small>}
        {!loading && !models.length && <small>暂时没有可用模型。可刷新列表或输入模型名。</small>}
        {candidates.map(m => <Option key={m} icon={<Logo model={m} />} label={m} picked={modelOf(s.body) === m} onClick={() => pickModel(m)} />)}
        {term && !models.includes(term) && <Option icon={<Plus />} label={`使用 ${term}`} detail="自定义模型名" onClick={() => pickModel(term)} />}
      </> : options.length ? options.map(k => <Option key={k?.index ?? 'auto'} icon={<KeyRound />} label={k?.name || k?.masked_key || '自动'}
        detail={k?.masked_key || '使用当前登录身份'} picked={s.key === (k?.index ?? null)} onClick={() => pickKey(k?.index ?? null)} />) : <small>未找到匹配项</small>}
    </div>
  </Modal>;
}
export function HistoryDialog({ close, s, show }: { close: () => void; s: Session; show: (a: Exchange) => void }) {
  return <Modal title="请求记录" close={close}>
    <p>记录仅保留在当前页面。选择记录查看响应，不会覆盖请求草稿。</p>
    <div className="optlist">{s.logs.length ? s.logs.map((a, i) => <Option key={i} picked={i === s.selected}
      icon={<span title={statusText(a)} className={`mono ${a.error || a.stopped ? 'bad' : 'good'}`}>{a.stopped ? '停止' : a.status || '—'}</span>}
      label={`${a.model} · ${a.stamp}`} detail={`${a.requestId || a.identity} · ${a.ms} ms · ${a.stream ? 'SSE' : '非流式'}`} onClick={() => show(a)} />)
      : <small>尚未发送请求</small>}</div>
  </Modal>;
}
export function SessionMenu({ close, s, rename, duplicate, history, copyCurl, clear, remove }: {
  close: () => void; s: Session; rename: () => void; duplicate: () => void; history: () => void;
  copyCurl: () => void; clear: () => void; remove: () => void;
}) {
  const locked = !!(s.job || s.reading);
  return <Modal title={s.name} close={close}><div className="optlist">
    <Option icon={<Pencil />} label="重命名会话" onClick={rename} />
    <Option icon={<Copy />} label="复制到新会话" disabled={locked} onClick={duplicate} />
    <Option icon={<History />} label="请求记录" disabled={!!s.job} onClick={history} />
    <Option icon={<Terminal />} label="复制 cURL" onClick={copyCurl} />
    <Option icon={<Eraser />} label="清空对话" disabled={locked} onClick={clear} />
    <Option icon={<X />} label="关闭会话" onClick={remove} />
  </div></Modal>;
}
export function Confirm({ title, detail, action, close, confirm }: {
  title: string; detail: string; action: string; close: () => void; confirm: () => void;
}) {
  return <Modal title={title} close={close}><p>{detail}</p><div className="row end"><button onClick={close}>取消</button>
    <button className="dangerBtn" onClick={() => { close(); confirm(); }}>{action}</button></div></Modal>;
}
