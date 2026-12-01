import type { Category, Message, Resident, World } from '../../packages/contracts/index.ts';
import { chronicleYearMinutes } from '../../packages/contracts/limits.ts';
import { adultAge } from '../../packages/contracts/settlement.ts';
import type { PersonSummary } from '../../packages/contracts/settlement.ts';
import { journalTitle, topicTitle } from '../../packages/sim/settlement-words.ts';
import type { MomentView } from './api.ts';
import type { Milestone } from './milestones.ts';

export { journalTitle, topicTitle };

export type Selection = { type: 'resident'; id: Resident } | { type: 'edge'; from: Resident; to: Resident; layer?: 'delivered' | 'authored' | 'replies' | 'knowledge' | 'agreements' | 'fulfilled' } |
  { type: 'site' | 'project' | 'event' | 'message' | 'agreement' | 'decision' | 'receipt'; id: string };
export const time = (minute: number) => {
  const clock = (360 + minute) % 1440;
  return String(Math.floor(clock / 60)).padStart(2, '0') + ':' + String(clock % 60).padStart(2, '0');
};
export const day = (minute: number) => 'Day ' + (1 + Math.floor((360 + minute) / 1440));
export const year = (minute: number) => 'Year ' + Math.floor(minute / chronicleYearMinutes);
export const label = (text: string) => text.replaceAll('_', ' ').replace(/^./, initial => initial.toUpperCase());
export const number = new Intl.NumberFormat('en-US');
export const dollars = (micro: number) => '$' + (micro / 1_000_000).toFixed(micro && micro < 10_000 ? 4 : 2);
export const sceneNumber = (scene: number) => String(scene).padStart(2, '0');
export const categoryLabels: Record<Category, string> = { message: 'Message', work: 'Work', agreement: 'Agreement', world: 'World', decision: 'Decision', ruling: 'Ruling', failure: 'Failure' };
export const getMessages = (world: World) => Object.values(world.messages);
export const delivered = (message: Message) => Object.values(message.delivery).length > 0;
export const stock = (world: World, material: string) => Object.values(world.lots).filter(lot => lot.material === material).reduce((sum, lot) => sum + lot.quantity, 0);
export const modeLabel = { recorded: 'Recorded demo', scripted: 'Scripted run', live: 'Live run' } as const;

// ---------------------------------------------------------------- prose for visitors

const recordKinds: Record<string, string> = { project: 'a project', place: 'a place', thread: 'a discussion', rule: 'a rule', event: 'an event', 'world-turn': 'a world turn', camp: 'a camp', person: 'a person', moment: 'a moment' };
/** A seat id ("seat-2") as a visitor reads it ("Council seat 2"): see `glossary.council`. */
export const seatLabel = (seat: string) => seat.replace(/^seat-(\d+)$/i, 'Council seat $1');
/**
 * Model- or engine-written text tidied for a visitor: bracketed citation lists are dropped, record ids become plain words
 * ("project:17:1" → "a project", "seat-2" → "seat 2"), and a sentence with a stray word in another script is left out of
 * otherwise English text. Display only: the recorded text is unchanged.
 */
export function prose(text: string | null | undefined): string {
  if (!text) return '';
  const id = String.raw`(?:[a-z][a-z-]*:[\w:.-]+|seat-\d+)`;
  let out = text.replace(new RegExp(String.raw`\s*\[\s*` + id + String.raw`(?:\s*,\s*` + id + String.raw`)*\s*\]`, 'gi'), '');
  out = out.replace(/\b(project|place|thread|rule|event|world-turn|camp|person|moment):[\w:.-]*\w/gi, (_m, kind: string) => recordKinds[kind.toLowerCase()] ?? 'a record');
  out = out.replace(/\b(a|an) (project|place|discussion|rule|event|world turn|camp|person|moment|record) \1 \2\b/gi, '$1 $2').replace(/\b(project|place) (a|an) \1\b/gi, '$2 $1');
  out = out.replace(/\bseat-(\d+)\b/gi, 'council seat $1');
  // Engine-written journal titles ("Thread agreed: open trade reed for wood") read as sentences.
  if (journalPattern.test(out)) out = journalTitle(out);
  // Record-speak the era lines used to carry: "(agreed, routine)" says nothing to a reader.
  out = out.replace(/\s*\((?:agreed|parked|refused|open|opened|closed|lapsed)(?:,\s*(?:routine|consequential|contested))?\)/gi, '');
  const foreign = /[Ͱ-ϿЀ-ӿ֐-ۿ぀-ヿ一-鿿가-힯]/;
  if (foreign.test(out) && /[a-z]{3,}/i.test(out)) {
    const sentences = out.match(/[^.!?]+[.!?]*\s*/g) ?? [out];
    const kept = sentences.filter(sentence => !foreign.test(sentence));
    if (kept.length) out = kept.join('');
  }
  return out.replace(/\s+([.,;:])/g, '$1').replace(/\s{2,}/g, ' ').trim();
}

