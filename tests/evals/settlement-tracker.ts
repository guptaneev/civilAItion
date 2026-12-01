import { existsSync, readdirSync, readFileSync } from 'node:fs';
import * as contracts from '../../packages/contracts/settlement.ts';
import { lex } from './settlement-lint.ts';
import type { Token } from './settlement-lint.ts';
import { allowed } from './settlement-branch-allow.ts';
import type { Allow } from './settlement-branch-allow.ts';

// Stream G (wave 2, M1): the hardcoded-rules tracker. Two audits over every file that decides or shapes an outcome:
//
// 1. Literals: a numeric literal, a regex literal or a keyword match (`.includes('x')`, `['a', 'b'].includes(x)`, any
//    string a text-matching call receives, contract enum strings included) decides an outcome. Each must sit under a
//    `// LAW|PLUMBING|HARDCODED <row>` tag naming an inventory row whose status agrees, or be listed in the allow-list.
// 2. Structure: every branch (`if`, `while`, `switch`/`case`, a ternary, a filter/find/some/every predicate) whose
//    condition reads a verb, a thread tier, a status, an archetype or render family, a seat (seat ids, holders, heirs,
//    voices) or a role. Code structure decides outcomes too (the wave-1 tracker said "0 hardcoded" while the decision
//    procedure lived in such branches). Each must be covered by an inventory row (a tag, or an allow-list entry with a
//    row) or be listed as pure plumbing in the allow-list with a reason.
//
// A tag covers ONE statement: the tag's own line when it has code, else the next statement (to the line where its
// brackets close). A statement that opens a block (`function f() {`, `if (x) {`) is covered only up to that `{`.

