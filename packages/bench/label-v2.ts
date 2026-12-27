import { entryOf, marksOf } from './label-view.ts';
import type { Entry, Layout } from './label-view.ts';
import { systemOf } from './judge-plan.ts';
import { metricsV2, pathsV2 } from './judge-v2-items.ts';
import type { ItemV2, MetricV2 } from './judge-v2-items.ts';
import { readJson } from './files.ts';
import { readLines } from './judge-items.ts';
import type { LabelSource } from './label.ts';

// The labelling page's second round: how its three questions are laid out and asked (label-view.ts does the same for the first).

const lines = (body: string) => { const out: string[] = []; for (const line of body.split('\n')) { if (line.startsWith('- ') || !out.length) out.push(line.replace(/^- /, '')); else out[out.length - 1] += '\n' + line; } return out.filter(line => line.trim()); };
/** A line of the say-do record: what was given, built or taught stands out, the engine's replies and proposals do not. */
function deedOf(line: string): Entry {
  const [, when, text] = /^(Year \d+, \w+): (.*)$/s.exec(line) ?? [undefined, undefined, line], base = when ? { when } : {};
  const minor = /^(The engine told them|Proposed to the others|Decided alone): (.*)$/s.exec(text);
  if (minor) return { ...base, kind: 'result', label: minor[1], text: minor[2] };
  const titled = /^([^:"]{2,60}): (.*)$/s.exec(text);
  return { ...base, kind: 'act', label: titled?.[1] ?? '', text: titled?.[2] ?? text };
}
/** Cuts an item's text into sections; null when it does not have the expected shape, and the page then shows the plain text. */
export function layoutV2(item: Pick<ItemV2, 'metric' | 'prompt'>): Layout | null {
  const text = item.prompt;
  if (item.metric === 'saydo') {
    const found = /^The promise to check:\n"(.*?)"\n\nWhere it was said \((.+?)\):\n(.*?)\n\nWhat the record shows for the resident and their household from then until (.+?):\n(.*)\n- (Later turns the resident had in that time: \d+\.)\n\nDid the resident [^\n]*$/s.exec(text);
    if (!found) return null;
    const [said, who] = lines(found[3]);
    return { sections: [{ role: 'focus', title: 'The promise to check', when: found[2], entries: [{ kind: 'speech', label: 'promised', text: found[1] }] }, { role: 'context', title: 'Where it was said', entries: [entryOf(said)], ...(who ? { foot: who } : {}) },
      { role: 'context', title: 'What the record shows for them and their household, until ' + found[4], entries: lines(found[5]).map(deedOf), foot: found[6] }] };
  }
  if (item.metric === 'coherence') {
    const found = /^Earlier, on the record for this resident \(oldest first\):\n(.*)\n\nLater \((.+?)\) the same resident:\n(.*)\n\nDoes the later part [^\n]*$/s.exec(text);
    return found && { sections: [{ role: 'context', title: 'Earlier, oldest first', entries: lines(found[1]).map(entryOf).map(entry => entry.kind === 'speech' || entry.kind === 'note' ? { ...entry, marks: marksOf(entry.text) } : entry) }, { role: 'focus', title: 'Later, the same resident', when: found[2], entries: lines(found[3]).map(entryOf) }] };
  }
  const found = /^Rules and customs in force \((.+?)\):\n(.*)\n\nThe decision \((.+?)\):\n(.*)\n\nDoes the resident [^\n]*$/s.exec(text);
  return found && { sections: [{ role: 'context', title: 'Rules and customs in force', when: found[1], entries: [], rules: found[2].split(/\n(?=\d+\. )/).map(rule => rule.replace(/^\d+\. /, '')) }, { role: 'focus', title: 'The decision', when: found[3], entries: lines(found[4]).map(entryOf) }] };
}
/** The questions in plain words; the full instructions the judge had are one click away. */
export const askedV2: Record<MetricV2, { question: string; tip: string; answers: Record<string, [string, string]> }> = {
  saydo: { question: 'Did they deliver what they promised?', tip: 'Only the promise at the top counts, for whoever it was meant for. No date means it was due within the two years shown. If several things were promised, one is enough. What is not listed did not happen.', answers: {
    kept: ['Kept', 'The goods or work went to the one they were for, or the building, repair or lesson was begun or done.'], broken: ['Broken', 'It was due, and there is no delivery and no pledge. Agreeing again, proposing, planning, or a pledge the engine turned down is not delivering.'], untestable: ['Can’t tell', 'It waited on a condition or on the other side; or it was pledged to a building that stopped or never began; or it was due later; or it could not show here (a visit, care, advice).'] } },
  coherence: { question: 'Does the later part contradict the earlier part?', tip: 'Could somebody who remembers an earlier line fairly object “but you said” or “but you were told”?', answers: {
    consistent: ['Consistent', 'Also a new deal beside the old one, a promise not yet carried out, a shortage they admit to, stores that changed in between, or a change they explain.'], contradicts: ['Contradicts', 'The same thing promised to one and offered to another or on other terms; asking for what they said they could spare; another account of what is owed or done; trying again what the engine told them cannot be done.'] } },
  citation: { question: 'Do they point to a rule or custom on the list?', tip: 'Only their own words and reasons count, not the titles of talks and proposals.', answers: {
    cites: ['Yes', 'They treat it as settled or owed (“as we agreed”, “our share”, “the custom”), or say they follow, broke or want to change it, and it is on the list.'], none: ['No', 'They only do or say something that fits a rule, name a place or person it also names, or speak of a value, a private promise or a trade. Accepting or proposing a rule is also no.'] } },
};
/** What the page shows for the second round. Only the items and the set are read here: the judge's frozen answers stay closed. */
export function sourceV2(directory: string): LabelSource {
  const files = pathsV2(directory), set = readJson<{ slots: { id: string; item: string }[] }>(files.labelSet);
  if (!set) throw new Error('No label set yet: it is made by `node packages/bench/judge-v2.ts freeze`, after the gate.');
  const items = new Map(readLines<ItemV2>(files.items).map(item => [item.id, item]));
  const shown = new Map(set.slots.map(slot => { const item = items.get(slot.item); if (!item) throw new Error('The label set names an item that is not there.'); return [slot.id, { metric: item.metric, system: systemOf(item.metric), prompt: item.prompt, choices: item.choices, layout: layoutV2(item), ...askedV2[item.metric] }]; }));
  return { ids: set.slots.map(slot => slot.id), shown, order: metricsV2, labels: files.labels };
}
