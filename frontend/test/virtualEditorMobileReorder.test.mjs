import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');
const componentSource = readFileSync(path.resolve(frontendRoot, 'src/pages/channels/components/VirtualModels.tsx'), 'utf8');
const hookSource = readFileSync(path.resolve(frontendRoot, 'src/pages/channels/hooks/useVirtualModels.tsx'), 'utf8');

// 修改原因：移动端无法稳定使用 HTML5 拖拽排序，虚拟模型链条编辑器需要提供按钮式上移/下移。
// 修改方式：虚拟模型抽屉组件位于 components/VirtualModels.tsx，链条操作 hook 位于 hooks/useVirtualModels.tsx。
// 目的：固定移动端虚拟链条排序能力，防止后续重构只保留拖拽。

const styles = readFileSync(path.resolve(frontendRoot, 'src/pages/channels/components/VirtualModels.css'), 'utf8');
assert.match(styles, /\.vm-mobile-sources \{[^}]*max-height: 34dvh/, '移动端渠道面板应限制高度');
assert.match(styles, /\.vm-source-scroll[^{]*\{[^}]*overflow-y: auto/, '渠道列表应能独立滚动');
assert.match(componentSource, /className="vm-desktop-sources"/, '桌面端应保留独立渠道面板');
assert.match(styles, /@media \(max-width: 820px\)[\s\S]*?\.vm-desktop-sources \{ display: none/, '窄屏应切换为顶部渠道面板');
assert.match(componentSource, /<ChevronUp className="w-4 h-4" \/>/, '虚拟链条节点应提供上移按钮');
assert.match(componentSource, /<ChevronDown className="w-4 h-4" \/>/, '虚拟链条节点应提供下移按钮');
assert.match(componentSource, /disabled=\{idx === 0\}/, '首个节点的上移按钮应禁用');
assert.match(componentSource, /disabled=\{idx === virtualEditorChain\.length - 1\}/, '末尾节点的下移按钮应禁用');
assert.match(componentSource, /key=\{`virtual-editor-\$\{idx\}-\$\{node.type\}`\}/, '输入节点名称时不应因 key 改变而失去焦点');
assert.match(componentSource, /'__virtual_editor__'/, '虚拟链条拖拽应保留虚拟编辑器标识');
assert.match(componentSource, /virtualAddNodeTypes/, '虚拟链条编辑器应保留新增节点类型选择');
assert.match(componentSource, /appendVirtualEditorNodeByType/, '虚拟链条编辑器应保留按类型追加节点按钮');
assert.match(hookSource, /if \(insertIndex == null\) setIsVirtualMobileProviderPanelOpen\(false\)/, '追加节点后应收起手机渠道列表');
assert.match(componentSource, /virtualEditorChain\.length > previous\.length[\s\S]*?scrollIntoView\(\{ block: 'nearest' \}\)/, '追加节点后应滚动到新增节点');

// 上移/下移应通过交换实现，越界时保持原链条。
assert.match(hookSource, /const swapVirtualEditorNode = \(idx: number, direction: -1 \| 1\) => \{/, '应保留虚拟链条节点交换函数');
assert.match(hookSource, /\[next\[idx\], next\[targetIdx\]\] = \[next\[targetIdx\], next\[idx\]\];/, '上移/下移应通过交换相邻节点实现');
assert.match(hookSource, /if \(idx < 0 \|\| idx >= prev\.length \|\| targetIdx < 0 \|\| targetIdx >= prev\.length\) return prev;/, '交换越界时应保持原链条');

console.log('virtual editor mobile reorder regression passed');
process.exit(0);
