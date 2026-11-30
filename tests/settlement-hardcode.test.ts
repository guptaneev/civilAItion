import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as contracts from '../packages/contracts/settlement.ts';
import { lex } from './evals/settlement-lint.ts';
import type { Token } from './evals/settlement-lint.ts';

// Stream G: the hardcoded-rules tracker (docs/plan-v3.md section 8.1). Outcome code in the settlement engine may not
// decide anything with a numeric literal, a regex literal or keyword-string matching: such a rule must be a Law or
// Plumbing row in packages/sim/settlement-laws.ts, or come from the codex or profile data. Lines still tagged
// `// HARDCODED <row>` for a row the inventory lists as not yet moved are allowed, and reported so the remaining count
// stays visible. This test is EXPECTED to fail while streams A, B and C are still moving rows: it is the tracker.

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
export const outcomeFiles = ['economy', 'threads', 'actions', 'people', 'world', 'needs', 'compiler'].map(name => 'packages/sim/settlement-' + name + '.ts');

// ---------------------------------------------------------------- the inventory (docs/hardcoded-rules.md)

export type Row = { id: string; rule: string; status: string };
export function inventory(): Map<string, Row> {
  const rows = new Map<string, Row>();
  for (const line of read('docs/hardcoded-rules.md').split('\n')) {
    const cells = line.split('|').map(cell => cell.trim());
    if (cells.length < 6 || !/^[A-Z]\d{1,2}$/.test(cells[1])) continue;
    const status = (cells[4].replace(/\*/g, '').match(/^[a-z]+/)?.[0]) ?? 'unknown';
    rows.set(cells[1], { id: cells[1], rule: cells[2], status });
  }
  return rows;
}
const notYetMoved = new Set(['hardcoded']);
const kept = new Set(['law', 'plumbing']);

// ---------------------------------------------------------------- what counts as hardcoding

/** Names the world owns (resources, render families, event kinds): matching on them in outcome code is a hardcoded economy. */
// The event kinds rules '3' fixed (hazards plus three opportunities) are open in rules '4', so they are world names too.
const worldNames = new Set<string>([...contracts.stocks, ...contracts.archetypes, ...contracts.hazards, 'rich_seam', 'trader', 'newcomers']);
/** Enum-like literals declared in the contracts (statuses, verbs, tiers, kinds...): comparing against these is plumbing. */
const contractLiterals = new Set([...read('packages/contracts/settlement.ts').matchAll(/'([a-z][a-z0-9_-]*)'/g)].map(match => match[1]).filter(text => !worldNames.has(text)));
const matchCalls = new Set(['includes', 'startsWith', 'endsWith', 'indexOf', 'lastIndexOf', 'search', 'match', 'matchAll', 'test']);
/** Rewriting text for display or ids (a regex or string passed to these) decides nothing. */
const rewriteCalls = new Set(['replace', 'replaceAll', 'split']);
/** An id prefix ('project:', 'once|', 'h-') checks which register an id belongs to, not what words say. */
const idPrefix = /^[a-z][a-z0-9_-]*[:|-]$/;
const formatCalls = new Set(['toFixed', 'toPrecision', 'padStart', 'padEnd', 'toString']);
const trivial = new Set(['0', '1', '0.0', '1.0']);