/** Titles the engine writes into the journal, which `prose` rewrites as sentences (see `journalTitle`). */
const journalPattern = /^(?:thread (?:agreed|parked|refused|opened|closed|lapsed)|completed|partly completed|failed|abandoned(?: site)?|planned|custom founded|land claimed):|^seat-\d+ is empty$|^council seat \d+ is empty$|^new seat seat-\d+$/i;

// ---------------------------------------------------------------- glossary (used by <Term> tooltips)

export type GlossaryWord = 'council' | 'household' | 'heir' | 'generation' | 'rule' | 'custom' | 'agreement' | 'claim' | 'newKind' | 'ruin' | 'era' | 'discussion' | 'milestone' | 'condition';
/** Plain explanations for the few words a visitor meets that need one. One or two sentences each. */
export const glossary: Record<GlossaryWord, { term: string; text: string }> = {
  council: { term: 'Council', text: 'The settlement has a council of four seats, one for each founding family at the start. Whoever holds a seat speaks for their family in shared decisions. When a holder dies or steps down, the seat passes to the heir they named, or else to the oldest adult of their household.' },
  household: { term: 'Household', text: 'A family living and eating together. It shares food, materials and a home, and may split when grown children start households of their own.' },
  heir: { term: 'Heir', text: 'The person chosen to take over a council seat when the current holder dies or steps down.' },
  generation: { term: 'Generations', text: 'How many generations lived in the settlement. The founders are the first generation; their children are the second, and so on.' },
  rule: { term: 'Rule', text: 'Something the residents agreed everyone should follow, such as who may use a store or how a shared place is kept up. Rules can be changed later by a new agreement.' },
  custom: { term: 'Custom', text: 'A shared habit the residents chose to keep, like a ceremony when a child comes of age or a way of naming children.' },
  agreement: { term: 'Agreement', text: 'A decision the residents talked through and settled together, such as a trade, a building plan or a rule.' },
  claim: { term: 'Claim', text: 'A household saying a piece of land or a building is theirs to use. When two households want the same thing, the claims are argued out until one wins or both share.' },
  newKind: { term: 'New kind of building', text: 'Something nobody in the settlement had built before. The residents described it and the world worked out what it needs and what it does.' },
  ruin: { term: 'Ruin', text: 'A building that was abandoned or fell apart. It stays on the map as rubble.' },
  era: { term: 'Era', text: 'A 25-year stretch of the settlement’s history, roughly one generation.' },
  discussion: { term: 'Discussion', text: 'A conversation between residents about one matter: a trade, a plan or a dispute. It ends agreed, turned down, or set aside for later.' },
  milestone: { term: 'Milestone', text: 'A moment worth seeing: a birth, a death, a new building, a change on the council. Pick one to play it on the map.' },
  condition: { term: 'Condition', text: 'How sound a building is. Weather and age wear it down; repairs bring it back up.' },
};

// ---------------------------------------------------------------- plain labels

/** A discussion's status as a reader says it. */
export const statusLabel = (status: string) => ({ agreed: 'Agreed', parked: 'Set aside for now', refused: 'Turned down', open: 'Still being discussed', opened: 'Still being discussed',
  closed: 'Dropped', lapsed: 'Lapsed', abandoned: 'Abandoned', in_use: 'In use', planned: 'Planned', building: 'Being built', damaged: 'Damaged' } as Record<string, string>)[status] ?? label(status);
/** How much a discussion mattered, instead of routine / consequential / contested. */
export const tierLabel = (tier: string) => ({ routine: 'everyday matter', consequential: 'important decision', contested: 'hard-fought decision' } as Record<string, string>)[tier] ?? label(tier);
/** What a discussion did for a place, instead of built / rule / claim / other. */
export const roleLabel = (role: string) => ({ built: 'The decision to build it', rule: 'Set the rules for it', claim: 'A claim on it', other: 'Talked about it' } as Record<string, string>)[role] ?? label(role);
/** A message's kind in a discussion transcript. */
export const messageKindLabel = (kind: string) => ({ open: 'proposed', propose: 'proposed', counter: 'asked for changes', accept: 'agreed', agree: 'agreed', decline: 'said no', comment: 'said',
  reply: 'replied', engine: 'record', withdraw: 'withdrew', reopen: 'reopened' } as Record<string, string>)[kind] ?? kind.replace(/_/g, ' ');
/** A discussion's topic as a short title ("open trade stone for shelter repair" → "Trade stone for shelter repair"). */
export const threadTitle = (topic: string) => topicTitle(prose(topic));

/**
 * A place history line for a reader: the success odds and roll stay in their own line (history-odds), so "Built by Ari
 * and Tam: 89% success, rolled success" reads "Built by Ari and Tam"; "Worn down to 39% condition" and the like stay.
 */
