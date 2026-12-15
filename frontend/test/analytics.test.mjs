import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { fileURLToPath, URL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/lib/analytics.ts', import.meta.url))],
  bundle: true, write: false, platform: 'node', format: 'esm',
});
const { channelSuccessPercent, rateTone, formatTrendTick } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
);

test('channel success uses the upstream request counts of the selected providers', () => {
  const selected = new Set(['east', 'east:chat']);
  const rows = [
    { provider: 'east', total_requests: 80, success_rate: 1 },
    { provider: 'east:chat', total_requests: 20, success_rate: .5 },
    { provider: 'east:other', total_requests: 100, success_rate: 0 },
  ];
  assert.equal(channelSuccessPercent(rows, selected), 90);
  assert.equal(channelSuccessPercent(rows, new Set(['missing'])), null);
  assert.equal(channelSuccessPercent([{ provider: 'east', total: 10, success_count: 0, success_rate: 0 }], selected), 0);
  assert.equal(channelSuccessPercent([{ provider: 'east', total_requests: 0, success_rate: 0 }], selected), null);
});

test('success colors only mark exceptions, including sub-one-percent Key values', () => {
  assert.equal(rateTone(null), undefined);
  assert.equal(rateTone(95), undefined);
  assert.equal(rateTone(80), 'warn');
  assert.equal(rateTone(.5), 'bad');
});

test('daily buckets stay on their server date and hourly buckets use local time', () => {
  assert.equal(formatTrendTick('2026-06-02', 168), '6/2');
  assert.equal(formatTrendTick('2026-06-02T00:00:00+00:00', 720), '6/2');
  assert.equal(formatTrendTick('2026-06-02 03:00:00', 24), formatTrendTick('2026-06-02T03:00:00Z', 24));
  assert.equal(formatTrendTick('unavailable', 24), 'unavailable');
});
