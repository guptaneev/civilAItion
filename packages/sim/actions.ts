import { decisionSchema, materials, residents } from '../contracts/index.ts';
import type { Actor, Agreement, Category, Decision, Fact, Material, Message, Operation, Plan, Precedent, Project, Receipt, Resident, RulingResult, World } from '../contracts/index.ts';
import { designSpecs, mechanismFor, resolveTrial, trialFor } from '../adjudication/index.ts';
import type { Trial } from '../adjudication/index.ts';
import { digest, mechanics } from '../scenarios/index.ts';
import { atSlot, findRoute, openSlot } from './navigation.ts';
import type { Journal } from './journal.ts';
import { storageLimit } from './resources.ts';

export function knownIds(world: World, actor: Actor): Set<string> {
  return new Set([
    ...(world.engine && !actor.route ? Object.values(world.lots)
      .filter(lot => lot.site === actor.site && (lot.owner === null || lot.owner === actor.id))
      .map(lot => lot.id) : []),
    ...actor.facts.map(fact => fact.id),
    ...(world.attention === 'batched-v2' ? actor.facts.flatMap(fact => fact.witnessedLots ?? []) : []),
    ...Object.values(world.collaborations ?? {}).filter(thread => thread.members.includes(actor.id)).flatMap(thread =>
      world.collaborationVersion === 'v2' ? [
        thread.id, ...thread.shared, ...thread.recent.map(update => update.source),
        ...thread.revisions.flatMap(revision => [revision.decision, ...revision.receipts]),
      ] : thread.shared),
    ...Object.values(world.messages).filter(message => message.sender === actor.id || message.delivery[actor.id] !== undefined).map(message => message.id),
    ...Object.values(world.projects).filter(project => project.author === actor.id || project.site === actor.site || actor.recipes.includes(project.id)).map(project => project.id),
    ...Object.values(world.agreements).filter(agreement => agreement.parties.includes(actor.id)).map(agreement => agreement.id),
    ...Object.values(world.receipts).filter(receipt => receipt.actor === actor.id).map(receipt => receipt.id),
    ...Object.keys(world.sites), ...residents,
  ]);
}

export function validateDecision(world: World, actor: Resident, raw: Decision): string | null {
  const parsed = decisionSchema.safeParse(raw);
  if (!parsed.success) return 'The decision did not match the resident schema.';
  const envelope = parsed.data;
  if (envelope.collaboration && !world.collaborations) return 'This save does not support collaboration threads.';
  const ids = envelope.operations.map(operation => operation.id);
  if (ids.length !== new Set(ids).size) return 'Operation IDs must be unique.';
  if (envelope.operations.filter(op => op.op === 'communicate').length > 3 || envelope.operations.filter(op => op.dependsOn.length).length > 2) return 'The envelope exceeded its message or dependency allowance.';
  if (envelope.operations.some((op, i) => op.dependsOn.some(dep => !ids.slice(0, i).includes(dep.id)))) return 'Dependencies must refer to earlier operations in this decision.';
  const known = knownIds(world, world.actors[actor]);
  const proposal = envelope.proposal;
  if (proposal) {
    const knownObject = (id: string) => known.has(id) || (!!world.attention && materials.some(material => material === id));
    if (world.engine !== 'emergent-v1' || proposal.evidence.some(id => !known.has(id)) || proposal.objects.some(id => !knownObject(id))) {
      return 'The proposal requires the emergent profile and locally known references.';
    }
  }
  if ([...envelope.references, ...(envelope.priority?.references ?? [])].some(id => !known.has(id))) return 'A cited record is unavailable to this resident.';
  const prior = world.actors[actor].priorities.at(-1);
  const active = prior && prior.action !== 'retire';
  if (envelope.priority && ((envelope.priority.action === 'adopt' && active) || (envelope.priority.action !== 'adopt' && !active))) return 'The priority update does not match the resident’s current priority.';
  return null;
}