export function historyText(text: string) {
  return prose(text)
    .replace(/:\s*\d+% success(?:, rolled (?:success|partial|failure))?$/i, '')
    .replace(/^Planned by (.+) as a solo decision$/i, 'Planned by $1 on their own')
    .replace(/^Planned by (.+) after a thread$/i, 'Planned by $1 after talking it through')
    .replace(/^Access rule (set|changed):\s*/i, (_m, verb: string) => verb === 'set' ? 'Rule for its use: ' : 'Rule for its use changed: ')
    .replace(/^Upkeep lapsed: (.+?) lacked (\w+); what it held was paid and mended (\d+)% of the year’s wear$/i, 'Not fully kept up: $1 ran short of $2 and mended only $3% of the year’s wear')
    .replace(/^Withdrawal denied: (.+?) was short ([\d.]+) (\w+)(; the open matter reopens)?$/i, (_m, house: string, amount: string, what: string) => house + ' could not take ' + what + ' from it: ' + (Number(amount) < 1 ? 'a little' : String(Math.round(Number(amount)))) + ' short')
    .replace(/^Folded into the stalled site (.+)$/i, 'Merged into the unfinished $1')
    .replace(/^Closed with the site: "(.+)" can no longer go ahead$/i, 'Dropped: $1 can no longer go ahead')
    .replace(/^Ruled infeasible:\s*/i, 'Could not go ahead: ')
    .replace(/^Resumed:.*$/i, 'Work resumed with the materials in hand')
    .replace(/^World ruling:\s*([^;%]+?)(?:;.*)?$/i, 'Expected to take $1')
    .replace(/^A founding condition: standing at the founding, before any decision$/i, 'Already standing when the settlement was founded');
}

/**
 * A recorded set of terms ("open trade · stone for shelter repair · Bryn and Cato · offering 2 of the stone") as a
 * sentence: "Trade stone for shelter repair, with Bryn and Cato, offering 2 of the stone".
 */
export function termsText(text: string) {
  const parts = text.split(' · ');
  if (parts.length < 3) return prose(text);
  const [verb, object, ...rest] = parts;
  const people = rest.join(' · ');
  return threadTitle(verb + ' ' + object) + (people ? (/^(?:,| on the )/.test(people) ? '' : ', with ') + prose(people) : '');
}

// ---------------------------------------------------------------- highlight title cards

export type HighlightCard = { kicker: string; title: string; who: string; why: string | null };
const kickers: Record<string, string> = {
  invention: 'Something new', build: 'A new building', ruin: 'A loss', birth: 'A birth', death: 'A death', coming_of_age: 'Coming of age', succession: 'A new voice on the council',
  technique: 'A new skill', arrival: 'Newcomers', departure: 'Someone left', council: 'A shared decision', flood: 'Flood', storm: 'Storm', damage: 'Damage', teaching: 'Knowledge passed on', claim: 'Rival claims',
};
const names = (list: string[]) => list.length <= 1 ? list.join('') : list.length > 4 ? list.slice(0, 3).join(', ') + ' and ' + (list.length - 3) + ' others' : list.slice(0, -1).join(', ') + ' and ' + list.at(-1);
/**
 * The title card for a highlighted milestone: a kicker ("A new voice on the council · year 41"), the milestone as a
 * sentence, who it was about (with their households), and why it matters when the records say so. Built only from the
 * milestone, its recorded moment and the people list; it writes no story of its own.
 */
export function highlightCard(milestone: Milestone, moment: MomentView | null, people: PersonSummary[] = []): HighlightCard {
  const byId = new Map(people.map(person => [person.id, person]));
  const title = prose(moment && milestone.kind !== 'coming_of_age' && !/^a new kind of building/i.test(milestone.title) && moment.title.length > milestone.title.length ? moment.title : milestone.title);
  const involved = (moment?.people ?? []).filter(person => person.part !== 'speaker' || (moment?.people.length ?? 0) <= 3);
  const shown = (involved.length ? involved : milestone.person ? [{ id: milestone.person.id, name: milestone.person.name, household: milestone.person.household }] : []).slice(0, 6);
  const households = [...new Set(shown.map(person => byId.get(person.id)?.householdName).filter((name): name is string => !!name))];
  const who = shown.length ? names(shown.map(person => person.name)) + (households.length === 1 ? ', of ' + households[0] : households.length > 1 && households.length <= 3 ? ' (' + names(households) + ')' : '') : '';
  const subject = shown[0] ? byId.get(shown[0].id) : milestone.person ? byId.get(milestone.person.id) : undefined;
  let why: string | null = null;
  if (milestone.kind === 'invention') why = 'Nobody in the settlement had built one before.';
  else if (milestone.kind === 'succession' || (milestone.kind === 'death' && subject?.seat)) why = 'Whoever holds a council seat speaks for their family in shared decisions.';
  else if (milestone.kind === 'death' && subject) why = subject.name + ' was ' + subject.age + (subject.generation === 1 ? ', one of the founders.' : '.');
  else if (milestone.kind === 'coming_of_age' && subject) why = 'At ' + adultAge + ', ' + subject.name + ' counted as an adult and could take part in shared decisions.';
  else if (milestone.kind === 'ruin') why = 'Abandoned buildings stay on the map as ruins.';
  else if (milestone.kind === 'claim') why = glossary.claim.text.split('. ')[1] ?? null;
  else if (milestone.kind === 'council') why = moment?.places[0] ? 'It concerned ' + moment.places[0].name + '.' : null;
  return { kicker: (kickers[milestone.kind] ?? 'A moment') + ' · year ' + milestone.year, title, who, why };
}
