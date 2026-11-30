import { materials, residents } from '../contracts/index.ts';
import type { Actor, Intervention, Material, Plan, Opportunity, Resident, RouteClosure, RulingResult, Scene, SceneInput, Turn, World } from '../contracts/index.ts';
import type { Trial } from '../adjudication/index.ts';
import { actorView } from '../agency/view.ts';
import { digest, mechanics, seedNumber } from '../scenarios/index.ts';
import { acceptPlan, adjudicate, decisionDigest, observe, validateDecision } from './actions.ts';
import { applyInterpretation, measureProtection, measureStorage, runOccurrences } from './emergent.ts';
import { recoverResources } from './resources.ts';
import { applyCollaboration, collaborationTimes, runCollaborations, shareProposalFeedback } from './collaboration.ts';
import { Journal, reduce, worldHash } from './journal.ts';
import { chronicleParticipants } from '../contracts/chronicle.ts';
import { prepareChronicle, runChronicle } from './chronicle.ts';
import { engineFor } from './settlement-engine.ts';

const entries = Object.values;
function reduction(world: World, site: string) {
  return Math.max(0, world.sites[site].exposure - Math.max(0, ...entries(world.projects).filter(project => project.site === site && project.stage === 'completed').map(project => project.effect)));
}
function nextMinute(world: World) {
  const candidates = [
    ...world.schedule.map(event => event.minute),
    ...collaborationTimes(world),
    ...entries(world.actors).flatMap(actor => actor.route && actor.route.waitSince === undefined ? [actor.route.end] : []),
    ...entries(world.projects).flatMap(project => project.finish !== null ? [project.finish] : []),
    ...entries(world.agreements).flatMap(agreement => agreement.state === 'active' && agreement.routine?.next != null ? [agreement.routine.next] : []),
    ...entries(world.agreements).filter(agreement => agreement.state === 'proposed' || agreement.state === 'active').map(agreement => agreement.due),
    ...entries(world.messages).filter(message => message.recipients.some(id => message.delivery[id] === undefined && !message.disposition[id])).map(message => message.available).filter(minute => minute > world.minute),
  ];
  if (world.weather === 'rain') for (const lot of entries(world.lots)) {
    const rate = reduction(world, lot.site);
    if (lot.material === 'food' && lot.quantity && rate) candidates.push(world.minute + Math.max(1, Math.ceil((mechanics.spoilThreshold - lot.wet) / rate)));
  }
  return Math.min(world.horizon, ...candidates);
}

function fulfill(journal: Journal, target: string, evidence: string, participant: Resident) {
  for (const agreement of entries(journal.world.agreements)) {
    if (agreement.shared || agreement.routine || agreement.state !== 'active' || agreement.target !== target || !agreement.accepted.includes(participant)) continue;
    journal.emit({ category: 'agreement', title: 'Agreement fulfilled', detail: agreement.title, subject: agreement.id, audience: agreement.parties, actor: participant, causes: [agreement.id, evidence] }, draft => {
      draft.agreements[agreement.id].state = 'fulfilled';
      draft.agreements[agreement.id].evidence = evidence;
      for (const person of agreement.parties.filter(id => id !== participant)) {
        const actor = draft.actors[person];
        actor.trust[participant] = Math.min(5, (actor.trust[participant] ?? 0) + 1);
      }
    });
  }
}

function deliver(journal: Journal, wake: (actor: Resident, cause: string) => void) {
  for (const message of entries(journal.world.messages)) {
    if (message.available > journal.world.minute) continue;
    for (const person of message.recipients) {
      if (message.delivery[person] !== undefined || message.disposition[person]) continue;
      const recipient = journal.world.actors[person], sender = journal.world.actors[message.sender];
      const present = !recipient.route && recipient.site === message.site;
      const inRange = message.channel === 'inbox' || message.channel === 'note' && !sender.route && !recipient.route && sender.site === recipient.site || present && message.channel !== 'note';
      if (!inRange && message.channel !== 'speech') continue;
      const event = journal.emit({ category: 'message', title: inRange ? 'Delivered to ' + recipient.name : 'Speech out of range',
        detail: inRange ? message.text : recipient.name + ' was outside hearing range when the message was spoken.',
        actor: message.sender, subject: message.id, audience: [person], causes: [message.id, ...(message.replyTo ? [message.replyTo] : [])] }, draft => {
        if (inRange) draft.messages[message.id].delivery[person] = draft.minute;
        else draft.messages[message.id].disposition[person] = 'out_of_range';
      });
      if (inRange) wake(person, event.id);
    }
  }
}