function receipt(journal: Journal, record: Receipt, category: Category, title: string, subject: string, apply?: (world: World) => void, extraCauses: string[] = [], audience?: Resident[]) {
  journal.emit({ category, title, detail: record.detail, actor: record.actor, audience, subject, causes: [record.decision, ...extraCauses] }, world => {
    apply?.(world);
    world.receipts[record.id] = record;
  });
}
type Result = { category: Category; title: string; detail: string; subject?: string; scheduled?: boolean; apply?: (draft: World) => void; causes?: string[]; audience?: Resident[] };
const fail = (detail: string): Result => ({ category: 'failure', title: 'World agent declined operation', detail });
const amount = (carrying: Actor['carrying']) => Object.values(carrying).reduce((sum, quantity) => sum + quantity, 0);
const near = (actor: Actor, site: string) => !actor.route && actor.site === site;
function reservedAt(world: World, target: string | null, actor?: Resident) {
  return Object.values(world.projects).filter(project => project.stage === 'working' && (!actor || project.worker === actor))
    .flatMap(project => project.reserved).filter(input => target === null ? input.lot === null : !!input.lot && world.lots[input.lot]?.site === target)
    .reduce((sum, input) => sum + input.quantity, 0);
}

export function observe(world: World, actor: Actor, target: string): Fact | null {
  if (world.sites[target] && near(actor, target)) {
    const site = world.sites[target];
    const visible = Object.values(world.lots).filter(lot => lot.site === target && (lot.owner === null || lot.owner === actor.id));
    const stocks = visible.map(lot => lot.quantity + ' ' + lot.material).join(', ');
    return { id: 'fact:' + actor.id + ':' + target + ':' + world.minute, source: target, label: site.name, detail: site.description + (stocks ? ' Visible stock: ' + stocks + '.' : '') +
      (world.weather !== 'clear' && site.exposure > 0 ? ' Local weather: ' + world.weather + '.' : ''), minute: world.minute,
      ...(world.attention === 'batched-v2' ? { witnessedLots: visible.map(lot => lot.id) } : {}) };
  }
  const project = world.projects[target];
  if (project && near(actor, project.site)) return { id: 'fact:' + actor.id + ':' + target + ':' + world.minute, source: target, label: project.name, detail: 'Observed ' + project.stage + ' project. Measured exposure reduction: ' + project.effect + '.', minute: world.minute };
  return null;
}