export type Finding = { file: string; line: number; kind: 'number' | 'regex' | 'keyword' | 'world-name'; text: string };
export function findings(file: string, source: string): Finding[] {
  const { tokens } = lex(source);
  const out: Finding[] = [];
  const typeLines = new Set<number>();
  // Type declarations and imports decide nothing.
  source.split('\n').forEach((text, index) => { if (/^\s*(export\s+)?(type|interface|import)\b/.test(text) || /^\s*export\s+\{/.test(text)) typeLines.add(index + 1); });
  const add = (token: Token, kind: Finding['kind']) => out.push({ file, line: token.line, kind, text: token.text.length > 60 ? token.text.slice(0, 57) + '...' : token.text });
  for (let k = 0; k < tokens.length; k++) {
    const token = tokens[k], previous = tokens[k - 1], next = tokens[k + 1];
    if (typeLines.has(token.line)) continue;
    if (token.kind === 'regex') { if (!(previous?.text === '(' && tokens[k - 3]?.text === '.' && rewriteCalls.has(tokens[k - 2]?.text ?? ''))) add(token, 'regex'); continue; }
    if (token.kind === 'ident' && token.text === 'RegExp' && previous?.text === 'new') { add(token, 'regex'); continue; }
    if (token.kind === 'number') {
      if (trivial.has(token.text)) continue;
      // Array index: x[2], but not an array literal [2, 3].
      if (previous?.text === '[' && next?.text === ']' && ['ident', 'punct'].includes(tokens[k - 2]?.kind ?? '') && /[\w)\]]/.test(tokens[k - 2]?.text.slice(-1) ?? '')) continue;
      // Formatting: toFixed(2), padStart(2, '0'), toString(36).
      if (previous?.text === '(' && formatCalls.has(tokens[k - 2]?.text ?? '')) continue;
      add(token, 'number'); continue;
    }
    if (token.kind === 'ident' && previous?.text === '.' && worldNames.has(token.text) && contracts.stocks.includes(token.text as never)) { add(token, 'world-name'); continue; }
    if (token.kind === 'ident' && next?.text === ':' && contracts.stocks.includes(token.text as never) && ['{', ','].includes(previous?.text ?? '')) { add(token, 'world-name'); continue; }
    if (token.kind !== 'string') continue;
    const compared = ['===', '!==', '==', '!='].includes(previous?.text ?? '') || ['===', '!==', '==', '!='].includes(next?.text ?? '') || previous?.text === 'case';
    // The literal is an argument of a text-matching call: .includes('x'), .startsWith('x'), ...
    const callee = previous?.text === '(' && tokens[k - 3]?.text === '.' ? tokens[k - 2]?.text ?? '' : '';
    // Or a member of an array literal that is matched against: ['a', 'b'].includes(x).
    let listMatched = false;
    if (['[', ','].includes(previous?.text ?? '')) {
      let depth = 0, j = k;
      for (; j < tokens.length; j++) { if (tokens[j].text === '[') depth++; if (tokens[j].text === ']') { if (depth === 0) break; depth--; } }
      listMatched = tokens[j + 1]?.text === '.' && matchCalls.has(tokens[j + 2]?.text ?? '');
    }
    const keyed = next?.text === ':' && ['{', ','].includes(previous?.text ?? '') && worldNames.has(token.text);
    if (worldNames.has(token.text) && (compared || callee || listMatched || keyed)) { add(token, 'world-name'); continue; }
    // Equality against an enum-like token is plumbing; matching words inside text is a keyword rule.
    if ((matchCalls.has(callee) || listMatched) && !contractLiterals.has(token.text) && !idPrefix.test(token.text) && token.text !== '') add(token, 'keyword');
  }
  return out;
}

