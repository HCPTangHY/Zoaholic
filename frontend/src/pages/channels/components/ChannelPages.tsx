import { forwardRef, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { PlaneUnion } from './PlaneUnion';
import './ChannelEditor.css';
import type { ChannelEditorTab as Tab } from '../hooks/useChannelEditor';

const tabs = ['basic', 'keys', 'models', 'routing', 'advanced'] as const;
const titles = ['基础配置', '密钥', '模型', '路由', '高级'];
export type ChannelPagesHandle = { go: (tab: Tab, smooth?: boolean) => void };
type Props = {
  initial: Tab;
  counts: { keys?: number; models: number };
  panels: Record<Tab, ReactNode>;
  blocked: boolean;
};

export const ChannelPages = forwardRef<ChannelPagesHandle, Props>(function ChannelPages({ initial, counts, panels, blocked }, ref) {
  return <ScrollPages tabs={tabs} initial={initial} label="渠道" controls={ref} blocked={blocked}
    sectionClass={name => `channel-${name === 'models' ? 'model-section' : name}`}
    title={(name, index) => {
      const count = name === 'keys' || name === 'models' ? counts[name] : undefined;
      return <>{titles[index]}{count != null && <span>{count}</span>}</>;
    }}
    panels={{
      ...panels,
      routing: <><h3 className="ce-section-title">路由配置</h3>{panels.routing}</>,
      advanced: <><h3 className="ce-section-title">高级设置</h3>{panels.advanced}</>,
    }} />;
});

type ScrollPagesProps<Page extends string> = {
  tabs: readonly Page[];
  initial: Page;
  label: string;
  panels: Record<Page, ReactNode>;
  blocked: boolean;
  controls?: Ref<{ go: (page: Page, smooth?: boolean) => void }>;
  title?: (page: Page, index: number) => ReactNode;
  sectionClass?: (page: Page) => string;
};

/** 各组表单始终挂载，页签只改变滚动位置。tabs 使用稳定的顺序，表单编辑时不重置位置。 */
export function ScrollPages<Page extends string>({ tabs, initial, label, panels, blocked, controls, title, sectionClass }: ScrollPagesProps<Page>) {
  const id = useId();
  const frame = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);
  const [active, setActive] = useState<Page>(initial);
  const endTarget = useRef<Page | null>(null);

  function go(tab: Page, smooth = true) {
    const host = frame.current;
    if (!host || blocked) return;
    const target = host.children[tabs.indexOf(tab)] as HTMLElement;
    const end = host.scrollHeight - host.clientHeight;
    endTarget.current = target.offsetTop >= end - 1 ? tab : null;
    if (endTarget.current && host.scrollTop >= end - 1) setActive(tab);
    host.scrollTo({
      top: target.offsetTop,
      behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant',
    });
  }
  useImperativeHandle(controls, () => ({ go }));

  useLayoutEffect(() => {
    const host = frame.current!;
    const sections = Array.from(host.children) as HTMLElement[];
    const start = sections[tabs.indexOf(initial)].offsetTop;
    endTarget.current = start >= host.scrollHeight - host.clientHeight - 1 ? initial : null;
    host.scrollTop = start;
    let previous = host.scrollTop;
    const update = () => {
      const top = host.scrollTop;
      const end = host.scrollHeight - host.clientHeight;
      if (top < previous) endTarget.current = null;
      previous = top;
      // 末尾几组可能共用同一滚动位置。点击时保留所选项，手动滚到底时选中最后一组。
      if (top >= end - 1) {
        const requested = endTarget.current;
        const fits = requested && sections[tabs.indexOf(requested)].offsetTop >= end - 1;
        setActive(fits ? requested : tabs[end > 1 ? tabs.length - 1 : 0]);
        return;
      }
      let index = 0;
      const line = top + Math.min(48, host.clientHeight * .12);
      while (index + 1 < sections.length && sections[index + 1].offsetTop <= line) index++;
      setActive(tabs[index]);
    };
    update();
    // 位于底部时，标签换行或插件参数展开会改变滚动终点，保持已选区块可见。
    let previousEnd = host.scrollHeight - host.clientHeight;
    const resize = new ResizeObserver(() => {
      const end = host.scrollHeight - host.clientHeight;
      const requested = endTarget.current;
      if (requested && end > previousEnd && Math.abs(host.scrollTop - previousEnd) <= 1) {
        host.scrollTop = Math.min(end, sections[tabs.indexOf(requested)].offsetTop);
      }
      previousEnd = end;
      update();
    });
    resize.observe(host);
    sections.forEach(section => resize.observe(section));
    host.addEventListener('scroll', update, { passive: true });
    return () => {
      resize.disconnect();
      host.removeEventListener('scroll', update);
    };
  }, [initial, tabs]);

  useLayoutEffect(() => {
    const bar = nav.current!;
    const button = bar.querySelector<HTMLElement>('[aria-current]')!;
    if (button.offsetLeft < bar.scrollLeft || button.offsetLeft + button.offsetWidth > bar.scrollLeft + bar.clientWidth) {
      bar.scrollLeft = button.offsetLeft - (bar.clientWidth - button.offsetWidth) / 2;
    }
  }, [active]);

  return <PlaneUnion animate className="channel-pages" header={
    <nav className="channel-tabs" aria-label={`${label}设置`} ref={nav}>
      {tabs.map((name, index) => {
        return <button key={name} type="button" id={`${id}-${name}-tab`} aria-controls={`${id}-${name}`}
          aria-current={active === name ? 'location' : undefined} data-plane-active={active === name || undefined}
          onClick={() => go(name)} onKeyDown={event => {
            const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[event.key];
            if (next === undefined || !tabs[next]) return;
            event.preventDefault();
            nav.current?.querySelectorAll('button')[next]?.focus({ preventScroll: true });
            go(tabs[next]);
          }}>{title ? title(name, index) : name}</button>;
      })}
    </nav>
  }>
    <div ref={frame} className="channel-viewport" tabIndex={0} role="region" aria-label={`${label}配置内容`}>
      {tabs.map(name => <section key={name} id={`${id}-${name}`} aria-labelledby={`${id}-${name}-tab`}
        data-page={name} className={`channel-page ${sectionClass?.(name) ?? ''}`}>
        {panels[name]}
      </section>)}
    </div>
  </PlaneUnion>;
}
