import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');
const pipelineSource = readFileSync(path.resolve(frontendRoot, 'src/pages/channels/components/PipelineView.tsx'), 'utf8');
const editorSource = readFileSync(path.resolve(frontendRoot, 'src/pages/channels/components/ChannelEditor.tsx'), 'utf8');
const adminSource = readFileSync(path.resolve(frontendRoot, 'src/pages/Admin.tsx'), 'utf8');

// 列表操作按原始索引处理，支持同名插件、多阶段插件和不同的选项格式。
assert.match(pipelineSource, /<OrderActions[\s\S]*?removeLabel="移除插件"/, '插件行应可排序和移除');
assert.match(pipelineSource, /onPluginsChange\(enabled\.filter\(\(_, i\) => i !== index\)\)/, '应按原始索引移除单个插件');
assert.match(pipelineSource, /next\[index\] = buildEnabledPluginValue\(name, value\)/, '参数编辑必须复用插件序列化逻辑');
assert.match(pipelineSource, /<PluginParamsForm/, 'PipelineView 插件卡片应使用可视化参数表单');
assert.match(pipelineSource, /params_schema/, 'PipelineView 应读取插件 metadata.params_schema');
assert.match(pipelineSource, /!enabledPluginNames\.has\(plugin\.plugin_name\)[\s\S]*?plugin\[stageFields\[stage\]\]/, '添加菜单应根据阶段过滤且排除已启用插件');
assert.match(pipelineSource, /<DropdownMenu\.Content data-plugin-add-menu/, '插件添加菜单应使用支持键盘及外部关闭的下拉组件');
assert.match(pipelineSource, /完整配置 →/, '插件添加菜单应保留完整配置入口');
assert.match(pipelineSource, /request: 'request_interceptors'/, 'PipelineView 应保留请求阶段拦截器字段');
assert.match(pipelineSource, /response: 'response_interceptors'/, 'PipelineView 应保留响应阶段拦截器字段');

// 行内错误和保存入口必须校验同一份受控草稿，避免切换流水线节点后漏掉错误。
assert.match(editorSource, /hasInvalidKeyRules\(formData\.preferences\.key_rules\)[\s\S]*?go\('routing', false\)[\s\S]*?setRevealRules/, '保存时应立即定位无效冷却规则，避免平滑滚动覆盖焦点位置');
assert.match(pipelineSource, /getKeyRuleError\(rule\)/, '冷却规则编辑器应使用统一校验');
assert.match(pipelineSource, /\.cp-rule \[aria-invalid="true"\][\s\S]*?target\?\.focus\(/, '应定位首个无效输入框');
assert.match(pipelineSource, /const index = fallback < 0 \? rules\.length : fallback/, '新增规则应插在兜底之前');

// ChannelEditor 应把 Pipeline 的插件变更接回 formData.preferences.enabled_plugins。
assert.match(editorSource, /onPluginsChange=\{\(plugins\) => \{[\s\S]*enabled_plugins: plugins/, '渠道编辑器应接入插件列表变更');

// Admin Key Pipeline 应读取 /v1/plugins/interceptors，并接入 InterceptorSheet。
assert.match(adminSource, /apiFetch\('\/v1\/plugins\/interceptors', \{ headers \}\)/, 'Admin 应通过 /v1/plugins/interceptors 获取插件能力');
assert.match(adminSource, /onOpenPluginSheet=\{\(\) => setShowPluginSheet\(true\)\}/, 'Admin PipelineView 应接入插件配置入口');
assert.match(adminSource, /<InterceptorSheet/, 'Admin 应渲染 InterceptorSheet');
assert.match(adminSource, /enabledPlugins=\{formEnabledPlugins\}/, 'Admin InterceptorSheet 应接收当前 enabledPlugins');
assert.match(adminSource, /providerPreferences=\{currentKeyPluginPreferences\}/, 'Admin InterceptorSheet 应接收当前 Key preferences');
assert.match(adminSource, /params_schema/, 'Admin 应读取插件 metadata.params_schema');

console.log('pipeline inline plugins regression passed');
process.exit(0);
