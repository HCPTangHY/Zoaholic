import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');
const pageSource = readFileSync(path.resolve(frontendRoot, 'src/pages/channels/ChannelsPage.tsx'), 'utf8');
const editorSource = readFileSync(path.resolve(frontendRoot, 'src/pages/channels/components/ChannelEditor.tsx'), 'utf8');
const editorHookSource = readFileSync(path.resolve(frontendRoot, 'src/pages/channels/hooks/useChannelEditor.tsx'), 'utf8');

function sliceBetween(source, startMarker, endMarker, fromIndex = 0) {
  const start = source.indexOf(startMarker, fromIndex);
  assert.notEqual(start, -1, `找不到起始片段：${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, `找不到结束片段：${endMarker}`);
  return source.slice(start, end);
}

// 改变主抽屉的 modal 属性会让 Radix 重建内容、重置页签并抢走输入框焦点。
assert.doesNotMatch(editorSource, /modal=\{!?isOAuthOverlayOpen\}/);
const oauth = sliceBetween(pageSource, '<Dialog.Root open={importingToken || oauthManualState !== null}', '</Dialog.Root>');
assert.match(oauth, /<Dialog.Portal>[\s\S]*<Dialog.Overlay className="fixed inset-0 z-\[100\][\s\S]*<Dialog.Content[^>]*z-\[101\]/);
assert.match(oauth, /<textarea[^>]*value=\{importToken\}/);
assert.match(oauth, /<input[^>]*value=\{manualUrl\}/);
assert.match(oauth, /onClick=\{importingToken \? doImport : doManualExchange\}/);
assert.ok(oauth.indexOf('<textarea') < oauth.indexOf('<Dialog.Close') && oauth.indexOf('<input') < oauth.indexOf('<Dialog.Close'),
  '导入和手动授权的首个可聚焦控件均应为输入框');

// 移动端打开渠道编辑弹窗时，应锁定 Layout 的 <main> 滚动容器阻止背景回弹。
// 滚动锁实现位于 hooks/useChannelEditor.tsx。
assert.match(editorHookSource, /const applyChannelModalScrollLock = useCallback\(/, '渠道编辑弹窗打开时应应用滚动锁');
assert.match(editorHookSource, /channelModalScrollYRef\.current = scroller \? scroller\.scrollTop : 0;/, '滚动锁应保存当前滚动位置');

// 渠道编辑器应保留弹窗结构（遮罩 + 居中内容）。
assert.match(editorSource, /fixed inset-0/, '渠道编辑器应保留遮罩层');
assert.match(editorSource, /编辑渠道|新增渠道|编辑子渠道/, '渠道编辑器应保留弹窗标题');

console.log('oauth portal focus guard regression passed');
process.exit(0);
