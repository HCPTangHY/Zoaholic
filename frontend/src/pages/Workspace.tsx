import { useEffect, useState } from 'react';
import { ArrowLeft, ChevronRight, Download, Edit3, File, FileText, FolderOpen, FolderTree, RefreshCw, Save, Trash2 } from 'lucide-react';
import { MarkdownRenderer } from '../components/MarkdownRenderer';
import { toastError, toastSuccess } from '../components/Toast';
import { apiFetch } from '../lib/api';
import { useAuthStore } from '../store/authStore';
import { PlaneUnion } from './channels/components/PlaneUnion';
import './Workspace.css';

interface FileEntry {
  path: string;
  name: string;
  is_dir: boolean;
  size: number | null;
  modified_at: string;
  permissions: string;
  is_text: boolean | null;
  language: string | null;
}

interface FileContent extends FileEntry {
  content: string;
  line_count: number;
}

type MarkdownViewMode = 'preview' | 'code';
type Directory = { path: string };
type TreeResult = { request: Directory; entries: FileEntry[]; error?: string };

function formatSize(size: number | null) {
  if (size == null) return '—';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTime(ts: string) {
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
}

function permissions(value: string) {
  return [value.includes('r') && '读', value.includes('w') && '写', value.includes('d') && '删'].filter(Boolean).join(' · ');
}

function isMarkdownFile(file: Pick<FileContent, 'path' | 'language'>): boolean {
  const language = file.language?.toLowerCase();
  const path = file.path.toLowerCase();
  return language === 'markdown' || path.endsWith('.md') || path.endsWith('.markdown');
}

async function request(path: string, init?: RequestInit) {
  const res = await apiFetch(`/v1/workspace/${path}`, init);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.detail || `HTTP ${res.status}`);
  }
  return res;
}

async function downloadFile(file: FileEntry) {
  try {
    const response = await request(`download?path=${encodeURIComponent(file.path)}`);
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    link.click();
    URL.revokeObjectURL(url);
  } catch (error) {
    toastError(error instanceof Error ? error.message : '下载失败');
  }
}

