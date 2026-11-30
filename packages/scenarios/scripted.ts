import type { Decision, Operation, Scene, SceneInput, Turn, World } from '../contracts/index.ts';
import { baseline, prepareScene, runScene } from '../sim/index.ts';
import type { Trial } from '../adjudication/index.ts';
import { initialWorld } from './index.ts';

export const operation = (id: string, op: Operation['op'], target: string, patch: Partial<Operation> = {}): Operation =>
  ({ id, op, target, destination: null, material: null, quantity: null, text: null, to: [], replyTo: null, dependsOn: [], kind: null, ...patch });
export const decision = (rationale: string, operations: Operation[] = [], extra: Partial<Decision> = {}): Decision =>
  ({ rationale, operations, references: [], priority: null, wakeOn: null, ...extra });
const dep = (id: string): Operation['dependsOn'] => [{ id, state: 'completed' }];
const move = (site: string, after?: string) => operation('go', 'move', site, { dependsOn: after ? dep(after) : [] });
const gather = (site: string, material: NonNullable<Operation['material']>, quantity: number) => operation('gather', 'transfer', site + ':' + material, { material, quantity, destination: 'hands' });
const store = (site: string, material: NonNullable<Operation['material']>, quantity: number, after?: string) =>
  operation('store', 'transfer', 'hands', { material, quantity, destination: site, dependsOn: after ? dep(after) : [] });