function transfer(world: World, actor: Actor, op: Operation, id: string, jointConsent?: Resident[]): Result {
  const { material, quantity, target, destination } = op;
  if (!material || !quantity || !destination || target === destination || actor.route) return fail('Specify a material, a positive quantity, and distinct reachable inventory endpoints.');
  const stock = world.lots[target];
  const person = residents.find(resident => resident === destination);
  const toSite = world.sites[destination];
  const fromHands = target === 'hands';
  const recipient = person ? world.actors[person] : null;
  if (recipient?.id === actor.id) return fail('Use an actual receiving inventory.');
  if (fromHands && (actor.carrying[material] ?? 0) < quantity) return fail('The resident does not carry that quantity.');
  if (!fromHands && (!stock || stock.material !== material || !near(actor, stock.site) || stock.quantity < quantity)) return fail('The source lot is unreachable or has insufficient stock.');
  const grant = Object.values(world.agreements).find(agreement => agreement.target === target && !agreement.exchange && agreement.parties.includes(actor.id) && agreement.parties.includes(stock?.owner ?? actor.id) && agreement.state === 'active' &&
    (!agreement.shared || destination === 'hands' && (agreement.shared.withdrawn[actor.id] ?? 0) + quantity <= agreement.shared.limitPerResident));
  if (!fromHands && stock.owner && stock.owner !== actor.id && !grant) return fail(Object.values(world.agreements).some(agreement => agreement.target === target && agreement.shared && agreement.accepted.includes(actor.id))
    ? 'No active permission covers this withdrawal or the shared allowance is exhausted.' : 'The source owner has not granted withdrawal.');
  if (toSite && (!near(actor, toSite.id) || Object.values(world.lots).filter(lot => lot.site === toSite.id).reduce((sum, lot) => sum + lot.quantity, 0) + reservedAt(world, toSite.id) + quantity > storageLimit(world, toSite.id))) return fail('The receiving site is unreachable or its storage is full.');
  const sharedPlanConsent = recipient && jointConsent?.includes(actor.id) && jointConsent.includes(recipient.id) &&
    !world.unavailable.includes(recipient.id);
  if (recipient && (!near(recipient, actor.site) || (!sharedPlanConsent && !Object.values(world.agreements).some(agreement =>
    agreement.state === 'active' && agreement.parties.includes(recipient.id) && agreement.parties.includes(actor.id) && agreement.target === material)))) return fail('A nearby recipient and an accepted material agreement are required.');
  if (!toSite && !recipient && destination !== 'hands') return fail('The destination is unknown.');
  if (!fromHands && toSite?.id === stock.site) return fail('The material is already at that site.');
  const receiver = recipient ?? (destination === 'hands' ? actor : null);
  if (receiver && amount(receiver.carrying) + reservedAt(world, null, receiver.id) + quantity > mechanics.pocketCapacity) return fail('The receiving inventory is full.');
  return { category: 'work', title: 'Moved ' + quantity + ' ' + material, detail: 'Transferred ' + quantity + ' ' + material + ' from ' + target + ' to ' + destination + '.',
    subject: target, causes: grant ? [grant.id] : [],
    apply(draft) {
      if (fromHands) draft.actors[actor.id].carrying[material] = (actor.carrying[material] ?? 0) - quantity;
      else draft.lots[target].quantity -= quantity;
      if (grant?.shared && stock?.owner !== actor.id) {
        const agreement = draft.agreements[grant.id];
        const shared = agreement.shared!;
        shared.withdrawn[actor.id] = (shared.withdrawn[actor.id] ?? 0) + quantity;
        agreement.evidence = id;
      }
      if (receiver) draft.actors[receiver.id].carrying[material] = (receiver.carrying[material] ?? 0) + quantity;
      if (toSite) {
        const lotId = toSite.id + ':' + material;
        const lot = draft.lots[lotId];
        const evidence = draft.attention === 'batched-v2' ? { lastDelivery: id } : {};
        if (lot?.owner) {
          const separate = lotId + ':' + id;
          draft.lots[separate] = { id: separate, site: toSite.id, quantity, material, owner: null, coverage: 0, wet: 0, ...evidence };
        } else if (lot) {
          lot.wet = Math.floor(lot.wet * lot.quantity / (lot.quantity + quantity));
          lot.quantity += quantity;
          Object.assign(lot, evidence);
        } else draft.lots[lotId] = { id: lotId, site: toSite.id, quantity, material, owner: null, coverage: 0, wet: 0, ...evidence };
      }
    } };
}

