import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/lib/pluginConfigForm.ts', import.meta.url))],
  bundle: true, write: false, platform: 'node', format: 'esm',
});
const { inspectForm, parseProviderConfig, updateField, visible } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
);
const doc = readFileSync(new URL('../../docs/plugin-config-form.md', import.meta.url), 'utf8');
const { form } = JSON.parse(doc.split('```json')[1].split('```')[0]);
const initial = inspectForm(form, '');
assert.equal(initial.read('enabled'), true);
assert.equal(initial.read('policy.limit'), 2);
const limit = form.groups[0].fields[2];
assert.equal(visible(limit, initial.read), false);
const migrated = inspectForm(form, '{"policy":{"mode":"manual","limit":0}}', 'enabled=false');
assert.equal(migrated.read('enabled'), false);
assert.equal(migrated.read('policy.limit'), 0);
assert.equal(visible(limit, migrated.read), false);
const enabled = inspectForm(form, updateField(form, migrated.data, 'enabled', true));
assert.equal(visible(limit, enabled.read), true);
assert.deepEqual(enabled.data, { policy: { mode: 'manual', limit: 0 } });
const note = '  a,b=2\n中文  ';
assert.equal(parseProviderConfig(updateField(form, {}, 'note', note), form).note, note);
assert.equal(updateField(form, { policy: { limit: 1 } }, 'policy.limit', 2), '');
for (const raw of ['{', '[]', '{"unknown":1}', '{"enabled":"false"}', '{"policy":{"limit":6}}', '{"policy":{"mode":"bad"}}']) {
  assert.throws(() => parseProviderConfig(raw, form));
}
assert.deepEqual(parseProviderConfig('[1,2]'), [1, 2]);
assert.throws(() => updateField(form, {}, '__proto__.unsafe', true));
