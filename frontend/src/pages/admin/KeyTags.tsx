import { useState, type ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import { toastError, toastSuccess } from '../../components/Toast';

type Props = {
  label: string;
  values: string[];
  onChange: (items: string[]) => void;
  placeholder: string;
  split?: RegExp;
  copyable?: boolean;
  children?: ReactNode;
};

export function KeyTags({ label, values, onChange, placeholder, split, copyable, children }: Props) {
  const [draft, setDraft] = useState('');
  function add() {
    const items = (split ? draft.split(split) : [draft]).map(s => s.trim()).filter(Boolean);
    if (items.length) onChange([...new Set([...values, ...items])]);
    setDraft('');
  }
  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); toastSuccess('已复制模型规则'); }
    catch { toastError('无法写入剪贴板'); }
  }
  return <div className="ke-tags">
    <div className="ke-tokens">
      {values.map((value, index) => <span className="ke-token" key={`${value}-${index}`}>
        {copyable ? <button type="button" title="复制模型规则" onClick={() => copy(value)}>{value}</button> : value}
        <button type="button" aria-label={`移除${label} ${value}`} onClick={() => onChange(values.filter((_, i) => i !== index))}><X /></button>
      </span>)}
      <input aria-label={label} value={draft} placeholder={placeholder} onChange={e => setDraft(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); add(); } }} />
      <button type="button" className="ke-add" disabled={!draft.trim()} onClick={add} aria-label={`添加${label}`}><Plus /></button>
    </div>
    {children}
  </div>;
}
