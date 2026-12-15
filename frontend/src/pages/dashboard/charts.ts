/**
 * 看板主图的 SVG 生成。
 *
 * 修改原因：主图需要双轴堆叠柱、K 线 + 均线 + 成交量、按模型折线三种形态，并且要和布尔轮廓共享同一套颜色令牌；
 *           recharts 难以做 K 线和逐柱顶部圆角，也不便于按容器宽度精确控制刻度。
 * 修改方式：每种图返回 SVG 字符串和用于悬停定位的几何信息，悬停提示内容也在这里生成，页面组件只负责挂载。
 * 目的：图表绘制与页面状态分开，切换视图时只需重算字符串。
 */

import type { DashboardPayload, MetricKey, TimeseriesPoint } from './model';
import {
  escapeHtml, formatCompact, formatCost, formatFull, formatTick, formatTokens, linePath, niceMax, PALETTE,
  tickEvery, topRoundedBar, fx,
} from './model';

export interface ChartGeom {
  L: number;
  T: number;
  step: number;
  n: number;
  ih: number;
  W: number;
  /** 悬停时高亮整列（柱图）还是一条细线（折线图） */
  guide: 'column' | 'line';
}

export interface ChartResult {
  svg: string;
  height: number;
  legend: string;
  geom: ChartGeom | null;
  /** 第 i 个分桶的提示框 HTML */
  tip: (i: number) => string;
}

export type TokenMode = 'stack' | 'kline';
export type RequestMode = 'total' | 'model';

const tipRow = (color: string, label: string, value: string) =>
  `<div class="tr"><i style="background:${color}"></i><span>${label}</span><span>${value}</span></div>`;

const legendItem = (color: string, label: string, dot = false) =>
  `<span><i class="${dot ? 'dot' : ''}" style="background:${color}"></i>${label}</span>`;

function axisX(series: TimeseriesPoint[], W: number, H: number, xC: (i: number) => number, bucket: number): string {
  const every = tickEvery(series.length, W < 470 ? 4 : 8);
  let s = '';
  series.forEach((r, i) => {
    if (i % every) return;
    s += `<text x="${fx(xC(i))}" y="${H - 6}" text-anchor="middle" font-size="11" fill="var(--d-text-3)" class="num">${formatTick(r.t, bucket)}</text>`;
  });
  return s;
}

function gridY(L: number, R: number, W: number, y: (v: number) => number, max: number, min: number, fmt: (v: number) => string): string {
  let s = '';
  for (let k = 0; k <= 4; k++) {
    const v = min + ((max - min) * k) / 4;
    s += `<line x1="${L}" x2="${W - R}" y1="${fx(y(v))}" y2="${fx(y(v))}" stroke="var(--d-edge-subtle)" ${k ? 'stroke-dasharray="3 3"' : ''}/>`;
    s += `<text x="${L - 7}" y="${fx(y(v) + 3.5)}" text-anchor="end" font-size="11" fill="var(--d-text-3)" class="num">${fmt(v)}</text>`;
  }
  return s;
}

function emptyChart(H: number): ChartResult {
  return {
    svg: `<div class="chart-empty" style="height:${H}px">所选时间范围内没有请求</div>`,
    height: H, legend: '', geom: null, tip: () => '',
  };
}

