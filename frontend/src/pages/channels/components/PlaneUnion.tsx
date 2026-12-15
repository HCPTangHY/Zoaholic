import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { pathTabUnion, readRadii, relRect } from '../../../lib/booleanPlane';
import './PlaneUnion.css';

interface PlaneUnionProps {
  header: ReactNode;
  children: ReactNode;
  className?: string;
  notch?: number;
  animate?: boolean;
}

/** 以实际按钮和面板的共边为准。横向滚动时不把已滚出视口的按钮画到容器外。 */
export function PlaneUnion({ header, children, className = '', notch = 0, animate = false }: PlaneUnionProps) {
  const root = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const path = useRef<SVGPathElement>(null);

  useLayoutEffect(() => {
    const box = root.current!, bar = head.current!, panel = body.current!, shape = path.current!;
    let active: HTMLElement | null = null;
    let frame = 0;
    let start = 0;
    let from: ReturnType<typeof relRect> | null = null;
    const draw = () => {
      cancelAnimationFrame(frame);
      const { width, height } = box.getBoundingClientRect();
      if (!width || !height || !panel.offsetHeight) {
        shape.removeAttribute('d');
        return;
      }
      const top = relRect(panel, box).y0;
      const pos = active && active.offsetWidth ? relRect(active, box) : null;
      if (pos && from) {
        const t = Math.min(1, (performance.now() - start) / 270);
        pos.x0 += (from.x0 - pos.x0) * (1 - t) ** 3;
        pos.x1 += (from.x1 - pos.x1) * (1 - t) ** 3;
        if (t < 1) frame = requestAnimationFrame(draw);
        else from = null;
      }
      const visible = pos && pos.x1 > 1 && pos.x0 < width - 1;
      const left = visible ? Math.max(.5, pos.x0 + .5) : .5;
      const right = visible ? Math.min(width - .5, pos.x1 - .5) : width - .5;
      const cut = visible && pos.x1 <= width && right - left > notch ? notch : 0;
      shape.setAttribute('d', pathTabUnion(width, height, visible ? pos.y0 + .5 : top, top, left, right, cut, readRadii(box)));
    };
    const sizes = new ResizeObserver(draw);
    const sync = () => {
      const next = bar.querySelector<HTMLElement>('[data-plane-active="true"], [data-plane-active=""]');
      if (active !== next) {
        from = animate && next && active?.isConnected && !matchMedia('(prefers-reduced-motion: reduce)').matches
          ? relRect(active, box) : null;
        start = performance.now();
        active = next;
      }
      sizes.disconnect();
      sizes.observe(box);
      sizes.observe(bar);
      sizes.observe(panel);
      bar.querySelectorAll('button').forEach(button => sizes.observe(button));
      draw();
    };
    const changes = new MutationObserver(sync);
    changes.observe(bar, { childList: true, subtree: true, attributeFilter: ['data-plane-active'] });
    bar.addEventListener('scroll', draw, true);
    sync();
    return () => {
      bar.removeEventListener('scroll', draw, true);
      changes.disconnect();
      sizes.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [animate, notch]);

  return (
    <div ref={root} className={`channel-plane ${className}`}>
      <svg className="channel-plane-outline" aria-hidden="true"><path ref={path} /></svg>
      <div className="channel-plane-head" ref={head}>{header}</div>
      <div className="channel-plane-body" ref={body}>{children}</div>
    </div>
  );
}
