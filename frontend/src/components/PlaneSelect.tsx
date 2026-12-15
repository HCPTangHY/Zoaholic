import { Fragment, useCallback, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Plus, Search } from 'lucide-react';
import { pathTabUnion, readRadii } from '../lib/booleanPlane';
import { changeSelection, filterOptions, placeOptions, type PlaneOption } from '../lib/planeSelect';
import './PlaneSelect.css';

export type { PlaneOption };
type Props = {
  label: string;
  options: readonly (string | PlaneOption)[];
  className?: string;
  placeholder?: string;
  compact?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  searchable?: boolean;
} & (
  | { multiple?: false; value: string; onChange: (value: string) => void; action?: string }
  | { multiple: true; value: string[]; onChange: (value: string[]) => void; action?: never }
);

type OpenState = { anchor: HTMLButtonElement; last: boolean };

export function PlaneSelect(props: Props) {
  const { action, label, placeholder, disabled, compact, invalid, className } = props;
  const [open, setOpen] = useState<OpenState>();
  const id = useId();
  const options = props.options.map(item => typeof item === 'string' ? { label: item, value: item } : item);
  const names = (props.multiple ? props.value : [props.value]).map(value => options.find(item => item.value === value)?.label ?? value);
  const text = action || (names.length > 2 ? `已选择 ${names.length} 项` : names.join('、')) || placeholder || '请选择';
  if (disabled && open) setOpen(undefined);
  const expanded = !!open && !disabled;
  const close = useCallback((restore = false) => {
    setOpen(undefined);
    if (restore) open?.anchor.focus({ preventScroll: true });
  }, [open]);
  return <>
    <button type="button" className={`ps-trigger ${className ?? ''}`} disabled={disabled} data-compact={compact || undefined}
      data-action-select={action ? '' : undefined} aria-invalid={invalid || undefined} title={action || names.join('、') || undefined}
      aria-label={label} aria-describedby={action ? undefined : `${id}-value`} aria-haspopup="listbox" aria-expanded={expanded}
      aria-controls={expanded ? id : undefined} onClick={event => {
        if (expanded) close(true);
        else setOpen({ anchor: event.currentTarget, last: false });
      }} onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          setOpen({ anchor: event.currentTarget, last: event.key === 'ArrowUp' });
        }
      }}>
      {action && <Plus aria-hidden="true" />}<span className="ps-value" id={`${id}-value`}>{text}</span>
      <ChevronDown aria-hidden="true" className="ps-chevron" />
    </button>
    {open && expanded && createPortal(<Options {...open} id={id} options={options} field={props} close={close} />,
      open.anchor.closest('[role="dialog"],dialog') ?? document.body)}
  </>;
}