/** 堆叠柱 + 右侧副轴折线：Token、请求与成功率、速度与首字、费用 */
function drawStacked(data: DashboardPayload, W: number, H: number, mode: MetricKey): ChartResult {
  const series = data.timeseries;
  const n = series.length;
  const L = 46, R = mode === 'cost' ? 10 : 40, T = 10, B = 20;
  const iw = W - L - R, ih = H - T - B, step = iw / n;
  const bw = Math.max(1.5, Math.min(14, step * 0.68));

  type Layer = { label: string; color: string; value: (r: TimeseriesPoint) => number; fmt: (v: number) => string };
  let layers: Layer[];
  let secondary: { label: string; value: (r: TimeseriesPoint) => number | null; fmt: (v: number) => string; axis: (v: number) => string; max?: number } | null = null;
  const leftFmt = mode === 'cost' ? (v: number) => `$${v < 1 ? v.toFixed(2) : v.toFixed(1)}` : formatCompact;

  if (mode === 'token') {
    layers = [
      { label: '输入（命中缓存）', color: 'var(--c6)', value: r => r.cached_tokens, fmt: formatTokens },
      { label: '输入（未命中）', color: 'var(--c3)', value: r => Math.max(0, r.prompt_tokens - r.cached_tokens), fmt: formatTokens },
      { label: '输出', color: 'var(--c2)', value: r => r.completion_tokens, fmt: formatTokens },
    ];
    secondary = { label: '请求数', value: r => r.requests, fmt: v => Math.round(v).toLocaleString(), axis: formatCompact };
  } else if (mode === 'requests') {
    layers = [
      { label: '成功', color: 'var(--c2)', value: r => r.success, fmt: v => v.toLocaleString() },
      { label: '失败', color: 'var(--c5)', value: r => r.failed, fmt: v => v.toLocaleString() },
    ];
    secondary = {
      label: '成功率', value: r => (r.success_rate === null ? null : r.success_rate * 100),
      fmt: v => `${v.toFixed(1)}%`, axis: v => `${Math.round(v)}%`, max: 100,
    };
  } else if (mode === 'speed') {
    layers = [{ label: '生成速度 (tok/s)', color: 'var(--c4)', value: r => r.speed ?? 0, fmt: v => v.toFixed(1) }];
    secondary = { label: '首字耗时', value: r => r.avg_ttft, fmt: v => `${v.toFixed(2)} s`, axis: v => `${v.toFixed(1)}s` };
  } else {
    layers = [{ label: '费用 (USD)', color: 'var(--c5)', value: r => r.cost, fmt: formatCost }];
  }

  const max = niceMax(Math.max(...series.map(r => layers.reduce((s, l) => s + l.value(r), 0))));
  const y = (v: number) => T + ih * (1 - v / max);
  const xC = (i: number) => L + i * step + step / 2;

  let s = `<svg viewBox="0 0 ${W} ${H}" height="${H}"><rect class="guide" fill="var(--d-inset)" style="display:none"/>`;
  s += gridY(L, R, W, y, max, 0, leftFmt);
  s += axisX(series, W, H, xC, data.bucket_seconds);
  series.forEach((r, i) => {
    const x = xC(i) - bw / 2;
    let acc = 0;
    const visible = layers.map(l => l.value(r)).reduce((last, v, li) => (v > 0 ? li : last), -1);
    layers.forEach((l, li) => {
      const v = l.value(r);
      if (v <= 0) return;
      const yTop = y(acc + v), h = Math.max(0.6, y(acc) - yTop);
      s += li === visible
        ? `<path d="${topRoundedBar(x, yTop, bw, h, 2.5)}" fill="${l.color}"/>`
        : `<rect x="${fx(x)}" y="${fx(yTop)}" width="${fx(bw)}" height="${fx(h)}" fill="${l.color}"/>`;
      acc += v;
    });
  });

  let legend = layers.map(l => legendItem(l.color, l.label)).join('');
  if (secondary) {
    const sec = secondary;
    const vals = series.map(r => sec.value(r));
    const secMax = sec.max ?? niceMax(Math.max(...vals.map(v => v ?? 0), 0.01));
    const yS = (v: number) => T + ih * (1 - v / secMax);
    // 请求数为 0 的分桶不画副轴点，避免成功率 / 首字耗时在空桶处跌到 0
    const shown = vals.map((v, i) => (series[i].requests ? v : null));
    s += `<path d="${linePath(shown, xC, yS)}" fill="none" stroke="var(--c1)" stroke-width="1.6" stroke-linejoin="round"/>`;
    [0, 0.5, 1].forEach(f => {
      const v = secMax * f;
      s += `<text x="${W - R + 4}" y="${fx(yS(v) + 3.5)}" font-size="11" fill="var(--c1)" class="num">${sec.axis(v)}</text>`;
    });
    legend += legendItem('var(--c1)', sec.label);
  }
  s += '</svg>';

  return {
    svg: s, height: H, legend,
    geom: { L, T, step, n, ih, W, guide: 'column' },
    tip: i => {
      const r = series[i];
      let html = `<div class="tt">${formatFull(r.t)}</div>`;
      layers.forEach(l => { html += tipRow(l.color, l.label, l.fmt(l.value(r))); });
      if (secondary) {
        const v = secondary.value(r);
        html += tipRow('var(--c1)', secondary.label, v === null || !r.requests ? '—' : secondary.fmt(v));
      }
      return html;
    },
  };
}

