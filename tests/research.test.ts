import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { inputsDigest, readPack } from '../apps/server/static-pack.ts';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
test('the site shows the scores the findings give', () => {
  const rows = [...read('apps/viewer/Research.tsx').matchAll(/model: '(\w+) 5\.5', score: '([\d.]+)', survival: '(\d+)', agency: '(\d+)', reliability: '(\d+)', rules: '([\d.]+)'/g)];
  assert.equal(rows.length, 3);
  const findings = read('docs/bench-v1-findings.md'), readme = read('README.md');
  for (const [, model, score, survival, agency, reliability, rules] of rows) {
    assert.ok(findings.includes(`| ${model} | ${score} | ${survival} | not counted | not counted | ${agency} | ${reliability} |`), model);
    assert.ok(readme.split('\n').find(line => line.includes('rules that take effect'))!.includes(rules), model + ' rules');
  }
});
test('the packed site data was made from the recordings and code as they are now', () => {
  assert.equal(readPack()?.inputs, inputsDigest(), 'Run `npm run pack:static` and commit packages/scenarios/static-data.json.br.');
});