function runOperations(journal: Journal, rulings: Record<string, RulingResult>, trials: Map<string, Trial>) {
  for (const plan of entries(journal.world.decisions)) {
    if (journal.world.unavailable.includes(plan.actor)) continue;
    for (const operation of plan.envelope.operations) {
      if (journal.world.receipts[plan.id + ':' + operation.id]) continue;
      const result = adjudicate(journal, plan, operation, rulings, trials);
      if (operation.op === 'transfer' && result?.state === 'completed') {
        fulfill(journal, operation.target, result.id, plan.actor);
        if (operation.destination && residents.includes(operation.destination as Resident) && operation.material) fulfill(journal, operation.material, result.id, plan.actor);
      }
    }
  }
}

function observeLocally(journal: Journal, id: Resident) {
  const actor = journal.world.actors[id], fact = observe(journal.world, actor, actor.site);
  if (!fact || actor.facts.at(-1)?.detail === fact.detail || actor.facts.some(previous => previous.id === fact.id)) return;
  journal.emit({ category: 'world', title: actor.name + ' observed ' + fact.label.toLowerCase(), detail: fact.detail, actor: id, audience: [id], subject: fact.id },
    draft => { draft.actors[id].facts.push(fact); });
}

function settleBoundaries(journal: Journal, wake: (actor: Resident, cause: string) => void, rulings: Record<string, RulingResult>, trials: Map<string, Trial>,
  batch: typeof wake) {
  const world = journal.world, minute = world.minute;
  for (const lot of entries(world.lots)) {
    if (lot.material !== 'food' || !lot.quantity || lot.wet < mechanics.spoilThreshold) continue;
    const loss = Math.min(lot.quantity, Math.floor(lot.wet / mechanics.spoilThreshold));
    const event = journal.emit({ category: 'world', title: 'Rain spoiled ' + loss + ' food', detail: world.sites[lot.site].name + ' exceeded the wet exposure threshold.', subject: lot.id },
      draft => { draft.lots[lot.id].quantity -= loss; draft.lots[lot.id].wet %= mechanics.spoilThreshold; draft.totals.lost.food += loss; });
    residents.filter(id => world.actors[id].site === lot.site && !world.actors[id].route).forEach(id => wake(id, event.id));
  }
  for (const effect of world.schedule.filter(item => item.minute === minute)) {
    const invalid = effect.condition === 'cache_exposed' && (reduction(journal.world, 'cache') === 0 || !entries(journal.world.lots).some(lot => lot.site === 'cache' && lot.material === 'food' && lot.quantity));
    const event = journal.emit({ category: 'world', title: invalid ? 'Conditional event cancelled' : effect.text, detail: invalid ? 'The cache exposure precondition no longer holds.' : 'Scheduled ' + effect.kind + ' boundary.', subject: effect.site ?? effect.kind, causes: effect.sources ?? (effect.source ? [effect.source] : []) }, draft => {
      if (invalid) return;
      switch (effect.kind) {
        case 'rain':
        case 'warning':
        case 'clear': draft.weather = effect.kind; break;
        case 'close_site': if (effect.site && !draft.blocked.includes(effect.site)) draft.blocked.push(effect.site); break;
        case 'open_site': draft.blocked = draft.blocked.filter(id => id !== effect.site); break;
        case 'absence': draft.unavailable = effect.actor ? [...new Set([...draft.unavailable, effect.actor])] : ['bryn']; break;
        case 'return': draft.unavailable = effect.actor ? draft.unavailable.filter(actor => actor !== effect.actor) : []; break;
        case 'needs':
          for (const actor of entries(draft.actors)) for (const material of ['food', 'water'] as const) {
            if (actor.carrying[material]) { actor.carrying[material]!--; draft.totals.consumed[material]++; actor.needs[material] = Math.max(0, actor.needs[material] - 1); }
            else { actor.needs[material]++; draft.totals.unmet += mechanics.needInterval / 60; }
          }
          if (minute + mechanics.needInterval <= draft.horizon) draft.schedule.push({ ...effect, minute: minute + mechanics.needInterval });
          break;
        case 'review': {
          const interval = draft.engine ? 1440 : mechanics.planInterval;
          if (minute + interval < draft.horizon) draft.schedule.push({ ...effect, minute: minute + interval, text: 'Routine planning window' });
          break;
        }
      }
    });
    if (invalid) continue;
    if (effect.kind === 'return') wake(effect.actor ?? 'bryn', event.id);
    if (effect.kind === 'followup' && effect.actor) {
      const recipient = effect.actor;
      for (const cause of effect.sources ?? [effect.source ?? event.id]) wake(recipient, cause);
    }
    for (const actor of entries(journal.world.actors)) {
      if ((effect.kind === 'warning' || effect.kind === 'rain' || effect.kind === 'clear') && !actor.route && world.sites[actor.site].exposure > 0) {
        observeLocally(journal, actor.id);
        wake(actor.id, event.id);
      }
      if (effect.kind === 'review' || effect.kind === 'needs') {
        observeLocally(journal, actor.id);
        if (effect.kind === 'review' || actor.needs.food || actor.needs.water) wake(actor.id, event.id);
      }
    }
  }
  for (const actor of entries(journal.world.actors)) {
    const route = actor.route;
    if (!route || route.end > minute) continue;
    if (journal.world.blocked.includes(route.to)) {
      if (route.waitSince === undefined) {
        journal.emit({ category: 'world', title: 'Arrival held at closed site', detail: 'The resident is waiting at the approach. The destination remains reserved.',
          actor: actor.id, subject: route.to, causes: [route.receipt] }, draft => {
          draft.actors[actor.id].route!.waitSince = minute;
        });
      }
      continue;
    }
    const event = journal.emit({ category: 'world', title: actor.name + ' arrived at ' + world.sites[route.to].name.toLowerCase(),
      detail: route.waitSince === undefined ? 'Reached the reserved standing position.' : 'Reached the reserved position after waiting ' + (minute - route.waitSince) + ' simulated minutes.',
      actor: actor.id, subject: route.to, causes: [route.receipt] }, draft => {
      const person = draft.actors[actor.id];
      person.site = route.to; person.slot = route.slot; person.route = null;
      draft.totals.travel += route.end - route.start;
      draft.receipts[route.receipt].state = 'completed';
    });
    observeLocally(journal, actor.id);
    const routineTravel = world.attention === 'batched-v2' && entries(world.agreements).some(agreement =>
      agreement.state === 'active' && agreement.routine?.progress?.receipts.at(-1) === route.receipt);
    const collaborationTravel = entries(world.collaborations ?? {}).some(thread => thread.revisions.at(-1)?.pending === route.receipt &&
      thread.revisions.at(-1)?.state === 'active');
    if (!routineTravel && !collaborationTravel) batch(actor.id, event.id);
  }
  for (const project of entries(journal.world.projects)) {
    const worker = project.worker, receipt = project.receipt;
    if (project.finish === null || project.finish > minute || !worker || !receipt) continue;
    if (journal.world.unavailable.includes(worker)) {
      journal.emit({ category: 'work', title: 'Paused work during absence', detail: project.name + ' awaits the worker’s return.', actor: worker, subject: project.id, causes: [receipt] },
        draft => { draft.projects[project.id].finish = draft.schedule.find(event => event.kind === 'return' && event.minute > minute)?.minute ?? draft.horizon; });
      continue;
    }
    const observed = project.experiment ? measureProtection(project, journal.world.sites[project.site].exposure) : project.effect;
    const storage = project.experiment?.storage ? measureStorage(project) : undefined;
    const result = storage === undefined ? 'Measured exposure reduction: ' + observed + '.' : 'Measured additional storage: ' + storage + ' stock units.';
    const event = journal.emit({ category: 'work', title: 'Completed ' + project.name.toLowerCase(), detail: project.labor + ' labor-minutes logged. ' + result +
      (project.experiment ? ' Modeled materials test: ' + project.experiment.measurement : ''),
      actor: worker, subject: project.id, causes: [receipt, ...(project.ruling ? [project.ruling] : [])] },
    draft => {
      const job = draft.projects[project.id];
      job.stage = 'completed'; job.finish = null; job.completed = minute;
      if (job.experiment) {
        job.effect = observed;
        job.experiment.observed = observed;
        if (job.experiment.storage) job.experiment.storage.observed = storage;
        draft.actors[worker].facts.push({ id: 'measurement:' + job.id, label: job.name + ' measurement',
          source: job.id, minute, detail: (storage === undefined ? 'Modeled exposure reduction: ' + observed + '.' : result) + ' ' + job.experiment.measurement });
      }
      const person = draft.actors[worker];
      person.work = null;
      if (!person.recipes.includes(project.id)) person.recipes.push(project.id);
      draft.receipts[receipt].state = 'completed';
      draft.totals.labor += project.labor;
      for (const [material, quantity] of Object.entries(project.inputs)) draft.totals.built[material as Material] += quantity;
    });
    fulfill(journal, project.id, event.id, worker);
    wake(worker, event.id);
  }
  for (const agreement of entries(journal.world.agreements)) {
    if (agreement.due > minute || !['active', 'proposed'].includes(agreement.state)) continue;
    const event = journal.emit({ category: 'agreement', title: 'Agreement expired', detail: agreement.title + (agreement.shared ? ' · withdrawal permission ended.' : ' · no completion evidence by its deadline.'), subject: agreement.id, audience: agreement.parties, causes: [agreement.id] },
      draft => {
        draft.agreements[agreement.id].state = 'expired';
        if (agreement.state === 'active' && !agreement.shared) for (const person of agreement.parties.filter(person => person !== agreement.owner)) {
          const trust = draft.actors[person].trust;
          trust[agreement.owner] = Math.max(-5, (trust[agreement.owner] ?? 0) - 1);
        }
      });
    agreement.parties.forEach(id => wake(id, event.id));
  }
  runOccurrences(journal, wake);
  runCollaborations(journal, wake);
  runOperations(journal, rulings, trials);
  deliver(journal, batch);
}

