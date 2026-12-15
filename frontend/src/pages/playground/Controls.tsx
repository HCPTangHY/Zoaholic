import { useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Check, X, type LucideIcon } from 'lucide-react';
import { ProviderLogo } from '../../components/ProviderLogos';
import { buildPath, readRadii } from '../../lib/booleanPlane';

export function IconButton({ icon: Icon, title, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; title: string }) {
  return <button type="button" className="ib" title={title} aria-label={title} {...props}><Icon /></button>;
}
export function Logo({ model }: { model: string }) {
  return <div className="provider" aria-hidden="true"><ProviderLogo name={model || 'Model'} engine={/(^|\/)(gpt|o\d)/i.test(model) ? 'openai' : ''} /></div>;
}
export function Option({ icon, label, detail, picked, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: ReactNode; label: string; detail?: string; picked?: boolean;
}) {
  return <button className={`option ${picked ? 'picked' : ''}`} title={label} {...props}>{icon}
    <span className="meta"><b className="cut">{label}</b>{detail && <span className="cut">{detail}</span>}</span>{picked && <Check />}
  </button>;
}
export function Modal({ title, close, children, variant = '' }: {
  title: string; close: () => void; children: ReactNode; variant?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLInputElement>('[data-focus]')?.focus();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-label={title} className={variant} onCancel={e => { e.preventDefault(); close(); }}
    onClick={e => {
      const r = e.currentTarget.getBoundingClientRect();
      if (e.target === e.currentTarget && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) close();
    }}>
    {variant === 'pg-drawer' ? children : <>
      <header className="dialog-sh row"><h2 className="cut">{title}</h2><span className="push" /><IconButton icon={X} title="关闭" onClick={close} /></header>
      <div className="dialog-main">{children}</div>
    </>}
  </dialog>;
}
export function Prompt({ title, text, submit, close, multiline = false, action }: {
  title: string; text: string; submit: (v: string) => void; close: () => void; multiline?: boolean; action: string;
}) {
  const [value, setValue] = useState(text);
  const save = () => { if (value.trim()) { close(); submit(value.trim()); } };
  return <Modal title={title} close={close}>
    <form onSubmit={e => { e.preventDefault(); save(); }}>
      {multiline ? <textarea className="box" aria-label={title} data-focus value={value} onChange={e => setValue(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) save(); }} />
        : <input className="box" aria-label={title} data-focus value={value} maxLength={32} onChange={e => setValue(e.target.value)} />}
      <div className="row end"><button type="button" onClick={close}>取消</button><button className="primary" disabled={!value.trim()}>{action}</button></div>
    </form>
  </Modal>;
}

/** 按按钮实际尺寸绘制发送区缺口或参数侧栏的把手。 */
export function Outline({ rail = false }: { rail?: boolean }) {
  const path = useRef<SVGPathElement>(null);
  useLayoutEffect(() => {
    const p = path.current!, box = p.ownerSVGElement!.parentElement!;
    const button = box.querySelector<HTMLElement>(rail ? '.pg-handle' : '.pg-send')!;
    function draw() {
      const w = box.clientWidth - .5, h = box.clientHeight - .5;
      if (w < 1 || h < 1) return;
      const { box: radius, join: r } = readRadii(box);
      const gap = parseFloat(getComputedStyle(box).getPropertyValue('--gap'));
      const x = rail ? button.offsetWidth + .5 : w - button.offsetWidth - gap;
      const y = rail ? button.offsetTop + .5 : h - button.offsetHeight - gap;
      const z = y + button.offsetHeight - 1;
      p.setAttribute('d', buildPath(rail ? [
        { x, y: .5 }, { x: w, y: .5 }, { x: w, y: h }, { x, y: h },
        { x, y: z, r }, { x: .5, y: z, r }, { x: .5, y, r }, { x, y, r },
      ] : [
        { x: .5, y: .5 }, { x: w, y: .5 }, { x: w, y, r }, { x, y, r }, { x, y: h, r }, { x: .5, y: h },
      ], radius));
    }
    const observer = new ResizeObserver(draw);
    observer.observe(box);
    observer.observe(button);
    draw();
    return () => observer.disconnect();
  }, [rail]);
  return <svg className="surface" aria-hidden="true"><path ref={path} /></svg>;
}