function Options({ anchor, id, options, field, close, last }: OpenState & {
  id: string; options: PlaneOption[]; field: Props; close: (restore?: boolean) => void;
}) {
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState<string>();
  const popup = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const outline = useRef<SVGPathElement>(null);
  const typed = useRef({ text: '', time: 0 });
  const results = filterOptions(options, query);
  const enabled = results.filter(item => !item.disabled);
  const selected = new Set(field.multiple ? field.value : field.action ? [] : [field.value]);
  const current = enabled.find(item => item.value === cursor) ?? enabled.find(item => selected.has(item.value))
    ?? enabled[last ? enabled.length - 1 : 0];
  const currentId = current && `${id}-${results.indexOf(current)}`;
  const canSearch = field.searchable ?? options.length > 10;
  const wide = canSearch || field.multiple || options.some(item => item.detail);

  useLayoutEffect(() => {
    const panel = popup.current!;
    const rows = list.current!;
    // 在所属对话框内打开顶层面板，保留焦点约束和滚动权限，并避开表格、抽屉的裁切。
    if (typeof panel.showPopover === 'function' && !panel.matches(':popover-open')) {
      panel.popover = 'manual';
      panel.showPopover();
    }
    const radii = readRadii(anchor);
    function position() {
      const box = anchor.getBoundingClientRect();
      const view = window.visualViewport;
      const viewport = { left: view?.offsetLeft ?? 0, top: view?.offsetTop ?? 0,
        width: view?.width ?? document.documentElement.clientWidth, height: view?.height ?? window.innerHeight };
      const style = panel.style;
      const widthLimit = wide ? 256 : 160;
      const { left, width } = placeOptions(box, viewport, widthLimit, 0);
      style.width = `${width}px`;
      const { up, available } = placeOptions(box, viewport, widthLimit,
        rows.scrollHeight + panel.offsetHeight - rows.clientHeight);
      style.maxHeight = `${available}px`;
      style.left = `${left}px`;
      style.top = `${up ? box.top - panel.offsetHeight : box.bottom}px`;
      panel.dataset.side = up ? 'top' : 'bottom';
      anchor.setAttribute('data-side', panel.dataset.side);
      const height = panel.offsetHeight + box.height;
      style.setProperty('--ps-height', `${box.height}px`);
      const start = box.left - left;
      outline.current!.setAttribute('d', pathTabUnion(width, height, .5, box.height, start + .5, start + box.width - .5, 0,
        { ...radii, box: radii.ctrl }));
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(anchor);
    observer.observe(panel);
    const visibility = new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) close(); });
    visibility.observe(anchor);
    const outside = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && !panel.contains(target) && !anchor.contains(target)) close();
    };
    const scroll = (event: Event) => { if (event.target !== rows) position(); };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    };
    window.addEventListener('keydown', escape, true);
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('focusin', outside, true);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', scroll, true);
    window.visualViewport?.addEventListener('resize', position);
    window.visualViewport?.addEventListener('scroll', position);
    (search.current ?? rows).focus({ preventScroll: true });
    return () => {
      observer.disconnect();
      visibility.disconnect();
      anchor.removeAttribute('data-side');
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('focusin', outside, true);
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', scroll, true);
      window.visualViewport?.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('scroll', position);
    };
  }, [anchor, close, wide]);

  useLayoutEffect(() => {
    const active = list.current!.querySelector<HTMLElement>('[data-current]');
    active?.scrollIntoView({ block: 'nearest' });
  }, [currentId, query]);

  function choose(item: PlaneOption) {
    if (item.disabled) return;
    if (field.multiple) {
      setCursor(item.value);
      field.onChange(changeSelection(field.value, [item], !selected.has(item.value)));
    } else {
      close(true);
      if (field.action || field.value !== item.value) field.onChange(item.value);
    }
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Tab') {
      const actions = [...popup.current!.querySelectorAll<HTMLButtonElement>('.ps-actions button:enabled')];
      const order: HTMLElement[] = [search.current ?? list.current!, ...actions];
      const next = order[order.indexOf(event.target as HTMLElement) + (event.shiftKey ? -1 : 1)];
      if (next) {
        event.preventDefault();
        next.focus({ preventScroll: true });
      } else close(true);
      return;
    }
    if (event.target instanceof HTMLButtonElement) return;
    const index = current ? enabled.indexOf(current) : -1;
    const editing = event.target === search.current;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      if (enabled.length) setCursor(enabled[(index + delta + enabled.length) % enabled.length].value);
    } else if (!editing && (event.key === 'Home' || event.key === 'End')) {
      setCursor(enabled[event.key === 'Home' ? 0 : enabled.length - 1]?.value);
    } else if (event.key === 'Enter' || (!editing && event.key === ' ')) {
      if (current) choose(current);
    } else if (!editing && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = event.timeStamp;
      const text = (now - typed.current.time < 650 ? typed.current.text : '') + event.key.toLowerCase();
      typed.current = { text, time: now };
      const match = enabled.find(item => item.label.toLowerCase().startsWith(text));
      if (match) setCursor(match.value);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
  return <div className="ps-popup" ref={popup} onKeyDown={keyboard} onClick={event => event.stopPropagation()}>
    <svg className="ps-shell" aria-hidden="true">
      <path ref={outline} />
    </svg>
    {canSearch && <div className="ps-search"><Search aria-hidden="true" />
      <input ref={search} role="combobox" aria-label={`搜索${field.label}`} autoComplete="off" placeholder={`搜索${field.label}`}
        aria-expanded="true" aria-controls={id} aria-activedescendant={currentId} value={query}
        onChange={event => { setQuery(event.target.value); setCursor(undefined); }} />
    </div>}
    <div className="ps-list" role="listbox" ref={list} id={id} tabIndex={-1} aria-label={field.label}
      aria-multiselectable={field.multiple || undefined} aria-activedescendant={canSearch ? undefined : currentId}>
      {results.map((item, index) => <Fragment key={item.value}>
        {item.group && item.group !== results[index - 1]?.group && <div className="ps-group" role="presentation">{item.group}</div>}
        <div role="option" id={`${id}-${index}`} aria-selected={selected.has(item.value)} aria-disabled={item.disabled || undefined}
          data-current={item === current || undefined}
          onPointerMove={event => {
            if (event.pointerType === 'mouse' && !item.disabled && item !== current) setCursor(item.value);
          }}
          onMouseDown={event => event.preventDefault()} onClick={() => choose(item)}>
          <span>{item.label}{item.detail && <small>{item.detail}</small>}</span>
          {selected.has(item.value) && <Check aria-hidden="true" />}
        </div>
      </Fragment>)}
      {!results.length && <div className="ps-empty" role="status">{query ? '没有匹配的选项' : '暂无可选项'}</div>}
    </div>
    {field.multiple && <div className="ps-actions">
      <span>已选 {selected.size} 项</span>
      <button type="button" disabled={!enabled.some(item => !selected.has(item.value))}
        onClick={() => field.onChange(changeSelection(field.value, enabled, true))}>全选{query && '匹配项'}</button>
      <button type="button" disabled={!enabled.some(item => selected.has(item.value))}
        onClick={() => field.onChange(changeSelection(field.value, enabled, false))}>清除{query && '匹配项'}</button>
    </div>}
  </div>;
}
