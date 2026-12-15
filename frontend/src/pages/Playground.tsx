import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, Code2, HelpCircle, History, KeyRound, MessageSquare, MoreHorizontal, PanelRightClose, PanelRightOpen, Plus, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { useAuthStore } from '../store/authStore';
import { apiFetch } from '../lib/api';
import { toastError, toastSuccess } from '../components/Toast';
import { PlaneUnion } from './channels/components/PlaneUnion';
import { ApiPanel } from './playground/ApiPanel';
import { Chat } from './playground/Chat';
import { IconButton, Logo, Modal, Option, Outline, Prompt } from './playground/Controls';
import { Confirm, HistoryDialog, Picker, SessionMenu } from './playground/Dialogs';
import { Settings } from './playground/Settings';
import { fresh, labelOf, replaceBody, type Client, type Identity, type Patch, type Session } from './playground/session';
import { chatBody, curl, messages, modelOf, newExchange, pretty, replyTurns, requestHeaders, runRequest, turnText, userTurn, validate, type Exchange, type Turn } from './playground/request';
import './playground/Playground.css';

type Dialog = 'model' | 'key' | 'help' | 'menu' | 'manage' | 'history' | 'rename' | 'clear' | 'settings'
  | { close: Session } | { edit: number } | { remove: number } | { copy: string };

export default function Playground() {
  const { token, role } = useAuthStore();
  return token ? <Workshop key={token} token={token} admin={role === 'admin'} /> : null;
}

