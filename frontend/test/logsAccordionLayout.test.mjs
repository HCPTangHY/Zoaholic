import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { build } from 'esbuild';

// Render the actual component so tests cover field order, default disclosure and safe content.
const { outputFiles } = await build({
  stdin: {
    // Collapsed fields do not render their contents. Exercise the body renderer separately in this test bundle.
    loader: 'tsx',
    contents: `${readFileSync(new URL('../src/pages/logs/PayloadView.tsx', import.meta.url), 'utf8')}
      import { renderToStaticMarkup } from 'react-dom/server.browser';
      export const render = log => renderToStaticMarkup(<PayloadView log={log} />);
      export const retry = log => renderToStaticMarkup(<RetryPath log={log} />);
      export const body = (data, variant) => renderToStaticMarkup(
        <Parsed data={data} headers={false} parsed={parsePayload(data, variant)} />);`,
    resolveDir: fileURLToPath(new URL('../src/pages/logs/', import.meta.url)),
  },
  bundle: true, write: false, platform: 'node', format: 'esm', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.css': 'empty' },
});
const { render, retry, body } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const log = {
  request_body: JSON.stringify({ messages: [{ role: 'user', content: '**问题** ![远程图片](https://example.invalid/test)' }] }),
  response_body: JSON.stringify({ choices: [{ message: { content: '## 回答\n\n| a | b |\n|---|---|\n| 1 | 2 |' } }] }),
  request_headers: '{"x-hidden":"closed-header"}', upstream_request_headers: '{}',
  upstream_request_body: '{"model":"hidden-model"}', upstream_response_headers: '{}', upstream_response_body: 'closed-body',
};
const html = render(log);
const buttons = [...html.matchAll(/<button class="lg-handle" aria-expanded="(true|false)"[^>]*>[\s\S]*?<span>([^<]+)<\/span>/g)];
assert.deepEqual(buttons.map(([, , label]) => label), [
  '客户端请求头', '客户端请求体', '上游请求头', '上游请求体', '上游响应头', '上游响应体', '客户端响应体',
]);
assert.ok(buttons.every(([, open]) => open === 'false'));
assert.equal((html.match(/channel-plane-outline/g) || []).length, 7);
assert.doesNotMatch(html, /lg-inside|问题|回答|closed-header|hidden-model|closed-body|<img|<details/);
assert.match(render({}), /没有可用/);
const request = body(log.request_body, 'request');
assert.match(request, /<strong>问题<\/strong>/);
assert.doesNotMatch(request, /<img|example\.invalid/);
assert.match(body(log.response_body, 'response'), /<table>/);
assert.match(body('incomplete {', 'request'), /incomplete/);
const path = retry({ retry_path: '[{"provider":"alpha","status_code":429}]', success: true, provider: 'beta', provider_key_index: 0 });
assert.match(path, /alpha[\s\S]*旧日志未记录 Key 编号[\s\S]*beta[\s\S]*Key #1/);
const numbered = retry({ retry_path: '[{"provider":"alpha","provider_key_index":0,"status_code":429},{"provider":"beta","provider_key_index":null}]',
  success: true, provider: 'gamma', provider_key_index: 1 });
assert.match(numbered, /alpha[\s\S]*Key #1[\s\S]*beta[\s\S]*无可用 Key 编号[\s\S]*gamma[\s\S]*Key #2/);
assert.doesNotMatch(numbered, /旧日志|按当前规则推断/);
const hints = retry({ success: true, provider: 'final', retry_path: JSON.stringify([
  { provider: 'alpha', status_code: 403, error: 'forbidden' },
  { provider: 'alpha', status_code: 429, error: 'busy' },
  { provider: 'beta', status_code: 503 },
]), retry_rule_hints: {
  0: { reason: 'status=403', duration: -1 }, 1: { reason: 'keyword=<busy>', duration: 45 },
  2: { reason: 'default', duration: 60 }, 3: { reason: 'wrong', duration: -1 },
} });
assert.match(hints, /forbidden[\s\S]*按当前规则推断[\s\S]*status=403[\s\S]*预计永久禁用/);
assert.match(hints, /busy[\s\S]*keyword=&lt;busy&gt;[\s\S]*预计冷却 45 秒/);
assert.match(hints, /默认规则[\s\S]*预计冷却 60 秒[\s\S]*final[\s\S]*请求成功/);
assert.doesNotMatch(hints, /wrong|<busy>/);
