import process from 'node:process';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

// 修改原因：Key Rules 保存逻辑新增 retry 三态和 remap 空值清理，必须用纯函数测试避免 UI 回归。
// 修改方式：临时编译 src/lib/keyRules.ts 后直接断言序列化结果。
// 目的：确认保存 payload 只在非默认 retry 和有效 remap 时写入对应字段。
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');
const tempDir = mkdtempSync(path.join(os.tmpdir(), 'zoaholic-key-rules-'));
writeFileSync(path.join(tempDir, 'package.json'), '{"type":"module"}\n');

execFileSync(process.execPath, [
  path.join(frontendRoot, 'node_modules/typescript/bin/tsc'),
  '--target', 'ES2020',
  '--module', 'ES2020',
  '--moduleResolution', 'Bundler',
  '--rootDir', path.join(frontendRoot, 'src'),
  '--outDir', tempDir,
  '--noEmit', 'false',
  '--skipLibCheck', 'true',
  path.join(frontendRoot, 'src/lib/keyRules.ts'),
], { cwd: frontendRoot, stdio: 'pipe' });

const helpers = await import(pathToFileURL(path.join(tempDir, 'lib/keyRules.js')).href);
const { moveKeyRule, sanitizeKeyRulesForSave, setKeyRuleRetryMode, hasInvalidKeyRules, getKeyRuleError } = helpers;

assert.equal(typeof moveKeyRule, 'function', '应该导出 Key Rules 排序 helper');
assert.equal(typeof sanitizeKeyRulesForSave, 'function', '应该导出 Key Rules 保存清理 helper');
assert.equal(typeof setKeyRuleRetryMode, 'function', '应该导出 retry 三态更新 helper');

const sanitized = sanitizeKeyRulesForSave([
  { match: { status: [429] }, duration: 30, retry: 'default', remap: '' },
  { match: { status: [500] }, duration: 10, retry: true, remap: 503 },
  { match: 'default', duration: 0, retry: false, remap: '502' },
]);

assert.deepEqual(sanitized, [
  { match: { status: [429] }, duration: 30 },
  { match: { status: [500] }, duration: 10, retry: true, remap: 503 },
  { match: 'default', duration: 0, retry: false, remap: 502 },
]);
assert.deepEqual(setKeyRuleRetryMode({ match: 'default', duration: 3, retry: true }, 'default'), { match: 'default', duration: 3 });
assert.deepEqual(setKeyRuleRetryMode({ match: 'default', duration: 3 }, 'force'), { match: 'default', duration: 3, retry: true });
assert.deepEqual(setKeyRuleRetryMode({ match: 'default', duration: 3 }, 'disable'), { match: 'default', duration: 3, retry: false });

const drafts = [
  { match: { status: '429，502, 503' }, duration: '30', remap: '503', retry: true },
  { match: { keyword: helpers.parseKeyRuleKeywordsInput('quota，rate limit'), _keywordDraft: 'quota，rate limit' }, duration: -1 },
  { match: 'default', duration: 0, retry: false },
];
assert.equal(hasInvalidKeyRules(drafts), false);
assert.equal(hasInvalidKeyRules(undefined), false);
assert.equal(hasInvalidKeyRules([]), false);
assert.deepEqual(sanitizeKeyRulesForSave(drafts), [
  { match: { status: [429, 502, 503] }, duration: 30, remap: 503, retry: true },
  { match: { keyword: ['quota', 'rate limit'] }, duration: -1 },
  { match: 'default', duration: 0, retry: false },
]);
assert.equal(drafts[0].match.status, '429，502, 503', '序列化不能修改输入草稿');
const legacy = [{ match: { status: 429, keyword: 'quota, reset later' }, duration: 30 }];
assert.equal(hasInvalidKeyRules(legacy), false);
assert.deepEqual(sanitizeKeyRulesForSave(legacy), legacy, '未修改的旧版单关键词必须保留逗号及状态码');
for (const [field, invalid] of [
  ['status', { match: { status: '401, 503abc' } }],
  ['status', { match: { status: '429,' } }],
  ['status', { match: { status: [] } }],
  ['keyword', { match: { keyword: ' ，, ' } }],
  ['keyword', { match: { status: [429], keyword: '' } }],
  ...['', '0', '-1', '1.5', '1e4', -2].map(duration => ['duration', { match: 'default', duration }]),
  ...['', '503x', '99', '600', 400.5].map(remap => ['remap', { match: 'default', remap }]),
]) {
  assert.equal(hasInvalidKeyRules([...drafts, invalid]), true, `保存前应阻止无效的 ${field}`);
  assert.equal(getKeyRuleError(invalid).field, field, '界面应标出同一处无效输入');
}

const orderInput = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
assert.deepEqual(moveKeyRule(orderInput, 2, 0), [{ id: 'c' }, { id: 'a' }, { id: 'b' }]);
assert.deepEqual(moveKeyRule(orderInput, 0, 1), [{ id: 'b' }, { id: 'a' }, { id: 'c' }]);
assert.deepEqual(moveKeyRule(orderInput, 0, -1), orderInput);
assert.deepEqual(moveKeyRule(orderInput, 2, 3), orderInput);
assert.deepEqual(orderInput, [{ id: 'a' }, { id: 'b' }, { id: 'c' }], '排序不应原地修改原数组');

console.log('key rules serialization passed');
// 修改原因：当前部署环境的 Node 18 在部分 ESM 脚本自然结束后会触发 Aborted。
// 修改方式：断言全部通过后显式以 0 退出，断言失败时仍会在这里之前抛出错误。
// 目的：让测试退出码只反映 Key Rules 序列化断言是否通过。
process.exit(0);