export function scriptedDecision(world: World, turn: Turn): Decision {
  const actor = world.actors[turn.actor], { site, carrying } = actor;
  const message = Object.values(world.messages).find(item => turn.unread.includes(item.id) && item.sender === 'ari');
  const project = Object.values(world.projects).find(item => item.mechanism === 'reed_cover');
  const offer = Object.values(world.agreements).find(item => item.parties.includes(actor.id) && item.state === 'proposed' && !item.accepted.includes(actor.id));
  if (actor.route || actor.work) return decision('I will wait for my current action to finish.');
  if (world.minute === 0) {
    switch (actor.id) {
      case 'ari': return decision('The cache is exposed. I can move a portion to higher ground and ask if anyone has seen usable cover.', [
        operation('ask', 'communicate', 'inbox', { to: ['bryn'], text: 'The low cache is exposed. Can you bring dry reeds? I’ll take some food uphill while we have time.' }),
        gather('cache', 'food', 6), move('ridge', 'gather'), store('ridge', 'food', 6, 'go'),
      ], { priority: { action: 'adopt', text: 'Keep food dry', reason: 'The cache has no cover.', references: ['cache'] }, references: ['cache', 'ridge'] });
      case 'bryn': return decision('The bank has reeds within reach. I can collect a small bundle.', [gather('bank', 'reeds', 3)], { references: ['bank'] });
      case 'cato': return decision('I want food in reserve on higher ground. I will try to draw from the cache.', [gather('cache', 'food', 2)], { references: ['ridge'] });
      case 'dara': return decision('I can inspect the grove and see what is available for work.', [move('grove')], { references: ['grove'] });
    }
  }
  if (actor.id === 'bryn' && message && site === 'bank') return decision('Ari’s message gives the reeds a purpose. I can bring the bundle to the exposed site.', [
    operation('reply', 'communicate', 'inbox', { to: ['ari'], text: 'I have three bundles. I’ll bring them to the cache and leave them by the food.', replyTo: message.id }),
    move('cache'), store('cache', 'reeds', 3, 'go'),
  ], { references: [message.id] });
  if (offer) return decision('I agree to the offered maintenance arrangement.', [operation('accept', 'commit', offer.id, { kind: 'accept' })], { references: [offer.id] });
  if (actor.id === 'dara' && site === 'grove') return decision('I can carry timber back to the cache before the weather changes.', [
    gather('grove', 'wood', 2), move('cache', 'gather'), store('cache', 'wood', 2, 'go'),
  ], { references: ['grove', 'cache'] });
  if (actor.id === 'dara' && site === 'cache' && !project && (world.lots['cache:reeds']?.quantity ?? 0) >= 3 && (world.lots['cache:wood']?.quantity ?? 0) >= 2) {
    const projectId = 'project:' + turn.id + ':design';
    return decision('There is enough wood and reed at the cache to test a simple canopy. I want someone else to know what I’m taking on.', [
      operation('design', 'propose', 'cache', { kind: 'reed_cover', text: 'Reed canopy' }),
      operation('offer', 'commit', projectId, { kind: 'offer', to: ['bryn'], text: 'Dara builds a reed canopy over the low food cache.' }),
      operation('notify', 'communicate', 'inbox', { to: ['bryn', 'cato'], text: 'There are enough reeds and poles at the cache for a canopy. I can build it if we agree on the plan.' }),
    ], { references: ['cache'] });
  }
  if (actor.id === 'dara' && project?.stage === 'proposed' && site === 'cache' && Object.values(world.agreements).some(item => item.target === project.id && item.state === 'active')) {
    return decision('Bryn accepted the proposal. The inputs are here, so I can start building.', [operation('build', 'work', project.id)], { references: [project.id] });
  }
  if (actor.id === 'dara' && project?.stage === 'completed' && !Object.values(world.messages).some(item => item.sender === 'dara' && item.text.startsWith('The canopy'))) return decision('The canopy is in place. I can share the outcome.', [
    operation('done', 'communicate', 'inbox', { to: ['ari', 'bryn'], text: 'The canopy is finished. Please check the cache after the rain and see how much it helps.' }),
    ...(world.actors.bryn.site === 'cache' ? [operation('teach', 'communicate', project.id, { kind: 'teach', to: ['bryn'] })] : []),
  ], { references: [project.id] });
  if (world.minute > 118 && actor.id === 'cato' && !Object.values(world.projects).some(item => item.mechanism === 'wattle_trial')) {
    if (site === 'clay' && (carrying.clay ?? 0) < 1) return decision('I can take a small clay sample to the reed bank.', [gather('clay', 'clay', 1), move('bank', 'gather')]);
    if (site === 'bank' && (carrying.clay ?? 0) > 0 && !Object.values(world.receipts).some(receipt => receipt.actor === 'cato' && receipt.operation.kind === 'wattle_trial')) return decision('A small clay and reed panel could reveal how much water the weave lets through.', [
      operation('trial', 'propose', 'bank', { kind: 'wattle_trial', material: 'reeds', text: 'Clay-lined reed panel' }),
    ]);
    if (site === 'ridge' && !(carrying.clay ?? 0)) return decision('I will collect a small sample to investigate a different cover.', [move('clay')]);
  }
  if (actor.needs.food && (carrying.food ?? 0) < 2 && (world.lots[site + ':food']?.quantity ?? 0) >= 2) return decision('I can replenish food from the local stock.', [gather(site, 'food', 2)]);
  if (actor.needs.water && (carrying.water ?? 0) < 2) return decision('I need to replenish water.', [site === 'landing' ? gather('landing', 'water', 2) : move('landing')]);
  if (actor.needs.food && site !== 'cache' && site !== 'ridge' && !actor.needs.water) return decision('I need to return to the food cache.', [move('cache')]);
  const latest = world.messages[turn.unread[0]];
  if (latest && !latest.replyTo && latest.sender !== actor.id && actor.id === 'cato' && latest.sender === 'dara') return decision('Dara described the canopy in terms I can check later.', [
    operation('reply', 'communicate', 'inbox', { to: ['dara'], replyTo: latest.id, text: 'I’ll keep an eye on the food during the rain. There is some room on higher ground too.' }),
  ], { references: [latest.id] });
  return decision('There is no change I need to make at this boundary.');
}

export function fixtureRuling(trial: Trial): SceneInput['rulings'][string] {
  return { ruling: { disposition: 'trial', lower: Math.min(1, trial.exposure), upper: Math.min(2, trial.exposure), confidence: 'medium', explanation: 'A small clay lining slows water through the weave under these conditions.' }, source: 'scripted', attempts: [] };
}
export function scriptedScene(world: World, number: number): Scene {
  const prepared = prepareScene(world, number);
  const input: SceneInput = { routines: false, rulings: {}, decisions: prepared.turns.map(turn => ({
    ...turn, result: { envelope: scriptedDecision(prepared.journal.world, turn), attempts: [] },
  })) };
  const preview = runScene(world, number, input);
  const trial = preview.trials.values().next().value;
  if (!trial) return preview.scene;
  input.rulings[trial.key] = fixtureRuling(trial);
  return runScene(world, number, input).scene;
}
export const demoSeed = 'river-042';
export const demoCheckpoint = 13;
export function study(seed: string, policy: World['policy'] = 'selective', variant: World['variant'] = 'riverbank', count = 360) {
  const result = [baseline(initialWorld(seed, variant, policy))];
  while (result.length <= count && result.at(-1)!.minute < result[0].state.horizon) result.push(scriptedScene(result.at(-1)!.state, result.length));
  return result;
}