/**
 * Token 行情（K 线）。
 * ponytail: 分桶内没有逐笔数据，开盘取上一桶 Token 总量、收盘取本桶总量，最高 / 最低即两者之一，不画影线。
 * 需要真实影线时，后端要额外按更细粒度返回每桶内的最大 / 最小值。
 */
function drawKline(data: DashboardPayload, W: number, H: number): ChartResult {
  const series = data.timeseries;
  const n = series.length;
  const L = 46, R = 10, T = 10, B = 20;
  const vh = Math.round((H - T - B) * 0.2), gap = 12;
  const ph = H - T - B - vh - gap;
  const vTop = T + ph + gap;
  const step = (W - L - R) / n, bw = Math.max(1.4, Math.min(9, step * 0.62));
  const candles = series.map((r, i) => {
    const open = i ? series[i - 1].total_tokens : r.total_tokens;
    return { t: r.t, open, close: r.total_tokens, vol: r.requests };
  });
  const ma = (k: number) => candles.map((_, i) => {
    if (i < k - 1) return null;
    let sum = 0;
    for (let j = 0; j < k; j++) sum += candles[i - j].close;
    return sum / k;
  });
  const ma5 = ma(5), ma20 = ma(20);
  const hi = Math.max(...candles.map(c => Math.max(c.open, c.close)));
  const max = niceMax(hi);
  const yP = (v: number) => T + ph * (1 - v / max);
  const xC = (i: number) => L + i * step + step / 2;
  const vmax = Math.max(1, ...candles.map(c => c.vol));
  const yV = (v: number) => vTop + vh * (1 - v / vmax);

  let s = `<svg viewBox="0 0 ${W} ${H}" height="${H}"><rect class="guide" fill="var(--d-inset)" style="display:none"/>`;
  s += gridY(L, R, W, yP, max, 0, formatCompact);
  s += axisX(series, W, H, xC, data.bucket_seconds);
  candles.forEach((c, i) => {
    const col = c.close >= c.open ? 'var(--up)' : 'var(--down)';
    const x = xC(i) - bw / 2;
    const top = Math.min(yP(c.open), yP(c.close));
    const h = Math.max(1.2, Math.abs(yP(c.close) - yP(c.open)));
    s += `<rect x="${fx(x)}" y="${fx(top)}" width="${fx(bw)}" height="${fx(h)}" fill="${col}" rx="0.5"/>`;
    s += `<rect x="${fx(x)}" y="${fx(yV(c.vol))}" width="${fx(bw)}" height="${fx(Math.max(1, vTop + vh - yV(c.vol)))}" fill="${col}" opacity="0.34"/>`;
  });
  s += `<path d="${linePath(ma5, xC, yP)}" fill="none" stroke="var(--ma5)" stroke-width="1.5" stroke-linejoin="round"/>`;
  s += `<path d="${linePath(ma20, xC, yP)}" fill="none" stroke="var(--ma20)" stroke-width="1.5" stroke-linejoin="round"/>`;
  s += `<line x1="${L}" x2="${W - R}" y1="${vTop - 6}" y2="${vTop - 6}" stroke="var(--d-edge-subtle)"/>`;
  s += '</svg>';

  const legend = legendItem('var(--up)', '上涨（本段 Token 高于上段）', true)
    + legendItem('var(--down)', '下跌', true)
    + legendItem('var(--ma5)', 'MA5') + legendItem('var(--ma20)', 'MA20')
    + `<span><i style="background:var(--d-accent);opacity:.34"></i>成交（请求数）</span>`;

  return {
    svg: s, height: H, legend,
    geom: { L, T, step, n, ih: ph, W, guide: 'column' },
    tip: i => {
      const c = candles[i];
      const diff = c.close - c.open;
      const pct = c.open ? (diff / c.open) * 100 : 0;
      const col = diff >= 0 ? 'var(--up)' : 'var(--down)';
      return `<div class="tt">${formatFull(c.t)}</div>`
        + `<div class="tr" style="color:${col};font-weight:600"><i style="background:${col}"></i><span>${diff >= 0 ? '涨' : '跌'}</span><span>${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%</span></div>`
        + tipRow('transparent', '开', formatCompact(c.open))
        + tipRow('transparent', '收', formatCompact(c.close))
        + tipRow('transparent', 'MA5', ma5[i] === null ? '—' : formatCompact(ma5[i] as number))
        + tipRow('var(--d-accent)', '请求', c.vol.toLocaleString());
    },
  };
}