function communicate(world: World, actor: Actor, op: Operation, id: string): Result {
  if (op.kind === 'read') {
    const message = world.messages[op.target];
    if (!message || message.delivery[actor.id] === undefined) return fail('This message was not delivered to the resident.');
    return { category: 'message', title: 'Read message', detail: 'Opened a delivered message.', subject: message.id, audience: [actor.id], causes: [message.id],
      apply: draft => { draft.messages[message.id].read[actor.id] ??= world.minute; } };
  }
  if (op.kind === 'teach') {
    const project = world.projects[op.target];
    if (!project || project.stage !== 'completed' || !actor.recipes.includes(project.id)) return fail('The resident cannot teach an unknown recipe.');
    const people = [...new Set(op.to)].filter(person => person !== actor.id);
    if (!people.length || actor.route || people.some(person => !near(world.actors[person], actor.site))) return fail('Recipe teaching requires reachable recipients.');
    return { category: 'agreement', title: 'Shared recipe knowledge', detail: project.name + ' was taught in person.', subject: project.id, audience: people, causes: [project.id],
      apply: draft => { for (const person of people) if (!draft.actors[person].recipes.includes(project.id)) draft.actors[person].recipes.push(project.id); } };
  }
  const channel = op.kind === 'sign' || op.kind === 'speech' || op.kind === 'note' ? op.kind : 'inbox';
  const audience = [...new Set(channel === 'sign' && !op.to.length ? residents.filter(person => person !== actor.id) : op.to)];
  if (!op.text?.trim() || !audience.length || audience.includes(actor.id)) return fail('A message needs text and at least one other resident.');
  if (actor.route && channel !== 'inbox') return fail('Physical communication requires a committed site.');
  const prior = op.replyTo ? world.messages[op.replyTo] : null;
  if (op.replyTo && (!prior || (prior.sender !== actor.id && prior.delivery[actor.id] === undefined) ||
    audience.some(person => person !== prior.sender && prior.delivery[person] === undefined) ||
    (prior.sender !== actor.id && !audience.includes(prior.sender)))) return fail('The reply cannot reference that message or extend its delivered audience.');
  const message: Message = { id: 'msg:' + id, sender: actor.id, recipients: audience, text: op.text, replyTo: op.replyTo,
    sent: world.minute, available: world.minute + (channel === 'speech' ? 0 : mechanics.inboxDelay), channel, site: actor.site, delivery: {}, read: {}, disposition: {} };
  return { category: 'message', title: prior ? 'Sent a linked reply' : 'Sent a message', detail: message.text, subject: message.id, audience,
    causes: prior ? [prior.id] : [], apply: draft => { draft.messages[message.id] = message; } };
}

