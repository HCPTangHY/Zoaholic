import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, AlertCircle, CheckCircle2, ChevronDown, DollarSign, Filter,
  Gauge, RefreshCw, Server, X, Zap,
} from 'lucide-react';
import { useAuthStore } from '../store/authStore';
import { apiFetch } from '../lib/api';
import { paintShell, pathCornerNotch, pathTabUnion, readRadii, relRect } from '../lib/booleanPlane';
import {
  DETAILS, EMPTY_METRICS, METRICS, PALETTE, TIME_RANGES, formatCompact, formatCost, formatPct,
  arcPath, formatFull, formatSeconds, formatSpeed, formatTokens, formatWindow, sparkline, statusOf, sumRows,
} from './dashboard/model';
import type {
  DashboardMetrics, DashboardPayload, DetailKey, DistKey, MetricKey,
} from './dashboard/model';
import { chartTitle, drawMainChart, type RequestMode, type TokenMode } from './dashboard/charts';
import './Dashboard.css';

type DetailRow = DashboardMetrics & {
  a: string;
  b?: string;
  group?: string | null;
  last?: string | null;
  keyHash?: string;
};

interface FilterState {
  providers: string[];
  models: string[];
  keys: string[];
  start: string;
  end: string;
}

const EMPTY_FILTER: FilterState = { providers: [], models: [], keys: [], start: '', end: '' };

const ICONS: Record<string, typeof Zap> = { token: Zap, requests: Activity, speed: Gauge, cost: DollarSign };

const METRIC_LABELS: Record<MetricKey, string> = {
  token: 'Token 消耗',
  requests: '请求与成功率',
  speed: '速度与缓存',
  cost: '费用支出',
};

/** 把本地 datetime-local 值转成 ISO；空值不参与筛选 */
const toIso = (value: string): string | null => (value ? new Date(value).toISOString() : null);

