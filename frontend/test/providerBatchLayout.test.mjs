import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { execPath } from 'node:process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundled = await build({
  stdin: { resolveDir: root, loader: 'tsx', contents: `
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { ProviderList } from './src/pages/channels/components/ProviderList';
    const noop = () => {};
    const provider = {provider:'Example', engine:'openai', model:['gpt',{gpt:'alias'}], api:'test', sub_channels:[{engine:'images',remark:'Child'}]};
    const props = {
      providers:[provider], token:'test', refreshProviders:async()=>{}, loading:false,
      totalListItemCount:1,visibleListItemCount:1,filterKeyword:'',filterEngine:'',filterGroup:'',filterStatus:'',
      setFilterKeyword:noop,setFilterEngine:noop,setFilterGroup:noop,setFilterStatus:noop,
      availableEngines:['openai'],availableGroups:['default'],hasActiveFilters:false,
      segments:[{type:'active',item:{p:provider,idx:0}}],expandedInactiveGroups:new Set(),toggleInactiveGroup:noop,
      filterHealth:'',setFilterHealth:noop,providerOrder:'weight',setProviderOrder:noop,
      statusCounts:{'':1,enabled:1,disabled:0},keySummaries:[{available:1,total:1,configured:0,automatic:0,temporary:0}],
      getMatchedModels:()=>[],getProviderAnalyticsName:()=> 'Example',
      setAnalyticsProvider:noop,setAnalyticsOpen:noop,openTestDialog:noop,handleToggleProvider:noop,
      handleCopyProvider:noop,openModal:noop,handleDeleteProvider:noop,handleUpdateWeight:noop,
      buildSubChannelProvider:()=>null,handleToggleSubChannel:noop,openSubChannelEdit:noop,handleDeleteSubChannel:noop,
      renderMobileVirtualRoutesAccordion:()=>null,renderDesktopVirtualRoutesAccordionRows:()=>null,
    };
    const cases = [
      { available: 1, total: 1 },
      { available: 2, total: 5, temporary: 1, automatic: 1, configured: 1 },
      { available: 0, total: 1, automatic: 1 },
      { available: 0, total: 0 },
      { available: 0, total: 0, byok: true },
    ];
    for (const keys of cases) console.log(renderToStaticMarkup(<ProviderList {...props} keySummaries={[{ ...props.keySummaries[0], ...keys }]} />));
  ` },
  bundle: true, write: false, platform: 'node', format: 'cjs', loader: { '.css': 'empty' }, logLevel: 'silent',
});
const prefix = `globalThis.localStorage={getItem:()=>null,setItem:()=>{},removeItem:()=>{}};`;
const [html, partial, empty, unconfigured, byok] = execFileSync(execPath, ['-'], { input: prefix + bundled.outputFiles[0].text, cwd: root, maxBuffer: 10 * 1024 * 1024 }).toString().trim().split('\n');
assert.match(html, /data-availability="full"/);
assert.match(partial, /data-availability="partial"/);
assert.match(partial, /title="可用密钥 2 \/ 5 · 配置禁用 1 · 自动禁用 1 · 冷却 1"/);
assert.match(partial, /class="provider-keys"[^>]*><strong>2<\/strong>\/<span>5<\/span><\/button>/, 'show only the counts in the row');
assert.match(empty, /data-availability="empty"/);
assert.match(unconfigured, /data-availability="neutral"[^>]*title="未配置密钥"/);
assert.match(byok, /data-availability="neutral"[^>]*title="用户自带密钥（BYOK）"/);
assert.match(html, /<button[^>]*class="provider-copy"[^>]*aria-label="复制 Example 为新渠道"[^>]*><svg[^>]*>.*?<\/svg><\/button>/, 'copy uses the same icon-only control as edit');
assert.equal((html.match(/class="provider-copy"/g) || []).length, 1, 'only the main channel can be duplicated');
assert.match(html, /id="provider-selection-toggle"[^>]*aria-pressed="false"/);
assert.doesNotMatch(html, /type="checkbox"/, 'browse mode must not render provider selection checkboxes');
assert.doesNotMatch(html, /全选当前筛选（含折叠渠道）/);
assert.doesNotMatch(html, /aria-label="(?:折叠|展开)渠道列表"/, 'do not add a second accordion around the entire list');
assert.match(html, /id="channel-provider-list">/);
assert.ok(html.indexOf('id="provider-selection-toggle"') < html.indexOf('id="channel-provider-list"'));
assert.match(html, /class="hidden"><span[^>]*aria-live="polite"/, 'selection toolbar starts hidden');
assert.match(html, /aria-label="渠道排序"/);
assert.match(html, /data-plane-active="true"[^>]*aria-pressed="true"[^>]*>全部渠道<span>1<\/span>/);
assert.match(html, /aria-label="Example 模型 1"/, 'one upstream with an alias counts once');
assert.match(html, /aria-label="Example 可用密钥 1 \/ 1"/);
assert.match(html, /aria-label="编辑 Child"/);
assert.equal((html.match(/aria-label="编辑 Example"/g) || []).length, 1, 'mobile and desktop share one stable row');
