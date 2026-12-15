import { useLayoutEffect, useRef } from 'react';
import { buildPath } from '../../../lib/booleanPlane';

/** 桌面上插件入口和展开面板共用编辑抽屉的背景，窄屏时改为在抽屉内覆盖。 */
export function ChannelDrawerShape({ open }: { open: boolean }) {
  const svg = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const canvas = svg.current!, root = canvas.parentElement!;
    const panel = root.querySelector<HTMLElement>(open ? '[data-channel-shelf]' : '.channel-plugin-tab');
    const main = root.querySelector<HTMLElement>('.channel-editor-main')!;
    const wide = matchMedia('(min-width: 1120px)');
    function draw() {
      main.inert = open && !wide.matches;
      if (!wide.matches || !panel) return;
      const w = root.clientWidth, h = root.clientHeight;
      const left = panel.offsetWidth, top = panel.offsetTop, bottom = top + panel.offsetHeight;
      canvas.style.width = `${w + left}px`;
      canvas.querySelector('path')!.setAttribute('d', buildPath([
        { x: left, y: 0, r: 0 }, { x: w + left, y: 0, r: 0 }, { x: w + left, y: h, r: 0 }, { x: left, y: h, r: 0 },
        { x: left, y: bottom }, { x: 0, y: bottom }, { x: 0, y: top }, { x: left, y: top },
      ], 10));
    }
    draw();
    const resize = new ResizeObserver(draw);
    if (panel) resize.observe(panel);
    resize.observe(root);
    wide.addEventListener('change', draw);
    return () => { resize.disconnect(); wide.removeEventListener('change', draw); main.inert = false; };
  }, [open]);
  return <svg className="channel-drawer-shape" ref={svg} aria-hidden="true"><path /></svg>;
}