function queueDecisionReview(journal: Journal, actor: Resident, causes: string[], immediate = false) {
  const interval = journal.world.attention === 'batched-v2' ? 240 : 60;
  const minute = immediate ? journal.world.minute + 1 : (Math.floor(journal.world.minute / interval) + 1) * interval;
  if (minute >= journal.world.horizon) return;
  journal.emit({ category: 'world', title: 'Queued a decision review', detail: immediate
    ? journal.world.attention === 'batched-v2' ? 'A requested or time-sensitive decision is due.' : 'The resident asked to respond to this message.'
    : journal.world.attention === 'batched-v2' ? 'Pending observations share the next decision review.' : 'Routine arrivals and messages share the next decision review.',
    actor, audience: [actor], causes }, draft => {
    const pending = draft.schedule.find(item => item.kind === 'followup' && item.actor === actor && item.minute === minute);
    if (pending) pending.sources = [...new Set([...(pending.sources ?? []), ...causes])];
    else draft.schedule.push({ kind: 'followup', actor, sources: causes, minute, text: 'Resident decision review' });
  });
}

export function planIntervention(text: string, closure?: RouteClosure, siteName?: string): Intervention {
  if (closure) return { milestones: [
    { kind: 'close_site', site: closure.site, earliest: 1, latest: 1, condition: 'always', text: siteName + ' closes after an observer intervention.' },
    { kind: 'open_site', site: closure.site, earliest: closure.minutes + 1, latest: closure.minutes + 1, condition: 'always', text: siteName + ' reopens.' },
  ] };
  return { milestones: [
    { kind: 'warning', earliest: 1, latest: 1, condition: 'always', text: 'Intervention warning: ' + text.slice(0, 160) },
    { kind: 'rain', earliest: 10, latest: 10, condition: 'cache_exposed', text: 'Intervention: rain reaches the exposed cache.' },
    { kind: 'clear', earliest: 150, latest: 150, condition: 'always', text: 'Intervention weather window ends.' },
  ] };
}

