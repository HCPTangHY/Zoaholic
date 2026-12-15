import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { fileURLToPath, URL } from 'node:url';
import { build } from 'esbuild';

async function load(name) {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL(`../src/pages/logs/${name}.ts`, import.meta.url))],
    bundle: true, write: false, platform: 'node', format: 'esm',
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
}
const { searchParams, emptyFilters, appendLogs, metrics, attempts, keyLabel, statusClass } = await load('records');
assert.equal(statusClass(true, 200), 'lg-code');
assert.equal(statusClass(false, 429), 'lg-code lg-warn');
assert.equal(statusClass(false, 503), 'lg-code lg-bad');
assert.equal(statusClass(false, null), 'lg-code lg-bad');
for (const [rate, tone] of [[0, 'lg-neutral'], [14, 'lg-warn'], [15, 'lg-neutral'], [39, 'lg-neutral'],
  [40, 'lg-hit'], [79, 'lg-hit'], [80, 'lg-fast']]) {
  assert.equal(metrics({ completion_tokens: rate, process_time: 1.5, first_response_time: 0.5 }).speedClass, tone);
}
assert.equal(keyLabel(0), 'Key #1');
assert.equal(keyLabel(-1), '');
const retryLog = { success: true, provider: 'final', status_code: 200, provider_key_index: 1,
  retry_path: JSON.stringify([{ provider: 'first', status_code: 429, provider_key_index: 0 }, { provider: 'first', status_code: 503 }]) };
assert.deepEqual(attempts(retryLog).map(a => a.key), ['Key #1', '', 'Key #2']);
assert.deepEqual(attempts({ ...retryLog, success: false }).map(a => a.code), [429, 503]);
assert.equal(attempts({ retry_path: '[null]' }), null);
assert.equal(attempts({ retry_path: 'invalid' }), null);
const { parsePayload } = await load('payload');
const query = (patch) => searchParams({ ...emptyFilters, ...patch }, Date.UTC(2025, 1, 1, 0));
assert.equal(query({}), 'page_size=50');
assert.equal(query({ model: ' a/b ', provider: '渠道', api_key: 'test & key', hours: 1, status: '失败' }),
  'page_size=50&model=a%2Fb&provider=%E6%B8%A0%E9%81%93&api_key=test+%26+key&success=false&start_time=2025-01-31T23%3A00%3A00.000Z');
assert.equal(query({ start: '2026-03-04T12:30', end: '2026-03-04T12:29' }), null);
assert.equal(query({ status: '成功' }), 'page_size=50&success=true');
assert.deepEqual(appendLogs([{ id: 3 }, { id: 2 }], [{ id: 2 }, { id: 1 }]), [{ id: 3 }, { id: 2 }, { id: 1 }]);
assert.equal(metrics({ success: false, retry_count: 1 }).retries, 0);
assert.equal(metrics({ success: false, retry_count: 2 }).retries, 1);
assert.equal(metrics({ success: true, retry_count: 2 }).retries, 2);
assert.equal(metrics({ first_response_time: null }).speed, '—');
assert.deepEqual(metrics({ success: true, prompt_tokens: 100, cached_tokens: 30, completion_tokens: 50, process_time: 2.5,
  first_response_time: 0.5, prompt_price: 1, completion_price: 4 }),
{ retries: 0, input: 100, cached: 30, output: 50, uncached: 70, hitRate: '30.0%', speed: '25.0 t/s', speedClass: 'lg-neutral', cost: '$0.000300' });
const request = value => parsePayload(JSON.stringify(value), 'request');
const answer = value => parsePayload(value, 'response')?.messages[0];
assert.equal(request({ messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }] }).messages[0].text, '你好');
assert.equal(request({ contents: [{ parts: [{ text: '图片' }, { inlineData: {} }] }] }).messages[0].text, '图片\n[图片]');
assert.equal(parsePayload('{"messages":[{"role":"user","content":"abc...[截断]', 'request').messages[0].text, 'abc');
assert.equal(answer('data:{"choices":[{"delta":{"content":"hello"}}]}\ndata: [DONE]').text, 'hello');
assert.equal(answer(JSON.stringify('data: {"candidates":[{"content":{"parts":[{"text":"你好"}]}}]}')).text, '你好');
assert.equal(answer('{"type":"message","content":[{"type":"text","text":"example"}]}').text, 'example');
assert.equal(answer('{"choices":[{"message":{"content":"ok"}}]}').text, 'ok');
const stream = [
  { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't', name: 'clock' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'thinking_delta', thinking: 'recorded' } },
].map(event => `data: ${JSON.stringify(event)}`).join('\n');
assert.deepEqual(answer(stream).calls[0], { id: 't', name: 'clock', args: '{}' });
assert.equal(answer(stream).thinking, 'recorded');
assert.equal(parsePayload('not json', 'response'), null);

for (const cached of [1536, 0]) {
  const native = { object: 'response', model: 'example', output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }],
    usage: { input_tokens: 2048, output_tokens: 50, input_tokens_details: { cached_tokens: cached }, prompt_tokens_details: { cached_tokens: 12 } } };
  for (const raw of [JSON.stringify(native), ...['response.completed', 'response.incomplete'].map(type =>
    `event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"ok"}\n\nevent: ${type}\ndata: ${JSON.stringify({ type, response: native })}\n\n`)]) {
    const parsed = parsePayload(raw, 'response');
    assert.deepEqual(parsed.meta, ['模型 example', '输入 2048', '输出 50', `缓存命中 ${cached}`]);
    assert.equal(parsed.messages[0].text, 'ok');
  }
}
const usageOnly = parsePayload('data: {"type":"response.completed","response":{"usage":{"input_tokens":64,"input_tokens_details":{"cached_tokens":32}}}}', 'response');
assert.deepEqual(usageOnly, { messages: [], meta: ['输入 64', '缓存命中 32'] });
const mixed = { input_tokens: 64, input_tokens_details: { cached_tokens: 0 }, prompt_tokens: 40, prompt_tokens_details: { cached_tokens: 12 } };
assert.deepEqual(parsePayload(JSON.stringify({ usage: mixed }), 'response').meta, ['输入 64', '缓存命中 0']);
const chat = { object: 'chat.completion', choices: [{ message: { content: 'ok' } }], usage: mixed };
assert.deepEqual(parsePayload(JSON.stringify(chat), 'response').meta, ['输入 40', '缓存命中 12']);