/** 请求次数按模型的折线（前 5 个模型） */
function drawByModel(data: DashboardPayload, W: number, H: number): ChartResult {
  const series = data.timeseries;
  const n = series.length;
  const { models, requests } = data.model_timeseries;
  const L = 46, R = 10, T = 14, B = 20;
  const iw = W - L - R, ih = H - T - B, step = iw / n;
  const max = niceMax(Math.max(1, ...models.flatMap(m => requests[m] || [])));
  const y = (v: number) => T + ih * (1 - v / max);
  const xC = (i: number) => L + i * step + step / 2;
  let s = `<svg viewBox="0 0 ${W} ${H}" height="${H}"><rect class="guide" fill="var(--d-edge)" style="display:none"/>`;
  s += gridY(L, R, W, y, max, 0, formatCompact);
  s += axisX(series, W, H, xC, data.bucket_seconds);
  models.forEach((m, j) => {
    s += `<path d="${linePath(requests[m] || [], xC, y)}" fill="none" stroke="${PALETTE[j % PALETTE.length]}" stroke-width="1.7" stroke-linejoin="round"/>`;
  });
  s += '</svg>';
  return {
    svg: s, height: H,
    legend: models.map((m, j) => legendItem(PALETTE[j % PALETTE.length], escapeHtml(m))).join(''),
    geom: { L, T, step, n, ih, W, guide: 'line' },
    tip: i => {
      let html = `<div class="tt">${formatFull(series[i].t)}</div>`;
      models.forEach((m, j) => { html += tipRow(PALETTE[j % PALETTE.length], escapeHtml(m), String(requests[m]?.[i] ?? 0)); });
      return html;
    },
  };
}

export function drawMainChart(
  data: DashboardPayload, W: number, H: number, metric: MetricKey, tokenMode: TokenMode, requestMode: RequestMode,
): ChartResult {
  if (!data.timeseries.length || !data.summary.requests) return emptyChart(H);
  if (metric === 'token' && tokenMode === 'kline') return drawKline(data, W, H + 18);
  if (metric === 'requests' && requestMode === 'model' && data.model_timeseries.models.length) return drawByModel(data, W, H);
  return drawStacked(data, W, H, metric);
}

export function chartTitle(metric: MetricKey, tokenMode: TokenMode, requestMode: RequestMode): string {
  if (metric === 'token') return tokenMode === 'kline' ? 'Token 消耗行情' : 'Token 用量趋势';
  if (metric === 'requests') return requestMode === 'model' ? '请求次数趋势（按模型）' : '请求与成功率';
  return metric === 'speed' ? '速度与首字耗时' : '费用支出';
}