const root = new URL('../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

// ---------------------------------------------------------------- what is scanned

/** Files the engine runs to decide outcomes, or that shape what a model sees (views, profiles, provider, scenarios). */
export function scannedFiles() {
  const sim = readdirSync(new URL('packages/sim/', root)).filter(name => /^settlement-.*\.ts$|^settlement\.ts$/.test(name)).sort().map(name => 'packages/sim/' + name);
  return [...sim, 'packages/contracts/settlement.ts', 'packages/agency/provider.ts', 'packages/scenarios/settlement-scenarios.ts'].filter(path => existsSync(new URL(path, root)));
}
/**
 * Files exempt as a whole, with the reason. The laws file is the home of every Law and Plumbing constant (each is
 * checked for a row and a reason by the third tracker test). Read-side modules never write run state.
 */
export const wholeFiles: Record<string, string> = {
  'packages/sim/settlement-laws.ts': 'the home of Law and Plumbing rows: each export is checked for a row id and a reason',
  'packages/sim/settlement-beats.ts': 'read-side: story beats are detected after the fact and never stored or shown to a model (import-graph test)',
  'packages/sim/settlement-beats-read.ts': 'read-side: beat lookups for the viewer routes',
  'packages/sim/settlement-read.ts': 'read-side: viewer read routes; never writes run state',
  'packages/sim/settlement-history.ts': 'read-side: viewer history summaries; never writes run state',
  'packages/sim/settlement-words.ts': 'read-side: plain-English wording of records for visitors; no engine decision reads it',
};

// ---------------------------------------------------------------- the inventory (docs/hardcoded-rules.md)

export type Row = { id: string; rule: string; status: string; fallback: boolean; cell: string };
export function inventory(): Map<string, Row> {
  const rows = new Map<string, Row>();
  for (const line of read('docs/hardcoded-rules.md').split('\n')) {
    const cells = line.split('|').map(cell => cell.trim());
    if (cells.length < 6 || !/^[A-Z]\d{1,2}$/.test(cells[1])) continue;
    const cell = cells[4].replace(/\*/g, '');
    const status = cell.match(/^[a-z]+/)?.[0] ?? 'unknown';
    rows.set(cells[1], { id: cells[1], rule: cells[2], status, fallback: status === 'law' && /^law \(fallback/.test(cell), cell });
  }
  return rows;
}
const notYetMoved = new Set(['hardcoded']);
/** `data`: starting conditions the person creating a run chooses (starter scenarios); the engine decides nothing with them. */
const kept = new Set(['law', 'plumbing', 'data']);
/** A row may cover code when it is kept on purpose (law, plumbing) or still waiting to move (hardcoded). */
const covers = (row: Row | undefined) => !!row && (kept.has(row.status) || notYetMoved.has(row.status));

// ---------------------------------------------------------------- literal audit

/** Names the world owns (resources, render families, event kinds): matching on them in outcome code is a hardcoded economy. */
const worldNames = new Set<string>([...contracts.stocks, ...contracts.archetypes, ...contracts.hazards, 'rich_seam', 'trader', 'newcomers']);
const matchCalls = new Set(['includes', 'startsWith', 'endsWith', 'indexOf', 'lastIndexOf', 'search', 'match', 'matchAll', 'test']);
/** Rewriting text for display or ids (a regex or string passed to these) decides nothing. */
const rewriteCalls = new Set(['replace', 'replaceAll', 'split']);
/** An id prefix ('project:', 'once|', 'h-') checks which register an id belongs to, not what words say. */
const idPrefix = /^[a-z][a-z0-9_-]*[:|-]$/;
const formatCalls = new Set(['toFixed', 'toPrecision', 'padStart', 'padEnd', 'toString']);
/** Schema bounds in zod calls are input validation (plumbing): `.max(300)`, `.min(1)`, `.length(2)`. */
const schemaCalls = new Set(['max', 'min', 'length', 'int', 'multipleOf', 'gte', 'lte', 'gt', 'lt', 'step']);
/** Contract helpers that build a bounded zod schema: `amountsSchema(60)`, `shortText(40)`. */
const schemaHelpers = new Set(['amountsSchema', 'shortText', 'sourcedText', 'boundedText']);
const trivial = new Set(['0', '1', '0.0', '1.0', '-1']);

export type Finding = { file: string; line: number; kind: 'number' | 'regex' | 'keyword' | 'world-name'; text: string };
const typeLine = (text: string) => /^\s*(export\s+)?(type|interface|import|declare)\b/.test(text) || /^\s*export\s+\{/.test(text) || /^\s*\|/.test(text);
export function findings(file: string, source: string): Finding[] {
  const { tokens } = lex(source);
  const out: Finding[] = [];
  const typeLines = new Set<number>();
  // Type declarations and imports decide nothing (a multi-line type alias runs to its closing `;`).
  const lines = source.split('\n');
  for (let index = 0; index < lines.length; index++) {
    if (!typeLine(lines[index])) continue;
    typeLines.add(index + 1);
    if (/^\s*(export\s+)?type\b/.test(lines[index])) { let j = index; while (j < lines.length && !/;\s*(\/\/.*)?$/.test(lines[j])) typeLines.add(++j + 1); }
  }
  const add = (token: Token, kind: Finding['kind']) => out.push({ file, line: token.line, kind, text: token.text.length > 60 ? token.text.slice(0, 57) + '...' : token.text });
  for (let k = 0; k < tokens.length; k++) {
    const token = tokens[k], previous = tokens[k - 1], next = tokens[k + 1];
    if (typeLines.has(token.line)) continue;
    if (token.kind === 'regex') { if (!(previous?.text === '(' && tokens[k - 3]?.text === '.' && rewriteCalls.has(tokens[k - 2]?.text ?? ''))) add(token, 'regex'); continue; }
    if (token.kind === 'ident' && token.text === 'RegExp' && previous?.text === 'new') { add(token, 'regex'); continue; }
    if (token.kind === 'number') {
      const signed = previous?.text === '-' && !['ident', 'number'].includes(tokens[k - 2]?.kind ?? '') && ![')', ']'].includes(tokens[k - 2]?.text ?? '') ? '-' + token.text : token.text;
      if (trivial.has(signed)) continue;
      // Array index: x[2], but not an array literal [2, 3].
      if (previous?.text === '[' && next?.text === ']' && ['ident', 'punct'].includes(tokens[k - 2]?.kind ?? '') && /[\w)\]]/.test(tokens[k - 2]?.text.slice(-1) ?? '')) continue;
      // Formatting and schema bounds: toFixed(2), padStart(2, '0'), z.string().max(300).
      if ((previous?.text === '(' || previous?.text === ',') && tokens[k - (previous?.text === '(' ? 3 : 5)]?.text === '.' && formatCalls.has(tokens[k - (previous?.text === '(' ? 2 : 4)]?.text ?? '')) continue;
      const open = previous?.text === '-' ? k - 2 : k - 1;
      if (tokens[open]?.text === '(' && ((tokens[open - 2]?.text === '.' && schemaCalls.has(tokens[open - 1]?.text ?? '')) || schemaHelpers.has(tokens[open - 1]?.text ?? ''))) continue;
      add(token, 'number'); continue;
    }
    if (token.kind === 'ident' && previous?.text === '.' && worldNames.has(token.text) && contracts.stocks.includes(token.text as never)) { add(token, 'world-name'); continue; }
    if (token.kind === 'ident' && next?.text === ':' && contracts.stocks.includes(token.text as never) && ['{', ','].includes(previous?.text ?? '')) { add(token, 'world-name'); continue; }
    if (token.kind !== 'string') continue;
    const compared = ['===', '!==', '==', '!='].includes(previous?.text ?? '') || ['===', '!==', '==', '!='].includes(next?.text ?? '') || previous?.text === 'case';
    const callee = previous?.text === '(' && tokens[k - 3]?.text === '.' ? tokens[k - 2]?.text ?? '' : '';
    let listMatched = false;
    if (['[', ','].includes(previous?.text ?? '')) {
      let depth = 0, j = k;
      for (; j < tokens.length; j++) { if (tokens[j].text === '[') depth++; if (tokens[j].text === ']') { if (depth === 0) break; depth--; } }
      listMatched = tokens[j + 1]?.text === '.' && matchCalls.has(tokens[j + 2]?.text ?? '');
    }
    const keyed = next?.text === ':' && ['{', ','].includes(previous?.text ?? '') && worldNames.has(token.text);
    if (worldNames.has(token.text) && (compared || callee || listMatched || keyed)) { add(token, 'world-name'); continue; }
    // Wave 2: contract enum strings are no longer exempt. A string a text-matching call receives is a keyword rule,
    // whatever its source; equality against an enum is a branch, and the structural audit lists it.
    if ((matchCalls.has(callee) || listMatched) && !idPrefix.test(token.text) && token.text !== '') add(token, 'keyword');
  }
  return out;
}

// ---------------------------------------------------------------- tags: one statement each

export type Tag = { kind: 'HARDCODED' | 'LAW' | 'PLUMBING'; rows: string[]; line: number; to: number };
export function tags(source: string): Tag[] {
  const lines = source.split('\n'), out: Tag[] = [];
  const tagOf = (text: string) => /\/\/\s*(HARDCODED|LAW|PLUMBING)\b([^\n]*)/.exec(text);
  const { tokens } = lex(source);
  const byLine = new Map<number, Token[]>();
  for (const token of tokens) byLine.set(token.line, [...(byLine.get(token.line) ?? []), token]);
  lines.forEach((text, index) => {
    const match = tagOf(text);
    if (!match) return;
    const rows = [...match[2].split(/->|:|\(/)[0].matchAll(/\b([A-Z]\d{1,2})\b/g)].map(item => item[1]);
    const codeOnLine = !/^\s*\/\//.test(text);
    let from = index + 1;
    if (!codeOnLine) {
      // Skip the rest of a comment block, then cover the next statement.
      let j = index + 1;
      while (j < lines.length && /^\s*\/\//.test(lines[j]) && !tagOf(lines[j])) j++;
      if (j >= lines.length || !lines[j].trim() || tagOf(lines[j])) { out.push({ kind: match[1] as Tag['kind'], rows, line: index + 1, to: index + 1 }); return; }
      from = j + 1;
    }
    let depth = 0, to = from;
    for (let line = from; line <= lines.length; line++) {
      const items = byLine.get(line) ?? [];
      let opened = false;
      for (const token of items) {
        if (['(', '[', '{', '${'].includes(token.text)) depth++;
        else if ([')', ']', '}'].includes(token.text)) depth--;
      }
      const last = items.at(-1);
      if (last?.text === '{' && depth > 0) opened = true;
      to = line;
      if (opened) break;
      // A statement ends where its brackets close, unless the next line continues the expression.
      if (depth <= 0 && !/^\s*(?:[?:.+\-*/,)\]}]|&&|\|\||\?\?)/.test(lines[line] ?? '')) break;
    }
    out.push({ kind: match[1] as Tag['kind'], rows, line: index + 1, to });
  });
  return out;
}