const fmtLastUsed = (value: string | null): string => {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export default function Dashboard() {
  const { token } = useAuthStore();
  const rootRef = useRef<HTMLDivElement>(null);

  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hours, setHours] = useState(24);
  const [rangeKey, setRangeKey] = useState(24);
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTER);
  const [filterOpen, setFilterOpen] = useState(false);
  const [metric, setMetric] = useState<MetricKey>('requests');
  const [tokenMode, setTokenMode] = useState<TokenMode>('stack');
  const [requestMode, setRequestMode] = useState<RequestMode>('total');
  const [detail, setDetail] = useState<DetailKey>('provider_model');
  const [compactDetail, setCompactDetail] = useState(false);
  const [dist, setDist] = useState<DistKey>('model');
  const [chartWidth, setChartWidth] = useState(720);
  const [chartHeight, setChartHeight] = useState(196);
  // 明细页签横向滚动时页签位置会变，需要重画并集轮廓
  const [tabScroll, setTabScroll] = useState(0);
  const tipRef = useRef<HTMLDivElement>(null);

  const chartRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef<HTMLDivElement>(null);
  const filterTabRef = useRef<HTMLButtonElement>(null);
  const filterBodyRef = useRef<HTMLDivElement>(null);
  const kpiRef = useRef<HTMLDivElement>(null);
  const chartPanelRef = useRef<HTMLDivElement>(null);
  const dTabsRef = useRef<HTMLDivElement>(null);
  const dBodyRef = useRef<HTMLDivElement>(null);
  const requestSeq = useRef(0);
  const geomRef = useRef<ReturnType<typeof drawMainChart>['geom']>(null);
  const tipBuilderRef = useRef<((i: number) => string) | null>(null);

  const activeFilterCount = filters.providers.length + filters.models.length + filters.keys.length
    + (filters.start || filters.end ? 1 : 0);

  /** 取数：一次请求拿整页数据，筛选条件全部在后端聚合 */
  const load = useCallback(async () => {
    if (!token) return;
    const params = new URLSearchParams();
    const start = toIso(filters.start);
    const end = toIso(filters.end);
    if (start || end) {
      if (start) params.set('start_datetime', start);
      if (end) params.set('end_datetime', end);
    } else {
      params.set('hours', String(hours));
    }
    // 分桶按本地时区对齐，避免小时刻度落在半点
    params.set('tz_offset_minutes', String(-new Date().getTimezoneOffset()));
    if (filters.providers.length) params.set('provider', filters.providers.join(','));
    if (filters.models.length) params.set('model', filters.models.join(','));
    if (filters.keys.length) params.set('key', filters.keys.join(','));

    // 连续切换筛选时只采用最后一次请求的结果，避免旧响应晚到覆盖新数据
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const res = await apiFetch(`/v1/stats/dashboard?${params}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload: DashboardPayload = await res.json();
      if (seq !== requestSeq.current) return;
      setData(payload);
      setError(null);
    } catch (err) {
      if (seq === requestSeq.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [token, hours, filters]);

  useEffect(() => { load(); }, [load]);

  const summary = useMemo(() => data?.summary ?? { ...EMPTY_METRICS, p90_ttft: null }, [data]);
  const series = useMemo(() => data?.timeseries ?? [], [data]);

  /** 图表与明细都按看板实际宽度调整，侧栏开合时也会重新测量。 */
  const measure = useCallback(() => {
    if (rootRef.current) setCompactDetail(rootRef.current.clientWidth < 720);
    const box = chartRef.current;
    if (!box) return;
    const W = Math.max(240, Math.round(box.clientWidth));
    setChartWidth(W);
    // 要量的是包含 KPI 行和图表面板的整个并集，而不是 KPI 行本身
    const kpiUnion = kpiRef.current?.parentElement;
    const side = sideRef.current;
    if (!kpiUnion || !side) return;
    // 主区是两栏时（右栏在趋势图旁边），趋势图拉高到与右栏等高；否则用固定高度
    const grid = side.parentElement;
    const twoCol = !!grid && getComputedStyle(grid).gridTemplateColumns.split(' ').length > 1;
    if (!twoCol) { setChartHeight(W < 470 ? 176 : 196); return; }
    const other = kpiUnion.offsetHeight - box.offsetHeight;
    setChartHeight(Math.max(196, Math.min(360, side.offsetHeight - other)));
  }, []);

  useEffect(() => {
    measure();
    const root = rootRef.current;
    if (!root) return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(root);
    if (sideRef.current) ro.observe(sideRef.current);
    // 主区在单栏 / 两栏间切换时根节点宽度不变，但图表容器宽度会变，必须单独观察，否则 SVG 会按旧宽度被缩放
    if (chartRef.current) ro.observe(chartRef.current);
    return () => ro.disconnect();
  }, [measure, data, loading]);

  const chart = useMemo(
    () => (data ? drawMainChart(data, chartWidth, chartHeight, metric, tokenMode, requestMode) : null),
    [data, chartWidth, chartHeight, metric, tokenMode, requestMode],
  );

  useEffect(() => {
    geomRef.current = chart?.geom ?? null;
    tipBuilderRef.current = chart?.tip ?? null;
  }, [chart]);

  /** 布尔轮廓：筛选页签与面板并集、KPI 与图表面板并集、明细页签与表格并集、分布卡右上角缺口 */
  useEffect(() => {
    const paint = () => {
      const root = rootRef.current;
      if (!root) return;
      const radii = readRadii(root);

      const filterUnion = root.querySelector<HTMLElement>('#zd-filter');
      if (filterUnion) {
        if (filterOpen && filterTabRef.current && filterBodyRef.current) {
          const tab = relRect(filterTabRef.current, filterUnion);
          const body = relRect(filterBodyRef.current, filterUnion);
          // 缺口尺寸 = 角标实际高度 + 间距，字号调整后不用再同步改常量
          const badge = filterTabRef.current.querySelector<HTMLElement>('.cnt');
          const gap = parseFloat(getComputedStyle(root).getPropertyValue('--gap')) || 5;
          const notch = activeFilterCount && badge ? badge.offsetHeight + gap - 2 : 0;
          paintShell(filterUnion.querySelector('svg'), filterUnion.clientWidth, filterUnion.clientHeight,
            pathTabUnion(filterUnion.clientWidth, filterUnion.clientHeight, tab.y0 + 0.5, body.y0, tab.x0, tab.x1, notch, radii));
        } else {
          paintShell(filterUnion.querySelector('svg'), 0, 0, '');
        }
      }

      const kpiUnion = root.querySelector<HTMLElement>('#zd-kpi');
      const pressed = kpiRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (kpiUnion && pressed && chartPanelRef.current) {
        const cell = relRect(pressed, kpiUnion);
        paintShell(kpiUnion.querySelector('svg'), kpiUnion.clientWidth, kpiUnion.clientHeight,
          pathTabUnion(kpiUnion.clientWidth, kpiUnion.clientHeight, cell.y0 + 0.5,
            relRect(chartPanelRef.current, kpiUnion).y0, cell.x0, cell.x1, 0, radii));
      }

      const detailUnion = root.querySelector<HTMLElement>('#zd-detail');
      const activeTab = dTabsRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (detailUnion && activeTab && dBodyRef.current) {
        const tab = relRect(activeTab, detailUnion);
        paintShell(detailUnion.querySelector('svg'), detailUnion.clientWidth, detailUnion.clientHeight,
          pathTabUnion(detailUnion.clientWidth, detailUnion.clientHeight, tab.y0 + 0.5,
            relRect(dBodyRef.current, detailUnion).y0, tab.x0, tab.x1, 0, radii));
      }

      const distCard = root.querySelector<HTMLElement>('#zd-dist');
      const distSeg = distCard?.querySelector<HTMLElement>('.seg');
      if (distCard && distSeg) {
        const gap = parseFloat(getComputedStyle(root).getPropertyValue('--gap')) || 5;
        const W = distCard.clientWidth, H = distCard.clientHeight;
        paintShell(distCard.querySelector('svg'), W, H,
          pathCornerNotch(W, H, distSeg.offsetWidth + gap, distSeg.offsetHeight + gap, radii));
      }
    };
    paint();
    // 轮廓 SVG 的 viewBox 按绘制时的尺寸写死，容器之后再变大小（图表拉高、字体加载、换行）会被缩放错位，
    // 所以监听各轮廓容器的尺寸，变化后在下一帧重画
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(paint);
    });
    rootRef.current?.querySelectorAll('#zd-filter, #zd-kpi, #zd-dist, #zd-detail').forEach(el => ro.observe(el));
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
    };
    // 这些状态都会改变页签位置或容器尺寸，变化后需要重画轮廓
  }, [filterOpen, activeFilterCount, data, loading, error, detail, dist, chartWidth, chartHeight, metric, tokenMode, requestMode, tabScroll]);

  /** 悬停：按几何信息定位到分桶 */
  const onChartMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const geom = geomRef.current;
    const build = tipBuilderRef.current;
    const svg = chartRef.current?.querySelector('svg');
    const guide = svg?.querySelector<SVGElement>('.guide');
    if (!geom || !build || !svg || !guide) return;
    const rc = svg.getBoundingClientRect();
    const x = (e.clientX - rc.left) * (geom.W / rc.width);
    const i = Math.floor((x - geom.L) / geom.step);
    if (i < 0 || i >= geom.n) {
      clearTip();
      return;
    }
    if (geom.guide === 'column') {
      guide.setAttribute('x', (geom.L + i * geom.step).toFixed(1));
      guide.setAttribute('y', String(geom.T));
      guide.setAttribute('width', geom.step.toFixed(1));
      guide.setAttribute('height', String(geom.ih));
    } else {
      guide.setAttribute('x', (geom.L + i * geom.step - 0.5).toFixed(1));
      guide.setAttribute('y', String(geom.T));
      guide.setAttribute('width', '1');
      guide.setAttribute('height', String(geom.ih));
    }
    guide.style.display = 'block';
    // 提示框直接改 DOM，不走 React 状态，避免鼠标移动时整页（含明细表）反复重渲染
    const box = tipRef.current;
    if (!box) return;
    box.innerHTML = build(i);
    box.style.display = 'block';
    const left = Math.min(e.clientX + 14, window.innerWidth - box.offsetWidth - 8);
    const top = Math.min(e.clientY + 14, window.innerHeight - box.offsetHeight - 8);
    box.style.left = `${Math.max(8, left)}px`;
    box.style.top = `${Math.max(8, top)}px`;
  };

  function clearTip() {
    chartRef.current?.querySelector<SVGElement>('.guide')?.style.setProperty('display', 'none');
    if (tipRef.current) tipRef.current.style.display = 'none';
  }

  const toggle = <K extends keyof FilterState>(key: K, value: string) => {
    setFilters(prev => {
      const list = prev[key] as string[];
      return { ...prev, [key]: list.includes(value) ? list.filter(v => v !== value) : [...list, value] };
    });
  };

  const resetFilters = () => setFilters(EMPTY_FILTER);

  const pickRange = (value: number) => {
    setRangeKey(value);
    setHours(value);
    // 选预设区间时清掉自定义时间，避免两套时间范围同时生效
    setFilters(prev => ({ ...prev, start: '', end: '' }));
  };

  /** KPI 四张卡：Token / 请求与成功率 / 速度与缓存 / 费用 */
  const kpiCards = useMemo(() => {
    const cards: { key: MetricKey; value: string; unit?: string; unitShort?: string; sub: { k: string; v: string }[]; trend: number[]; title?: string }[] = [
      {
        key: 'token',
        value: formatTokens(summary.total_tokens),
        sub: [
          { k: '输入', v: formatTokens(summary.prompt_tokens) },
          { k: '输出', v: formatTokens(summary.completion_tokens) },
        ],
        trend: series.map(r => r.total_tokens),
      },
      {
        key: 'requests',
        value: summary.requests.toLocaleString(),
        sub: [
          { k: '失败', v: summary.failed.toLocaleString() },
          { k: '成功', v: formatPct(summary.success_rate) },
        ],
        trend: series.map(r => r.requests),
      },
      {
        key: 'speed',
        value: formatSpeed(summary.speed),
        unit: 'tok/s',
        unitShort: 't/s',
        sub: [
          { k: '首字', v: formatSeconds(summary.avg_ttft) },
          { k: '缓存', v: formatPct(summary.cache_hit_rate) },
        ],
        trend: series.map(r => r.speed ?? 0),
        // 卡片宽度只够放两项，P90 放到悬停提示里
        title: `首字耗时 平均 ${formatSeconds(summary.avg_ttft)} · P90 ${formatSeconds(summary.p90_ttft)}`,
      },
      {
        key: 'cost',
        value: formatCost(summary.cost),
        sub: [{ k: '均次', v: formatCost(summary.requests ? summary.cost / summary.requests : 0) }],
        trend: series.map(r => r.cost),
      },
    ];
    return cards;
  }, [summary, series]);

  /** 右栏「分布」：模型环形图前 5 个 + 其他，接口前 5 个 */
  const distView = useMemo(() => {
    const models = (data?.breakdowns.model ?? []).slice();
    const total = models.reduce((s, m) => s + m.requests, 0);
    const items = models.slice(0, 5).map((m, i) => ({
      name: m.model, value: m.requests, color: PALETTE[i % PALETTE.length], clickable: true,
    }));
    const rest = total - items.reduce((s, m) => s + m.value, 0);
    if (rest > 0) items.push({ name: '其他', value: rest, color: 'var(--d-edge)', clickable: false });
    // 扇区起止角度：从 12 点方向顺时针累加
    let angle = 0;
    const arcs = items.map(item => {
      const a0 = angle;
      angle += total ? (item.value / total) * Math.PI * 2 : 0;
      return { ...item, a0, a1: angle };
    });
    const endpointTotal = (data?.endpoints ?? []).reduce((sum, e) => sum + e.count, 0);
    const endpoints = (data?.endpoints ?? []).slice(0, 5);
    return { total, items: arcs, endpoints, endpointTotal };
  }, [data]);

  const detailRows = useMemo<DetailRow[]>(() => {
    if (!data) return [];
    const b = data.breakdowns;
    if (detail === 'provider_model') return b.provider_model.map(r => ({ ...r, a: r.provider, b: r.model }));
    if (detail === 'model') return b.model.map(r => ({ ...r, a: r.model }));
    if (detail === 'provider') return b.provider.map(r => ({ ...r, a: r.provider }));
    if (detail === 'key') return b.key.map(r => ({ ...r, a: r.label, last: r.last_used, keyHash: r.key_hash }));
    return b.key_model.map(r => ({ ...r, a: r.label, b: r.model, keyHash: r.key_hash }));
  }, [data, detail]);
  const firstLabel = detail === 'model' ? '模型' : detail === 'provider' || detail === 'provider_model' ? '渠道' : 'Key';
  const hasModel = detail === 'provider_model' || detail === 'key_model';
  const compactLabel = hasModel ? `${firstLabel} / 模型` : detail === 'key' ? 'Key / 分组' : firstLabel;

  const detailSum = useMemo(() => sumRows(detailRows), [detailRows]);

  /** 明细行「筛选」：按当前维度把该行的条件加入全页筛选（已在筛选中则移除） */
  const pickRow = (row: DetailRow) => {
    const add = (list: string[], v?: string) => (!v ? list : list.includes(v) ? list.filter(x => x !== v) : [...list, v]);
    setFilters(prev => ({
      ...prev,
      providers: detail === 'provider' || detail === 'provider_model' ? add(prev.providers, row.a) : prev.providers,
      models: detail === 'model' ? add(prev.models, row.a)
        : detail === 'provider_model' || detail === 'key_model' ? add(prev.models, row.b) : prev.models,
      keys: detail === 'key' || detail === 'key_model' ? add(prev.keys, row.keyHash) : prev.keys,
    }));
  };
  const tokenMax = Math.max(1, ...detailRows.map(r => r.total_tokens));
  const tokenShare = (value: number) => Math.round(value / tokenMax * 100);

  const shareCell = (v: number) => (
    <div className="share">
      <span className="track"><span className="fill" style={{ width: `${(v / tokenMax) * 100}%` }} /></span>
      <span className="t2 num">{tokenShare(v)}%</span>
    </div>
  );

  if (loading && !data) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-muted-foreground">
        <RefreshCw className="w-8 h-8 animate-spin mb-3" />
        <p>加载数据中...</p>
      </div>
    );
  }

  return (
    <div className={`zd${loading ? ' is-loading' : ''}`} ref={rootRef}>
      {/* ① 页头 + 筛选：展开时页签与面板并集，计数放在减去的缺口里 */}
      <section className="union" id="zd-filter">
        <svg className="bp" />
        <div className="u-head page-head">
          <div className="hidden md:block">
            <h1>数据看板</h1>
            <p className="sub">系统网关的实时监控与数据分析。</p>
          </div>
          <div className="ph-acts">
            <div className="seg range-seg">
              {TIME_RANGES.map(r => (
                <button
                  key={r.hours}
                  aria-pressed={rangeKey === r.hours}
                  onClick={() => pickRange(r.hours)}
                >
                  {r.label}
                </button>
              ))}
            </div>
            <button
              // 只有面板展开、角标移到缺口里时才给右侧留位置；收起时角标在按钮内，不需要额外留白
              className={`f-tab${filterOpen && activeFilterCount ? ' has-notch' : ''}`}
              ref={filterTabRef}
              aria-expanded={filterOpen}
              onClick={() => setFilterOpen(v => !v)}
            >
              <Filter className="ico" />
              筛选
              <i
                className={`cnt num${filterOpen && activeFilterCount ? ' notched' : ''}`}
                hidden={!activeFilterCount}
              >
                {activeFilterCount}
              </i>
            </button>
            <button className="icon-btn" title="刷新" aria-label="刷新" onClick={() => load()}>
              <RefreshCw className={`ico${loading ? ' animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {!filterOpen && activeFilterCount > 0 && (
          <div className="active-filters">
            <span>已筛选</span>
            {filters.models.map(v => (
              <button key={`m-${v}`} className="chip" title="移除该筛选" onClick={() => toggle('models', v)}>
                <span>{v}</span><X className="x" />
              </button>
            ))}
            {filters.providers.map(v => (
              <button key={`p-${v}`} className="chip" title="移除该筛选" onClick={() => toggle('providers', v)}>
                <span>渠道 {v}</span><X className="x" />
              </button>
            ))}
            {filters.keys.map(v => (
              <button key={`k-${v}`} className="chip" title="移除该筛选" onClick={() => toggle('keys', v)}>
                <span>Key {data?.options.keys.find(k => k.key_hash === v)?.label ?? v}</span><X className="x" />
              </button>
            ))}
            {filters.start || filters.end ? (
              <button
                className="chip"
                title="清除时间筛选"
                onClick={() => setFilters(prev => ({ ...prev, start: '', end: '' }))}
              >
                <span>自定义时间</span><X className="x" />
              </button>
            ) : null}
            <button className="clear" onClick={resetFilters}>清除全部</button>
          </div>
        )}

        <div className="f-body" ref={filterBodyRef} hidden={!filterOpen}>
          <div className="f-row">
            <FilterField
              label="模型"
              options={(data?.options.models ?? []).map(v => ({ value: v, label: v }))}
              selected={filters.models}
              onChange={list => setFilters(prev => ({ ...prev, models: list }))}
              placeholder="该时间范围内没有模型"
            />
            <FilterField
              label="渠道"
              options={(data?.options.providers ?? []).map(v => ({ value: v, label: v }))}
              selected={filters.providers}
              onChange={list => setFilters(prev => ({ ...prev, providers: list }))}
              placeholder="该时间范围内没有渠道"
            />
            <FilterField
              label="Key"
              options={(data?.options.keys ?? []).map(k => ({
                value: k.key_hash,
                label: k.label,
                title: [k.label, k.key_prefix, k.group].filter(Boolean).join(' · '),
              }))}
              selected={filters.keys}
              onChange={list => setFilters(prev => ({ ...prev, keys: list }))}
              placeholder="该时间范围内没有调用记录"
            />
          </div>
          <div className="f-time">
            <input
              className="input" type="datetime-local" value={filters.start}
              onChange={e => setFilters(prev => ({ ...prev, start: e.target.value }))}
            />
            <span>→</span>
            <input
              className="input" type="datetime-local" value={filters.end}
              onChange={e => setFilters(prev => ({ ...prev, end: e.target.value }))}
            />
            <button className="row-act" onClick={() => setFilters(prev => ({ ...prev, start: '', end: '' }))}>
              清除时间
            </button>
            <span className="hint-r">筛选对整页生效，统计口径一致</span>
          </div>
        </div>
      </section>

      {error && (
        <div className="err-bar">
          <AlertCircle className="ico" />
          数据加载失败：{error}
          <button className="row-act" style={{ marginLeft: 'auto' }} onClick={() => load()}>重试</button>
        </div>
      )}

      {/* ② 核心区：KPI 与趋势并集（左） | 渠道健康 + 分布（右） */}
      <div className="main-grid">
        <section className="union zd-dim" id="zd-kpi">
          <svg className="bp" />
          <div className="kpi-row" ref={kpiRef}>
            {kpiCards.map(card => {
              const Icon = ICONS[card.key];
              return (
                <button
                  key={card.key}
                  className="kpi"
                  aria-pressed={metric === card.key}
                  title={card.title}
                  onClick={() => setMetric(card.key)}
                >
                  <span className="k-lbl"><Icon className="ico" />{METRIC_LABELS[card.key]}</span>
                  <span className="k-val num">
                    {card.value}
                    {card.unit ? (
                      <>
                        <span className="u u-l">{card.unit}</span>
                        <span className="u u-s">{card.unitShort}</span>
                      </>
                    ) : null}
                  </span>
                  <span className="k-sub num">
                    {card.sub.map((item, i) => (
                      <span key={item.k}>
                        {i > 0 ? <span> · </span> : null}
                        {item.k} <b>{item.v}</b>
                      </span>
                    ))}
                  </span>
                  <span
                    className="k-spark"
                    dangerouslySetInnerHTML={{
                      __html: sparkline(card.trend, metric === card.key ? METRICS[card.key].color : 'var(--d-text-3)'),
                    }}
                  />
                </button>
              );
            })}
          </div>

          <div className="chart-panel" ref={chartPanelRef}>
            <div className="chart-head">
              <div className="chart-title">{chartTitle(metric, tokenMode, requestMode)}</div>
              {metric === 'token' && (
                <div className="seg">
                  <button aria-pressed={tokenMode === 'stack'} onClick={() => setTokenMode('stack')}>堆叠</button>
                  <button aria-pressed={tokenMode === 'kline'} onClick={() => setTokenMode('kline')}>行情</button>
                </div>
              )}
              {metric === 'requests' && (
                <div className="seg">
                  <button aria-pressed={requestMode === 'total'} onClick={() => setRequestMode('total')}>总量</button>
                  <button aria-pressed={requestMode === 'model'} onClick={() => setRequestMode('model')}>按模型</button>
                </div>
              )}
            </div>
            <div
              className="chart-box"
              ref={chartRef}
              onMouseMove={onChartMove}
              onMouseLeave={clearTip}
              dangerouslySetInnerHTML={{ __html: chart?.svg ?? '' }}
            />
            <div className="legend-row">
              <div className="legend" dangerouslySetInnerHTML={{ __html: chart?.legend ?? '' }} />
              <span className="win">
                {series.length && data
                  ? `${formatFull(series[0].t).slice(5)} → ${formatFull(series[series.length - 1].t).slice(5)} · ${formatWindow(data.bucket_seconds)}`
                  : ''}
              </span>
            </div>
            <div className="info-row">
              <span>缓存占比</span>
              <span className="tokbar">
                <i style={{ width: `${summary.total_tokens ? (summary.cached_tokens / summary.total_tokens) * 100 : 0}%`, background: 'var(--c6)' }} />
                <i style={{ width: `${summary.total_tokens ? ((summary.prompt_tokens - summary.cached_tokens) / summary.total_tokens) * 100 : 0}%`, background: 'var(--c3)' }} />
                <i style={{ width: `${summary.total_tokens ? (summary.completion_tokens / summary.total_tokens) * 100 : 0}%`, background: 'var(--c2)' }} />
              </span>
              <span>命中 <b>{formatPct(summary.cache_hit_rate)}</b></span>
              {(data?.breakdowns.model ?? []).slice(0, 3).map((m, i) => (
                <span key={m.model}>
                  {i === 0 ? 'Top 模型 ' : ''}
                  <b>{m.model}</b> {formatPct(m.requests / Math.max(1, distView.total))}
                </span>
              ))}
            </div>
          </div>
        </section>

        <div className="side-col" ref={sideRef}>
          <HealthCard
            rows={data?.health ?? []}
            summary={summary}
            onPick={name => toggle('providers', name)}
          />

          <section className="card dist union" id="zd-dist">
            <svg className="bp" />
            <div className="seg sm">
              <button aria-pressed={dist === 'model'} onClick={() => setDist('model')}>模型</button>
              <button aria-pressed={dist === 'endpoint'} onClick={() => setDist('endpoint')}>接口</button>
            </div>
            <div className="card-h">
              <Activity className="ico" />
              分布
              <span className="note">{dist === 'model' ? '前 5 个 + 其他' : '前 5 个接口'}</span>
            </div>
            <div className="card-b">
              {dist === 'model' ? (
                distView.total ? (
                  <div className="donut">
                    <svg viewBox="0 0 136 136">
                      {distView.items.map(item => (
                        <path key={item.name} d={arcPath(68, 68, 44, 66, item.a0 + 0.012, item.a1 - 0.012)} fill={item.color}>
                          <title>{`${item.name}：${item.value.toLocaleString()}`}</title>
                        </path>
                      ))}
                      <text x="68" y="66" textAnchor="middle" fontSize="16" fontWeight="700" fill="var(--d-text)" className="num">
                        {formatCompact(distView.total)}
                      </text>
                      <text x="68" y="82" textAnchor="middle" fontSize="11" fill="var(--d-text-3)">次请求</text>
                    </svg>                    <div className="lg-list">
                      {distView.items.map(item => (
                        <button
                          key={item.name}
                          className="lg-row"
                          disabled={!item.clickable}
                          onClick={() => item.clickable && toggle('models', item.name)}
                        >
                          <i style={{ background: item.color }} />
                          <span className="nm mono" title={item.name}>{item.name}</span>
                          <span className="pc num">{((item.value / distView.total) * 100).toFixed(1)}%</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : <div className="dist-empty">该范围内没有模型调用</div>
              ) : distView.endpoints.length ? (
                distView.endpoints.map(item => (
                  <div className="ep-row" key={item.endpoint} title={item.endpoint}>
                    <div className="ep-top">
                      <span className="ep-name mono">{item.endpoint.replace(/^\w+\s/, '')}</span>
                      <span className="ep-num num">
                        {formatCompact(item.count)}
                        <b>{((item.count / Math.max(1, distView.endpointTotal)) * 100).toFixed(1)}%</b>
                      </span>
                    </div>
                    <div className="track">
                      <div className="fill" style={{ width: `${(item.count / Math.max(1, distView.endpoints[0].count)) * 100}%` }} />
                    </div>
                  </div>
                ))
              ) : <div className="dist-empty">该范围内没有接口调用</div>}
            </div>
          </section>
        </div>
      </div>

      {/* ③ 明细：选中页签与表格并集 */}
      <section className="union zd-dim" id="zd-detail">
        <svg className="bp" />
        <div className="d-tabs" ref={dTabsRef} onScroll={() => setTabScroll(v => v + 1)}>
          {DETAILS.map(d => (
            <button key={d.key} className="d-tab" aria-pressed={detail === d.key} onClick={() => setDetail(d.key)}>
              {d.label}
            </button>
          ))}
        </div>
        <div className="d-body" ref={dBodyRef}>
          <div className="sumstrip">
            {!compactDetail && <div><div className="k">行数</div><div className="v num">{detailRows.length}</div></div>}
            <div><div className="k">总请求</div><div className="v num">{detailSum.requests.toLocaleString()}</div></div>
            <div><div className="k">总 Token</div><div className="v num">{formatTokens(detailSum.tokens)}</div></div>
            <div><div className="k">费用合计</div><div className="v num accent">{formatCost(detailSum.cost)}</div></div>
            <div><div className="k">加权成功率</div><div className="v num">{formatPct(detailSum.success_rate)}</div></div>
          </div>

          <div
            key={detail}
            className={compactDetail ? 'tbl-wrap d-compact' : 'tbl-wrap'}
            onScroll={e => e.currentTarget.classList.toggle('scrolled', e.currentTarget.scrollLeft > 0)}
          >
            {compactDetail ? (
              <CompactDetails rows={detailRows} label={compactLabel} onPick={pickRow} tokenShare={tokenShare} />
            ) : <table>
              <thead>
                <tr>
                  <th>{firstLabel}</th>
                  {hasModel ? <th>模型</th> : null}
                  {detail === 'key' || detail === 'key_model' ? <th>分组</th> : null}
                  <th className="r">请求</th>
                  <th className="r">成功率</th>
                  <th className="r">缓存命中</th>
                  <th className="r">速度</th>
                  <th className="r">Token</th>
                  <th>占比</th>
                  <th className="r">费用</th>
                  {detail === 'key' ? <th className="r">最后使用</th> : null}
                  <th />
                </tr>
              </thead>
              <tbody>
                {detailRows.length === 0 ? (
                  <tr>
                    <td className="td-empty" colSpan={detail === 'model' || detail === 'provider' ? 9 : 11}>
                      该时间范围内没有数据
                    </td>
                  </tr>
                ) : detailRows.map((row, i) => {
                  const [cls] = statusOf(row.success_rate);
                  return (
                    <tr key={`${row.a}-${row.b ?? ''}-${i}`}>
                      <td className={`cell-first${detail === 'model' || detail.includes('key') ? ' mono cell-model' : ''}`} title={row.a}>
                        {row.a}
                      </td>
                      {hasModel ? (
                        <td className="mono t2 cell-model" title={row.b}>{row.b}</td>
                      ) : null}
                      {detail === 'key' || detail === 'key_model' ? <td className="t2">{row.group || '—'}</td> : null}
                      <td className="r t2 num">{row.requests.toLocaleString()}</td>
                      <td className="r">
                        <span className={`status ${cls}`}><span className="dot" />{formatPct(row.success_rate)}</span>
                      </td>
                      <td className="r t2 num">{formatPct(row.cache_hit_rate)}</td>
                      <td className="r t2 num">{formatSpeed(row.speed)}</td>
                      <td className="r num">{formatTokens(row.total_tokens)}</td>
                      <td>{shareCell(row.total_tokens)}</td>
                      <td className="r mono num cost">{formatCost(row.cost)}</td>
                      {detail === 'key' ? <td className="r t2">{fmtLastUsed(row.last ?? null)}</td> : null}
                      <td className="r">
                        <button className="row-act" onClick={() => pickRow(row)}>筛选</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>}
          </div>
        </div>
      </section>

      <div className="zd-tip" ref={tipRef} style={{ display: 'none' }} />
    </div>
  );
}

/** 窄屏按上下两行对齐名称和指标，长名称只在展开时换行。 */
function CompactDetails({ rows, label, onPick, tokenShare }: {
  rows: DetailRow[];
  label: string;
  onPick: (row: DetailRow) => void;
  tokenShare: (value: number) => number;
}) {
  if (!rows.length) return <div className="td-empty">该时间范围内没有数据</div>;
  return (
    <>
      <div className="d-line d-heading">
        <span>{label}<span>{rows.length} 行</span></span>
        <span>请求<span>成功率</span></span>
        <span>Token<span>费用</span></span>
      </div>
      {rows.map(row => (
        <details key={JSON.stringify([row.keyHash ?? row.a, row.b])}>
          <summary className="d-line num">
            <span className="d-name">{row.a || '—'}<span>{row.b ?? row.group}</span></span>
            <span>
              <span className="sr-only">请求数 </span>{formatCompact(row.requests)}
              <span className={statusOf(row.success_rate)[0]}><span className="sr-only">成功率 </span>{formatPct(row.success_rate)}</span>
            </span>
            <span>
              <span className="sr-only">Token </span>{formatTokens(row.total_tokens)}
              <span className="cost"><span className="sr-only">费用 </span>{formatCost(row.cost)}</span>
            </span>
            <ChevronDown className="ico" aria-hidden="true" />
          </summary>
          <div className="d-expanded">
            <dl className="num">
              <div><dt>请求</dt><dd>{row.requests.toLocaleString()}</dd></div>
              <div><dt>Token</dt><dd>{row.total_tokens.toLocaleString()}</dd></div>
              <div><dt>占比</dt><dd>{tokenShare(row.total_tokens)}%</dd></div>
              <div><dt>缓存命中</dt><dd>{formatPct(row.cache_hit_rate)}</dd></div>
              <div><dt>速度 (t/s)</dt><dd>{formatSpeed(row.speed)}</dd></div>
              {row.keyHash && row.b !== undefined && <div><dt>分组</dt><dd>{row.group || '—'}</dd></div>}
              {row.last !== undefined && <div><dt>最后使用</dt><dd>{fmtLastUsed(row.last)}</dd></div>}
            </dl>
            <button type="button" className="row-act" onClick={() => onPick(row)}><Filter className="ico" />筛选</button>
          </div>
        </details>
      ))}
    </>
  );
}

/** 多选筛选字段：全选 / 清除，选项以标签形式平铺在凹槽里 */
function FilterField({
  label, options, selected, onChange, placeholder,
}: {
  label: string;
  options: { value: string; label: string; title?: string }[];
  selected: string[];
  onChange: (value: string[]) => void;
  placeholder: string;
}) {
  const values = options.map(o => o.value);
  const all = options.length > 0 && values.every(v => selected.includes(v));
  return (
    <div className="f-field">
      <label>
        <span>{label}</span>
        <span className="acts">
          {options.length > 0 && (
            <button onClick={() => onChange(all ? [] : values)}>{all ? '清除' : '全选'}</button>
          )}
          {selected.length > 0 && !all && (
            <button className="muted" onClick={() => onChange([])}>清除</button>
          )}
        </span>
      </label>
      <div className="recess">
        {options.length === 0 ? (
          <span className="empty">{placeholder}</span>
        ) : options.map(option => {
          const on = selected.includes(option.value);
          return (
            <button
              key={option.value}
              className="chip"
              aria-pressed={on}
              title={option.title ?? option.label}
              onClick={() => onChange(on ? selected.filter(v => v !== option.value) : [...selected, option.value])}
            >
              <span>{option.label}</span>
              <X className="x" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** 有问题的渠道默认只展示失败最多的前几个，其余折叠 */
const HEALTH_TOP = 6;

/**
 * 渠道健康：成功率低于 95% 的渠道在前（后端已按失败次数降序），正常渠道折叠；每行可点击加入筛选。
 * 修改原因：线上大量渠道成功率偏低时，原来全部展开会把右栏拉得很长，左栏下方留出大片空白，分布卡被挤到最底部。
 * 修改方式：默认只显示前 HEALTH_TOP 个，其余折叠；展开后列表在卡片内部滚动，卡片高度有上限。
 */
function HealthCard({
  rows, summary, onPick,
}: {
  rows: DashboardPayload['health'];
  summary: DashboardMetrics;
  onPick: (name: string) => void;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [okOpen, setOkOpen] = useState(false);
  const attention = rows.filter(r => r.success_rate < 0.95);
  const healthy = rows.filter(r => r.success_rate >= 0.95).sort((a, b) => b.requests - a.requests);
  const bad = attention.filter(r => r.success_rate < 0.85).length;
  const hidden = Math.max(0, attention.length - HEALTH_TOP);
  const shown = [
    ...(moreOpen ? attention : attention.slice(0, HEALTH_TOP)),
    ...(okOpen ? healthy : []),
  ];

  const row = (r: DashboardPayload['health'][number]) => {
    const [cls] = statusOf(r.success_rate);
    const color = cls === 'ok' ? 'var(--d-success)' : cls === 'warn' ? 'var(--d-warning)' : 'var(--d-danger)';
    return (
      <button key={r.provider} className="h-row" title="点击只看该渠道" onClick={() => onPick(r.provider)}>
        <span className="h-name">
          <span className={`status ${cls}`}><span className="dot" /></span>
          <span>{r.provider}</span>
        </span>
        <span className="h-bar"><i style={{ width: `${(r.success_rate * 100).toFixed(1)}%`, background: color }} /></span>
        <span className="h-req num" title={`失败 ${r.requests - r.success} 次 / 共 ${r.requests} 次尝试`}>
          {formatCompact(r.requests - r.success)}/{formatCompact(r.requests)}
        </span>
        <span className={`h-rate num ${cls}`}>{formatPct(r.success_rate)}</span>
      </button>
    );
  };

  return (
    <section className="card health">
      <div className="card-h">
        <Server className="ico" />
        渠道健康与成功率
        <span className="note">{rows.length} 个活跃渠道</span>
      </div>
      <div className="card-b health-b">
        <div className="h-sum">
          <div>
            <div className="k">加权成功率</div>
            <div className={`v num ${statusOf(summary.success_rate)[0]}`}>{formatPct(summary.success_rate)}</div>
          </div>
          <div>
            <div className="k">警告</div>
            <div className="v num warn">{attention.length - bad}</div>
          </div>
          <div>
            <div className="k">异常</div>
            <div className="v num bad">{bad}</div>
          </div>
        </div>
        <div className="h-list">
          {attention.length ? null : (
            <div className="h-empty ok">
              <CheckCircle2 className="ico" />
              全部渠道正常
            </div>
          )}
          {shown.length ? <div className="h-rows">{shown.map(row)}</div> : null}
          {hidden ? (
            <button className="h-more" onClick={() => setMoreOpen(v => !v)}>
              <AlertCircle className="ico bad" />
              {moreOpen ? '只看失败最多的渠道' : `其余 ${hidden} 个有失败的渠道`}
              <ChevronDown className={`ico chev${moreOpen ? ' open' : ''}`} />
            </button>
          ) : null}
          {healthy.length ? (
            <button className="h-more" onClick={() => setOkOpen(v => !v)}>
              <CheckCircle2 className="ico ok" />
              {okOpen ? '收起正常渠道' : `其余 ${healthy.length} 个渠道正常`}
              <ChevronDown className={`ico chev${okOpen ? ' open' : ''}`} />
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
