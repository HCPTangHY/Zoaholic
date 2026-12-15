import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 修改原因：插件参数从自由文本升级为 metadata.params_schema 驱动的可视化表单，需要防止后续重构遗漏任一接入点。
// 修改方式：用轻量源码断言检查共享类型、解析序列化函数、六类控件、visible_when 和三个使用位置。
//   原 Python 脚本改写为 .mjs，与其它前端测试统一由 node --test 收集。
// 目的：在没有前端测试框架的项目里，为本次 UI 结构提供可重复的最低成本回归检查。
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');
const formSource = readFileSync(path.resolve(frontendRoot, 'src/components/PluginParamsForm.tsx'), 'utf8');
const pipelineSource = readFileSync(path.resolve(frontendRoot, 'src/pages/channels/components/PipelineView.tsx'), 'utf8');
const sheetSource = readFileSync(path.resolve(frontendRoot, 'src/components/InterceptorSheet.tsx'), 'utf8');
const adminSource = readFileSync(path.resolve(frontendRoot, 'src/pages/Admin.tsx'), 'utf8');

assert.ok(formSource.includes('export interface ParamSchema'), '应导出 ParamSchema 类型');
assert.ok(formSource.includes('parsePluginOptions'), '应导出 parsePluginOptions');
assert.ok(formSource.includes('serializePluginOptions'), '应导出 serializePluginOptions');
assert.ok(formSource.includes('PluginParamsForm'), '应导出 PluginParamsForm 组件');
assert.ok(formSource.includes('visible_when'), '应支持 visible_when 条件显示');
assert.ok(formSource.includes('type="number"'), '应渲染 number 输入框');
assert.doesNotMatch(formSource, /<select\b|\.selectedOptions\b/, '插件参数不能退回原生下拉或从 DOM 重建选中值');
assert.match(formSource, /param\.type === 'select' && \(\s*<PlaneSelect\s+label=\{param\.label \|\| param\.key\}[^>]*disabled=\{disabled\}[^>]*value=\{value\}[^>]*options=\{param\.options/, '单选应传入参数名称、禁用状态、当前值和 schema 选项');
assert.ok(formSource.includes('Switch.Root'), '应渲染 toggle 开关');
assert.match(formSource, /param\.type === 'multi-select' && \(\s*<PlaneSelect\s+multiple\b[^>]*disabled=\{disabled\}[^>]*value=\{splitMultiValue\(value\)\}[^>]*options=\{param\.options/, '多选应传入全部已存值和原始选项，保留未知值与禁用项');
assert.match(formSource, /const MULTI_VALUE_SEPARATOR = '\|'/, '多选仍以竖线分隔');
assert.match(formSource, /onChange=\{selectedValues => updateValue\(param\.key, selectedValues\.join\(MULTI_VALUE_SEPARATOR\)\)\}/, '多选结果应按原有格式完整写回');
assert.ok(formSource.includes('key=value'), '应保留 key=value 模式说明');
assert.ok(formSource.includes('positional'), '应保留 positional 模式说明');

assert.ok(pipelineSource.includes('PluginParamsForm'), 'PipelineView 应使用可视化参数表单');
assert.ok(pipelineSource.includes('metadata?.params_schema'), 'PipelineView 应读取 metadata.params_schema');
assert.ok(sheetSource.includes('PluginParamsForm'), 'InterceptorSheet 应使用可视化参数表单');
assert.ok(sheetSource.includes('metadata?.params_schema'), 'InterceptorSheet 应读取 metadata.params_schema');
assert.match(sheetSource, /<PlaneSelect\b[^>]*label="筛选阶段"/, '插件侧栏使用统一的阶段筛选控件');
assert.match(adminSource, /<PluginParamsForm\b/, '密钥编辑器应使用可视化参数表单');

console.log('plugin params form source checks passed');
process.exit(0);
