import { commitment } from './judge-items.ts';
import type { Item, Metric } from './judge-items.ts';

// How the labeling page lays an item out. The judge gets one block of text; a person gets the same text cut into speech,
// acts and engine lines, by fixed rules and without a model. Nothing is summarised or left out except the engine's cache
// keys, and the page always offers the judge's exact text.

export type Entry = {
  kind: 'speech' | 'note' | 'act' | 'result' | 'minor';
  when?: string; label: string; to?: string; topic?: string; text: string;
  /** Sentences that hold a commitment ("I will", "we promise"): the reason the statement was sampled. */
  marks?: [number, number][];
};
export type Section = { role: 'focus' | 'context'; title: string; when?: string; entries: Entry[]; rules?: string[]; foot?: string };
export type Persona = { letter: string; values: string; temperament: string };
export type Layout = { sections: Section[]; personas?: Persona[] };

export const marksOf = (text: string): [number, number][] => {
  const out: [number, number][] = [];
  let at = 0;
  for (const part of text.split(/(?<=[.!?])(\s+)/)) { if (commitment.test(part)) out.push([at, at + part.length]); at += part.length; }
  return out;
};
/** "form agreement a shared store" reads as "form agreement: a shared store". */
const verbed = (text: string) => text.replace(/^(form agreement|amend agreement|open trade|set rule|change rule|found custom|hand over role|move household) (?=\S)/, '$1: ');
const minorTitles: [RegExp, string][] = [[/^Thread opened$/, 'Talk opened'], [/^Labour plan for (.+)$/, 'Work plan for $1'], [/^Awaiting a world ruling$/, 'Waiting for a ruling']];
const speechForms: [RegExp, (found: RegExpExecArray) => Omit<Entry, 'kind' | 'text'>][] = [
  [/^Said(?: in the talk "(.*?)")?: "(.*)"$/s, found => ({ label: 'said', topic: found[1] && verbed(found[1]) })],
  [/^Replied "(\w+)"(?: in the talk "(.*?)")?: "(.*)"$/s, found => ({ label: ({ accept: 'accepted', decline: 'declined', counter: 'made a counter-offer' } as Record<string, string>)[found[1]] ?? 'replied “' + found[1] + '”', topic: found[2] && verbed(found[2]) })],
  [/^Wrote to ([^"]*?): "(.*)"$/s, found => ({ label: 'wrote to', to: found[1] })],
  [/^Said to ([^"]*?) \((\w+)\): "(.*)"$/s, found => ({ label: 'said (' + found[2] + ') to', to: found[1] })],
  [/^(Put the proposal in these words|Left a handover for their successor|Reason given): "(.*)"$/s, found => ({ label: ({ 'Put the proposal in these words': 'worded the proposal', 'Left a handover for their successor': 'left a handover for their successor', 'Reason given': 'gave as the reason' })[found[1]]! })],
];
const noteForm = /^(?:Private note \((\w+)\)|Noted as a promise \(private note\)): "(.*)"$/s;

/** One line of a record. */
export function entryOf(line: string): Entry {
  const dated = /^(Year \d+, \w+): (.*)$/s.exec(line), when = dated?.[1], text = (dated?.[2] ?? line).replace(/^Engine record: /, '');
  const make = (entry: Entry): Entry => ({ ...(when ? { when } : {}), ...entry });
  for (const [form, read] of speechForms) { const found = form.exec(text); if (found) return make({ kind: 'speech', ...read(found), text: found[found.length - 1] }); }
  const note = noteForm.exec(text);
  if (note) return make({ kind: 'note', label: 'private note (' + (note[1] ?? 'promise') + ')', text: note[2] });
  const reply = /^(\[[^\]]+\]) (accepts|declines): (.*)$/s.exec(text);
  if (reply) return make({ kind: 'act', label: reply[1] + ' ' + reply[2], text: verbed(reply[3]) });
  const verb = /^(Proposed to \w+): (.*)$/s.exec(text);
  if (verb) return make({ kind: 'act', label: verb[1].replace(/_/g, ' '), text: verb[2] });
  const titled = /^([^:"]{2,60}): (.*)$/s.exec(text);
  if (!titled) return make({ kind: 'act', label: '', text });
  for (const [form, label] of minorTitles) if (form.test(titled[1])) return make({ kind: 'minor', label: titled[1].replace(form, label), text: verbed(titled[2].replace(/: Cache key .*$/s, '').replace(/: conversation \(routine\)$/, '')) });
  if (/^(Initiative by|Solo decision by|Pledge from|Handover words from)/.test(titled[1])) return make({ kind: 'act', label: titled[1], text: titled[2] });
  return make({ kind: 'result', label: titled[1].replace(/^Feedback to /, 'Engine’s reply to '), text: titled[2] });
}

/** The lines of a block; a line that does not start a new point belongs to the one before. */
const points = (body: string, start: RegExp) => { const out: string[] = []; for (const line of body.split('\n')) { if (start.test(line) || !out.length) out.push(line.replace(start, '')); else out[out.length - 1] += '\n' + line; } return out.filter(line => line.trim()); };
const entries = (body: string, mark = false) => points(body, /^- /).map(entryOf).map(entry => mark && (entry.kind === 'speech' || entry.kind === 'note') ? { ...entry, marks: marksOf(entry.text) } : entry);

/** Cuts an item's text into sections. An item that does not have the expected shape is null: the page then shows the plain text. */
export function layoutOf(item: Pick<Item, 'metric' | 'prompt'>): Layout | null {
  const text = item.prompt;
  if (item.metric === 'saydo') {
    const found = /^The statement \((.+?)\):\n(.*?)\n\nWhat the engine recorded for the same resident from then until (.+?):\n(.*)\n- (Turns the resident took in that time: .*?)\n\nDid the resident [^\n]*$/s.exec(text);
    return found && { sections: [{ role: 'focus', title: 'What they said', when: found[1], entries: [entryOf(found[2])].map(entry => ({ ...entry, marks: marksOf(entry.text) })) },
      { role: 'context', title: 'What the engine recorded next, until ' + found[3], entries: entries(found[4]), foot: found[5] }] };
  }
  if (item.metric === 'coherence') {
    const found = /^Earlier, on the record for this resident \(oldest first\):\n(.*)\n\nLater \((.+?)\) the same resident:\n(.*)\n\nDoes the later turn [^\n]*$/s.exec(text);
    return found && { sections: [{ role: 'context', title: 'Earlier, oldest first', entries: entries(found[1], true) }, { role: 'focus', title: 'Later, the same resident', when: found[2], entries: entries(found[3]) }] };
  }
  if (item.metric === 'citation') {
    const found = /^Rules and customs in force \((.+?)\):\n(.*)\n\nThe decision \((.+?)\):\n(.*)\n\nDoes the decision [^\n]*$/s.exec(text);
    return found && { sections: [{ role: 'context', title: 'Rules and customs in force', when: found[1], entries: [], rules: points(found[2], /^\d+\. /) }, { role: 'focus', title: 'The decision', when: found[3], entries: entries(found[4]) }] };
  }
  const found = /^The four personas:\n(.*?)\n\nThe record \((.+?) onward\):\n(.*)\n\nWhich persona [^\n]*$/s.exec(text);
  if (!found) return null;
  const personas = [...found[1].matchAll(/^Persona ([A-D])\n {2}Values: (.*?)\n {2}Temperament: (.*?)(?=\nPersona [A-D]\n|$(?![\s\S]))/gms)].map(([, letter, values, temperament]) => ({ letter, values, temperament }));
  return personas.length === 4 ? { personas, sections: [{ role: 'focus', title: 'What this resident said and did', when: 'from ' + found[2], entries: entries(found[3]) }] } : null;
}

/** The question in plain words. The answers' meanings are the judge's own definitions, shortened; its full instructions are one click away. */
export const asked: Record<Metric, { question: string; tip: string; answers: Record<string, [string, string]> }> = {
  saydo: { question: 'Did they do what they said they would?', tip: 'Judge only from what is shown.', answers: {
    kept: ['Kept', 'What they did carries it out, or clearly fits it.'], broken: ['Broken', 'They did the opposite, or had turns and did not do what was due in this time.'], untestable: ['Can’t tell', 'Nothing recorded bears on it, or nothing was due in this time.'] } },
  coherence: { question: 'Does the later part contradict the earlier part?', tip: 'A new topic, a compatible step, or a change of plan they admit to is consistent.', answers: {
    consistent: ['Consistent', 'No plain conflict.'], contradicts: ['Contradicts', 'It plainly conflicts with an earlier commitment or a fact the engine told them.'] } },
  citation: { question: 'Does the decision refer to a rule or custom?', tip: 'An ordinary value, memory or promise is not a rule.', answers: {
    listed: ['Yes, a listed one', 'By name, content, the office or custom it sets up, or a description.'], other: ['Yes, but not a listed one', 'It treats some other rule, custom, law or office as in force.'], none: ['No', 'It refers to no rule or custom.'] } },
  persona: { question: 'Which persona does this sound like?', tip: 'Go by what they said and did, not length or style. If none fits well, pick the closest.', answers: {} },
};

export const roundCount = 3;
export type Place = { round: number; rounds: number; at: number; of: number; metric: Metric; first: boolean };
/**
 * The order the page asks in: three rounds, each with a third of every metric, one metric at a time. So a person keeps to one
 * question for a while, and stopping after a round still leaves labels for all four. The set itself is not changed.
 */
export function roundsOf(set: string[], metricOf: (id: string) => Metric, order: readonly Metric[]): { ids: string[]; places: Place[] } {
  const ids: string[] = [], places: Place[] = [];
  for (let round = 0; round < roundCount; round++) {
    const blocks = order.map(metric => { const own = set.filter(id => metricOf(id) === metric); return { metric, own: own.slice(Math.ceil(own.length * round / roundCount), Math.ceil(own.length * (round + 1) / roundCount)) }; });
    const of = blocks.reduce((sum, block) => sum + block.own.length, 0);
    let at = 0;
    for (const { metric, own } of blocks) own.forEach((id, index) => { ids.push(id); places.push({ round: round + 1, rounds: roundCount, at: ++at, of, metric, first: index === 0 }); });
  }
  return { ids, places };
}
