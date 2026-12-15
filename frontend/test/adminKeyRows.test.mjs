import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { fileURLToPath, URL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/pages/admin/keyRows.ts', import.meta.url))],
  bundle: true, write: false, platform: 'node', format: 'esm',
});
const { keyRows, emptyFilter, filterRows, quotaSummary, maskKey } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
);
const keys = [
  { id: 'leaf', parent_id: 'child', name: 'Leaf', api: 'demo-private-value-1256' },
  { id: 'root', name: 'Root', role: 'admin', api: 'demo-1', enabled: false },
  { id: 'child', name: 'Child', parent_id: 'root', api: 'demo-2' },
  { id: 'other', name: 'Other', api: 'demo-3', groups: ['work'], model: [] },
  { id: 'empty', api: 'demo-4', groups: [] },
];
const rows = keyRows({ keys, effective: { leaf: { groups: ['inherited'], model: ['model-A'] } },
  states: {}, quota: () => ({ items: [] }) });

test('filtered key tree keeps ancestors without counting them or modifying collapse state', () => {
  const collapsed = new Set(['root']);
  const select = (filter = {}) => filterRows(rows, { ...emptyFilter, ...filter }, collapsed);
  const result = select({ query: '1256', group: 'inherited', tier: 'child', role: 'user' });
  assert.deepEqual(result.visible.map(r => r.index), [1, 2, 0]);
  assert.deepEqual([...result.matched], ['leaf']);
  assert.equal(result.counts.全部, 1);
  assert.equal(result.counts.需关注, 1);
  assert.equal(select({ query: 'MODEL-A' }).matched.size, 1);
  assert.deepEqual(select().visible.map(r => r.id), ['root', 'other', 'empty']);
  assert.deepEqual([...select({ status: '已禁用' }).matched], ['root']);
});

test('inherited configuration, disabled ancestors and explicit empty grants stay distinct', () => {
  assert.equal(rows[2].reason, '上级停用');
  assert.equal(rows[2].blockedBy, 'Root');
  assert.equal(rows[2].role, 'user');
  assert.equal(rows[2].modelLabel, 'model-A');
  assert.equal(rows[3].modelLabel, '无模型授权');
  assert.equal(rows[4].reason, '无分组授权');
  assert.equal(rows[2].search.includes('private-value'), false);
  assert.equal(maskKey('short').includes('short'), false);
});

test('absence of paid state differs from failure of the status endpoint', () => {
  const source = { keys: [{ id: 'basic', api: 'demo-unpaid' }], effective: {}, states: {}, quota: () => ({ items: [] }) };
  assert.equal(keyRows(source)[0].status, '正常');
  assert.equal(keyRows({ ...source, stateUnavailable: true })[0].reason, '状态未知');
});

test('quota summary displays the most restrictive metric with its own unit', () => {
  const cost = { limit: 30, remaining: 20, metric: 'cost' };
  const token = { limit: 5000, remaining: 12, metric: 'token' };
  const summary = quotaSummary({ items: [cost, token] });
  assert.equal(summary.item, token);
  assert.equal(summary.percent, '<1%');
  assert.equal(quotaSummary({ items: [{ limit: 100, remaining: 0 }] }).percent, '0%');
  assert.equal(quotaSummary({ items: [] }), null);
});
