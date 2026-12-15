/**
 * 布尔平面轮廓工具。
 *
 * 修改原因：数据看板需要把「选中页签 + 下方面板」画成一个连续外轮廓（并集），
 *           以及在卡片角上挖出放控件的缺口（差集）。CSS 圆角只能处理矩形，做不到这两种形状。
 * 修改方式：用顺时针顶点列表生成单条 SVG 路径，每个顶点可以单独指定圆角半径；
 *           半径从容器的 CSS 变量读取，把变量设为 0 就得到纯直角版本。
 * 目的：后续页面改造可以直接复用同一套轮廓函数，不必每处手写路径。
 */

export interface PlanePoint {
  x: number;
  y: number;
  /** 该顶点的圆角半径，不填时使用 defaultR */
  r?: number;
}

export interface PlaneRadii {
  /** 外框圆角 --box-r */
  box: number;
  /** 控件圆角 --ctrl-r */
  ctrl: number;
  /** 并集融合处的内凹圆角 --join-r */
  join: number;
  /** 缺口内角 --notch-r */
  notch: number;
}

/** 顺时针顶点 → 带逐角圆角的闭合路径。相邻边太短时自动缩小圆角，避免圆弧越界。 */
export function buildPath(pts: PlanePoint[], defaultR: number): string {
  const n = pts.length;
  if (n < 3) return '';
  const cmds: string[] = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const radius = curr.r ?? defaultR;
    const v1x = prev.x - curr.x, v1y = prev.y - curr.y;
    const v2x = next.x - curr.x, v2y = next.y - curr.y;
    const len1 = Math.hypot(v1x, v1y), len2 = Math.hypot(v2x, v2y);
    const lead = i === 0 ? 'M' : 'L';
    if (radius <= 0.05 || len1 < 0.5 || len2 < 0.5) {
      cmds.push(`${lead} ${curr.x.toFixed(2)} ${curr.y.toFixed(2)}`);
      continue;
    }
    const u1x = v1x / len1, u1y = v1y / len1;
    const u2x = v2x / len2, u2y = v2y / len2;
    const angle = Math.acos(Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y)));
    const tanHalf = Math.tan(angle / 2);
    if (tanHalf < 1e-4 || Math.abs(Math.PI - angle) < 1e-3) {
      cmds.push(`${lead} ${curr.x.toFixed(2)} ${curr.y.toFixed(2)}`);
      continue;
    }
    const dist = Math.min(radius / tanHalf, len1 / 2, len2 / 2);
    const r = dist * tanHalf;
    const sx = curr.x + u1x * dist, sy = curr.y + u1y * dist;
    const ex = curr.x + u2x * dist, ey = curr.y + u2y * dist;
    const sweep = (-u1x) * u2y - (-u1y) * u2x > 0 ? 1 : 0;
    cmds.push(`${lead} ${sx.toFixed(2)} ${sy.toFixed(2)}`);
    cmds.push(`A ${r.toFixed(2)} ${r.toFixed(2)} 0 0 ${sweep} ${ex.toFixed(2)} ${ey.toFixed(2)}`);
  }
  cmds.push('Z');
  return cmds.join(' ');
}

/** 从元素的计算样式读取四个曲率令牌 */
export function readRadii(el: Element): PlaneRadii {
  const cs = getComputedStyle(el);
  const v = (name: string) => parseFloat(cs.getPropertyValue(name)) || 0;
  return { box: v('--box-r'), ctrl: v('--ctrl-r'), join: v('--join-r'), notch: v('--notch-r') };
}

/**
 * 并集：顶部一段页签与下方面板连成一个轮廓。
 * W、H 为容器尺寸；ty 为页签顶边；py 为面板顶边；[tx0, tx1] 为页签横向范围；
 * notch > 0 时在页签右上角减去 notch × notch 的方块（用来放计数角标）。
 * 页签贴住容器左右边缘时，对应一侧不再画台阶。
 */
export function pathTabUnion(
  W: number, H: number, ty: number, py: number, tx0: number, tx1: number, notch: number, r: PlaneRadii,
): string {
  const xl = 0.5, xr = W - 0.5;
  const leftFlush = tx0 <= 4, rightFlush = tx1 >= W - 4;
  const pts: PlanePoint[] = [];
  if (!leftFlush) {
    pts.push({ x: xl, y: py, r: r.box });
    pts.push({ x: tx0, y: py, r: r.join });
  }
  pts.push({ x: leftFlush ? xl : tx0, y: ty, r: r.ctrl });
  const right = rightFlush ? xr : tx1;
  if (notch > 0) {
    pts.push({ x: right - notch, y: ty, r: r.notch });
    pts.push({ x: right - notch, y: ty + notch, r: r.notch });
    pts.push({ x: right, y: ty + notch, r: r.notch });
  } else {
    pts.push({ x: right, y: ty, r: r.ctrl });
  }
  if (!rightFlush) {
    pts.push({ x: tx1, y: py, r: r.join });
    pts.push({ x: xr, y: py, r: r.box });
  }
  pts.push({ x: xr, y: H - 0.5, r: r.box });
  pts.push({ x: xl, y: H - 0.5, r: r.box });
  return buildPath(pts, r.box);
}

/** 差集：卡片右上角减去 nw × nh 的区域，缺口里放的控件直接落在页面底板上。 */
export function pathCornerNotch(W: number, H: number, nw: number, nh: number, r: PlaneRadii): string {
  const l = 0.5, t = 0.5, R = W - 0.5, B = H - 0.5;
  return buildPath([
    { x: l, y: t, r: r.box },
    { x: R - nw, y: t, r: r.ctrl },
    { x: R - nw, y: nh, r: r.join },
    { x: R, y: nh, r: r.ctrl },
    { x: R, y: B, r: r.box },
    { x: l, y: B, r: r.box },
  ], r.box);
}

/** 侧栏右边缘内收，主区不参与绘制。当前行被滚动区裁切时，凹口和标记一起消失。 */
export function pathSidebarNotch(
  width: number, height: number, row: { top: number; bottom: number } | null,
  clip: { top: number; bottom: number }, depth: number, radius: number,
) {
  const right = width - 0.5, inner = right - depth;
  // 贴视口的三条边不描边，只让右边缘落在 SVG 内。
  const points: PlanePoint[] = [{ x: -2, y: -2 }, { x: right, y: -2 }];
  let mark = '';
  if (row && row.top >= clip.top && row.bottom <= clip.bottom) {
    const { top, bottom } = row, mid = (top + bottom) / 2;
    points.push(
      { x: right, y: top, r: radius }, { x: inner, y: top, r: radius },
      { x: inner, y: bottom, r: radius }, { x: right, y: bottom, r: radius },
    );
    mark = `M ${inner + depth / 2} ${mid - 10} v 20`;
  }
  points.push({ x: right, y: height + 2 }, { x: -2, y: height + 2 });
  return { d: buildPath(points, 0), mark };
}

/** 元素相对容器的矩形 */
export function relRect(el: Element, box: Element) {
  const a = el.getBoundingClientRect(), b = box.getBoundingClientRect();
  return { x0: a.left - b.left, x1: a.right - b.left, y0: a.top - b.top, y1: a.bottom - b.top };
}

/** 把路径写进容器里的 <svg class="bp">：一层填充，一层描边 */
export function paintShell(svg: SVGSVGElement | null, W: number, H: number, d: string) {
  if (!svg) return;
  if (!W || !H || !d) {
    svg.innerHTML = '';
    return;
  }
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `<path class="shell" d="${d}"/><path class="edge" d="${d}"/>`;
}
