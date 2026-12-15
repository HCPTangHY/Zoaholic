import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import ts from 'typescript';

const source = readFileSync(new URL('../src/pages/channels/lib/modelMappings.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
});
const {
  parseProviderModels,
  serializeProviderModels,
  selectedProviderModels,
  removeProviderModelChip,
  countProviderModels,
  getDisplayModelName,
} = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

// 1. 拉取模型后添加重定向：保存时只写映射字典，不再双写裸原名字符串
const saved = serializeProviderModels(
  ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-4-neon'],
  [
    { from: 'gemini-4-hydrogen-nothinking', to: 'gemini-4-hydrogen' },
    { from: 'gemini-3.8-flash-nothinking', to: 'gemini-3.8-flash' },
  ],
);
assert.deepEqual(saved, [
  'gemini-4-neon',
  { 'gemini-4-hydrogen': 'gemini-4-hydrogen-nothinking' },
  { 'gemini-3.8-flash': 'gemini-3.8-flash-nothinking' },
]);

// 2. 从纯映射字典重新打开编辑：models 仍还原上游名，界面继续用重定向别名替换原名渲染，再次保存幂等
const loaded = parseProviderModels([
  { 'gemini-4-hydrogen': 'gemini-4-hydrogen-nothinking' },
  'gemini-4-neon',
]);
assert.deepEqual(loaded.models, ['gemini-4-neon', 'gemini-4-hydrogen']);
assert.deepEqual(loaded.mappings, [
  { from: 'gemini-4-hydrogen-nothinking', to: 'gemini-4-hydrogen' },
]);
assert.equal(getDisplayModelName('gemini-4-hydrogen', loaded.mappings), 'gemini-4-hydrogen-nothinking');
assert.equal(getDisplayModelName('gemini-4-neon', loaded.mappings), 'gemini-4-neon');
assert.deepEqual(serializeProviderModels(loaded.models, loaded.mappings), [
  'gemini-4-neon',
  { 'gemini-4-hydrogen': 'gemini-4-hydrogen-nothinking' },
]);

// 3. 兼容旧双写/别名同名裸字符串残留：打开并保存后自动收敛为干净映射字典
const legacyLoaded = parseProviderModels([
  'gemini-4-hydrogen',
  'deepseek-v4-flash-nothink',
  { 'gemini-4-hydrogen': 'gemini-4-hydrogen-nothinking' },
  { 'deepseek-v4-flash': 'deepseek-v4-flash-nothink' },
]);
assert.deepEqual(legacyLoaded.models, ['gemini-4-hydrogen', 'deepseek-v4-flash']);
assert.deepEqual(
  serializeProviderModels(legacyLoaded.models, legacyLoaded.mappings),
  [
    { 'gemini-4-hydrogen': 'gemini-4-hydrogen-nothinking' },
    { 'deepseek-v4-flash': 'deepseek-v4-flash-nothink' },
  ],
);

// 4. 删除被重定向的模型芯片时，同步移除对应映射，防止保存时复活
const afterRemove = removeProviderModelChip(
  loaded.models,
  loaded.mappings,
  'gemini-4-hydrogen',
);
assert.deepEqual(afterRemove, { models: ['gemini-4-neon'], mappings: [] });
assert.deepEqual(serializeProviderModels(afterRemove.models, afterRemove.mappings), ['gemini-4-neon']);

// 5. 列表子渠道模型计数正确计入纯映射字典
assert.equal(countProviderModels([{ 'gemini-4-hydrogen': 'gemini-4-hydrogen-nothinking' }, { 'gemini-3.8-flash': 'gemini-3.8-flash-nothinking' }]), 2);
assert.equal(countProviderModels(['gemini-4-hydrogen', { 'gemini-4-hydrogen': 'gemini-4-hydrogen-nothinking' }]), 1);

// 覆盖预览和保存后重开的列表一致，保留选中项的全部别名，旧映射不会复活。
const redirects = [{ from: 'fast', to: 'a' }, { from: 'alt', to: 'a' }, { from: 'old', to: 'legacy' }];
const order = ['a', 'b', 'c', 'legacy', 'manual'];
const replacement = selectedProviderModels(order, redirects, new Set(['c', 'a', 'b']));
assert.deepEqual(replacement, { models: ['b', 'c', 'a'], mappings: redirects.slice(0, 2) });
assert.deepEqual(parseProviderModels(serializeProviderModels(replacement.models, replacement.mappings)), replacement);
assert.deepEqual(selectedProviderModels(order, redirects, new Set(['manual', 'legacy'])), {
  models: ['manual', 'legacy'], mappings: [redirects[2]],
});
assert.deepEqual(selectedProviderModels(order, redirects, new Set()), { models: [], mappings: [] });
