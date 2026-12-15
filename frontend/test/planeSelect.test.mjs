import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { fileURLToPath, URL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/lib/planeSelect.ts', import.meta.url))],
  platform: 'node', bundle: true, write: false, format: 'esm',
});
const { filterOptions, changeSelection, placeOptions } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
);

const options = [
  { value: '', label: '默认' },
  { value: 'alpha', label: '甲', group: '内置 OAuth', keywords: '预览' },
  { value: 'beta', label: '乙', group: '内置 OAuth', disabled: true },
  { value: 'custom', label: '自定义', detail: '插件渠道' },
];

test('search includes grouped labels, ids, aliases and details while preserving empty values', () => {
  for (const query of [' ALphA ', '预览', '甲']) assert.deepEqual(filterOptions(options, query), [options[1]]);
  assert.deepEqual(filterOptions(options, '插件'), [options[3]]);
  assert.equal(filterOptions(options, '默认')[0].value, '');
  assert.deepEqual(filterOptions(options, ' '), options);
  assert.deepEqual(filterOptions(options, '未配置'), []);
});

test('bulk edits affect only matching, enabled entries and preserve historical values', () => {
  const original = ['custom', 'removed', 'beta'];
  const visible = filterOptions(options, 'oauth');
  const next = changeSelection(original, visible, true);
  assert.deepEqual(next, ['custom', 'removed', 'beta', 'alpha']);
  assert.deepEqual(changeSelection(next, visible, true), next);
  assert.deepEqual(changeSelection(next, visible, false), original);
  assert.deepEqual(changeSelection([], visible, true), ['alpha']);
  assert.deepEqual(changeSelection([], options.slice(0, 1), true), ['']);
});

test('positioning fits the visual viewport and opens up only when necessary', () => {
  const view = { width: 320, height: 480, left: 0, top: 120 };
  const anchor = { width: 110, left: 196, top: 460, bottom: 500 };
  const small = placeOptions(anchor, view, 160, 80);
  assert.equal(small.up, false);
  assert.equal(small.left + small.width, 312);
  const large = placeOptions(anchor, view, 256, 700);
  assert.equal(large.up, true);
  assert.equal(large.available, 332);
  const narrow = placeOptions({ ...anchor, top: 124, left: 20, bottom: 164 }, { ...view, width: 220 }, 256, 900);
  assert.deepEqual(narrow, { left: 8, width: 204, up: false, available: 360 });
});