function commit(world: World, actor: Actor, op: Operation, id: string): Result {
  if (op.kind === 'offer_exchange') {
    const partner = op.to[0], giving = op.material, receiving = materials.find(material => material === op.destination);
    if (op.to.length !== 1 || partner === actor.id || !giving || !receiving || giving === receiving || !op.quantity || !op.text?.trim()) {
      return fail('An exchange offer needs one other party, two different materials, terms, and an equal quantity on each side.');
    }
    const agreement: Agreement = { id: 'agreement:' + id, title: op.text, owner: actor.id, parties: [actor.id, partner], accepted: [actor.id],
      target: 'exchange', due: world.minute + 360, state: 'proposed', evidence: null,
      exchange: { partner, giving, receiving, quantity: op.quantity } };
    return { category: 'agreement', title: 'Proposed a material exchange', detail: agreement.title, audience: agreement.parties, subject: agreement.id,
      apply: draft => { draft.agreements[agreement.id] = agreement; } };
  }
  if (op.kind === 'offer' || op.kind === 'share') {
    const parties = [...new Set([actor.id, ...op.to])];
    if (parties.length < 2 || !op.text?.trim() || (!world.projects[op.target] && !world.lots[op.target] && !materials.includes(op.target as Material))) return fail('An offer needs parties, terms, and a known project or material scope.');
    if (world.lots[op.target]?.owner && world.lots[op.target].owner !== actor.id) return fail('Only the stock owner can offer a withdrawal grant.');
    if (op.kind === 'share' && (world.lots[op.target]?.owner !== actor.id || !op.quantity)) return fail('Sharing requires an owned lot and a maximum withdrawal per resident.');
    const agreement: Agreement = { id: 'agreement:' + id, title: op.text, owner: actor.id, parties, accepted: [actor.id], target: op.target, due: world.minute + (op.quantity ?? 24) * 15, state: 'proposed', evidence: null };
    if (op.kind === 'share') {
      agreement.shared = { limitPerResident: op.quantity!, withdrawn: {} };
      agreement.due = world.minute + 1440;
    }
    return { category: 'agreement', title: agreement.shared ? 'Proposed a shared stock agreement' : 'Proposed an agreement', detail: agreement.title, subject: agreement.id, audience: parties,
      apply: draft => { draft.agreements[agreement.id] = agreement; } };
  }
  const agreement = world.agreements[op.target];
  if (!agreement?.parties.includes(actor.id) || !['proposed', 'active'].includes(agreement.state)) return fail('The resident has no active authority on this agreement.');
  if (op.kind === 'settle_exchange') {
    const terms = agreement.exchange;
    if (!terms || agreement.state !== 'active') return fail('Both residents must accept the exchange before it can settle.');
    const owner = world.actors[agreement.owner], partner = world.actors[terms.partner];
    if (owner.route || !near(partner, owner.site) || (owner.carrying[terms.giving] ?? 0) < terms.quantity ||
      (partner.carrying[terms.receiving] ?? 0) < terms.quantity) {
      return fail('The residents must be together and both have their agreed materials in hand.');
    }
    return { category: 'agreement', title: 'Completed a material exchange', detail: agreement.title, subject: agreement.id, audience: agreement.parties, causes: [agreement.id],
      apply(draft) {
        const left = draft.actors[owner.id].carrying, right = draft.actors[partner.id].carrying;
        left[terms.giving] = left[terms.giving]! - terms.quantity;
        right[terms.receiving] = right[terms.receiving]! - terms.quantity;
        left[terms.receiving] = (left[terms.receiving] ?? 0) + terms.quantity;
        right[terms.giving] = (right[terms.giving] ?? 0) + terms.quantity;
        draft.agreements[agreement.id].state = 'fulfilled';
        draft.agreements[agreement.id].evidence = id;
        for (const [a, b] of [[owner.id, partner.id], [partner.id, owner.id]] as const) {
          const trust = draft.actors[a].trust;
          trust[b] = Math.min(5, (trust[b] ?? 0) + 1);
        }
      } };
  }
  const change = structuredClone(agreement);
  let replaced: Agreement | undefined;
  if (op.kind === 'accept') {
    if (!change.accepted.includes(actor.id)) change.accepted.push(actor.id);
    if (change.accepted.length === change.parties.length) {
      if (change.state === 'proposed' && change.routine?.replaces) {
        replaced = world.agreements[change.routine.replaces];
        if (replaced?.state !== 'active' || replaced.owner !== change.owner) return fail('The original arrangement is no longer available to replace.');
      }
      change.state = 'active';
      if (change.routine && change.routine.next === null && agreement.state === 'proposed') change.routine.next = world.minute + change.routine.interval;
    }
  } else if (op.kind === 'reject') change.state = 'rejected';
  else if (op.kind === 'cancel' && change.owner === actor.id) change.state = 'cancelled';
  else if (op.kind === 'delegate' && change.owner === actor.id && op.to.length === 1 && change.accepted.includes(op.to[0]) && !change.exchange && !world.lots[change.target]?.owner) change.owner = op.to[0];
  else if (op.kind === 'amend' && change.owner === actor.id && op.text?.trim()) {
    change.title = op.text;
    change.due = world.minute + (change.shared ? 1440 : (op.quantity ?? 24) * 15);
    if (change.shared && op.quantity) change.shared.limitPerResident = op.quantity;
    if (change.routine) {
      change.routine.next = null;
      delete change.routine.progress;
      change.due = world.minute + change.routine.interval * (change.routine.remaining + 2);
    }
    change.accepted = [actor.id];
    change.state = 'proposed';
  } else return fail('That agreement transition is unavailable.');
  return { category: 'agreement', title: change.state === 'active' && op.kind === 'accept' ? 'Agreement accepted' : 'Agreement updated',
    detail: change.title + ' · ' + change.state, subject: change.id, audience: change.parties, causes: [change.id, ...(replaced ? [replaced.id] : [])],
    apply: draft => {
      draft.agreements[change.id] = change;
      if (replaced) {
        const previous = draft.agreements[replaced.id];
        previous.state = 'cancelled';
        previous.routine!.next = null;
        previous.evidence = id;
      }
    } };
}