export function prepareScene(previous: World, number: number, rulings: SceneInput['rulings'] = {}, intervention?: SceneInput['intervention']) {
  if (previous.chronicle) return prepareChronicle(previous, number);
  const journal = new Journal(previous, number), trials = new Map<string, Trial>(), reasons = new Map<Resident, string[]>();
  const waiting = new Map<Resident, string[]>();
  const add = (target: Map<Resident, string[]>) => (actor: Resident, cause: string) =>
    target.set(actor, [...new Set([...(target.get(actor) ?? []), cause])]);
  const wake = add(reasons);
  if (intervention) {
    const source = 'intervention:' + number;
    journal.emit({ category: 'world', title: 'Observer injected an event', detail: intervention.text, subject: source }, draft => {
      for (const [index, candidate] of intervention.outline.milestones.entries()) {
        if (candidate.earliest > candidate.latest) continue;
        const minute = draft.minute + candidate.earliest + seedNumber(draft.seed + source + index) % (candidate.latest - candidate.earliest + 1);
        if (minute <= draft.horizon && (!('site' in candidate) || Object.hasOwn(draft.sites, candidate.site))) {
          draft.schedule.push({ minute, kind: candidate.kind, text: candidate.text, condition: candidate.condition, source,
            ...('site' in candidate ? { site: candidate.site } : {}) });
        }
      }
    });
  } else {
    const minute = nextMinute(previous), elapsed = minute - previous.minute;
    journal.emit({ category: 'world', title: 'Scene boundary', detail: elapsed ? 'Advanced ' + elapsed + ' simulated minutes.' : 'Opened the initial decision window.' }, draft => {
      draft.minute = minute;
      for (const lot of entries(draft.lots)) {
        if (lot.material !== 'food' || !lot.quantity) continue;
        if (previous.weather === 'rain') lot.wet += elapsed * reduction(previous, lot.site);
        else lot.wet = Math.max(0, lot.wet - elapsed * 2);
      }
      if (draft.engine) for (const actor of entries(draft.actors)) {
        if (!actor.condition || draft.unavailable.includes(actor.id)) continue;
        const shelter = actor.condition.shelter ? previous.projects[actor.condition.shelter] : undefined;
        const protection = shelter?.site === actor.site && shelter.stage === 'completed' && !actor.route ? shelter.effect : 0;
        const exposure = Math.max(0, previous.sites[actor.site].exposure - protection);
        actor.condition.wetMinutes = previous.weather === 'rain' && exposure > 0
          ? actor.condition.wetMinutes + elapsed * exposure / 3
          : Math.max(0, actor.condition.wetMinutes - elapsed);
        if (actor.route || (shelter && (shelter.site !== actor.site || shelter.stage !== 'completed'))) actor.condition.shelter = null;
      }
      for (const actor of entries(draft.actors)) if (actor.intention && actor.intention.expires < minute) actor.intention = null;
    });
    recoverResources(journal, previous.minute);
    settleBoundaries(journal, wake, rulings, trials, previous.attention ? add(waiting) : wake);
    journal.emit({ category: 'world', title: 'Queue reconciled', detail: 'Processed due local boundaries.' }, draft => {
      draft.schedule = draft.schedule.filter(item => item.minute > minute);
    });
  }
  let snapshot = journal.world;
  if (snapshot.minute < snapshot.horizon && !intervention) {
    for (const actor of entries(snapshot.actors)) {
      if (actor.intention) for (const event of journal.events) {
        const pattern = { message: 'Delivered', project_blocked: 'declined|blocked|unresolved', arrival: 'arrived', weather: 'rain|cloud', work_completed: 'Completed' }[actor.intention.kind];
        if (new RegExp(pattern, 'i').test(event.title) && (!actor.intention.subjectId || event.subject === actor.intention.subjectId) &&
          (event.audience ? event.audience.includes(actor.id) : event.actor === actor.id || ['warning', 'rain', 'clear'].includes(event.subject ?? '') && !actor.route && snapshot.sites[actor.site].exposure > 0)) wake(actor.id, event.id);
      }
    }
  }
  if (snapshot.attention && !intervention && snapshot.minute < snapshot.horizon) {
    for (const actor of residents) {
      const arrivals = waiting.get(actor) ?? [];
      if (!reasons.has(actor) || snapshot.unavailable.includes(actor)) {
        if (arrivals.length) queueDecisionReview(journal, actor, arrivals);
        continue;
      }
      const pending = journal.world.schedule.filter(item => item.kind === 'followup' && item.actor === actor && item.sources);
      for (const cause of [...arrivals, ...pending.flatMap(item => item.sources!)]) wake(actor, cause);
      if (pending.length) journal.emit({ category: 'world', title: 'Combined pending observations',
        detail: 'Included pending messages and arrivals in the current decision review.', actor, audience: [actor],
        causes: pending.flatMap(item => item.sources!) }, draft => {
        draft.schedule = draft.schedule.filter(item => item.kind !== 'followup' || item.actor !== actor || !item.sources);
      });
    }
    snapshot = journal.world;
  }
  const turnOrder = residents.filter(id => reasons.has(id)).sort((a, b) => {
    const urgent = (id: Resident) => Number(reasons.get(id)?.some(cause => journal.events.some(event => event.id === cause && event.title === 'Agreement expired')));
    return urgent(b) - urgent(a) || snapshot.actors[a].opportunities - snapshot.actors[b].opportunities ||
      (residents.indexOf(a) + number) % residents.length - (residents.indexOf(b) + number) % residents.length;
  });
  const turns: Turn[] = turnOrder.filter(id => !snapshot.unavailable.includes(id) && snapshot.minute < snapshot.horizon).map(actor => {
    const view = actorView(snapshot, actor);
    return { actor, id: 's' + number + ':decision:' + actor, unread: view.unread, reasons: reasons.get(actor)!, digest: decisionDigest(view),
      deadline: reasons.get(actor)!.some(cause => journal.events.some(event => event.id === cause && (['needs', 'rain'].includes(event.subject ?? '') || (!!snapshot.engine &&
          ['Routine work missed', 'Agreement expired'].includes(event.title))))) };
  });
  const availability: Opportunity[] = turnOrder.map(actor => ({ actor, reasons: reasons.get(actor)!, state: turns.some(turn => turn.actor === actor) ? 'eligible' : 'deferred',
    detail: snapshot.unavailable.includes(actor) ? 'Temporarily unavailable.' : undefined }));
  if (!intervention) journal.emit({ category: 'world', title: 'Decision window', detail: turns.length + ' eligible resident' + (turns.length === 1 ? '' : 's') + '.', causes: [] }, draft => { draft.opportunities = availability; });
  return { journal, turns, trials };
}