export default function Workspace() {
  const token = useAuthStore(state => state.token);
  const [directory, setDirectory] = useState<Directory>({ path: '' });
  const [result, setResult] = useState<TreeResult>();
  const [target, setTarget] = useState<FileEntry | null>(null);
  const [selectedFile, setSelectedFile] = useState<FileContent | null>(null);
  const [fileError, setFileError] = useState('');
  const [showList, setShowList] = useState(true);
  const [markdownViewMode, setMarkdownViewMode] = useState<MarkdownViewMode>('preview');
  const [editMode, setEditMode] = useState(false);
  const [editContent, setEditContent] = useState('');
  const [saveMessage, setSaveMessage] = useState('');
  const [pending, setPending] = useState<'write' | 'delete' | null>(null);
  const tree = result?.request === directory ? result : undefined;
  const file = selectedFile ?? target;
  const dirty = editMode && editContent !== selectedFile?.content;
  const busy = pending !== null;
  const parts = directory.path.split('/').filter(Boolean);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    const { signal } = controller;
    request(`tree?path=${encodeURIComponent(directory.path)}`, { signal })
      .then(res => res.json())
      .then(data => {
        if (!signal.aborted) setResult({ request: directory, entries: data.entries });
      })
      .catch(error => {
        if (!signal.aborted) setResult({ request: directory, entries: [], error: error.message || '加载目录失败' });
      });
    return () => controller.abort();
  }, [directory, token]);

  useEffect(() => {
    if (!token || !target?.is_text) return;
    const controller = new AbortController();
    const { signal } = controller;
    request(`read?path=${encodeURIComponent(target.path)}`, { signal })
      .then(res => res.json())
      .then((data: FileContent) => {
        if (signal.aborted) return;
        setSelectedFile(data);
        setMarkdownViewMode(isMarkdownFile(data) ? 'preview' : 'code');
      })
      .catch(error => {
        if (!signal.aborted) setFileError(error.message || '读取文件失败');
      });
    return () => controller.abort();
  }, [target, token]);

  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    function checkNavigation(event: MouseEvent) {
      if (event.defaultPrevented || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!link || link.target === '_blank' || link.origin !== location.origin || link.pathname === location.pathname) return;
      if (!window.confirm('当前文件有未保存的修改，确定放弃修改并离开工作区吗？')) event.preventDefault();
    }
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', checkNavigation, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', checkNavigation, true);
    };
  }, [dirty]);

  function refresh() {
    setDirectory({ path: directory.path });
  }

  function resetEditor() {
    setEditMode(false);
    setEditContent('');
    setSaveMessage('');
  }

  function selectFile(entry: FileEntry | null) {
    resetEditor();
    setFileError('');
    setSelectedFile(null);
    setTarget(entry);
    setShowList(!entry);
  }

  function canLeave() {
    return !busy && (!dirty || window.confirm(`放弃对「${file?.name}」的未保存修改吗？`));
  }

  function navigate(path: string) {
    if (!canLeave()) return;
    selectFile(null);
    setDirectory({ path });
  }

  function open(entry: FileEntry) {
    if (entry.is_dir) return navigate(entry.path);
    if (entry.path === target?.path && editMode) return setShowList(false);
    if (canLeave()) selectFile({ ...entry });
  }

  async function saveFile() {
    if (busy || !selectedFile?.permissions.includes('w')) return;
    setPending('write');
    setSaveMessage('');
    try {
      const response = await request('write', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: selectedFile.path, content: editContent }),
      });
      // 写入接口只返回文件元信息，直接用已提交的正文更新预览，避免重新读取覆盖下一次编辑。
      const metadata: FileEntry = await response.json();
      const lineCount = editContent.split('\n').length - Number(!editContent || editContent.endsWith('\n'));
      setSelectedFile({ ...selectedFile, ...metadata, content: editContent, line_count: lineCount });
      resetEditor();
      refresh();
      toastSuccess('文件已保存');
    } catch (error) {
      setSaveMessage(error instanceof Error ? error.message : '保存失败');
    } finally {
      setPending(null);
    }
  }

  async function deleteFile(entry: FileEntry) {
    if (busy || entry.is_dir || !entry.permissions.includes('d')) return;
    const discard = dirty && entry.path === target?.path ? '未保存的修改也会丢失。' : '';
    if (!window.confirm(`确定删除「${entry.path}」吗？${discard}此操作不可撤销。`)) return;
    setPending('delete');
    try {
      await request('delete', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: entry.path }),
      });
      if (target?.path === entry.path) selectFile(null);
      refresh();
      toastSuccess('文件已删除');
    } catch (error) {
      toastError(error instanceof Error ? error.message : '删除失败');
    } finally {
      setPending(null);
    }
  }

  return <div className="ws-page">
    <header className="ws-header">
      <div className="ws-location">
        <h1 className="hidden md:block">工作区</h1>
        <nav aria-label="当前路径" className="ws-path">
          {['', ...parts].map((part, i) => {
            const path = parts.slice(0, i).join('/');
            return <button key={path} title={path || '根目录'} disabled={busy || path === directory.path}
              aria-current={path === directory.path ? 'location' : undefined} onClick={() => navigate(path)}>
              {i > 0 && <ChevronRight />}<span>{part || '根目录'}</span>
            </button>;
          })}
        </nav>
      </div>
      <button className="ws-refresh" disabled={!tree || busy} onClick={refresh} title="刷新目录">
        <RefreshCw className={!tree ? 'animate-spin' : ''} />刷新
      </button>
    </header>
    <div className="ws-layout" data-list={showList}>
      <PlaneUnion className="ws-pane ws-tree" header={<>
        <h2 data-plane-active="" className="ws-label"><FolderTree />文件目录
          {tree && !tree.error && <span>{tree.entries.length}</span>}
        </h2>
        {file && <button className="ws-resume" title={file.path} onClick={() => setShowList(false)}>
          <span>{file.name}</span><ChevronRight />
        </button>}
      </>}>
        <div className="ws-entries" key={directory.path} aria-busy={!tree}>
          {directory.path && <button className="ws-up" onClick={() => navigate(parts.slice(0, -1).join('/'))} disabled={busy}>
            <ArrowLeft />上一级
          </button>}
          {!tree ? <p className="ws-state" role="status">正在读取目录…</p>
            : tree.error ? <div className="ws-state" role="alert">{tree.error}<button onClick={refresh}>重试</button></div>
            : !tree.entries.length ? <p className="ws-state">此目录为空或没有可访问的文件</p>
            : tree.entries.map(entry => {
              const Icon = entry.is_dir ? FolderOpen : entry.is_text ? FileText : File;
              const readable = entry.permissions.includes('r');
              return <div className="ws-row" key={entry.path} data-selected={target?.path === entry.path || undefined}>
                <button className="ws-entry" title={entry.path} aria-current={target?.path === entry.path ? 'true' : undefined}
                  disabled={busy || !readable} onClick={() => open(entry)}>
                  <Icon /><span className="ws-name">{entry.name}
                    {!entry.is_dir && <small>{formatSize(entry.size)}<span>{permissions(entry.permissions)}</span></small>}
                  </span>
                  {entry.is_dir && <ChevronRight />}
                </button>
                {!entry.is_dir && readable && !entry.is_text && <button className="ws-icon" title="下载"
                  aria-label={`下载 ${entry.name}`} onClick={() => downloadFile(entry)}><Download /></button>}
                {!entry.is_dir && entry.permissions.includes('d') && <button className="ws-icon ws-delete" title="删除"
                  aria-label={`删除 ${entry.name}`} disabled={busy} onClick={() => deleteFile(entry)}><Trash2 /></button>}
              </div>;
            })}
        </div>
      </PlaneUnion>
      {/* File header */}
      <PlaneUnion className="ws-pane ws-view" animate header={<>
        <button className="ws-back ws-icon" onClick={() => setShowList(true)} aria-label="文件列表" title="文件列表"><ArrowLeft /></button>
        {selectedFile && isMarkdownFile(selectedFile) && !editMode ? (
          <div className="ws-modes" role="group" aria-label="Markdown 查看模式">
            <button data-plane-active={markdownViewMode === 'preview'} aria-pressed={markdownViewMode === 'preview'}
              onClick={() => setMarkdownViewMode('preview')}>Preview</button>
            <button data-plane-active={markdownViewMode === 'code'} aria-pressed={markdownViewMode === 'code'}
              onClick={() => setMarkdownViewMode('code')}>Code</button>
          </div>
        ) : <h2 data-plane-active="" className="ws-label">{editMode ? '编辑文件' : '文件内容'}</h2>}
        {file && <div className="ws-actions">
          {editMode ? <>
            <button disabled={busy} className="ws-cancel" onClick={() => { if (canLeave()) resetEditor(); }}>取消</button>
            <button disabled={busy} className="ws-save" onClick={saveFile}><Save />{pending === 'write' ? '保存中' : '保存'}</button>
          </> : <>
            {selectedFile?.permissions.includes('w') && <button disabled={busy} className="ws-edit" title="编辑" aria-label="编辑"
              onClick={() => { setEditContent(selectedFile.content); setEditMode(true); }}><Edit3 /><span>编辑</span></button>}
            {file.permissions.includes('r') && <button className="ws-download" title="下载" aria-label="下载"
              onClick={() => downloadFile(file)}><Download /><span>下载</span></button>}
            {file.permissions.includes('d') && <button className="ws-delete" title="删除" aria-label="删除" disabled={busy}
              onClick={() => deleteFile(file)}><Trash2 /><span>删除</span></button>}
          </>}
        </div>}
      </>}>
        {!file ? <div className="ws-state"><FileText />选择文件以查看内容</div> : <>
          <div className="ws-info">
            <strong title={file.path}>{file.path}</strong>
            <div><span>{formatSize(file.size)}</span>{selectedFile && <span>{selectedFile.line_count} 行</span>}
              {file.language && <span>{file.language}</span>}<time>{formatTime(file.modified_at)}</time>
              {dirty && <span className="ws-dirty">未保存</span>}
            </div>
          </div>
          {saveMessage && (
            <p role="alert" className="ws-message">{saveMessage}</p>
          )}
          {!file.is_text ? <p className="ws-state">此文件不支持在线预览，可下载后查看。</p>
            : fileError ? <div className="ws-state" role="alert">{fileError}<button onClick={() => open(file)}>重试</button></div>
            : !selectedFile ? <p className="ws-state" role="status">正在读取文件…</p>
            : <>
              {/* File content */}
              <div className="ws-content" key={selectedFile.path}>
                {editMode ? <textarea aria-label="文件内容" spellCheck={false} readOnly={busy} value={editContent}
                  onChange={event => { setEditContent(event.target.value); setSaveMessage(''); }} />
                  : !selectedFile.content ? <p className="ws-state">文件内容为空</p>
                  : isMarkdownFile(selectedFile) && markdownViewMode === 'preview' ? (
                    <MarkdownRenderer content={selectedFile.content} className="ws-markdown" />
                  ) : <pre className="ws-code" tabIndex={0}>{selectedFile.content}</pre>}
              </div>
            </>}
        </>}
      </PlaneUnion>
    </div>
  </div>;
}
