import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { branches, findings, inventory, printTracker, scannedFiles, tags, tally, trackerReport } from './evals/settlement-tracker.ts';
import type { Finding } from './evals/settlement-tracker.ts';

// Stream G: the hardcoded-rules tracker (docs/plan-v3.md section 8.1; wave 2, M1). See tests/evals/settlement-tracker.ts
// for what is scanned and how. Outcome code may not decide anything with a numeric literal, a regex literal, keyword
// matching or a branch over verbs, tiers, statuses, families, seats or roles unless an inventory row (Law, Plumbing,
// a fallback, or still hardcoded) covers it, or the allow-list names it as pure plumbing with a reason.

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

test('hardcode tracker: every outcome literal and every structural branch is covered by an inventory row or listed plumbing', () => {
  const report = trackerReport();
  console.log(printTracker(report));
  console.log('Honest tally: ' + JSON.stringify(tally(report)));
  const files = report.files.map(file => file.replace(/^packages\//, ''));
  for (const file of ['sim/settlement-core.ts', 'sim/settlement.ts', 'sim/settlement-terrain.ts', 'sim/settlement-views.ts', 'contracts/settlement.ts', 'agency/provider.ts', 'scenarios/settlement-scenarios.ts'])
    assert.ok(files.includes(file), 'scans ' + file);
  assert.ok(!files.some(file => file.includes('settlement-r3/')), 'the frozen r3 engine is not scanned');
  assert.deepEqual(report.unknownRows, [], 'every tag names an inventory row');
  assert.deepEqual(report.staleTags, [], 'a HARDCODED tag on a row the inventory says moved or removed is stale: delete the code or fix the row');
  assert.deepEqual(report.mismatchedTags, [], 'a LAW/PLUMBING tag on a row marked moved means the code still holds a default: the row is law (fallback)');
  assert.deepEqual(report.allowProblems, [], 'allow-list entries name real rows and give reasons');
  assert.equal(report.untagged.length, 0, report.untagged.length + ' untagged outcome literals (see the tracker above)');
  const uncovered = report.branches.filter(item => !item.coverage);
  assert.equal(uncovered.length, 0, uncovered.length + ' structural branches with no inventory row or plumbing reason (see the tracker above)');
});

test('the tracker itself catches literals, regexes and keyword matches (contract strings included), and a tag covers one statement', () => {
  const source = [
    'const a = harvest * 0.5;',
    "if (place.archetype === 'store') x();",
    "if (/heir|successor/.test(text)) y();",
    "if (text.includes('grain')) z();",
    "if (['flood', 'blight'].includes(kind)) w();",
    'const ok = items[2] + value.toFixed(2) + 1 - 0;',
    "if (thread.status === 'agreed' && id.startsWith('project:')) v(name.replace(/_/g, ' '));",
    '// HARDCODED E2 -> world: forage',
    'const forage = [.8, 1.3];',
    '',
    'const b = 7;',
    "if (['set_rule', 'change_rule'].includes(terms.verb)) u();",
    'const s = z.string().max(300).min(-20);',
  ].join('\n');
  const found = findings('x.ts', source);
  const lines = (kind: Finding['kind']) => found.filter(item => item.kind === kind).map(item => item.line);
  assert.deepEqual(lines('number'), [1, 9, 9, 11]);
  assert.deepEqual(lines('regex'), [3]);
  assert.deepEqual(lines('keyword'), [4, 12, 12], 'contract enum strings in a text-matching call are keywords now');
  assert.deepEqual(lines('world-name'), [2, 5, 5]);
  const span = tags(source)[0];
  assert.deepEqual([span.kind, span.rows, span.line, span.to], ['HARDCODED', ['E2'], 8, 9]);
});

test('a tag covers exactly one statement, and only the header of a block', () => {
  const source = [
    '// LAW O5: rotation',            // 1
    'export function advanceSeason(ctx) {', // 2
    "  if (x.status === 'open') a();",       // 3
    "  const y = [1, 2,",                    // 4
    '    3];',                                // 5
    '}',                                      // 6
    '// PLUMBING G4: tiers',                 // 7
    "const tier = verb === 'claim'",         // 8
    "  ? 'consequential' : 'routine';",      // 9
    "const z = 5;",                           // 10
  ].join('\n');
  const spans = tags(source).map(item => [item.line, item.to]);
  assert.deepEqual(spans, [[1, 2], [7, 9]], 'the function tag stops at its opening brace; the statement tag runs to its end');
});

test('the structural audit finds branches over verbs, tiers, statuses, families, seats and roles', () => {
  const source = [
    "if (terms.verb === 'build') a();",                                  // 1 verb
    "const cls = thread.tier === 'contested' ? 'priority' : 'routine';",   // 2 tier
    "const open = threads.filter(item => item.status === 'open');",        // 3 status
    "switch (place.archetype) { case 'store': b(); }",                      // 4 family
    'const voice = record.seat ? person : seatHolderOf(world, house);',   // 5 seat
    "if (person.roles.includes('elder')) c();",                           // 6 role
    'if (count > 2) d();',                                                // 7 nothing categorical
    'const x = { verb: 1 };',                                             // 8 no branch
  ].join('\n');
  const found = branches('x.ts', source).map(item => [item.line, item.construct, item.categories.join(',')]);
  assert.deepEqual(found, [[1, 'if', 'verb'], [2, 'ternary', 'tier'], [3, 'predicate', 'status'], [4, 'case', 'family'], [5, 'ternary', 'seat'], [6, 'if', 'role']]);
});

test('every Law and Plumbing row in settlement-laws.ts has a reason and appears in docs/hardcoded-rules.md', () => {
  const doc = read('docs/hardcoded-rules.md'), rows = inventory();
  const lines = read('packages/sim/settlement-laws.ts').split('\n');
  const problems: string[] = [];
  let comment: string | null = null, inComment = false, buffer: string[] = [];
  lines.forEach((text, index) => {
    if (/^\s*\/\*\*/.test(text)) { inComment = true; buffer = []; }
    if (inComment) { buffer.push(text); if (/\*\//.test(text)) { inComment = false; comment = buffer.join(' ').replace(/\/\*\*|\*\/|\s\*\s?/g, ' ').replace(/\s+/g, ' ').trim(); } return; }
    if (!text.trim()) { comment = null; return; }
    const exported = /^export\s+(?:const|function|let)\s+([A-Za-z_$][\w$]*)|^export\s+\{([^}]*)\}/.exec(text);
    if (!exported) return;
    const names = exported[1] ? [exported[1]] : exported[2].split(',').map(item => item.trim()).filter(Boolean);
    const where = 'settlement-laws.ts:' + (index + 1) + ' ' + names.join(', ');
    if (!comment) { problems.push(where + ': no doc comment giving its row and reason'); return; }
    const classified = /\b(Law|Plumbing|HARDCODED)\b/.test(comment);
    const reason = comment.replace(/^[^)]*\)\s*:?/, '').trim();
    if (!classified) problems.push(where + ': not classified as Law or Plumbing');
    if (reason.length < 15) problems.push(where + ': no reason');
    const ids = [...new Set([...comment.split(/[:(]/)[0].matchAll(/\b([A-Z]\d{1,2})\b/g)].map(match => match[1]))];
    const missing = ids.filter(id => !rows.has(id));
    if (missing.length) problems.push(where + ': rows ' + missing.join(', ') + ' are not in the inventory');
    if (!ids.length) for (const name of names) if (!doc.includes(name)) problems.push(where + ': no row id, and `' + name + '` is not in docs/hardcoded-rules.md');
  });
  if (problems.length) console.log('Law/Plumbing rows needing a reason or an inventory entry:\n' + problems.map(item => '  ' + item).join('\n'));
  assert.deepEqual(problems, []);
});

test('the scan covers every settlement module except the frozen r3 engine', () => {
  const files = scannedFiles();
  assert.ok(files.length >= 20, files.join(', '));
  assert.ok(files.includes('packages/sim/settlement-economy.ts') && files.includes('packages/sim/settlement-laws.ts'));
});