export function runScene(previous: World, number: number, input: SceneInput): { scene: Scene; trials: Map<string, Trial>; proposals: Map<string, Plan> } {
  if (previous.engine === 'settlement-v1') {
    if (!input.settlement) throw new Error('A settlement-v1 scene needs settlement input.');
    // Each save replays through the engine its rules version was recorded with (rules '3': the frozen copy).
    return { scene: engineFor(previous).runSettlement(previous, number, input.settlement), trials: new Map(), proposals: new Map() };
  }
  if (previous.chronicle) return { scene: runChronicle(previous, number, input), trials: new Map(), proposals: new Map() };
  const { journal, turns, trials } = prepareScene(previous, number, input.rulings, input.intervention);
  const frozen = journal.world;
  const inputs = new Map(input.decisions.map(turn => [turn.id, turn.result]));
  const opportunities: Opportunity[] = [];
  const proposals = new Map<string, Plan>();
  const collaborations: Plan[] = [];
  for (const turn of turns) {
    const result = inputs.get(turn.id), error = result?.envelope ? validateDecision(frozen, turn.actor, result.envelope) : result?.error;
    if (result?.routine) {
      opportunities.push({ actor: turn.actor, reasons: turn.reasons, state: 'routine', detail: result.routine });
      journal.emit({ category: 'world', title: frozen.actors[turn.actor].name + ' · continued committed work', detail: result.routine, actor: turn.actor, subject: turn.id, causes: turn.reasons });
      continue;
    }
    if (input.routines && !result?.envelope || !result || error || !result.envelope) {
      const state = input.routines ? 'routine' : result?.deferred || !result ? 'deferred' : 'failed';
      const detail = error ?? (input.routines ? 'Observer continued with local routines.' : 'No resident decision was supplied.');
      opportunities.push({ actor: turn.actor, reasons: turn.reasons, state, detail });
      const canReview = frozen.attention === 'batched-v2' && state === 'failed' && !!result?.attempts.length;
      const failure = journal.emit({ category: 'failure', title: frozen.actors[turn.actor].name + ' · ' + state, detail, actor: turn.actor, subject: turn.id, causes: turn.reasons },
        canReview ? draft => { draft.actors[turn.actor].proposalFeedback = { minute: draft.minute, disposition: 'blocked', detail, proposal: turn.id }; } : undefined);
      if (canReview) queueDecisionReview(journal, turn.actor, [failure.id]);
      continue;
    }
    const plan: Plan = { id: turn.id, actor: turn.actor, envelope: result.envelope, digest: turn.digest, triggers: turn.reasons,
      source: result.attempts.length ? 'live' : 'scripted', attempts: result.attempts };
    acceptPlan(journal, plan, turn.unread);
    if (plan.envelope.collaboration) collaborations.push(plan);
    if (frozen.engine === 'emergent-v1' && plan.envelope.proposal) proposals.set(plan.id, plan);
    opportunities.push({ actor: turn.actor, reasons: turn.reasons, state: 'accepted', decision: turn.id });
  }
  runOperations(journal, input.rulings, trials);
  for (const plan of collaborations) applyCollaboration(journal, plan, (actor, cause) => {
    const subject = journal.events.find(event => event.id === cause)?.subject;
    const terms = subject ? journal.world.collaborations?.[subject]?.revisions.at(-1) : undefined;
    queueDecisionReview(journal, actor, [cause], terms?.state === 'proposed' && terms.reviewAt <= (Math.floor(journal.world.minute / 240) + 1) * 240);
  }, frozen);
  for (const [id, plan] of proposals) {
    const record = input.interpretations?.[id];
    if (record) applyInterpretation(journal, plan, record, input.structuredAssessments);
    else journal.emit({ category: 'ruling', title: 'Proposal awaits interpretation', detail: plan.envelope.proposal!.intent,
      actor: plan.actor, subject: id + ':proposal', causes: [id] });
    if (record) shareProposalFeedback(journal, plan);
  }
  if (journal.world.attention === 'batched-v2') {
    for (const event of journal.events.slice()) {
      if (event.category !== 'agreement' || !event.subject) continue;
      const agreement = journal.world.agreements[event.subject];
      if (agreement?.state !== 'proposed' || !event.change.agreements?.[agreement.id]) continue;
      if (!['Proposed a recurring arrangement', 'Proposed replacement terms', 'Proposed an agreement', 'Proposed a material exchange',
        'Proposed a shared stock agreement', 'Agreement updated'].includes(event.title)) continue;
      for (const member of agreement.parties.filter(person => !agreement.accepted.includes(person))) {
        queueDecisionReview(journal, member, [event.id], agreement.due <= (Math.floor(journal.world.minute / 240) + 1) * 240);
      }
    }
    for (const actor of residents) {
      const feedback = journal.world.actors[actor].proposalFeedback;
      if (!feedback || !['blocked', 'missing_fact', 'uncertain', 'rejected'].includes(feedback.disposition) ||
        feedback.proposal === previous.actors[actor].proposalFeedback?.proposal) continue;
      const outcome = journal.events.findLast(event => event.subject === feedback.proposal + ':proposal');
      if (outcome) queueDecisionReview(journal, actor, [outcome.id]);
    }
  }
  for (const thread of entries(journal.world.collaborations ?? {})) {
    const current = thread.revisions.at(-1);
    if (current?.state !== 'active' || current.handoffScene === null || current.handoffScene > journal.scene) continue;
    const { actor, action } = current.terms.steps[current.step];
    if (action.kind !== 'handoff') continue;
    const evidence = journal.events.find(event => entries(event.change.receipts ?? {}).some(receipt =>
      receipt.actor === actor && receipt.state === 'completed' && receipt.operation.op === action.evidence &&
      (!action.target || receipt.operation.target === action.target)));
    if (evidence && !turns.some(turn => turn.actor === actor && turn.reasons.includes(evidence.id))) {
      queueDecisionReview(journal, actor, [evidence.id], current.reviewAt <= (Math.floor(journal.world.minute / 240) + 1) * 240);
    }
  }
  const nextWake = new Map<Resident, string>();
  const speech = new Map<Resident, string[]>();
  deliver(journal, (id, cause) => {
    if (journal.world.attention) speech.set(id, [...(speech.get(id) ?? []), cause]);
    else nextWake.set(id, cause);
  });
  for (const [actor, causes] of speech) {
    const intention = journal.world.actors[actor].intention;
    const immediate = intention?.kind === 'message' && intention.expires >= journal.world.minute + 1 &&
      (!intention.subjectId || journal.events.some(event => causes.includes(event.id) && event.subject === intention.subjectId));
    queueDecisionReview(journal, actor, causes, immediate);
  }
  if (nextWake.size) {
    journal.emit({ category: 'world', title: 'Queued a local follow-up', detail: 'Speech follow-ups wait at least one simulated minute.' }, draft => {
      if (draft.minute < draft.horizon) for (const [actor, source] of nextWake) {
        draft.schedule.push({ kind: 'followup', actor, source, minute: draft.minute + 1, text: 'Speech follow-up' });
      }
    });
  }
  if (!input.intervention) journal.emit({ category: 'world', title: 'Scene complete', detail: opportunities.length ? 'Committed the bounded decision window.' : 'Committed local world transitions.' }, draft => {
    draft.opportunities = [...frozen.opportunities.filter(opportunity => opportunity.state === 'deferred'), ...opportunities];
    for (const opportunity of opportunities) draft.actors[opportunity.actor].opportunities++;
  });
  return { scene: { number, minute: journal.world.minute, hash: worldHash(journal.world), events: journal.events, state: journal.world, input }, trials, proposals };
}

