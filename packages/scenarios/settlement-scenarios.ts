import type { FounderProfile, Scenario, SettlementSetup } from '../contracts/settlement.ts';

// Starter scenarios: starting conditions only. Each names founders, terrain, hazard and horizon. None of
// them scripts an outcome; what the residents build, how they share and who inherits is theirs to decide.
// Recorded starters are live runs of these setups, exported to recordings/ (see npm run record:settlement).

const founder = (name: string, age: number, values: string[], temperament: string, skills: [string, number][], members: [string, number][], stocks: FounderProfile['stocks'] = {},
  relationships: FounderProfile['relationships'] = []): FounderProfile =>
  ({ name, age, values, temperament, skills: skills.map(([skill, level]) => ({ name: skill, level })), relationships,
    household: { name: name + "'s household", members: members.map(([member, memberAge]) => ({ name: member, age: memberAge })) }, stocks });

export const scenarios: Scenario[] = [
  { id: 'riverbank', title: 'Riverbank', variant: 'riverbank',
    description: 'Four households arrive at a river bend in spring with a little food, timber and stone. Dry high ground, a rich meadow the river floods, a timber grove.',
    setup: { years: 100, hazard: 'normal', terrain: 'river-bend', scenario: 'riverbank', founders: [
      founder('Ari', 31, ['security for the household', 'keeping promises'], 'careful planner', [['carpentry', 2]], [['Tam', 29], ['Nell', 4]]),
      founder('Bryn', 27, ['fair dealing'], 'blunt and loyal', [['masonry', 2]], [['Oswin', 25]]),
      founder('Cato', 40, ['feeding his children'], 'stubborn', [['farming', 3]], [['Lio', 38], ['Pell', 9], ['Mira', 6]]),
      founder('Dara', 35, ['independence'], 'curious and restless', [['herding', 2], ['healing', 1]], [['Ren', 12], ['Joss', 36]]),
    ] } },
  { id: 'terraced-bank', title: 'Terraced bank', variant: 'riverbank',
    description: 'A steep bank of narrow terraces above a fast river. Little flat land, good stone, a ford where strangers could cross. Each founder knows one craft well.',
    setup: { years: 100, hazard: 'normal', terrain: 'terraced-bank', scenario: 'terraced-bank', founders: [
      founder('Hale', 38, ['good work done properly'], 'patient, exacting', [['masonry', 4]], [['Wynn', 35], ['Edda', 10]], { stone: 6 }),
      founder('Sefa', 30, ['learning and teaching'], 'warm, talkative', [['pottery', 4], ['healing', 2]], [['Corin', 33]], { clay: 6 }),
      founder('Tobin', 44, ['no one in the household going hungry'], 'cautious, frugal', [['farming', 4]], [['Ada', 41], ['Fen', 15], ['Lark', 8]], { food: 10 }),
      founder('Ivo', 26, ['trade with outsiders'], 'restless, persuasive', [['boatcraft', 3], ['trading', 3]], [], { reeds: 6, tools: 2 }),
    ] } },
  { id: 'divided-founders', title: 'Divided founders', variant: 'riverbank',
    description: 'The same river bend, but the founders came for different reasons and do not trust each other yet: two want land held in common, two want it divided.',
    setup: { years: 100, hazard: 'normal', terrain: 'river-bend', scenario: 'divided-founders', founders: [
      founder('Maren', 45, ['land held in common', 'decisions made together'], 'principled, slow to bend', [['farming', 3]], [['Ole', 47], ['Tess', 14]], {},
        [{ seat: 'seat-2', score: 2 }, { seat: 'seat-3', score: -2, note: 'thinks he is greedy' }, { seat: 'seat-4', score: -1 }]),
      founder('Juno', 33, ['sharing in hard times'], 'gentle, stubborn when pushed', [['herding', 3]], [['Kit', 6]], {},
        [{ seat: 'seat-1', score: 2 }, { seat: 'seat-3', score: -1 }]),
      founder('Rafe', 39, ['what you build is yours', 'his family first'], 'ambitious, quick-tempered', [['carpentry', 3], ['masonry', 1]], [['Lys', 36], ['Bram', 17]], { timber: 10 },
        [{ seat: 'seat-1', score: -2, note: 'calls her a dreamer' }, { seat: 'seat-4', score: 2 }]),
      founder('Wren', 29, ['independence', 'reward for effort'], 'shrewd, private', [['trading', 2], ['farming', 2]], [['Ash', 30]], { tools: 2 },
        [{ seat: 'seat-3', score: 2 }, { seat: 'seat-1', score: -1 }]),
    ] } },
];
export const scenarioById = (id: string) => scenarios.find(item => item.id === id);
/** Change-one-founder variant of a setup: replaces one founder's values and temperament, all else equal. */
export function changeOneFounder(setup: SettlementSetup, seat: number, patch: Partial<Pick<FounderProfile, 'values' | 'temperament' | 'skills' | 'name'>>): SettlementSetup {
  return { ...setup, founders: setup.founders.map((profile, index) => index === seat ? { ...profile, ...patch } : profile) };
}