/** Tag spans: a `// HARDCODED <row>` (or LAW / PLUMBING) comment covers its own line and the block below it, up to a blank line, the next tag, or a dedent. */
export type Tag = { kind: 'HARDCODED' | 'LAW' | 'PLUMBING'; rows: string[]; line: number; to: number };
export function tags(source: string): Tag[] {
  const lines = source.split('\n'), out: Tag[] = [];
  const tagOf = (text: string) => /\/\/\s*(HARDCODED|LAW|PLUMBING)\b([^\n]*)/.exec(text);
  lines.forEach((text, index) => {
    const match = tagOf(text);
    if (!match) return;
    const rows = [...match[2].split(/->|:|\(/)[0].matchAll(/\b([A-Z]\d{1,2})\b/g)].map(item => item[1]);
    const indent = /^\s*/.exec(text)![0].length, codeOnLine = !/^\s*\/\//.test(text);
    let to = index + 1;
    if (!codeOnLine) for (let j = index + 1; j < lines.length; j++) {
      const next = lines[j];
      if (!next.trim() || (tagOf(next) && /^\s*\/\//.test(next)) || (/^\s*/.exec(next)![0].length < indent && !/^\s*[)}\]]/.test(next))) break;
      to = j + 1;
    }
    out.push({ kind: match[1] as Tag['kind'], rows, line: index + 1, to });
  });
  return out;
}

export function trackerReport() {
  const rows = inventory();
  const report = { untagged: [] as Finding[], tagged: new Map<string, Finding[]>(), staleTags: [] as string[], unknownRows: [] as string[], files: [] as string[] };
  for (const file of outcomeFiles) {
    if (!existsSync(new URL(file, root))) continue;
    report.files.push(file);
    const source = read(file), spans = tags(source);
    for (const tag of spans) for (const row of tag.rows) {
      const entry = rows.get(row);
      if (!entry) report.unknownRows.push(file + ':' + tag.line + ' ' + tag.kind + ' ' + row);
      else if (tag.kind === 'HARDCODED' && !notYetMoved.has(entry.status)) report.staleTags.push(file + ':' + tag.line + ' HARDCODED ' + row + ' but the inventory says ' + entry.status);
    }
    for (const finding of findings(file, source)) {
      const cover = spans.find(tag => finding.line >= tag.line && finding.line <= tag.to && tag.rows.some(row => {
        const entry = rows.get(row);
        return !!entry && (tag.kind === 'HARDCODED' ? notYetMoved.has(entry.status) : kept.has(entry.status) || entry.status === 'hardcoded');
      }));
      if (!cover) { report.untagged.push(finding); continue; }
      const key = cover.kind + ' ' + cover.rows.join('/');
      report.tagged.set(key, [...(report.tagged.get(key) ?? []), finding]);
    }
  }
  return { ...report, rows };
}
function printTracker(report: ReturnType<typeof trackerReport>) {
  const byStatus = new Map<string, string[]>();
  for (const row of report.rows.values()) byStatus.set(row.status, [...(byStatus.get(row.status) ?? []), row.id]);
  const lines = ['Hardcoded-rules tracker (docs/hardcoded-rules.md):'];
  for (const [status, ids] of [...byStatus].sort()) lines.push('  ' + status.padEnd(10) + ids.length + '  ' + ids.join(' '));
  lines.push('Tagged literals still in outcome code (allowed while the row is not yet moved):');
  for (const [key, items] of [...report.tagged].sort()) lines.push('  ' + key.padEnd(22) + items.length + '  e.g. ' + items[0].file.replace('packages/sim/', '') + ':' + items[0].line + ' ' + items[0].text);
  lines.push('Untagged outcome literals (must move to settlement-laws.ts, the codex or profile data): ' + report.untagged.length);
  const byFile = new Map<string, Finding[]>();
  for (const item of report.untagged) byFile.set(item.file, [...(byFile.get(item.file) ?? []), item]);
  for (const [file, items] of byFile) {
    lines.push('  ' + file + ': ' + items.length);
    for (const item of items.slice(0, 12)) lines.push('    ' + item.line + ' ' + item.kind + ' ' + item.text);
    if (items.length > 12) lines.push('    ... ' + (items.length - 12) + ' more');
  }
  if (report.staleTags.length) lines.push('Stale tags:', ...report.staleTags.map(item => '  ' + item));
  if (report.unknownRows.length) lines.push('Tags naming rows not in the inventory:', ...report.unknownRows.map(item => '  ' + item));
  return lines.join('\n');
}

test('hardcode tracker: no numeric, regex or keyword-matching literal decides an outcome outside settlement-laws.ts', () => {
  const report = trackerReport();
  console.log(printTracker(report));
  assert.ok(report.files.length >= 5, 'scanned ' + report.files.join(', '));
  assert.deepEqual(report.unknownRows, [], 'every tag names an inventory row');
  assert.deepEqual(report.staleTags, [], 'a HARDCODED tag on a row the inventory says moved or removed is stale: delete the code or fix the row');
  assert.equal(report.untagged.length, 0, report.untagged.length + ' untagged outcome literals (see the tracker above)');
});

test('the tracker itself catches literals, regexes and keyword matches, and honours tags only for unmoved rows', () => {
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
  ].join('\n');
  const found = findings('x.ts', source);
  const lines = (kind: Finding['kind']) => found.filter(item => item.kind === kind).map(item => item.line);
  assert.deepEqual(lines('number'), [1, 9, 9, 11]);
  assert.deepEqual(lines('regex'), [3]);
  assert.deepEqual(lines('keyword'), [4]);
  assert.deepEqual(lines('world-name'), [2, 5, 5]);
  const span = tags(source)[0];
  assert.deepEqual([span.kind, span.rows, span.line, span.to], ['HARDCODED', ['E2'], 8, 9]);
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