export function baseline(world: World, number = 0): Scene {
  return { number, minute: world.minute, state: world, hash: worldHash(world), events: [], input: { decisions: [], rulings: {}, routines: false } };
}

export function metrics(world: World) {
  const messages = entries(world.messages);
  const contact = Object.fromEntries(residents.map(source => [source, Object.fromEntries(residents.filter(id => id !== source).map(target => [target, messages.filter(message => message.sender === source && message.delivery[target] !== undefined).length]))]));
  const receipts = entries(world.receipts), plans = entries(world.decisions);
  const participants = Object.fromEntries(residents.map(actor => {
    const outgoing = messages.filter(message => message.sender === actor);
    const actions = receipts.filter(receipt => receipt.actor === actor);
    return [actor, {
      firstContact: outgoing[0]?.id ?? null,
      firstDelivery: outgoing.flatMap(message => Object.values(message.delivery)).sort((a, b) => a - b)[0] ?? null,
      noActionDecisions: plans.filter(plan => plan.actor === actor && plan.envelope.operations.length === 0 && !plan.envelope.proposal && !plan.envelope.collaboration).length,
      completedOperations: Object.fromEntries([...new Set(actions.map(receipt => receipt.operation.op))]
        .map(op => [op, actions.filter(receipt => receipt.operation.op === op && receipt.state === 'completed').length])),
      taughtRecipes: world.actors[actor].recipes.filter(id => world.projects[id]?.author !== actor),
    }];
  }));
  const replyTrace = messages.flatMap(message => {
    if (!message.replyTo || !Object.keys(message.delivery).length) return [];
    const original = world.messages[message.replyTo];
    const received = original?.delivery[message.sender];
    return received === undefined ? [] : [{ request: message.replyTo, reply: message.id, minutes: message.sent - received }];
  });
  const remaining = Object.fromEntries(materials.map(material => [material, entries(world.lots).filter(lot => lot.material === material)
    .reduce((sum, lot) => sum + lot.quantity, 0) + entries(world.actors).reduce((sum, actor) => sum + (actor.carrying[material] ?? 0), 0)]));
  return {
    minute: world.minute, authored: messages.length, delivered: messages.reduce((sum, message) => sum + Object.keys(message.delivery).length, 0),
    ...(world.chronicle ? { chronicle: {
      year: world.chronicle.year, generation: world.chronicle.generation, population: world.chronicle.population,
      reserves: world.chronicle.reserves, shortageYears: world.chronicle.shortageYears, totalShortage: world.chronicle.totalShortage,
      collapseYear: world.chronicle.collapseYear, messages: world.chronicle.correspondence.length,
      linkedReplies: world.chronicle.correspondence.filter(message => message.replyTo).length,
      facilities: entries(world.chronicle.infrastructure).filter(asset => asset.condition > .02).length,
      jointPractices: entries(world.chronicle.practices).filter(practice => chronicleParticipants(practice.terms, world.chronicle!.settings.society).length > 1 && practice.effectiveYears > 0).length,
      recordedPractices: entries(world.chronicle.practices).filter(practice => practice.recorded).length,
    } } : {}),
    read: messages.reduce((sum, message) => sum + Object.keys(message.read).length, 0), replies: messages.filter(message => message.replyTo && Object.keys(message.delivery).length).length,
    contact, participants, replyTrace, remaining,
    sharedStocks: entries(world.agreements).filter(agreement => agreement.shared).map(({ id, state, shared, evidence }) => ({ id, state, shared, evidence })),
    opportunities: Object.fromEntries(entries(world.actors).map(actor => [actor.id, actor.opportunities])),
    firstActions: Object.fromEntries(residents.map(actor => [actor, entries(world.receipts).find(receipt => receipt.actor === actor && receipt.state !== 'failed' && receipt.state !== 'skipped')?.id ?? null])),
    priorities: entries(world.actors).flatMap(actor => actor.priorities.map(priority => ({ actor: actor.id, ...priority }))),
    projects: entries(world.projects).filter(project => project.stage === 'completed').map(({ id, worker, effect, ruling }) => ({ id, worker, effect, ruling })),
    fulfilled: entries(world.agreements).filter(agreement => agreement.state === 'fulfilled').map(agreement => ({ id: agreement.id, evidence: agreement.evidence })),
    availableSupply: Object.fromEntries(materials.map(material => [material, world.totals.initial[material] + (world.totals.recovered?.[material] ?? 0)])),
    needs: Object.fromEntries(residents.map(id => [id, world.actors[id].needs])),
    balances: Object.fromEntries(materials.map(material => [material, entries(world.lots).filter(lot => lot.material === material).reduce((sum, lot) => sum + lot.quantity, 0)
      + entries(world.actors).reduce((sum, actor: Actor) => sum + (actor.carrying[material] ?? 0), 0)
      + entries(world.projects).filter(project => project.stage === 'working').reduce((sum, project) => sum + (project.inputs[material] ?? 0), 0)
      + world.totals.built[material] + world.totals.lost[material] + world.totals.consumed[material]])),
    labor: world.totals.labor, travel: world.totals.travel, spoiled: world.totals.lost.food, unmetHours: world.totals.unmet,
    ruleSet: world.ruleSet, replayHash: worldHash(world), dispositionCounts: Object.fromEntries(['failed', 'skipped', 'scheduled', 'completed'].map(state => [state, entries(world.receipts).filter(receipt => receipt.state === state).length])),
  };
}

