import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { fileURLToPath, URL } from 'node:url';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/pages/plugins/catalog.ts', import.meta.url))],
  bundle: true, write: false, platform: 'node', format: 'esm',
});
const { pluginEntry, pluginList, actionFailure, emptyFilters } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
);
const entry = args => pluginEntry({ name: 'sample', enabled: true, ...args });
const multiple = entry({
  inbound_interceptors: [{}], channel_inbound_interceptors: [{}], request_interceptors: [{}],
  response_interceptors: [{}], channel_outbound_interceptors: [{}], key_outbound_interceptors: [{}],
  metadata: { params_schema: [{ key: 'max_files', label: '数量' }], provider_config: { key: 'cfg' } },
  extensions: ['balance_enrichers:sample'],
});
assert.deepEqual(multiple.active, ['密钥入站', '渠道入站', '请求拦截', '响应拦截', '渠道出站', '密钥出站']);
assert.deepEqual(multiple.features, ['支持参数', '渠道配置', '余额补充']);
assert.deepEqual(pluginEntry({ name: 'balance' }, true).features, ['余额补充']);
const disabled = entry({ name: 'old', enabled: false, extensions: ['interceptors:a_request', 'interceptors:a_response'] });
assert.deepEqual(disabled.active, ['请求拦截', '响应拦截']);
assert.deepEqual(entry({ ...disabled, inbound_interceptors: [{}] }).active, ['密钥入站']);
const channel = entry({ name: 'adapter', extensions: ['channels:some_request'] });
assert.deepEqual(channel.labels, ['渠道扩展']);
const failed = entry({ name: 'bad', enabled: false, error: 'module missing' });
const all = [multiple, disabled, channel, failed];
const query = (q = '', filters = {}, status = '全部', order = '默认排序') =>
  pluginList(all, q, { ...emptyFilters, ...filters }, status, order);
assert.deepEqual(query().counts, { 全部: 4, 已启用: 2, 已禁用: 1, 异常: 1 });
assert.deepEqual(query('MAX_Files', { 作用阶段: ['渠道出站'], 配置能力: ['支持参数', '余额补充'] }).rows, [multiple]);
assert.deepEqual(query('', { 插件类型: ['渠道扩展'] }).rows, [channel]);
assert.deepEqual(query('', {}, '已禁用').rows, [disabled]);
assert.equal(query('', {}, '全部', '异常优先').rows[0], failed);
assert.equal(all[0], multiple);
assert.equal(actionFailure({ success: true, plugin: failed }), failed.error);
assert.match(actionFailure({ result: { directory: [disabled, failed] } }), /1 个.*bad/);
assert.equal(actionFailure({ success: true, result: { directory: [disabled] } }), '');