function designForWork(mechanism: string, op: Operation, existing?: Project) {
  if (mechanism !== 'composite_cover') {
    if (!Object.hasOwn(designSpecs, mechanism)) return null;
    const name = mechanism as keyof typeof designSpecs;
    return { ...designSpecs[name], labor: mechanics.labor[name] };
  }
  if (existing) {
    return { label: existing.name, inputs: existing.inputs, labor: existing.labor, reduction: existing.effect };
  }
  const { material, quantity } = op;
  if ((material !== 'reeds' && material !== 'clay') || !quantity || quantity > 4) return null;
  const reduction = material === 'clay' ? Math.min(3, quantity) : Math.ceil(quantity / 2);
  const labor = 18 + quantity * (material === 'clay' ? 8 : 5);
  return { label: 'Composite cover', inputs: { wood: 1, [material]: quantity }, labor, reduction };
}

function work(world: World, actor: Actor, op: Operation, id: string, rulings: Record<string, RulingResult>, trials: Map<string, Trial>): Result {
  const existing = world.projects[op.target];
  const mechanism = existing?.mechanism ?? (op.kind === 'composite_cover' ? op.kind : mechanismFor(op));
  const replication = existing?.stage === 'completed';
  const site = replication ? (op.destination ?? actor.site) : (existing?.site ?? op.target);
  if (!mechanism || !near(actor, site)) return fail('A known design or a bounded material trial needs a reachable work site.');
  if (actor.work || (existing && existing.stage !== 'proposed' && !replication)) return fail('The resident or project already has committed work.');
  const spec = designForWork(mechanism, op, existing);
  if (!spec) return fail('A composite cover needs one wood and between one and four units of reeds or clay.');
  if (existing && (replication || existing.author !== actor.id) && !actor.recipes.includes(existing.id)) return fail('This resident has not been taught this design.');
  const slot = openSlot(world, site);
  if (slot < 0) return fail('No free work footprint is available at this site.');
  const inputs = { ...spec.inputs };
  for (const [material, quantity] of Object.entries(inputs)) {
    const store = Object.values(world.lots).filter(lot => lot.site === site && lot.material === material && (lot.owner === null || lot.owner === actor.id));
    if ((actor.carrying[material as Material] ?? 0) + store.reduce((sum, lot) => sum + lot.quantity, 0) < quantity) return fail('Required inputs are unavailable: ' + quantity + ' ' + material + '.');
  }
  if (op.op === 'propose' && !existing && mechanism !== 'wattle_trial') {
    const project: Project = { id: 'project:' + id, name: op.text?.trim() || spec.label, site, slot, author: actor.id, mechanism,
      stage: 'proposed', worker: null, inputs, labor: spec.labor, finish: null, receipt: null,
      effect: spec.reduction, ruling: null, started: null, completed: null, reserved: [] };
    return { category: 'work', title: 'Proposed a design', detail: project.name, subject: project.id, apply: draft => { draft.projects[project.id] = project; } };
  }

  let precedent: Precedent | null = null;
  let trial: Trial | null = null;
  if (mechanism === 'wattle_trial') {
    const completedTrials = Object.values(world.projects).filter(project => project.mechanism === 'wattle_trial' && project.stage !== 'removed');
    if (completedTrials.some(project => project.site === site && project.stage === 'working')) return fail('A trial is already running at this site.');
    trial = trialFor(world, site, inputs);
    precedent = resolveTrial(world, trial, rulings[trial.key]);
    if (!precedent) {
      if (world.policy === 'selective' && !rulings[trial.key]) trials.set(trial.key, trial);
      return { ...fail(rulings[trial.key]?.error ?? 'The mechanism needs a bounded referee ruling or a reviewed rule.'), category: 'ruling', title: 'Trial unresolved' };
    }
    if (precedent.disposition !== 'trial') {
      const denied = precedent;
      return { ...fail(denied.explanation), category: 'ruling', title: 'Referee declined trial', subject: denied.id,
        apply: draft => { draft.precedents[denied.key] = denied; } };
    }
  }
  const labor = spec.labor;
  const project: Project = { id: replication ? 'project:' + id : (existing?.id ?? 'project:' + id), name: existing?.name || op.text?.trim() || spec.label, site, slot,
    author: existing?.author ?? actor.id, mechanism, stage: 'working', worker: actor.id, inputs, labor, finish: world.minute + labor,
    receipt: id, effect: precedent?.effect ?? spec.reduction, ruling: precedent?.id ?? null, started: world.minute, completed: null, reserved: [] };
  return { category: precedent ? 'ruling' : 'work', title: precedent ? (world.precedents[precedent.key] ? 'Reused a precedent' : 'Recorded a bounded ruling') : 'Started ' + project.name.toLowerCase(),
    detail: (precedent ? precedent.explanation + ' ' : '') + 'Reserved inputs and a work footprint for ' + labor + ' labor-minutes.',
    subject: project.id, scheduled: true, causes: [...(precedent ? [precedent.id] : []), ...(replication ? [existing.id] : [])],
    apply(draft) {
      if (precedent) draft.precedents[precedent.key] = precedent;
      for (const [key, needed] of Object.entries(inputs)) {
        const material = key as Material;
        const used = Math.min(draft.actors[actor.id].carrying[material] ?? 0, needed);
        if (used) project.reserved.push({ lot: null, material, quantity: used });
        draft.actors[actor.id].carrying[material] = (draft.actors[actor.id].carrying[material] ?? 0) - used;
        let left = needed - used;
        for (const lot of Object.values(draft.lots).filter(lot => lot.site === site && lot.material === material && (lot.owner === null || lot.owner === actor.id))) {
          const quantity = Math.min(left, lot.quantity);
          lot.quantity -= quantity;
          if (quantity) project.reserved.push({ lot: lot.id, material, quantity });
          left -= quantity;
          if (!left) break;
        }
      }
      draft.projects[project.id] = project;
      draft.actors[actor.id].work = project.id;
    } };
}