// ---------------------------------------------------------------- structural audit

export type BranchCategory = 'verb' | 'tier' | 'status' | 'family' | 'seat' | 'role';
export type Branch = { file: string; line: number; construct: 'if' | 'while' | 'case' | 'ternary' | 'predicate'; categories: BranchCategory[]; text: string };
const literalCategory = new Map<string, BranchCategory>();
for (const verb of contracts.verbs) literalCategory.set(verb, 'verb');
for (const tier of contracts.tiers) literalCategory.set(tier, 'tier');
for (const status of [...contracts.placeStatuses, 'open', 'agreed', 'refused', 'parked', 'awaiting_ruling', 'infeasible', 'stalled', 'succeeded', 'partial', 'failed', 'pending', 'accepted', 'rejected', 'superseded'])
  if (!literalCategory.has(status)) literalCategory.set(status, 'status');
for (const family of contracts.archetypes) if (!literalCategory.has(family)) literalCategory.set(family, 'family');
const propCategory: Record<string, BranchCategory> = { verb: 'verb', tier: 'tier', status: 'status', archetype: 'family', renderFamily: 'family', family: 'family',
  seat: 'seat', seats: 'seat', heir: 'seat', holder: 'seat', roles: 'role', role: 'role' };
/** Helpers whose answer is the decision procedure itself (who holds a voice, who must consent). */
const seatCalls = new Set(['seatHolderOf', 'seatHolders', 'seatOrder', 'voiceOf', 'voiceFor', 'mustConsent', 'decides', 'canInitiate', 'isSeatHolder', 'mayInitiate']);
const predicateCalls = new Set(['filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'some', 'every']);

function categoriesOf(tokens: Token[]): BranchCategory[] {
  const out = new Set<BranchCategory>();
  tokens.forEach((token, index) => {
    if (token.kind === 'string') { const category = literalCategory.get(token.text) ?? (/^seat-\d+$/.test(token.text) ? 'seat' : undefined); if (category) out.add(category); }
    if (token.kind === 'ident' && (tokens[index - 1]?.text === '.' || tokens[index - 1]?.text === '?.') && Object.hasOwn(propCategory, token.text)) out.add(propCategory[token.text]);
    if (token.kind === 'ident' && seatCalls.has(token.text) && tokens[index + 1]?.text === '(') out.add('seat');
  });
  return [...out].sort();
}
/** Index of the token closing the bracket opened at `open`. */
function closing(tokens: Token[], open: number) {
  let depth = 0;
  for (let k = open; k < tokens.length; k++) {
    if (['(', '[', '{'].includes(tokens[k].text)) depth++;
    else if ([')', ']', '}'].includes(tokens[k].text)) { depth--; if (depth === 0) return k; }
  }
  return tokens.length - 1;
}
export function branches(file: string, source: string): Branch[] {
  const { tokens } = lex(source);
  const lines = source.split('\n');
  const typeLines = new Set<number>();
  lines.forEach((text, index) => { if (typeLine(text)) typeLines.add(index + 1); });
  const out: Branch[] = [];
  const add = (construct: Branch['construct'], at: Token, condition: Token[]) => {
    if (typeLines.has(at.line)) return;
    const categories = categoriesOf(condition);
    if (categories.length) out.push({ file, line: at.line, construct, categories, text: lines[at.line - 1].trim().slice(0, 160) });
  };
  const switches: { end: number; subject: Token[] }[] = [];
  for (let k = 0; k < tokens.length; k++) {
    const token = tokens[k];
    while (switches.length && k > switches.at(-1)!.end) switches.pop();
    if (token.kind === 'ident' && (token.text === 'if' || token.text === 'while') && tokens[k + 1]?.text === '(') {
      add(token.text, token, tokens.slice(k + 2, closing(tokens, k + 1)));
    } else if (token.kind === 'ident' && token.text === 'switch' && tokens[k + 1]?.text === '(') {
      const end = closing(tokens, k + 1), body = tokens[end + 1]?.text === '{' ? closing(tokens, end + 1) : end;
      switches.push({ end: body, subject: tokens.slice(k + 2, end) });
    } else if (token.kind === 'ident' && token.text === 'case' && switches.length) {
      let j = k + 1; while (j < tokens.length && tokens[j].text !== ':') j++;
      add('case', token, [...switches.at(-1)!.subject, ...tokens.slice(k + 1, j)]);
    } else if (token.kind === 'punct' && token.text === '?') {
      // Walk back to the start of the ternary's condition.
      const condition: Token[] = [];
      let depth = 0;
      for (let j = k - 1; j >= 0; j--) {
        const item = tokens[j];
        if ([')', ']', '}'].includes(item.text)) depth++;
        else if (['(', '[', '{'].includes(item.text)) { if (depth === 0) break; depth--; }
        else if (depth === 0 && [',', '=', '=>', ';', ':', '?', '+=', '-='].includes(item.text)) break;
        else if (depth === 0 && item.kind === 'ident' && ['return', 'case', 'const', 'let'].includes(item.text)) break;
        condition.unshift(item);
      }
      add('ternary', token, condition);
    } else if (token.kind === 'ident' && predicateCalls.has(token.text) && (tokens[k - 1]?.text === '.' || tokens[k - 1]?.text === '?.') && tokens[k + 1]?.text === '(') {
      add('predicate', token, tokens.slice(k + 2, closing(tokens, k + 1)));
    }
  }
  return out;
}

// ---------------------------------------------------------------- the report

export type Coverage = { by: 'tag' | 'allow-row' | 'allow-plumbing' | 'whole-file'; row?: string; reason?: string };
const short = (file: string) => file.replace(/^packages\//, '');
/** The lines of the whole statement that starts on the first line containing `text` (to where its brackets close). */
function statementLines(source: string, text: string): [number, number] | null {
  const lines = source.split('\n'), start = lines.findIndex(line => line.includes(text));
  if (start < 0) return null;
  const { tokens } = lex(lines.slice(start).join('\n'));
  let depth = 0, end = 1;
  const continues = new Set(['.', '?.', ')', ']', ',', '?', ':', '&&', '||', '??', ';', '+', '-', '*', '/', '=>', 'as', 'satisfies', '>', '=', '|', '&', '>=']);
  for (let k = 0; k < tokens.length; k++) {
    const token = tokens[k];
    if (['(', '[', '{'].includes(token.text)) depth++;
    else if ([')', ']', '}'].includes(token.text)) {
      depth--;
      if (depth === 0) { end = token.line; if (token.text === '}' && !continues.has(tokens[k + 1]?.text ?? '')) break; }
    }
    else if (depth === 0 && token.text === ';') { end = token.line; break; }
    if (depth < 0) break;
  }
  return [start + 1, start + end];
}
function allowFor(entries: Allow[], file: string, source: string, line: number, kind: 'branch' | 'literal') {
  const text = source.split('\n')[line - 1] ?? '';
  return entries.find(entry => {
    if (!(file === entry.file || file.endsWith('/' + entry.file)) || (entry.kind ?? 'any') === (kind === 'branch' ? 'literal' : 'branch')) return false;
    if (entry.within) { const span = statementLines(source, entry.within); return !!span && line >= span[0] && line <= span[1]; }
    return !!entry.match && text.includes(entry.match);
  });
}
export function trackerReport(allow: Allow[] = allowed) {
  const rows = inventory();
  const report = {
    files: [] as string[], untagged: [] as Finding[], tagged: new Map<string, Finding[]>(),
    branches: [] as (Branch & { coverage: Coverage | null })[],
    staleTags: [] as string[], unknownRows: [] as string[], mismatchedTags: [] as string[], allowProblems: [] as string[], unusedAllow: [] as Allow[],
  };
  const used = new Set<Allow>();
  for (const file of scannedFiles()) {
    report.files.push(file);
    const source = read(file), spans = tags(source);
    const whole = wholeFiles[file];
    for (const tag of spans) for (const row of tag.rows) {
      const entry = rows.get(row);
      if (!entry) report.unknownRows.push(short(file) + ':' + tag.line + ' ' + tag.kind + ' ' + row);
      else if (tag.kind === 'HARDCODED' && !notYetMoved.has(entry.status)) report.staleTags.push(short(file) + ':' + tag.line + ' HARDCODED ' + row + ' but the inventory says ' + entry.status);
      else if (tag.kind !== 'HARDCODED' && !covers(entry)) report.mismatchedTags.push(short(file) + ':' + tag.line + ' ' + tag.kind + ' ' + row + ' but the inventory says "' + entry.status + '": code still holds a default, so the row is law (fallback)');
    }
    const tagFor = (line: number) => spans.find(tag => line >= tag.line && line <= tag.to && tag.rows.some(row => tag.kind === 'HARDCODED' ? notYetMoved.has(rows.get(row)?.status ?? '') : covers(rows.get(row))));
    const viaAllow = (line: number, kind: 'branch' | 'literal'): Coverage | null => {
      const entry = allowFor(allow, file, source, line, kind);
      if (!entry) return null;
      used.add(entry);
      if (entry.row) {
        const row = rows.get(entry.row);
        if (!covers(row)) { report.allowProblems.push(entry.file + ' "' + (entry.match ?? entry.within) + '": row ' + entry.row + ' is ' + (row?.status ?? 'not in the inventory')); return null; }
        return { by: 'allow-row', row: entry.row, reason: entry.reason };
      }
      return { by: 'allow-plumbing', reason: entry.reason };
    };
    if (!whole) for (const finding of findings(file, source)) {
      const tag = tagFor(finding.line);
      if (tag) { const key = tag.kind + ' ' + tag.rows.join('/'); report.tagged.set(key, [...(report.tagged.get(key) ?? []), finding]); continue; }
      const allowance = viaAllow(finding.line, 'literal');
      if (allowance) { const key = allowance.row ? 'ALLOW ' + allowance.row : 'ALLOW plumbing'; report.tagged.set(key, [...(report.tagged.get(key) ?? []), finding]); continue; }
      report.untagged.push(finding);
    }
    for (const branch of branches(file, source)) {
      if (whole) { report.branches.push({ ...branch, coverage: { by: 'whole-file', reason: whole } }); continue; }
      const tag = tagFor(branch.line);
      const coverage: Coverage | null = tag ? { by: 'tag', row: tag.rows.find(row => covers(rows.get(row))) ?? tag.rows[0] } : viaAllow(branch.line, 'branch');
      report.branches.push({ ...branch, coverage });
    }
  }
  report.unusedAllow = allow.filter(entry => !used.has(entry));
  for (const entry of allow) {
    if (entry.reason.trim().length < 12) report.allowProblems.push(entry.file + ' "' + (entry.match ?? entry.within) + '": no reason');
    if (entry.row && !rows.has(entry.row)) report.allowProblems.push(entry.file + ' "' + (entry.match ?? entry.within) + '": row ' + entry.row + ' is not in the inventory');
  }
  return { ...report, rows };
}

export function tally(report: ReturnType<typeof trackerReport>) {
  const byStatus: Record<string, string[]> = {};
  for (const row of report.rows.values()) { const key = row.fallback ? 'law (fallback)' : row.status; (byStatus[key] ??= []).push(row.id); }
  const outcome = report.branches.filter(item => item.coverage?.by !== 'whole-file');
  const byRow: Record<string, number> = {};
  for (const item of outcome) if (item.coverage?.row) byRow[item.coverage.row] = (byRow[item.coverage.row] ?? 0) + 1;
  const byCategory: Record<string, { total: number; uncovered: number }> = {};
  for (const item of outcome) for (const category of item.categories) { const entry = byCategory[category] ??= { total: 0, uncovered: 0 }; entry.total++; if (!item.coverage) entry.uncovered++; }
  return {
    rows: Object.fromEntries(Object.entries(byStatus).sort().map(([status, ids]) => [status, ids.length])),
    branches: { outcome: outcome.length, byRow: outcome.filter(item => item.coverage?.row).length, plumbing: outcome.filter(item => item.coverage?.by === 'allow-plumbing').length,
      uncovered: outcome.filter(item => !item.coverage).length, readSide: report.branches.length - outcome.length },
    branchesPerRow: byRow, byCategory,
    literals: { covered: [...report.tagged.values()].reduce((sum, list) => sum + list.length, 0), uncovered: report.untagged.length },
  };
}

export function printTracker(report: ReturnType<typeof trackerReport>) {
  const lines = ['Hardcoded-rules tracker (docs/hardcoded-rules.md), files scanned: ' + report.files.length];
  const byStatus = new Map<string, string[]>();
  for (const row of report.rows.values()) { const key = row.fallback ? 'law (fallback)' : row.status; byStatus.set(key, [...(byStatus.get(key) ?? []), row.id]); }
  for (const [status, ids] of [...byStatus].sort()) lines.push('  ' + status.padEnd(15) + String(ids.length).padStart(3) + '  ' + ids.join(' '));
  const t = tally(report);
  lines.push('Structural branches over verbs, tiers, statuses, families, seats and roles in outcome code: ' + t.branches.outcome
    + ' (covered by an inventory row ' + t.branches.byRow + ', pure plumbing ' + t.branches.plumbing + ', UNCOVERED ' + t.branches.uncovered + '; read-side files ' + t.branches.readSide + ', not counted)');
  lines.push('  by category: ' + Object.entries(t.byCategory).sort().map(([category, item]) => category + ' ' + item.total + (item.uncovered ? ' (' + item.uncovered + ' uncovered)' : '')).join(', '));
  lines.push('  by row: ' + Object.entries(t.branchesPerRow).sort((a, b) => b[1] - a[1]).map(([row, count]) => row + ' ' + count).join(', '));
  const uncovered = report.branches.filter(item => !item.coverage);
  for (const item of uncovered.slice(0, 60)) lines.push('    UNCOVERED ' + short(item.file) + ':' + item.line + ' ' + item.construct + ' [' + item.categories.join(',') + '] ' + item.text);
  if (uncovered.length > 60) lines.push('    ... ' + (uncovered.length - 60) + ' more');
  lines.push('Literals covered by a tag or the allow-list: ' + t.literals.covered);
  for (const [key, items] of [...report.tagged].sort()) lines.push('  ' + key.padEnd(22) + String(items.length).padStart(3) + '  e.g. ' + short(items[0].file) + ':' + items[0].line + ' ' + items[0].text);
  lines.push('Untagged outcome literals (must move to settlement-laws.ts, the codex or profile data, or be listed): ' + report.untagged.length);
  const byFile = new Map<string, Finding[]>();
  for (const item of report.untagged) byFile.set(item.file, [...(byFile.get(item.file) ?? []), item]);
  for (const [file, items] of byFile) {
    lines.push('  ' + short(file) + ': ' + items.length);
    for (const item of items.slice(0, 15)) lines.push('    ' + item.line + ' ' + item.kind + ' ' + item.text);
    if (items.length > 15) lines.push('    ... ' + (items.length - 15) + ' more');
  }
  if (report.mismatchedTags.length) lines.push('Tags whose row is not law/plumbing (reclassify the row):', ...report.mismatchedTags.map(item => '  ' + item));
  if (report.staleTags.length) lines.push('Stale tags:', ...report.staleTags.map(item => '  ' + item));
  if (report.unknownRows.length) lines.push('Tags naming rows not in the inventory:', ...report.unknownRows.map(item => '  ' + item));
  if (report.allowProblems.length) lines.push('Allow-list problems:', ...report.allowProblems.map(item => '  ' + item));
  if (report.unusedAllow.length) lines.push('Allow-list entries matching nothing (stale after an edit?): ' + report.unusedAllow.length, ...report.unusedAllow.slice(0, 20).map(item => '  ' + item.file + ' "' + (item.match ?? item.within) + '"'));
  return lines.join('\n');
}