export function compareReplays(scenes: Scene[]) {
  let last = scenes[0];
  if (!last) return { valid: false, scenes: [], manifestHash: digest([]) };
  const evidenceMatches = (scene: Scene) => !scene.evidence ||
    scene.evidence.input === digest(scene.input) && scene.evidence.journal === digest(scene.events);
  const initial = worldHash(last.state);
  const checks = [{ number: last.number, expected: last.hash, actual: initial,
    stored: initial, journal: initial, eventMatch: last.events.length === 0 && evidenceMatches(last) }];
  let sequencesMatch = true;
  for (const record of scenes.slice(1)) {
    const previous = last;
    sequencesMatch &&= record.number === previous.number + 1;
    last = runScene(previous.state, record.number, record.input).scene;
    const stored = worldHash(record.state);
    const journalState = record.events.reduce(reduce, previous.state);
    const journal = worldHash(journalState);
    checks.push({ number: record.number, expected: record.hash, actual: last.hash, stored, journal,
      eventMatch: digest(record.events) === digest(last.events) && record.minute === last.minute && evidenceMatches(record) &&
        digest(record.state) === digest(last.state) && digest(journalState) === digest(last.state) });
  }
  return { valid: sequencesMatch && checks.every(check => check.expected === check.actual &&
    check.expected === check.stored && check.expected === check.journal && check.eventMatch),
    scenes: checks, manifestHash: digest(checks) };
}