function remove(world: World, actor: Actor, op: Operation): Result {
  const project = world.projects[op.target];
  if (!project || !near(actor, project.site) || (project.author !== actor.id && project.worker !== actor.id) || project.stage === 'removed') return fail('Only the owner or worker can remove this project at its site.');
  return { category: 'work', title: project.stage === 'working' ? 'Cancelled work' : 'Removed assembly', detail: project.name, subject: project.id,
    causes: project.receipt ? [project.receipt] : [],
    apply(draft) {
      if (project.stage === 'working') {
        for (const { lot, material, quantity } of project.reserved) {
          if (lot) draft.lots[lot].quantity += quantity;
          else if (project.worker) {
            const carrying = draft.actors[project.worker].carrying;
            carrying[material] = (carrying[material] ?? 0) + quantity;
          }
        }
        if (project.worker) draft.actors[project.worker].work = null;
        if (project.receipt) draft.receipts[project.receipt].state = 'failed';
      }
      draft.projects[project.id].stage = 'removed';
      draft.projects[project.id].finish = null;
    } };
}

export function adjudicate(journal: Journal, plan: Plan, operation: Operation, rulings: Record<string, RulingResult>, trials: Map<string, Trial>, jointConsent?: Resident[]) {
  const id = plan.id + ':' + operation.id;
  const world = journal.world, actor = world.actors[plan.actor];
  if (world.receipts[id]) return world.receipts[id];
  const dependencies = operation.dependsOn.map(dep => ({ receipt: world.receipts[plan.id + ':' + dep.id], state: dep.state }));
  if (dependencies.some(dep => !dep.receipt || dep.receipt.state === 'scheduled')) return;
  const record: Receipt = { id, actor: actor.id, decision: plan.id, operation, state: 'completed', detail: '' };
  if (dependencies.some(dep => dep.receipt.state !== dep.state)) {
    record.state = 'skipped'; record.detail = 'An earlier operation did not produce the required receipt.';
    receipt(journal, record, 'failure', 'Skipped dependent operation', id, undefined, dependencies.map(dep => dep.receipt.id));
    return record;
  }
  let result: Result;
  switch (operation.op) {
    case 'observe': {
      const fact = observe(world, actor, operation.target);
      result = fact ? { category: 'world', title: 'Observed ' + fact.label.toLowerCase(), detail: fact.detail, subject: fact.id,
        audience: [actor.id], apply: draft => { if (!draft.actors[actor.id].facts.some(item => item.id === fact.id)) draft.actors[actor.id].facts.push(fact); } } : fail('The requested observation is not accessible here.');
      break;
    }
    case 'move': {
      const site = world.sites[operation.target];
      if (world.collaborationVersion === 'v2' && jointConsent && site?.id === actor.site && !actor.route) {
        result = { category: 'world', title: 'Already at agreed destination', detail: 'The resident is already at ' + site.name + '.', subject: site.id };
        break;
      }
      const route = site && findRoute(world, actor.site, site.id);
      const slot = site ? openSlot(world, site.id, actor.id) : -1;
      if (!route || slot < 0 || actor.route || actor.work || site.id === actor.site) {
        result = fail('The route is unavailable, the destination is full, or the resident is already committed.');
        break;
      }
      result = { category: 'world', title: 'Departed for ' + site.name.toLowerCase(), detail: 'Reserved arrival space for a ' + route.minutes + ' minute route.', subject: site.id, scheduled: true,
        apply(draft) {
          draft.actors[actor.id].route = { from: actor.site, to: site.id, points: [atSlot(world.sites[actor.site].point, actor.slot), ...route.points.slice(1, -1), atSlot(site.point, slot)],
            start: world.minute, end: world.minute + route.minutes, slot, receipt: id };
        } };
      break;
    }
    case 'transfer': result = transfer(world, actor, operation, id, jointConsent); break;
    case 'communicate': result = communicate(world, actor, operation, id); break;
    case 'commit': result = commit(world, actor, operation, id); break;
    case 'work':
    case 'propose': result = world.engine === 'emergent-v1'
      ? fail('Use an open-ended proposal for construction in this profile.')
      : work(world, actor, operation, id, rulings, trials); break;
    case 'remove': result = remove(world, actor, operation); break;
  }
  record.state = result.scheduled ? 'scheduled' : (result.category === 'failure' || result.title === 'Trial unresolved' || result.title === 'Referee declined trial') ? 'failed' : 'completed';
  record.detail = result.detail;
  receipt(journal, record, result.category, result.title, result.subject ?? id, result.apply, [...(result.causes ?? []), ...dependencies.map(dep => dep.receipt.id)], result.audience);
  return record;
}

