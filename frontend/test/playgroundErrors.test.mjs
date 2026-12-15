/* global URL, AbortController, Response, TextEncoder, ReadableStream */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

// 执行正式版的请求处理函数，仅替换网络传输。测试中不调用网关。
const source = readFileSync(new URL('../src/pages/playground/request.ts', import.meta.url), 'utf8');
const chat = readFileSync(new URL('../src/pages/playground/Chat.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});
const create = new Function('exports', 'fetch', 'location', `${outputText}\nreturn exports;`);
const api = create({}, undefined, { origin: 'https://example.org' });
const user = { role: 'user', content: 'hello' };
const base = { ...api.defaults, model: 'test-model', messages: [{ role: 'system', content: 'Be helpful' }, user] };
async function send(response, stream = false, history = [{ message: user }]) {
  let request;
  const lib = create({}, async (url, options) => {
    assert.equal(url, '/v1/chat/completions');
    assert.equal(options.headers.get('Authorization'), 'Bearer selected-key');
    assert.equal(options.redirect, 'error');
    request = JSON.parse(options.body);
    return response;
  });
  const job = lib.newExchange(lib.chatBody({ ...base, stream }, history), [], 1, 'selected');
  const log = await lib.runRequest(job, lib.requestHeaders([], 'selected-key'), new AbortController().signal, () => {});
  const messages = lib.replyTurns(log).map(t => t.message);
  assert.ok(request);
  return { messages, request, log };
}
const error = { message: 'Quota exceeded', type: 'rate_limit_error', code: 'insufficient_quota', param: 'model' };

test('HTTP 错误保留状态、嵌套详情及请求 ID', async () => {
  const payload = { error, request_id: 'req-test', details: { retry_after: 30 } };
  const { messages, log } = await send(Response.json(payload, { status: 429, statusText: 'Too Many Requests' }));
  assert.equal(log.requestId, 'req-test');
  assert.equal(messages.at(-1).content, `请求失败：HTTP 429 Too Many Requests\n\n${JSON.stringify(payload, null, 2)}`);
});

test('代理 HTML、文本和空响应仍显示 HTTP 状态', async () => {
  for (const body of ['<h1>Bad Gateway</h1>', 'upstream timed out', '']) {
    const { messages } = await send(new Response(body, { status: 502 }));
    assert.equal(messages.at(-1).content, `请求失败：HTTP 502${body ? '\n\n' + body : ''}`);
  }
});

test('SSE 两种错误信封保留全部字段及已生成内容', async () => {
  for (const payload of [{ error, status_code: 429 }, { choices: [{ error }] }]) {
    const delta = { choices: [{ delta: { content: 'partial answer', reasoning_content: 'thinking' } }] };
    const body = `data: ${JSON.stringify(delta)}\n\ndata: ${JSON.stringify(payload)}\n\n`;
    const { messages, log } = await send(new Response(body), true);
    assert.equal(log.reasoning, 'thinking');
    assert.deepEqual(messages[0], { role: 'assistant', content: 'partial answer' });
    assert.equal(messages[1].content, `请求失败：${JSON.stringify(payload, null, 2)}`);
  }
});

test('非流式 HTTP 200 中的错误信封也显示原始错误', async () => {
  for (const payload of [{ error }, { choices: [{ error }] }]) {
    const { messages } = await send(Response.json(payload));
    assert.equal(messages.at(-1).content, `请求失败：${JSON.stringify(payload, null, 2)}`);
  }
});

test('正常回复保持不变，重试不把本地错误提示发给模型', async () => {
  const { messages, request } = await send(Response.json({ choices: [{ message: { content: 'world' } }] }), false,
    [{ message: user }, { message: { role: 'error', content: '请求失败：old diagnostic' } }]);
  assert.deepEqual(messages.at(-1), { role: 'assistant', content: 'world' });
  assert.deepEqual(request.messages, [{ role: 'system', content: 'Be helpful' }, user]);
});

test('错误正文以纯文本展示，不交给 Markdown/HTML 渲染', () => {
  assert.match(chat, /failed \? <div className="error">\{text\}<\/div> : s\.markdown/);
  assert.doesNotMatch(chat, /dangerouslySetInnerHTML/);
});

test('默认 64K，无 Top P，拒绝非整数、空值和越界值', () => {
  assert.equal(base.max_tokens, 65536);
  assert.equal('top_p' in base, false);
  for (const max_tokens of [1, 65536]) assert.equal(api.validate({ ...base, max_tokens }), undefined);
  for (const max_tokens of [0, 3.5, 65537, '2', null]) assert.ok(api.validate({ ...base, max_tokens }));
  assert.ok(api.validate({ ...base, messages: null }));
});

test('请求头不能覆盖所选身份，复制时隐藏敏感字段且正确引用单引号', () => {
  for (const name of ['authorization', 'AUTHORIZATION', 'X-Api-Key', 'Cookie', 'X-Forwarded-For', 'bad name']) {
    assert.throws(() => api.requestHeaders([[name, 'override']], 'original'));
  }
  assert.throws(() => api.requestHeaders([], ''));
  assert.throws(() => api.requestHeaders([['X-Test', 'a\nb']], 'original'));
  const text = api.curl("it's", [['X-Token', 'private'], ['X-Trace', 'ok']]);
  assert.doesNotMatch(text, /private/);
  assert.match(text, /X-Trace: ok/);
  assert.ok(text.includes("'it'\\''s'"));
});

test('跨分块 UTF-8、CRLF、无末尾换行及独立用量事件', async () => {
  const raw = 'data: {"choices":[{"delta":{"content":"中文"}}]}\r\n\r\ndata: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\ndata: [DONE]';
  const encoded = new TextEncoder().encode(raw);
  const response = new Response(new ReadableStream({ start(controller) {
    for (const byte of encoded) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  } }), { headers: { 'content-type': 'text/event-stream', 'x-request-id': 'abc' } });
  const { log } = await send(response, true);
  assert.equal(log.text, '中文');
  assert.equal(log.raw, raw);
  assert.equal(log.requestId, 'abc');
  assert.equal(log.total, 12);
});

test('图片和文件按照原有协议发送，不携带预览及本地状态', () => {
  const { message } = api.userTurn('hello', [{ kind: 'image', dataUrl: 'data:image/png;base64,QQ==' },
    { kind: 'text', dataUrl: 'data:text/plain;base64,QQ==', name: 'a.txt', mimeType: 'text/plain', previewText: 'preview' }]);
  assert.deepEqual(message.content, [{ type: 'text', text: 'hello' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,QQ==' } },
    { type: 'file', file: { url: 'data:text/plain;base64,QQ==', filename: 'a.txt', mime_type: 'text/plain' } }]);
});
