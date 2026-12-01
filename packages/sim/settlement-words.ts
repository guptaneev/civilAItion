// Plain-English wording for visitors (polish pass). Pure string helpers shared by the server's read side and the viewer:
// they turn the engine's record-speak ("open trade reed for wood", "seat-2", "Thread agreed: …") into everyday English.
// Display only: no recorded text, prompt or engine decision reads anything from this file.

/** A council seat id ("seat-2") as a reader says it ("council seat 2"). */
export const seatName = (seat: string) => /^seat-(\d+)$/i.test(seat) ? 'council seat ' + seat.replace(/^seat-/i, '') : seat.replace(/[_-]/g, ' ');

/** "A, B and C". */
export const listNames = (names: string[]) => names.length <= 1 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);

/** Households named together: "Ari's and Bryn's households", "Ren’s household", "Household of Ena". */
export function householdList(names: string[]) {
  const unique = [...new Set(names)];
  if (unique.length <= 1) return unique.join('');
  const owners = unique.map(name => /^(.+?[’']s?) household$/i.exec(name)?.[1] ?? null);
  if (owners.every(owner => owner !== null)) return listNames(owners as string[]) + ' households';
  return listNames(unique);
}

/**
 * The thing a thread or project is about, tidied: residents name things in their own voice ("steady wood stores for our
 * household"), so "my/our" becomes "their", and the filler words they repeat ("steady", "steadier", "plain") at the
 * start of a name are dropped when something follows them.
 */
export function tidyObject(text: string) {
  return text.trim()
    .replace(/\b(?:my|our) households?\b/gi, 'their household').replace(/\b(?:my|our)\b/gi, 'their').replace(/\bus\b/g, 'them').replace(/\bI\b/g, 'they').replace(/\bme\b/g, 'them')
    .replace(/^(?:a |an |the )?(?:steady|steadier|plain|plainer)\s+(?=\S+\s)/i, match => /^(a|an|the) /i.test(match) ? match.split(' ')[0] + ' ' : '')
    .replace(/\bseat-(\d+)\b/gi, 'council seat $1')
    .replace(/\s{2,}/g, ' ');
}

/** Verbs that read as plain English after "agreed to …" (the rest are reworded below). */
const verbWords: Record<string, (object: string) => string> = {
  build: object => 'build ' + (/^(?:a|an|the|their|more|some)\b|[’']s\b|\s/i.test(object) ? object : 'a ' + object),
  repair: object => 'repair ' + object,
  abandon: object => 'give up ' + object,
  repurpose: object => 'put ' + object + ' to new use',
  set_rule: object => 'set a rule: ' + object,
  change_rule: object => 'change the rule on ' + object,
  form_agreement: object => /\bwording$/i.test(object) ? 'settle how to describe ' + object.replace(/\s*wording$/i, '') + ' work' : 'make an agreement: ' + object,
  amend_agreement: object => /\bwording$/i.test(object) ? 'reword the agreement on the ' + object.replace(/\s*wording$/i, '') : 'change the agreement on ' + object,
  end_agreement: object => 'end the agreement on ' + object,
  take_role: object => /^seat\b|council seat/i.test(object) ? 'take ' + object : 'take on ' + object,
  hand_over_role: object => 'hand over ' + (/^role\s+/i.test(object) ? object.replace(/^role\s+/i, '') : object),
  refuse_role: object => 'turn down ' + object,
  teach: object => 'teach ' + object,
  move_household: object => 'move ' + object,
  explore: object => 'explore ' + object,
  claim: object => 'claim ' + object,
  open_trade: object => 'trade ' + object.replace(/\s+exchange$/i, '').replace(/(\w+)-for-(\w+)/g, '$1 for $2'),
  found_custom: object => 'start a custom: ' + object,
  other: object => /^(keep|stay|name|call|choose|use|share|hold|let|make|give|take|help|look|wait|ask|be|become|live|move|come|go|plan|gather|store|mend|work|tend|feed|care)\b/i.test(object)
    ? object : /\bwording$/i.test(object) ? 'settle how to describe ' + object.replace(/\s*wording$/i, '') + ' work' : 'settle ' + object,
};
/** The verb words a thread topic starts with ("open trade", "set rule"), longest first. */
const topicVerbs = Object.keys(verbWords).map(verb => [verb, verb.replace(/_/g, ' ')] as const).sort((a, b) => b[1].length - a[1].length);

/** A verb and its object as an infinitive phrase: ("open_trade", "reed-for-wood exchange") → "trade reed for wood". */
export function verbPhrase(verb: string, object: string) {
  const tidy = tidyObject(object);
  return (verbWords[verb] ?? (text => verb.replace(/_/g, ' ') + ' ' + text))(tidy).replace(/\s{2,}/g, ' ').trim();
}

/**
 * A thread topic as a reader says it. Topics a resident opened are "<verb words> <object>" ("open trade stone for shelter
 * repair"); the engine's own topics are already phrases ("Competing claims on the clearing", "Handover of seat-2").
 * Returns `{ phrase, action }`: an infinitive phrase when the topic is an action ("trade stone for shelter repair"), else
 * a noun phrase ("Rival claims on the clearing").
 */
export function topicPhrase(topic: string): { phrase: string; action: boolean } {
  const text = topic.trim();
  const rival = /^competing claims on (.+)$/i.exec(text);
  if (rival) return { phrase: 'rival claims on ' + tidyObject(rival[1]), action: false };
  const compiled = /^compiled form of:\s*(.+)$/i.exec(text);
  if (compiled) return { phrase: 'putting a rule into practice: ' + tidyObject(compiled[1]), action: false };
  const handover = /^handover of (.+)$/i.exec(text);
  if (handover) return { phrase: 'handing over ' + tidyObject(handover[1]), action: false };
  for (const [verb, words] of topicVerbs) {
    if (text.toLowerCase().startsWith(words + ' ') && text.length > words.length + 1) return { phrase: verbPhrase(verb, text.slice(words.length + 1)), action: true };
  }
  return { phrase: tidyObject(text), action: false };
}
/** A thread topic as a short title: "Trade stone for shelter repair", "Rival claims on the clearing". */
export const topicTitle = (topic: string) => capital(topicPhrase(topic).phrase);

export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const threadStatus: Record<string, [string, string]> = {
  // [before an action phrase, before a noun phrase]
  agreed: ['Agreed to ', 'Settled: '],
  parked: ['Set aside for now: a plan to ', 'Left unsettled for now: '],
  refused: ['Turned down: a plan to ', 'Turned down: '],
  opened: ['Proposed: ', 'Raised: '],
  closed: ['Dropped: a plan to ', 'Dropped: '],
  lapsed: ['Lapsed: a plan to ', 'Lapsed: '],
};
/**
 * A journal or moment title as a reader says it. Titles the engine writes ("Thread agreed: open trade reed for wood",
 * "Completed: masonry · Nerin taught Kaga masonry", "Abandoned site: steady wood stores for our household",
 * "seat-4 is empty") become sentences; anything else is returned unchanged.
 */
export function journalTitle(title: string): string {
  const text = title.trim();
  const thread = /^thread (agreed|parked|refused|opened|closed|lapsed):\s*(.+)$/i.exec(text);
  if (thread) {
    const { phrase, action } = topicPhrase(thread[2]);
    const [verbLead, nounLead] = threadStatus[thread[1].toLowerCase()];
    return action ? verbLead + phrase : nounLead + phrase;
  }
  const taught = /^(?:completed|partly completed):\s*[^·]+·\s*(.+ taught .+)$/i.exec(text);
  if (taught) return /^partly/i.test(text) ? taught[1] + ', in part' : taught[1];
  const done = /^(completed|partly completed|failed):\s*(.+)$/i.exec(text);
  if (done) {
    const what = tidyObject(done[2]);
    return done[1].toLowerCase() === 'completed' ? 'Finished: ' + what : done[1].toLowerCase() === 'failed' ? 'Did not succeed: ' + what : 'Partly finished: ' + what;
  }
  const gaveUp = /^abandoned(?: site)?:\s*(.+)$/i.exec(text);
  if (gaveUp) { const what = tidyObject(gaveUp[1]); return 'Gave up building ' + (/\s/.test(what) ? what : 'a ' + what); }
  const planned = /^planned:\s*(.+)$/i.exec(text);
  if (planned) return 'Planned: ' + tidyObject(planned[1]);
  const empty = /^(seat-\d+) is empty$/i.exec(text);
  if (empty) return capital(seatName(empty[1])) + ' is empty: no one speaks for that family yet';
  const newSeat = /^new seat (seat-\d+)$/i.exec(text);
  if (newSeat) return 'A new council seat: ' + seatName(newSeat[1]);
  const custom = /^custom founded:\s*(.+)$/i.exec(text);
  if (custom) return 'A new custom: ' + custom[1];
  const land = /^land claimed:\s*(.+)$/i.exec(text);
  if (land) return 'Claimed land: ' + land[1];
  return text.replace(/\bseat-(\d+)\b/gi, 'council seat $1');
}