export function acceptPlan(journal: Journal, plan: Plan, unread: string[]) {
  const actor = journal.world.actors[plan.actor];
  journal.emit({ category: 'decision', actor: plan.actor, title: actor.name + ' decided', detail: plan.envelope.rationale || (plan.envelope.operations.length ? 'Submitted a bounded plan.' : 'Chose to take no action.'), subject: plan.id,
    causes: [...new Set([...plan.triggers, ...plan.envelope.references])] }, draft => {
    draft.decisions[plan.id] = plan;
    for (const id of unread) {
      const message = draft.messages[id];
      if (message?.delivery[plan.actor] !== undefined) message.read[plan.actor] ??= draft.minute;
    }
    if (plan.envelope.wakeOn) draft.actors[plan.actor].intention = { ...plan.envelope.wakeOn, expires: draft.minute + plan.envelope.wakeOn.within };
  });
  if (plan.envelope.priority) {
    const priority = plan.envelope.priority;
    journal.emit({ category: 'decision', actor: plan.actor, title: actor.name + ' · priority ' + priority.action, detail: priority.text || priority.reason, subject: plan.id,
      causes: [plan.id, ...priority.references] }, draft => {
      draft.actors[plan.actor].priorities.push({ ...priority, id: plan.id + ':priority', minute: draft.minute });
    });
  }
}

export function decisionDigest(value: unknown) { return digest(value).slice(0, 20); }
