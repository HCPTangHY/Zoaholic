import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');
const source = readFileSync(path.resolve(frontendRoot, 'src/pages/channels/components/VirtualModels.tsx'), 'utf8');

const styles = readFileSync(path.resolve(frontendRoot, 'src/pages/channels/components/VirtualModels.css'), 'utf8');

// 抽屉由 Radix Portal 承载，布局和宽度由组件样式控制。
assert.match(source, /<Dialog\.Root open=\{isVirtualModalOpen\}/, '虚拟模型编辑应使用 Dialog 抽屉');
assert.match(source, /Dialog\.Content className="vm-drawer fixed right-0 top-0[^"]*slide-in-from-right/, '虚拟模型编辑抽屉应从右侧滑入');
assert.match(styles, /\.vm-drawer \{[^}]*width: min\(1040px,100%\)/, '抽屉在小屏幕上不能超过视口宽度');
const nodePicker = source.slice(source.indexOf('<div className="vm-add">'), source.indexOf('<footer className="vm-footer">'));
assert.match(nodePicker, /<PlaneSelect label="新增节点类型" value=\{virtualAddNodeTypes\[nodeTypeKey\] \|\| 'model'\}/, '每个虚拟模型单独保存节点类型，默认为模型');
assert.match(nodePicker, /value: 'model', label: '模型节点'[\s\S]+value: 'channel', label: '渠道节点'/, '保留两种节点');
assert.match(nodePicker, /setVirtualAddNodeTypes\([\s\S]*?\[nodeTypeKey\]: value === 'channel' \? 'channel' : 'model'[\s\S]*?onClick=\{appendVirtualEditorNodeByType\}/, '选择节点类型后仍可添加节点');
assert.match(source, /<PlaneSelect label="渠道" searchable[\s\S]*!providerNames\.includes\(node\.value\) \? \[node\.value\]/, '搜索渠道时保留历史渠道');
assert.match(source, /modelOptions\.set\(option\.displayName, \{ value: option\.displayName, label: formatProviderModelOption\(option\)/, '以对外名作为唯一选项值并显示映射');
assert.match(source, /<PlaneSelect label="模型" searchable[\s\S]*?model: value \|\| undefined[\s\S]*?!modelOptions\.has\(node\.model\) \? \[node\.model\][\s\S]*?\.\.\.modelOptions\.values\(\)/, '保留历史模型，选择虚拟模型名时清空覆盖');
assert.match(source, /handleVirtualEditorDrop\(e, idx\)/, '节点应能接收拖拽插入');
assert.doesNotMatch(source, /有未保存/, '不显示常驻未保存提示');
assert.match(source, /isVirtualProviderPanelCollapsed/, '桌面端应保留渠道面板折叠状态');
assert.match(source, /isVirtualMobileProviderPanelOpen/, '移动端应保留渠道面板展开状态');
assert.match(source, /渠道面板/, '虚拟模型编辑应保留渠道面板文案');
assert.match(source, /title="展开渠道面板"/, '桌面端应保留展开渠道面板按钮');
assert.match(source, /title="收起渠道面板"/, '桌面端应保留收起渠道面板按钮');

console.log('virtual drawer layout regression passed');
process.exit(0);
