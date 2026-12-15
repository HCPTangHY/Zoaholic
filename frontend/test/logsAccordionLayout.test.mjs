import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { fileURLToPath, URL } from 'node:url';
import { build } from 'esbuild';

// Render the actual component so tests cover field order, default disclosure and safe content.
const { outputFiles } = await build({
  stdin: {
    contents: `import { createElement } from 'react';
      import { renderToStaticMarkup } from 'react-dom/server.browser';
      import { PayloadView, RetryPath } from './PayloadView';
      export const render = log => renderToStaticMarkup(createElement(PayloadView, {log}));
      export const retry = log => renderToStaticMarkup(createElement(RetryPath, {log}));`,
    resolveDir: fileURLToPath(new URL('../src/pages/logs/', import.meta.url)),
  },
  bundle: true, write: false, platform: 'node', format: 'esm', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, loader: { '.css': 'empty' },
});
const { render, retry } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const html = render({
  request_body: JSON.stringify({ messages: [{ role: 'user', content: '**问题** ![远程图片](https://example.invalid/test)' }] }),
  response_body: JSON.stringify({ choices: [{ message: { content: '## 回答\n\n| a | b |\n|---|---|\n| 1 | 2 |' } }] }),
  request_headers: '{"x-hidden":"closed-header"}', upstream_request_headers: '{}',
  upstream_request_body: '{"model":"hidden-model"}', upstream_response_headers: '{}', upstream_response_body: 'closed-body',
});
const buttons = [...html.matchAll(/<button class="lg-handle" aria-expanded="(true|false)"[^>]*>[\s\S]*?<span>([^<]+)<\/span>/g)];
assert.deepEqual(buttons.map(([, open, label]) => [label, open]), [
  ['客户端请求体', 'true'], ['客户端响应体', 'true'], ['客户端请求头', 'false'], ['上游请求头', 'false'],
  ['上游请求体', 'false'], ['上游响应头', 'false'], ['上游响应体', 'false'],
]);
assert.equal((html.match(/channel-plane-outline/g) || []).length, 7);
assert.match(html, /<strong>问题<\/strong>/);
assert.match(html, /<table>/);
assert.doesNotMatch(html, /closed-header|hidden-model|closed-body|<img|<details/);
assert.match(render({}), /没有可用/);
assert.match(render({ request_body: 'incomplete {' }), /incomplete/);
const path = retry({ retry_path: '[{"provider":"alpha","status_code":429}]', success: true, provider: 'beta', provider_key_index: 0 });
assert.match(path, /alpha[\s\S]*Key 未记录[\s\S]*beta[\s\S]*Key #1/);
