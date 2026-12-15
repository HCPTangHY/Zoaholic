import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../src/pages/channels/', import.meta.url);
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('lib/subChannelDraft.ts', root))],
  bundle: true, write: false, platform: 'node', format: 'esm',
});
const { childEditorForm, applyDraftChild, serializeSubChannelPreferences, readHeaders, writeHeaders } =
  await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

const parent = {
  provider: 'unsaved', base_url: 'https://example.test', token_url: '', model_prefix: 'g/',
  groups: ['draft'], api_keys: [{ _clientId: 'keep', key: 'demo', label: 'original', disabled: false }],
  models: ['parent-model'], mappings: [],
  preferences: {
    weight: 90, proxy: 'parent', enabled_plugins: [{ name: 'original', params: { value: 3 } }],
    stream_header_timeout: 10, model_timeout: 60, headers: { 'x-test': ['one', 'two'] },
    post_body_parameter_overrides: { temperature: 1 },
  },
  sub_channels: [
    { engine: 'openai', models: ['upstream'], mappings: [{ from: 'alias', to: 'upstream' }],
      preferences: { model_timeout: 60, keepalive_interval: 0, weight: undefined }, enabled: false },
    { engine: 'openai', models: [], mappings: [], preferences: {} },
  ],
};
const original = structuredClone(parent);
const child = childEditorForm(parent, parent.sub_channels[0]);
assert.equal(child.provider, 'unsaved:openai');
assert.equal(child.enabled, false);
assert.equal(child.preferences.weight, 90);
assert.equal(child.preferences.stream_header_timeout, undefined);
assert.deepEqual(child.api_keys, parent.api_keys);
assert.deepEqual(child.mappings, parent.sub_channels[0].mappings);
assert.deepEqual({ ...writeHeaders(readHeaders(child.preferences.headers)) }, parent.preferences.headers);
child.preferences.enabled_plugins[0].params.value = 4;
child.preferences.post_body_parameter_overrides.temperature = 0;
child.api_keys[0].disabled = true;
child.token_url = 'https://example.test/token';
child.mappings[0].from = 'image';
child.remark = 'edited';
assert.deepEqual(parent, original, '取消时原草稿不受子表单内的嵌套修改影响');
const prefs = serializeSubChannelPreferences(child.preferences, parent.preferences, parent.sub_channels[0].preferences);
assert.deepEqual(prefs, {
  enabled_plugins: [{ name: 'original', params: { value: 4 } }], post_body_parameter_overrides: { temperature: 0 },
  model_timeout: 60, keepalive_interval: 0,
});
const updated = applyDraftChild(parent, 0, child, prefs, 'pending');
assert.equal(updated.sub_channels[0]._modelInput, 'pending');
assert.equal(updated.sub_channels[1], parent.sub_channels[1]);
assert.equal(updated.api_keys, parent.api_keys);
assert.equal(updated.models, parent.models);
assert.equal(updated.sub_channels[0].base_url, '');
assert.equal(updated.sub_channels[0].model_prefix, '');
assert.equal(updated.sub_channels[0].token_url, child.token_url);
assert.equal(updated.sub_channels[0].mappings[0].from, 'image');
assert.equal(updated.sub_channels[0]._collapsed, false);
assert.equal('api_keys' in updated.sub_channels[0], false);
assert.deepEqual(parent, original);

const hook = readFileSync(new URL('hooks/useChannelEditor.tsx', root), 'utf8');
const save = hook.slice(hook.indexOf('const handleSave = async'));
assert.match(save.slice(0, save.indexOf('await apiFetch')), /if \(parentDraft\) \{[\s\S]*returnToParent\(applyDraftChild\([\s\S]*return;/,
  '从主渠道内部进入时只写回主草稿，不能请求保存接口');
assert.match(hook, /setInitialEditorTab\('routing'\)/);
console.log('subchannel draft isolation, inheritance and application passed');
process.exit(0);
