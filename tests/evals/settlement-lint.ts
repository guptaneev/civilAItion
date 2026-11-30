// Stream G: a small TypeScript lexer shared by the hardcode tracker and the prompt-object check (tests only).

export type Token = { kind: 'number' | 'string' | 'template' | 'regex' | 'ident' | 'punct'; text: string; line: number };
const regexAfter = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^', '=>', '&&', '||', '??', '===', '!==', '==', '!=', 'return', 'typeof', 'case', 'in', 'of', 'void', 'delete', 'new', 'throw']);
export function lex(source: string): { tokens: Token[]; comments: { line: number; text: string }[] } {
  const tokens: Token[] = [], comments: { line: number; text: string }[] = [];
  let i = 0, line = 1;
  const last = () => { for (let k = tokens.length - 1; k >= 0; k--) return tokens[k]; return undefined; };
  while (i < source.length) {
    const c = source[i];
    if (c === '\n') { line++; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (source.startsWith('//', i)) { const end = source.indexOf('\n', i); const text = source.slice(i, end < 0 ? undefined : end); comments.push({ line, text }); i = end < 0 ? source.length : end; continue; }
    if (source.startsWith('/*', i)) { const end = source.indexOf('*/', i + 2); const text = source.slice(i, end + 2); comments.push({ line, text }); line += text.split('\n').length - 1; i = end + 2; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1; while (j < source.length && source[j] !== c) { if (source[j] === '\\') j++; j++; }
      tokens.push({ kind: 'string', text: source.slice(i + 1, j), line }); i = j + 1; continue;
    }
    if (c === '`') {
      // Template literal: skip the text, but lex the code inside ${ } (numbers there still count).
      let j = i + 1, text = '';
      while (j < source.length && source[j] !== '`') {
        if (source[j] === '\\') { j += 2; continue; }
        if (source.startsWith('${', j)) {
          let depth = 1, k = j + 2;
          while (k < source.length && depth) { if (source[k] === '{') depth++; else if (source[k] === '}') depth--; k++; }
          const inner = lex(source.slice(j + 2, k - 1));
          for (const token of inner.tokens) tokens.push({ ...token, line: line + token.line - 1 });
          j = k; continue;
        }
        if (source[j] === '\n') line++;
        text += source[j]; j++;
      }
      tokens.push({ kind: 'template', text, line }); i = j + 1; continue;
    }
    if (c === '/') {
      const previous = last();
      if (!previous || (previous.kind === 'punct' && regexAfter.has(previous.text)) || (previous.kind === 'ident' && regexAfter.has(previous.text))) {
        let j = i + 1, inClass = false;
        while (j < source.length && (inClass || source[j] !== '/')) { if (source[j] === '\\') j++; else if (source[j] === '[') inClass = true; else if (source[j] === ']') inClass = false; j++; }
        j++; while (/[a-z]/i.test(source[j] ?? '')) j++;
        tokens.push({ kind: 'regex', text: source.slice(i, j), line }); i = j; continue;
      }
    }
    const number = /^(?:0[xX][0-9a-fA-F_]+|(?:\d[\d_]*\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)n?/.exec(source.slice(i, i + 40));
    if (number && (/\d/.test(c) || (c === '.' && /\d/.test(source[i + 1] ?? '')))) { tokens.push({ kind: 'number', text: number[0], line }); i += number[0].length; continue; }
    const ident = /^[A-Za-z_$][\w$]*/.exec(source.slice(i, i + 80));
    if (ident) { tokens.push({ kind: 'ident', text: ident[0], line }); i += ident[0].length; continue; }
    const punct = /^(?:===|!==|\.\.\.|=>|&&|\|\||\?\?|==|!=|<=|>=|\?\.|[^\s])/.exec(source.slice(i, i + 3))!;
    tokens.push({ kind: 'punct', text: punct[0], line }); i += punct[0].length;
  }
  return { tokens, comments };
}


// ---------------------------------------------------------------- example objects in text a model sees

/** Abstract nouns that may follow "build a" without being an example object ("build a life together"). */
const abstract = new Set(['life', 'future', 'society', 'settlement', 'community', 'consensus', 'case', 'record', 'history', 'name', 'reputation', 'way', 'world', 'living', 'plan', 'decision', 'choice',
  // Social acts, not objects: forming a household or opening a thread anchors nothing physical.
  'household', 'family', 'initiative', 'thread', 'conversation', 'agreement', 'rule', 'custom', 'role', 'partnership']);
const modifiers = new Set(['new', 'second', 'another', 'big', 'bigger', 'small', 'smaller', 'large', 'shared', 'common', 'own']);
const makeVerbs = 'build|make|raise|dig|plant|erect|construct|craft|put up|set up|found|open|start|establish';
/**
 * Concrete objects in example position: "build a granary", "e.g. …", "such as …", "for example …", a quoted action
 * ("repair the mill"), or a parenthesised menu of three or more actions. Returns each offending phrase.
 */
export function exampleObjects(text: string, verbs: readonly string[]): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(new RegExp('\\b(?:' + makeVerbs + ')\\s+(?:a|an|the|some|another|one)\\s+([a-z][a-z-]*)(?:\\s+([a-z][a-z-]*))?', 'gi'))) {
    const head = (modifiers.has(match[1].toLowerCase()) ? match[2] ?? '' : match[1]).toLowerCase();
    if (head && !abstract.has(head)) out.push(match[0]);
  }
  for (const match of text.matchAll(/\b(?:e\.g\.|i\.e\.|such as|for example|for instance|like a|like an)\s*[^.;)\n]{0,60}/gi)) out.push(match[0].trim());
  const verbWords = new Set(verbs.flatMap(verb => verb.split('_')).filter(word => word.length > 2).concat(makeVerbs.split('|')));
  for (const match of text.matchAll(/["“‘']([^"”’'\n]{3,80})["”’']/g)) {
    const first = match[1].trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    if (verbWords.has(first) && match[1].trim().split(/\s+/).length > 1) out.push(match[0]);
  }
  for (const match of text.matchAll(/\(([^()]{0,200})\)/g)) {
    const items = match[1].split(',').map(item => item.trim().split(/\s+/)[0]?.toLowerCase() ?? '');
    if (items.length >= 3 && items.filter(item => verbWords.has(item)).length >= 3) out.push(match[0]);
  }
  return out;
}
/** String and template literal text in a source file, with line numbers. */
export const literalsOf = (source: string) => lex(source).tokens.filter(token => token.kind === 'string' || token.kind === 'template').map(token => ({ text: token.text, line: token.line }));