function Workshop({ token, admin }: { token: string; admin: boolean }) {
  const [sessions, setSessions] = useState<Session[]>(() => [fresh(1)]);
  const [active, setActive] = useState(1);
  const [dialog, setDialog] = useState<Dialog>();
  const [folded, setFolded] = useState(false);
  const [clients, setClients] = useState<Client[]>([]);
  const [client, setClient] = useState<Client>();
  const [keys, setKeys] = useState<Identity[]>([]);
  const [catalog, setCatalog] = useState<{ key: number | null; models: string[] }>();
  const [refresh, setRefresh] = useState(0);
  const next = useRef(1);
  const tabs = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const jobs = useRef(new Map<number, AbortController>());
  const scroll = useRef(new Map<number, number>());
  const s = sessions.find(item => item.id === active)!;
  const model = modelOf(s.body);
  const identity = keys.find(k => k.index === s.key);
  const credential = s.key === null ? token : identity?.api;
  const loading = catalog?.key !== s.key;
  const busy = !!s.job;
  const locked = busy || !!s.reading;
  const close = () => setDialog(undefined);
  // 对异步操作捕获发起时的会话编号，而非响应抵达时的活动页签。
  const patch: Patch = change => setSessions(all => all.map(item => item.id !== active ? item : {
    ...item, ...(typeof change === 'function' ? change(item) : change),
  }));

  useEffect(() => {
    const pending = jobs.current;
    return () => { pending.forEach(controller => controller.abort()); pending.clear(); };
  }, []);
  useEffect(() => {
    if (!admin) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function read(path: string) {
      const response = await apiFetch(path, { signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    }
    read('/v1/playground/keys').then(data => {
      if (!signal.aborted && Array.isArray(data.keys)) setKeys(data.keys);
    }).catch(() => { if (!signal.aborted) toastError('读取密钥失败，仍可使用当前登录身份。'); });
    read('/v1/api_config').then(data => {
      const external = (data.api_config?.preferences || data.preferences)?.external_clients;
      if (!signal.aborted && Array.isArray(external)) setClients(external.filter(c => typeof c?.link === 'string' && /^https?:\/\//i.test(c.link.replace('{address}', location.origin))));
    }).catch(() => { if (!signal.aborted) toastError('无法读取第三方客户端配置。'); });
    return () => controller.abort();
  }, [admin]);

  const key = s.key;
  useEffect(() => {
    if (!credential) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function loadModels() {
      const res = await fetch('/v1/models', { headers: { Authorization: `Bearer ${credential}` }, signal, redirect: 'error' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { data } = await res.json();
      const ids: string[] = data.map((m: string | { id?: string; name?: string }) => typeof m === 'string' ? m : m?.id || m?.name).filter((v: unknown) => typeof v === 'string' && v.trim());
      if (signal.aborted) return;
      const models = [...new Set(ids)];
      setCatalog({ key, models });
      setSessions(all => all.map(item => {
        if (item.key !== key || item.job || item.invalid || item.source !== undefined) return item;
        const previous = modelOf(item.body);
        if (!item.selectModel && previous) return item;
        return { ...item, selectModel: false, body: { ...item.body, model: models.includes(previous) ? previous : models[0] || '' } };
      }));
    }
    loadModels().catch(err => {
      if (signal.aborted) return;
      setCatalog({ key, models: [] });
      toastError(err instanceof Error ? err.message : String(err), '读取模型失败');
    });
    return () => controller.abort();
  }, [credential, key, refresh]);

  useLayoutEffect(() => {
    const bar = tabs.current;
    const tab = bar?.querySelector<HTMLElement>('[aria-current]');
    if (!bar || !tab) return;
    function reveal() {
      const a = tab!.getBoundingClientRect(), b = bar!.getBoundingClientRect();
      if (a.right > b.right || a.left < b.left) bar!.scrollLeft += a.left - b.left - (b.width - a.width) / 2;
    }
    const observer = new ResizeObserver(reveal);
    observer.observe(bar);
    observer.observe(tab);
    reveal();
    return () => observer.disconnect();
  }, [active, s.name, client]);
  useEffect(() => {
    if (dialog !== 'settings' || !stage.current) return;
    const observer = new ResizeObserver(entries => { if (entries[0].contentRect.width >= 950) setDialog(undefined); });
    observer.observe(stage.current);
    return () => observer.disconnect();
  }, [dialog]);

  function add(duplicate = false) {
    const id = ++next.current;
    const item = duplicate ? { ...s, id, name: `${s.name} 副本` } : fresh(id, model, s.key);
    setSessions(all => [...all, item]);
    setActive(id);
    close();
  }
  function removeSession(item: Session) {
    jobs.current.get(item.id)?.abort();
    jobs.current.delete(item.id);
    scroll.current.delete(item.id);
    const rest = sessions.filter(t => t.id !== item.id);
    if (!rest.length) rest.push(fresh(++next.current, model, s.key));
    if (item.id === active) setActive(rest[Math.min(sessions.findIndex(t => t.id === item.id), rest.length - 1)].id);
    setSessions(rest);
  }
  function toggleStream() {
    const body: Session['body'] = { ...s.body, stream: !s.body.stream };
    if (!body.stream) delete body.stream_options;
    patch(replaceBody(body));
  }
  function show(log: Exchange) {
    if (busy) return;
    close();
    patch({ view: 'api', selected: s.logs.indexOf(log), side: 'response', responseTab: 'raw' });
  }
  function load(log: Exchange) {
    patch({ ...replaceBody(log.body), key: log.key, headers: log.headers, requestTab: 'body', side: 'request', selectModel: false });
    toastSuccess('已载入请求，尚未发送。');
  }
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); toastSuccess('已复制'); }
    catch { setDialog({ copy: text }); }
  }
  function copyCurl() { close(); void copy(curl(s.source ?? pretty(s.body), s.headers)); }

  async function send(at?: number, replacement?: string) {
    if (busy) { jobs.current.get(active)?.abort(); return; }
    if (s.reading || jobs.current.has(active)) return;
    if (s.invalid) {
      patch({ view: 'api', requestTab: 'body', side: 'request' });
      return toastError('请先修正请求体中的 JSON。');
    }
    const chat = s.view === 'chat';
    let turns: Turn[];
    if (!chat) {
      turns = messages(s.body).filter(m => !['system', 'developer'].includes(m.role)).map(message => ({ message }));
    } else if (at === undefined) {
      if (!s.draft.trim() && !s.files.length) return;
      turns = [...s.turns, userTurn(s.draft.trim(), s.files)];
    } else {
      let index = at;
      while (index >= 0 && s.turns[index].message.role !== 'user') index--;
      if (index < 0) return toastError('找不到可重发的用户消息。');
      turns = s.turns.slice(0, index + 1);
      if (replacement !== undefined) turns[index] = userTurn(replacement, turns[index].files || []);
    }
    const body = chat ? chatBody(s.body, turns) : s.body;
    const invalid = validate(body);
    if (invalid) return toastError(invalid);
    let headers: Headers;
    try { headers = requestHeaders(s.headers, credential || ''); }
    catch (err) {
      patch({ view: 'api', requestTab: 'headers', side: 'request' });
      return toastError(err instanceof Error ? err.message : String(err), '请检查请求头');
    }
    const job = newExchange(body, s.headers, s.key, labelOf(identity));
    const controller = new AbortController();
    jobs.current.set(active, controller);
    scroll.current.delete(active);
    patch({ ...(chat ? replaceBody(body) : {}), ...(chat && at === undefined ? { draft: '', files: [] } : {}),
      job, turns, selected: 0, responseTab: 'raw', side: 'response' });
    const log = await runRequest(job, headers, controller.signal, update => patch({ job: update }));
    if (!jobs.current.delete(active)) return;
    patch(prev => ({ job: undefined, turns: [...turns, ...replyTurns(log)], logs: [log, ...prev.logs] }));
  }

  const settings = (mobile: boolean) => <Settings key={active} s={s} patch={patch} toggleStream={toggleStream} clients={clients}
    openClient={value => { close(); setClient(value); }} close={mobile ? close : () => setFolded(true)} mobile={mobile} show={() => show(s.logs[0])} />;
  const history = () => setDialog('history');
  function renderDialog() {
    if (!dialog) return null;
    switch (dialog) {
      case 'settings': return <Modal title="参数配置" variant="pg-drawer" close={close}>{settings(true)}</Modal>;
      case 'help': return <Modal title="测试工坊" close={close}>
        <p>对话和 API 调试共用模型、密钥和参数。发送请求会实际调用所选模型，可能产生费用。</p>
        <p>对话发送时按当前消息重新生成请求体。在 API 调试中编辑消息后，点击「运行」会用这些消息替换当前对话。选择历史响应不会改变草稿，点击「载入请求」才会还原当时的参数和身份。</p>
        <p>刷新或离开页面后，临时会话和请求记录会清除。复制 cURL 时会隐藏鉴权信息，但仍包含请求正文及附件。</p>
        <div className="dlg-tip">Enter 发送 · Shift + Enter 换行 · Ctrl / ⌘ + Enter 运行请求</div>
      </Modal>;
      case 'model': case 'key': return <Picker model={dialog === 'model'} models={loading ? [] : catalog?.models || []} keys={keys} s={s} loading={loading} close={close}
        refresh={() => { setCatalog(undefined); setRefresh(v => v + 1); }}
        pickModel={value => { patch({ ...replaceBody({ ...s.body, model: value }), selectModel: false }); close(); }}
        pickKey={value => { if (value !== s.key) patch({ key: value, selectModel: true, source: undefined }); close(); }} />;
      case 'manage': return <Modal title="临时会话" close={close}><div className="optlist">
        {sessions.map(item => <Option key={item.id} icon={<Logo model={modelOf(item.body)} />} label={item.name} picked={item.id === active}
          detail={`${modelOf(item.body)} · ${item.logs.length} 次请求`} onClick={() => { setActive(item.id); close(); }} />)}
        <Option icon={<Plus />} label="新建临时会话" onClick={() => add()} /></div><div className="dlg-tip">各会话独立保存草稿、参数和消息，离开页面后清除。</div></Modal>;
      case 'menu': return <SessionMenu close={close} s={s} rename={() => setDialog('rename')} duplicate={() => add(true)} history={history} copyCurl={copyCurl}
        clear={() => setDialog('clear')} remove={() => setDialog({ close: s })} />;
      case 'rename': return <Prompt title="重命名会话" text={s.name} submit={name => patch({ name })} action="保存" close={close} />;
      case 'history': return <HistoryDialog close={close} s={s} show={show} />;
      case 'clear': return <Confirm title="清空当前对话？" detail="移除消息、输入草稿和附件，保留参数与请求记录。" action="清空" close={close}
        confirm={() => patch({ turns: [], files: [], draft: '', ...replaceBody(chatBody(s.body, [])) })} />;
    }
    if ('close' in dialog) return <Confirm title={`关闭「${dialog.close.name}」？`} detail="将停止未完成的请求并清除此会话的消息、草稿和记录。" action="关闭会话" close={close} confirm={() => removeSession(dialog.close)} />;
    if ('remove' in dialog) return <Confirm title="删除此条及以下消息？" detail="保留请求记录。" action="删除" close={close} confirm={() => {
      const turns = s.turns.slice(0, dialog.remove);
      patch({ turns, ...replaceBody(chatBody(s.body, turns)) });
    }} />;
    if ('edit' in dialog) {
      const i = dialog.edit, t = s.turns[i], user = t.message.role === 'user';
      return <Prompt title={user ? '编辑并重发' : '编辑回复'} text={turnText(t)} action={user ? '重发' : '保存'} close={close} multiline submit={text => {
        if (user) return void send(i, text);
        const turns = [...s.turns.slice(0, i), { ...t, message: { ...t.message, content: text } }];
        patch({ turns, ...replaceBody(chatBody(s.body, turns)) });
      }} />;
    }
    return <Modal title="手动复制" close={close}><textarea data-focus readOnly aria-label="复制内容" className="box" value={dialog.copy} onFocus={e => e.target.select()} /></Modal>;
  }

  const header = <div className="pg-sessions">
    <div className="pg-tabs" ref={tabs} role="tablist" aria-label="临时会话">{sessions.map((item, i) => {
      const current = item.id === active;
      return <div className="tab" key={item.id} data-plane-active={current} aria-current={current || undefined}>
        <button role="tab" aria-selected={current} tabIndex={current ? 0 : -1} id={`pg-tab-${item.id}`} aria-controls="pg-panel" title={`${item.name} · ${modelOf(item.body)}`}
          onClick={() => setActive(item.id)} onDoubleClick={() => setDialog('rename')} onKeyDown={e => {
            if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
            e.preventDefault();
            const target = sessions[(i + (e.key === 'ArrowRight' ? 1 : -1) + sessions.length) % sessions.length];
            setActive(target.id);
            document.getElementById(`pg-tab-${target.id}`)?.focus({ preventScroll: true });
          }}>
          {item.job ? <i className="dot running" /> : <Logo model={modelOf(item.body)} />}<span className="cut">{item.name}</span>
        </button>
        <IconButton icon={X} title={`关闭 ${item.name}`} onClick={() => setDialog({ close: item })} />
      </div>;
    })}</div>
    <div className="pg-sessionAdd"><IconButton icon={Plus} title="新建临时会话" onClick={() => add()} /><IconButton icon={ChevronDown} title="管理会话" onClick={() => setDialog('manage')} /></div>
  </div>;
  if (client) return <div className="pg-stage"><div className="pg-client">
    <header className="row">{client.icon}{client.name}<small>第三方客户端</small><span className="push" /><IconButton icon={X} title="关闭并返回" onClick={() => setClient(undefined)} /></header>
    <iframe title={client.name} src={client.link.replace('{key}', '').replace('{address}', location.origin)} allow="clipboard-read; clipboard-write" referrerPolicy="no-referrer" />
  </div></div>;
  return <div className="pg-stage" ref={stage} onKeyDown={e => {
    if (!dialog && s.view === 'api' && !e.nativeEvent.isComposing && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault(); if (!busy) void send();
    }
  }}>
    <div className="pg-app">
      <header className="pg-mast"><h1>测试工坊</h1>
        <div className="row modes push" role="group" aria-label="工作模式">
          <button aria-pressed={s.view === 'chat'} onClick={() => patch({ view: 'chat' })}><MessageSquare />对话</button>
          <button aria-pressed={s.view === 'api'} onClick={() => patch({ view: 'api' })}><Code2 />API 调试</button>
        </div>
        <div className="row masttools"><IconButton icon={HelpCircle} title="使用说明" onClick={() => setDialog('help')} /></div>
      </header>
      <div className="pg-layout">
        <PlaneUnion className="pg-workspace" header={header}>
          <div id="pg-panel" role="tabpanel" aria-labelledby={`pg-tab-${active}`}>
            <div className="pg-toolbar row">
              <button className="picker model" disabled={busy || !!s.invalid} title={`选择模型：${model}`} onClick={() => setDialog('model')}>
                <Logo model={model} /><span className="cut">{model || (loading ? '加载中…' : '选择模型')}</span><ChevronDown />
              </button><span className="divider" />
              <button className="picker key" title={`选择密钥：${labelOf(identity)}`} disabled={busy || !!s.invalid} onClick={() => setDialog('key')}>
                <KeyRound /><span className="cut">{identity?.name || identity?.masked_key || '自动'}{identity?.name && <span className="long mono"> · {identity.masked_key}</span>}</span><ChevronDown />
              </button>
              <div className="row push actions">
                <button className="pg-history" title="请求记录" aria-label="请求记录" disabled={busy} onClick={history}><History /><span className="label">请求记录{s.logs.length ? ` ${s.logs.length}` : ''}</span></button>
                <span className="divider" /><button className="pg-clear ib" title="清空对话" aria-label="清空对话" disabled={locked} onClick={() => setDialog('clear')}><Trash2 /></button>
                <span className="small-only"><IconButton icon={SlidersHorizontal} title="参数设置" onClick={() => setDialog('settings')} /></span>
                <IconButton icon={MoreHorizontal} title="会话操作" onClick={() => setDialog('menu')} />
              </div>
            </div>
            {s.view === 'chat' ? <Chat key={active} s={s} patch={patch} send={send} toggleStream={toggleStream} show={show} copy={copy}
              edit={edit => setDialog({ edit })} remove={remove => setDialog({ remove })} scroll={scroll} />
              : <ApiPanel key={active} s={s} patch={patch} run={() => void send()} load={load} history={history} copy={copy} copyCurl={copyCurl} />}
          </div>
        </PlaneUnion>
        <aside className={`pg-rail ${folded ? 'closed' : ''}`} aria-label="参数设置">
          <Outline rail />
          <button className="pg-handle" aria-expanded={!folded} title={folded ? '展开参数' : '收起参数'} onClick={() => setFolded(!folded)}>
            {folded ? <PanelRightOpen /> : <PanelRightClose />}<span>参数</span>
          </button>
          {!folded && dialog !== 'settings' && settings(false)}
        </aside>
      </div>
    </div>
    {renderDialog()}
  </div>;
}
