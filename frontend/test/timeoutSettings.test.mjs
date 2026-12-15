import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { execPath } from 'node:process';
import ts from 'typescript';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(new URL('../src/lib/timeoutSettings.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ES2020 } });
const helpers = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
const { readTimeoutValue, timeoutDraft, serializeTimeoutDraft, validateTimeoutDraft, writeTimeoutValue, resolveTimeoutPreview, CODE_TIMEOUT_DEFAULTS } = helpers;

const draft = (seconds, rows = []) => ({ mode: 'value', seconds, rows });
const row = (name, seconds, mode = 'value') => ({ name, seconds, mode });

test('numeric and ordered model configs roundtrip and keep explicit zero', () => {
  assert.equal(serializeTimeoutDraft(timeoutDraft(0, 'stream_header_timeout'), 'stream_header_timeout'), 0);
  assert.equal(serializeTimeoutDraft(timeoutDraft(12.5, 'stream_header_timeout'), 'stream_header_timeout'), 12.5);
  const value = { default: 60, 'gemini-4': 180, 'gemini-4-carbon': 0 };
  assert.deepEqual(serializeTimeoutDraft(timeoutDraft(value, 'stream_header_timeout'), 'stream_header_timeout'), value);
  assert.deepEqual(timeoutDraft(null, 'stream_header_timeout'), {mode:'inherit',seconds:'',rows:[]});
  assert.equal(serializeTimeoutDraft({mode:'inherit',seconds:'',rows:[]}, 'stream_header_timeout'), undefined);
});

test('canonical beats alias; editing only selected field removes alias without dropping others', () => {
  const original = {header_timeout: 300, stream_header_timeout: 0, model_timeout: {default:900, other:1200}, custom: {active:false}};
  assert.equal(readTimeoutValue(original, 'stream_header_timeout'), 0);
  assert.equal(readTimeoutValue({header_timeout: 300, stream_header_timeout:null}, 'stream_header_timeout'), 300);
  const next = writeTimeoutValue(original, 'stream_header_timeout', {default:300,carbon:0});
  assert.equal('header_timeout' in next, false);
  assert.deepEqual(next.model_timeout, original.model_timeout);
  assert.deepEqual(next.custom, original.custom);
  assert.equal(original.header_timeout,300);
  const removed = writeTimeoutValue(next,'stream_header_timeout',undefined);
  assert.equal('stream_header_timeout' in removed,false);
  const heartbeat = writeTimeoutValue(original,'keepalive_interval',20);
  assert.equal(heartbeat.header_timeout,300);
});

test('incomplete and invalid drafts cannot become persisted values', () => {
  for (const value of ['', ' ', 'NaN', 'Infinity', '-2']) {
    assert.equal(validateTimeoutDraft(draft(value),'stream_header_timeout').valid,false,value);
    assert.throws(()=>serializeTimeoutDraft(draft(value),'stream_header_timeout'));
  }
  assert.equal(validateTimeoutDraft(draft('0'),'model_timeout').valid,false);
  assert.equal(validateTimeoutDraft(draft('1.5'),'keepalive_interval').valid,false);
  assert.equal(validateTimeoutDraft(draft('0'),'keepalive_interval').valid,true);
  assert.equal(validateTimeoutDraft(draft('0.25'),'stream_header_timeout').valid,true);
  assert.equal(validateTimeoutDraft(timeoutDraft('60','stream_header_timeout'),'stream_header_timeout').valid,false);
});

test('model names must be unique ignoring case and cannot use default row', () => {
  for (const rows of [[row('','1')], [row('default','1')], [row(' DEFAULT ','1')], [row('Model','1'),row('model','2')]]) {
    assert.equal(validateTimeoutDraft(draft('60',rows),'stream_header_timeout').valid,false);
  }
  const value = serializeTimeoutDraft(draft('60',[row('carbon','', 'off'),row('other','45')]),'stream_header_timeout');
  assert.deepEqual(value,{default:60,carbon:0,other:45});
});

test('channel default overrides global model while channel model-only falls back globally', () => {
  const globals={stream_header_timeout:{default:60,carbon:0}};
  assert.deepEqual(resolveTimeoutPreview('stream_header_timeout',{header_timeout:300},globals,CODE_TIMEOUT_DEFAULTS,'channel','carbon'),{value:300,rule:'default',source:'channel'});
  assert.deepEqual(resolveTimeoutPreview('stream_header_timeout',{stream_header_timeout:{other:120}},globals,CODE_TIMEOUT_DEFAULTS,'channel','carbon'),{value:0,rule:'carbon',source:'global'});
  assert.deepEqual(resolveTimeoutPreview('stream_header_timeout',{},globals,CODE_TIMEOUT_DEFAULTS,'channel','alias','carbon'),{value:60,rule:'default',source:'global'});
  assert.deepEqual(resolveTimeoutPreview('stream_header_timeout',{stream_header_timeout:{gemini:90,'gemini-carbon':120}},globals,CODE_TIMEOUT_DEFAULTS,'channel','gemini-carbon'),{value:120,rule:'gemini-carbon',source:'channel'});
  assert.deepEqual(resolveTimeoutPreview('stream_header_timeout',{stream_header_timeout:{gemini:90,'gemini-carbon':120}},globals,CODE_TIMEOUT_DEFAULTS,'channel','gemini-carbon-preview'),{value:90,rule:'gemini',source:'channel'});
});

test('empty channel tables try global request name before the mapped upstream', () => {
  const globals = {stream_header_timeout:{default:60,alias:0,upstream:300}};
  for (const own of [{}, {stream_header_timeout:{}}]) {
    assert.equal(resolveTimeoutPreview('stream_header_timeout',own,globals,CODE_TIMEOUT_DEFAULTS,'channel','alias','upstream').value,0);
    assert.equal(resolveTimeoutPreview('stream_header_timeout',own,globals,CODE_TIMEOUT_DEFAULTS,'channel','other','upstream').value,60);
  }
  assert.equal(resolveTimeoutPreview('stream_header_timeout',{stream_header_timeout:{unrelated:40}},globals,CODE_TIMEOUT_DEFAULTS,'channel','other','upstream').value,300);
  assert.equal(resolveTimeoutPreview('stream_header_timeout',globals,{},CODE_TIMEOUT_DEFAULTS,'global','alias','upstream').value,0);
});

test('subchannel honors shallow parent merge, canonical alias priority, then global fallback', () => {
  const globals = {stream_header_timeout:{default:60,carbon:0}};
  const parent = {stream_header_timeout:300};
  assert.deepEqual(resolveTimeoutPreview('stream_header_timeout',{header_timeout:90},globals,CODE_TIMEOUT_DEFAULTS,'channel','carbon','carbon',parent),{value:300,rule:'default',source:'parent'});
  assert.deepEqual(resolveTimeoutPreview('stream_header_timeout',{stream_header_timeout:{other:45}},globals,CODE_TIMEOUT_DEFAULTS,'channel','carbon','carbon',parent),{value:0,rule:'carbon',source:'global'});
  assert.deepEqual(resolveTimeoutPreview('stream_header_timeout',{},globals,CODE_TIMEOUT_DEFAULTS,'channel','carbon','carbon',parent),{value:300,rule:'default',source:'parent'});
  assert.deepEqual(resolveTimeoutPreview('stream_header_timeout',{stream_header_timeout:0},globals,CODE_TIMEOUT_DEFAULTS,'channel','carbon','carbon',parent),{value:0,rule:'default',source:'channel'});
});

test('timeout mode controls render the active field, inherited defaults and model overrides without writes', async () => {
  const bundle = await build({stdin:{resolveDir:root,loader:'tsx',contents:`
    import React from 'react';
    import {renderToStaticMarkup} from 'react-dom/server';
    import {TimeoutSettings} from './src/components/TimeoutSettings';
    const render = (preferences, extra = {}) => renderToStaticMarkup(<TimeoutSettings preferences={preferences}
      scope="channel" {...extra} onChange={()=>{throw new Error('render wrote preferences')}} />);
    console.log(JSON.stringify([
      render({header_timeout:300,model_timeout:{default:900},keepalive_interval:20}),
      render({}, {scope:'global',defaults:{stream_header_timeout:44,model_timeout:210,keepalive_interval:8}}),
      render({stream_header_timeout:{default:0,foo:30},model_timeout:{bar:21},keepalive_interval:{foo:0}},
        {modelSuggestions:['foo','bar'],globalPreferences:{model_timeout:90,keepalive_interval:12}}),
    ]));
  `},bundle:true,write:false,platform:'node',format:'cjs',logLevel:'silent',
    loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"production"'}});
  const [html, defaults, overrides] = JSON.parse(execFileSync(execPath,['-'],{
    input:bundle.outputFiles[0].text,cwd:root,maxBuffer:2*1024*1024,
  }).toString());
  assert.match(html,/首包等待上限/);assert.match(html,/网络读取超时/);assert.match(html,/SSE 心跳间隔/);
  assert.doesNotMatch(html,/慢首包模型|服务未提供运行时默认值|三项设置相互独立/);
  assert.doesNotMatch(html,/<select|role="dialog"/);
  assert.equal((html.match(/role="radiogroup"/g)||[]).length,3);
  assert.equal((html.match(/data-mode="value"[^>]*aria-checked="true"/g)||[]).length,3);
  for (const [label, seconds] of [['首包等待上限',300],['网络读取超时',900],['SSE 心跳间隔',20]]) {
    assert.match(html, new RegExp(`aria-label="${label}默认秒数"[^>]*type="number"[^>]*value="${seconds}"`));
  }
  const network = html.split('网络读取超时默认设置')[1].split('</section>')[0];
  assert.doesNotMatch(network,/data-mode="off"/);
  assert.equal((defaults.match(/data-mode="inherit"[^>]*aria-checked="true"/g)||[]).length,3);
  assert.doesNotMatch(defaults,/type="number"/);
  for (const value of [44,210,8]) assert.ok(defaults.includes(`>${value} 秒<`));
  assert.equal((overrides.match(/data-mode="off"[^>]*aria-checked="true"/g)||[]).length,2);
  assert.doesNotMatch(overrides,/aria-label="首包等待上限默认秒数"|aria-label="SSE 心跳间隔模型规则 1秒数"/);
  assert.match(overrides,/aria-label="首包等待上限模型规则 1秒数"[^>]*value="30"/);
  assert.match(overrides,/aria-label="网络读取超时模型规则 1秒数"[^>]*value="21"/);
  assert.match(overrides,/aria-label="网络读取超时模型规则 1"[^>]*list="[^"]+"/);
  assert.match(overrides,/>90 秒</);
  assert.match(overrides,/>12 秒</);

  const editorSource = readFileSync(new URL('../src/pages/channels/components/ChannelEditor.tsx', import.meta.url), 'utf8');
  const advancedIdx = editorSource.indexOf('高级设置');
  const timeoutIdx = editorSource.indexOf('aria-label="渠道超时与心跳"');
  assert.ok(advancedIdx > -1 && timeoutIdx > advancedIdx, '渠道超时与心跳区块应位于高级设置下方');
});
