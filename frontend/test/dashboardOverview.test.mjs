import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// 修改原因：数据看板改为单一聚合接口 + 手写 SVG 图表 + 布尔平面轮廓，原「用量分析」专用测试已不再适用。
// 修改方式：把纯函数模块转译后在 Node 里执行，校验格式化、图表空数据处理与轮廓路径；再对页面源码做取数契约断言。
// 目的：防止看板回退成多接口并发取数，或图表在空桶 / 空数据时画出错误的 0 值。

async function load(relPath, rewrite = s => s) {
  const source = readFileSync(new URL(relPath, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(rewrite(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
}

const model = await load('../src/pages/dashboard/model.ts');
const modelUrl = `data:text/javascript;base64,${Buffer.from(ts.transpileModule(
  readFileSync(new URL('../src/pages/dashboard/model.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } },
).outputText).toString('base64')}`;
const charts = await load('../src/pages/dashboard/charts.ts', s => s.replace(/from '\.\/model'/g, `from '${modelUrl}'`));
const plane = await load('../src/lib/booleanPlane.ts');

// ---- 格式化 ----
assert.equal(model.formatCost(0), '$0.00');
assert.equal(model.formatCost(1.234), '$1.23');
assert.equal(model.formatCost(0.0123), '$0.0123');
assert.equal(model.formatCompact(12_345), '12.3K');
assert.equal(model.formatPct(null), '—', '没有样本的比率应显示为破折号，而不是 0%');
assert.equal(model.formatPct(0.9876), '98.8%');
assert.deepEqual(model.statusOf(0.96)[0], 'ok');
assert.deepEqual(model.statusOf(0.9)[0], 'warn');
assert.deepEqual(model.statusOf(0.5)[0], 'bad');
assert.equal(model.niceMax(0), 1);
assert.equal(model.niceMax(730), 1000);
assert.equal(model.formatWindow(900), '15 分钟聚合');
assert.equal(model.formatWindow(3600), '1 小时聚合');

// 明细合计：成功率按请求数加权，空行不参与
const sum = model.sumRows([
  { ...model.EMPTY_METRICS, requests: 10, success_rate: 1, total_tokens: 100, cost: 0.5 },
  { ...model.EMPTY_METRICS, requests: 30, success_rate: 0.5, total_tokens: 300, cost: 1 },
  { ...model.EMPTY_METRICS },
]);
assert.equal(sum.requests, 40);
assert.equal(sum.tokens, 400);
assert.equal(sum.cost, 1.5);
assert.equal(sum.success_rate, 0.625);
assert.equal(model.sumRows([]).success_rate, null);

// linePath 遇到 null 断开折线
assert.equal(model.linePath([1, null, 3], i => i * 10, v => v), 'M0.0,1.0M20.0,3.0');

// ---- 主图 ----
const point = (t, patch = {}) => ({ ...model.EMPTY_METRICS, t, ...patch });
const payload = {
  bucket_seconds: 900,
  summary: { ...model.EMPTY_METRICS, requests: 5, p90_ttft: null },
  timeseries: [
    point(0, { requests: 5, success: 4, failed: 1, success_rate: 0.8, prompt_tokens: 100, cached_tokens: 40, completion_tokens: 20, total_tokens: 120, avg_ttft: 1.2, speed: 30 }),
    point(900),
    point(1800, { requests: 2, success: 2, success_rate: 1, total_tokens: 50, prompt_tokens: 50 }),
  ],
  model_timeseries: { models: ['m1'], requests: { m1: [3, 0, 2] } },
};
for (const metric of ['token', 'requests', 'speed', 'cost']) {
  const r = charts.drawMainChart(payload, 600, 200, metric, 'stack', 'total');
  assert.match(r.svg, /^<svg/, `${metric} 应输出 SVG`);
  assert.doesNotMatch(r.svg, /NaN|undefined|Infinity/, `${metric} 图不应出现非法数值`);
  assert.ok(r.geom && r.geom.n === 3);
  assert.match(r.tip(1), /—|0/, '空桶提示框应能正常生成');
}
// 成功率折线在空桶处断开：路径里出现两次 M
const req = charts.drawMainChart(payload, 600, 200, 'requests', 'stack', 'total');
const rateLine = req.svg.match(/<path d="(M[^"]+)" fill="none" stroke="var\(--c1\)"/)[1];
assert.equal(rateLine.split('M').length - 1, 2, '请求数为 0 的分桶不应把成功率画成 0');
const kline = charts.drawMainChart(payload, 600, 200, 'token', 'kline', 'total');
assert.equal(kline.height, 218, 'K 线多出成交量区，高度加 18');
assert.doesNotMatch(kline.svg, /NaN/);
const byModel = charts.drawMainChart(payload, 600, 200, 'requests', 'stack', 'model');
assert.match(byModel.legend, /m1/);
const empty = charts.drawMainChart({ ...payload, summary: { ...payload.summary, requests: 0 } }, 600, 200, 'requests', 'stack', 'total');
assert.equal(empty.geom, null);
assert.match(empty.svg, /没有请求/);

// ---- 布尔轮廓 ----
const r = { box: 10, ctrl: 6, join: 6, notch: 3 };
const union = plane.pathTabUnion(400, 300, 0.5, 40, 100, 200, 0, r);
assert.match(union, /^M .* Z$/);
assert.equal((union.match(/A /g) || []).length, 8, '居中页签并集应有 8 个圆角（4 外角 + 2 页签角 + 2 融合角）');
const flush = plane.pathTabUnion(400, 300, 0.5, 40, 0, 100, 0, r);
assert.equal((flush.match(/A /g) || []).length, 6, '页签贴左边时左侧不画台阶');
const notched = plane.pathTabUnion(400, 300, 0.5, 40, 100, 200, 21, r);
assert.equal((notched.match(/A /g) || []).length, 10, '计数缺口多出 3 个内角、少 1 个页签角');
const ortho = plane.pathCornerNotch(300, 200, 80, 30, { box: 0, ctrl: 0, join: 0, notch: 0 });
assert.doesNotMatch(ortho, /A /, '曲率令牌为 0 时应退化为纯直角');
assert.equal((ortho.match(/L /g) || []).length, 5);

// 侧栏在固定宽度内减去凹口，竖线只跟随完整可见的当前行。
for (const [width, depth] of [[224, 12], [72, 8]]) {
  const clip = { top: 88, bottom: 640 };
  const draw = (row, radius = 6) => plane.pathSidebarNotch(width, 640, row, clip, depth, radius);
  for (const top of [88, 240.5, 596]) {
    const row = { top, bottom: top + 44 };
    const { d, mark } = draw(row);
    assert.match(d, /^M .* Z$/);
    assert.equal((d.match(/A /g) || []).length, 4);
    assert.ok(d.split(' ').includes((width - 0.5 - depth).toFixed(2)));
    assert.equal(mark, `M ${width - 0.5 - depth / 2} ${top + 12} v 20`);
    assert.doesNotMatch(draw(row, 0).d, /A /);
  }
  const plain = draw(null);
  assert.equal(plain.mark, '');
  assert.doesNotMatch(plain.d, /A /);
  assert.deepEqual(draw({ top: 87, bottom: 131 }), plain);
  assert.deepEqual(draw({ top: 597, bottom: 641 }), plain);
}

// ---- 页面取数契约 ----
const page = readFileSync(new URL('../src/pages/Dashboard.tsx', import.meta.url), 'utf8');
const fetches = page.match(/apiFetch\(/g) || [];
assert.equal(fetches.length, 1, '看板只应调用一次聚合接口');
assert.match(page, /\/v1\/stats\/dashboard\?/);
assert.match(page, /params\.set\('key', filters\.keys\.join\(','\)\)/, 'Key 筛选应只传哈希');
assert.match(page, /tz_offset_minutes/, '分桶需要按本地时区对齐');
assert.doesNotMatch(page, /from 'recharts'/);
assert.match(page, /useState<MetricKey>\('requests'\)/, '默认主图应为请求与成功率');
console.log('dashboard overview checks passed');
