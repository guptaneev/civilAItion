import { interpretationSchema } from '../contracts/index.ts';
import type { Agreement, Material, Resident, Operation, Plan, Project, World, WorldEffect, WorldInterpretationRecord } from '../contracts/index.ts';
import { reviewedProtection, supportedProtection, validateProtectionRule } from '../adjudication/protection-rules.ts';
import { digest } from '../scenarios/index.ts';
import { trialConditions } from '../adjudication/emergent.ts';
import { adjudicate, observe } from './actions.ts';
import type { Journal } from './journal.ts';
import { openSlot } from './navigation.ts';

export function applyInterpretation(journal: Journal, plan: Plan, record: WorldInterpretationRecord, structured?: true) {
  const proposal = plan.envelope.proposal!;
  const subject = plan.id + ':proposal';
  const result = interpretationSchema.parse(record.interpretation);
  let effect = result.effect;
  const actor = journal.world.actors[plan.actor];
  const causes = [plan.id, ...proposal.evidence];
  journal.emit({ category: 'ruling', title: 'World interpretation · ' + result.disposition,
    ...(structured ? { detail: result.rationale, assessment: record }
      : { detail: [result.rationale, ...result.assumptions].join(' · ') }), actor: actor.id, subject, causes });
  const feedback = (draft: World, disposition: string, detail: string) => {
    if (draft.attention === 'batched-v2') draft.actors[actor.id].proposalFeedback = { minute: draft.minute, disposition, detail, proposal: plan.id };
  };
  const reject = (detail: string) => journal.emit({ category: 'failure', title: 'Proposal had no committed effect', detail,
    actor: actor.id, subject, causes }, draft => feedback(draft, 'blocked', detail));
  if (journal.world.attention === 'batched-v2') {
    journal.emit({ category: 'ruling', title: 'Recorded proposal feedback', detail: result.rationale,
      actor: actor.id, audience: [actor.id], subject, causes }, draft => feedback(draft, result.disposition, result.rationale));
  }
  if (!effect || !['grounded', 'trial'].includes(result.disposition)) return;
  if (actor.route || journal.world.unavailable.includes(actor.id) || journal.world.blocked.includes(actor.site)) {
    reject('Resident cannot reach the proposed work.'); return;
  }
  if (effect.kind === 'observe') {
    if (effect.target !== actor.site && !proposal.objects.includes(effect.target)) {
      reject('Observation is outside the proposal scope.'); return;
    }
    const fact = observe(journal.world, actor, effect.target);
    if (!fact) { reject('The proposed observation is inaccessible.'); return; }
    journal.emit({ category: 'world', title: 'Recorded an observation', detail: fact.detail, actor: actor.id,
      subject: fact.id, causes }, draft => {
      if (!draft.actors[actor.id].facts.some(known => known.id === fact.id)) draft.actors[actor.id].facts.push(fact);
    });
    return;
  }

  if (effect.kind === 'transfer') {
    const { source, destination, material, quantity } = effect;
    const offered = proposal.inputs.filter(input => input.material === material).reduce((sum, input) => sum + input.quantity, 0);
    const recipient = Object.values(journal.world.actors).find(other => other.id === destination);
    if (result.disposition !== 'grounded' || (proposal.site && proposal.site !== actor.site) ||
      (source !== 'hands' && !proposal.objects.includes(source)) ||
      (recipient && !proposal.people.includes(recipient.id)) || quantity > offered) {
      reject('The transfer exceeds the sources, amounts, or audience in the proposal.'); return;
    }
    const operation: Operation = { id: ':world-transfer:' + subject, op: 'transfer', target: source, destination,
      quantity, material, text: null, to: [], replyTo: null, dependsOn: [], kind: null };
    const receipt = adjudicate(journal, plan, operation, {}, new Map());
    if (receipt?.state === 'completed') {
      journal.emit({ category: 'work', title: 'Completed an interpreted transfer', detail: receipt.detail, actor: actor.id,
        subject, causes: [...causes, receipt.id] });
    }
    return;
  }

  if (effect.kind === 'arrange' || effect.kind === 'revise_arrangement') {
    const { backup, site, task, interval, occurrences, label } = effect;
    const prior = effect.kind === 'revise_arrangement' ? journal.world.agreements[effect.previous] : undefined;
    if (effect.kind === 'revise_arrangement' &&
      (!proposal.objects.includes(effect.previous) || !prior?.routine || prior.owner !== actor.id || prior.state !== 'active')) {
      reject('Only the responsible resident can propose a replacement for an active arrangement.'); return;
    }
    const parties = [...new Set([actor.id, ...proposal.people, ...(prior?.parties ?? [])])];
    const offered = task.kind === 'transfer' ? proposal.inputs.filter(input => input.material === task.material)
      .reduce((sum, input) => sum + input.quantity, 0) : 0;
    if (result.disposition !== 'grounded' || actor.site !== site || proposal.site !== site || parties.length < 2 ||
      (backup && (backup === actor.id || !parties.includes(backup))) ||
      (task.kind === 'workflow' ? !validWorkflow(journal.world, proposal, site, task.steps)
        : task.kind === 'observe' ? task.target !== site && !proposal.objects.includes(task.target) :
          task.quantity > offered || ![site, 'hands'].includes(task.destination) ||
          (task.source !== 'hands' && journal.world.lots[task.source]?.site !== site))) {
      reject('The arrangement exceeds the site, resources, or participants in the resident proposal.'); return;
    }
    const id = 'agreement:' + subject;
    const agreement: Agreement = { id, title: label, owner: actor.id, parties, accepted: [actor.id], target: site,
      due: journal.world.minute + interval * (occurrences + 2), state: 'proposed', evidence: null,
      routine: { proposal: plan.id, site, task, interval, remaining: occurrences, next: null, backup, ...(prior ? { replaces: prior.id } : {}) } };
    journal.emit({ category: 'agreement', title: prior ? 'Proposed replacement terms' : 'Proposed a recurring arrangement', detail: label,
      actor: actor.id, subject: id, audience: parties, causes: [...causes, subject, ...(prior ? [prior.id] : [])] }, draft => { draft.agreements[id] = agreement; });
    return;
  }

  if (effect.kind === 'rule_candidate') {
    const project = journal.world.projects[effect.project];
    try {
      if (result.disposition !== 'grounded' || !proposal.objects.includes(effect.project) ||
        !actor.recipes.includes(effect.project) || project?.experiment?.observed === undefined ||
        effect.rule.protection > project.experiment.observed ||
        digest(Object.fromEntries(effect.rule.inputs.map(item => [item.material, item.quantity]))) !== digest(project.inputs)) {
        reject('A candidate needs a measured recipe and matching inputs.'); return;
      }
      validateProtectionRule(effect.rule);
    } catch (failure) {
      reject(failure instanceof Error ? failure.message : 'Invalid candidate.'); return;
    }
    journal.emit({ category: 'ruling', title: 'Recorded a candidate world rule',
      detail: 'Candidate held for review. Prior measurement: ' + project.name, actor: actor.id, subject,
      causes: [...causes, effect.project] });
    return;
  }

  if (effect.kind === 'use_structure') {
    const project = journal.world.projects[effect.project];
    if (result.disposition !== 'grounded' || !proposal.objects.includes(effect.project) || !actor.condition ||
      project?.site !== actor.site || project.stage !== 'completed' || !project.experiment?.observed ||
      Object.values(journal.world.actors).some(other => other.id !== actor.id && !other.route &&
        !journal.world.unavailable.includes(other.id) && other.condition?.shelter === project.id)) {
      reject('The proposed shelter is unavailable, untested, or occupied.'); return;
    }
    journal.emit({ category: 'world', title: 'Resident used a tested structure', detail: project.name,
      actor: actor.id, subject: project.id, causes: [...causes, subject, project.receipt!], audience: [actor.id] },
      draft => { draft.actors[actor.id].condition!.shelter = project.id; });
    return;
  }

  let recipe: string | undefined;
  if (effect.kind === 'reproduce') {
    const source = journal.world.projects[effect.project];
    if (result.disposition !== 'grounded' || !proposal.objects.includes(effect.project) ||
      !actor.recipes.includes(effect.project) || source?.experiment?.observed === undefined) {
      reject('The resident has no tested recipe for that attempt.'); return;
    }
    recipe = source.id;
    effect = { site: effect.site, label: source.name, footprint: source.footprint ?? null, minutes: source.labor,
      ...(source.experiment.storage?.observed ? { kind: 'construct_storage' as const, capacity: source.experiment.storage.observed }
        : { kind: 'construct' as const, protection: Math.min(source.experiment.observed, journal.world.sites[effect.site]?.exposure ?? 0) }),
      measurement: source.experiment.measurement,
      inputs: Object.entries(source.inputs).map(([material, quantity]) => ({ material: material as Material, quantity })) } satisfies WorldEffect;
  }

  const slot = openSlot(journal.world, effect.site);
  const inputs = new Map<Material, number>();
  for (const { material, quantity } of effect.inputs) inputs.set(material, (inputs.get(material) ?? 0) + quantity);
  const offered = new Map<Material, number>();
  for (const { material, quantity } of proposal.inputs) offered.set(material, (offered.get(material) ?? 0) + quantity);
  const storage = effect.kind === 'construct_storage' ? { prediction: effect.capacity } : undefined;
  if (storage && !journal.world.collaborations) { reject('Storage trials require a collaboration-enabled world.'); return; }
  if (journal.world.collaborations) {
    if (!recipe && result.disposition !== 'trial') { reject('Use trial disposition for a new construction.'); return; }
    if (actor.work) { reject('The builder is already committed to another project.'); return; }
    if (actor.site !== effect.site || (proposal.site && proposal.site !== effect.site)) {
      reject('The selected site differs from the resident’s offered site or current location.'); return;
    }
    if (slot < 0) { reject('There is no free construction slot at ' + effect.site + '.'); return; }
    if (proposal.effort !== null && effect.minutes > proposal.effort) {
      reject('The trial requires ' + effect.minutes + ' minutes. The resident offered ' + proposal.effort + ' minutes.'); return;
    }
    for (const [material, quantity] of inputs) if (quantity > (offered.get(material) ?? 0)) {
      reject('The trial requires ' + quantity + ' ' + material + '. The resident offered ' + (offered.get(material) ?? 0) + '.'); return;
    }
  }
  const reserved: Project['reserved'] = [];
  for (const [material, quantity] of inputs) {
    let remaining = quantity;
    const carried = Math.min(remaining, actor.carrying[material] ?? 0);
    if (carried) reserved.push({ lot: null, material, quantity: carried });
    remaining -= carried;
    if (journal.world.attention === 'batched-v2') {
      for (const id of new Set(proposal.objects)) {
        const lot = journal.world.lots[id];
        if (!remaining || lot?.site !== actor.site || lot.material !== material || (lot.owner && lot.owner !== actor.id)) continue;
        const allocated = Math.min(remaining, lot.quantity);
        if (allocated) reserved.push({ lot: id, material, quantity: allocated });
        remaining -= allocated;
      }
    }
    if (remaining) { reject(journal.world.collaborations
      ? 'Cited local stock and holdings are short by ' + remaining + ' ' + material + '.'
      : 'Trial exceeds the resident’s offered materials, time, or available space.'); return; }
  }
  if ((!recipe && result.disposition !== 'trial') || actor.work || actor.site !== effect.site || (proposal.site && proposal.site !== effect.site) ||
    slot < 0 || (proposal.effort !== null && effect.minutes > proposal.effort) ||
    [...inputs].some(([material, quantity]) => quantity > (offered.get(material) ?? 0))) {
    reject('Trial exceeds the resident’s offered materials, time, or available space.'); return;
  }
  // Only structural inputs can support rain protection. Predictions are bounded by material and site properties.
  const structural = (inputs.get('reeds') ?? 0) + (inputs.get('wood') ?? 0) + (inputs.get('clay') ?? 0);
  const protection = effect.kind === 'construct' ? effect.protection : 0;
  if (structural === 0 || protection > Math.min(journal.world.sites[effect.site].exposure, structural)) {
    reject(storage ? 'Storage construction requires structural materials.' : 'The materials cannot support the proposed rain protection.'); return;
  }
  const rainConditions = trialConditions(journal.world, effect.site, Object.fromEntries(inputs), effect.minutes);
  const conditions = storage ? digest(['storage', rainConditions, effect.footprint, storage.prediction]).slice(0, 20) : rainConditions;
  const assessment = storage ? undefined : reviewedProtection(journal.world, Object.fromEntries(inputs), effect.site, effect.minutes);
  const modeled = Math.min(journal.world.sites[effect.site].exposure, supportedProtection(Object.fromEntries(inputs)));
  const predicted = Math.min(protection, assessment?.rule.protection ?? protection);
  const precedent = Object.values(journal.world.projects).find(project =>
    project.experiment?.conditions === conditions && project.experiment.observed !== undefined &&
    project.experiment.observed === Math.min(modeled, project.experiment.prediction) &&
    project.experiment.prediction === predicted);
  const id = 'project:' + subject;
  const operation: Operation = { id: 'trial', op: 'work', target: effect.site, destination: null, material: null,
    quantity: null, text: effect.label, to: [], replyTo: null, dependsOn: [], kind: null };
  const project: Project = { id, name: effect.label, site: effect.site, slot, author: actor.id, mechanism: 'emergent-trial',
    stage: 'working', worker: actor.id, inputs: Object.fromEntries(inputs), labor: effect.minutes, finish: journal.world.minute + effect.minutes,
    receipt: subject, effect: 0, ruling: subject, started: journal.world.minute, completed: null,
    footprint: effect.footprint ?? { width: 1.42, depth: 1.45 },
    experiment: { proposal: plan.id, measurement: effect.measurement, prediction: predicted, conditions, ...(assessment ? { reviewedRule: assessment.review.digest } : {}), ...(recipe ? { recipe } : {}), ...(precedent ? { precedent: precedent.id } : {}), ...(storage ? { storage } : {}) },
    reserved };
  const deliveries = reserved.flatMap(({ lot }) => lot && journal.world.lots[lot].lastDelivery ? [journal.world.lots[lot].lastDelivery!] : []);
  journal.emit({ category: 'work', title: 'Started ' + effect.label, detail: 'Reserved materials and a footprint for the trial.',
    subject: id, actor: actor.id, causes: [...causes, subject, ...(recipe ? [recipe] : []), ...(precedent ? [precedent.id] : []), ...new Set(deliveries)] }, draft => {
    for (const { lot, material, quantity } of reserved) {
      if (lot) draft.lots[lot].quantity -= quantity;
      else draft.actors[actor.id].carrying[material]! -= quantity;
    }
    draft.actors[actor.id].work = id;
    draft.projects[id] = project;
    draft.receipts[subject] = { id: subject, actor: actor.id, decision: plan.id, state: 'scheduled', detail: effect.measurement, operation };
  });
}

type Workflow = Extract<NonNullable<Agreement['routine']>['task'], { kind: 'workflow' }>;
function validWorkflow(world: World, proposal: NonNullable<Plan['envelope']['proposal']>, start: string, steps: Workflow['steps']) {
  if (world.attention !== 'batched-v2') return false;
  let site = start;
  const totals = new Map<string, number>();
  for (const step of steps) {
    if (step.kind === 'move') {
      if (step.target === site || !world.sites[step.target] || (step.target !== start && !proposal.objects.includes(step.target))) return false;
      site = step.target;
    } else if (step.kind === 'observe') {
      if (step.target !== site && (!proposal.objects.includes(step.target) || world.projects[step.target]?.site !== site)) return false;
    } else {
      const take = step.destination === 'hands' && step.source !== 'hands' && proposal.objects.includes(step.source) &&
        world.lots[step.source]?.site === site && world.lots[step.source].material === step.material;
      const deposit = step.source === 'hands' && step.destination === site;
      if (!take && !deposit) return false;
      const key = (take ? 'take:' : 'deposit:') + step.material;
      const total = (totals.get(key) ?? 0) + step.quantity;
      if (total > proposal.inputs.filter(input => input.material === step.material).reduce((sum, input) => sum + input.quantity, 0)) return false;
      totals.set(key, total);
    }
  }
  return site === start;
}

function runWorkflow(journal: Journal, agreement: Agreement, task: Workflow, author: Plan, actor: Resident) {
  const stored = agreement.routine!.progress;
  const progress = stored ? structuredClone(stored) : { actor, started: journal.world.minute, step: 0, receipts: [] };
  while (progress.step < task.steps.length) {
    const step = task.steps[progress.step];
    const operation: Operation = {
      id: 'workflow:' + agreement.id + ':' + progress.started + ':' + progress.step, op: step.kind,
      target: step.kind === 'transfer' ? step.source : step.target,
      destination: step.kind === 'transfer' ? step.destination : null, material: step.kind === 'transfer' ? step.material : null,
      quantity: step.kind === 'transfer' ? step.quantity : null, text: null, to: [], replyTo: null, dependsOn: [], kind: null,
    };
    const resident = journal.world.actors[actor];
    if (journal.world.unavailable.includes(actor) || journal.world.blocked.includes(resident.site) || resident.work) break;
    const receipt = adjudicate(journal, { ...author, actor }, operation, {}, new Map())!;
    if (!progress.receipts.includes(receipt.id)) progress.receipts.push(receipt.id);
    if (receipt.state === 'scheduled') {
      journal.emit({ category: 'agreement', title: 'Routine work in progress', detail: agreement.title,
        actor, subject: agreement.id, audience: agreement.parties, causes: [agreement.id, receipt.id] }, draft => {
        const routine = draft.agreements[agreement.id].routine!;
        routine.progress = progress;
        routine.next = null;
      });
      return { pending: true, receipts: progress.receipts };
    }
    if (receipt.state !== 'completed') break;
    progress.step++;
  }
  return { pending: false, receipts: progress.receipts, evidence: progress.step === task.steps.length ? progress.receipts.at(-1) : undefined };
}

export function measureProtection(project: Project, exposure: number) {
  const modeledCoverage = supportedProtection(project.inputs);
  return Math.min(exposure, modeledCoverage, project.experiment!.prediction);
}

export function measureStorage(project: Project) {
  const { width, depth } = project.footprint!;
  const { wood = 0, reeds = 0, clay = 0 } = project.inputs;
  return Math.min(project.experiment!.storage!.prediction, Math.floor(width * depth * 6), 4 * wood + 2 * reeds + 3 * clay);
}

export function runOccurrences(journal: Journal, wake: (actor: Resident, cause: string) => void) {
  for (const agreement of Object.values(journal.world.agreements)) {
    const routine = agreement.routine;
    if (agreement.state !== 'active' || !routine ||
      (!routine.progress && (routine.next === null || routine.next > journal.world.minute)) ||
      agreement.due <= journal.world.minute) continue;
    if (routine.progress && journal.world.receipts[routine.progress.receipts.at(-1)!]?.state === 'scheduled') continue;
    const author = journal.world.decisions[routine.proposal];
    const available = (id: Resident) => {
      const actor = journal.world.actors[id];
      return !journal.world.unavailable.includes(id) && actor.site === routine.site && !actor.route && !actor.work &&
        !journal.world.blocked.includes(routine.site);
    };
    const who = routine.progress?.actor ?? (available(agreement.owner) ? agreement.owner :
      routine.backup && agreement.accepted.includes(routine.backup) && available(routine.backup) ? routine.backup : null);
    const task = routine.task;
    let evidence: string | undefined;
    let history: string[] = [];
    if (author && who && task.kind === 'workflow') {
      const work = runWorkflow(journal, agreement, task, author, who);
      if (work.pending) continue;
      evidence = work.evidence;
      history = work.receipts;
    } else if (author && who && task.kind !== 'workflow') {
      const op: Operation = {
        id: 'routine:' + agreement.id + ':' + journal.world.minute, op: task.kind,
        target: task.kind === 'observe' ? task.target : task.source,
        destination: task.kind === 'transfer' ? task.destination : null, material: task.kind === 'transfer' ? task.material : null,
        quantity: task.kind === 'transfer' ? task.quantity : null, text: null, to: [], replyTo: null, dependsOn: [], kind: null,
      };
      const receipt = adjudicate(journal, { ...author, actor: who }, op, {}, new Map());
      if (receipt?.state === 'completed') { evidence = receipt.id; history = [receipt.id]; }
    }
    const event = journal.emit({ category: 'agreement', actor: who ?? undefined, subject: agreement.id,
      title: evidence ? who === agreement.owner ? 'Routine work performed' : 'Routine work handed off' : 'Routine work missed',
      detail: evidence ? agreement.title : agreement.title + ' needs renewed attention.',
      audience: agreement.parties, causes: [agreement.id, routine.proposal, ...history] }, draft => {
      const changed = draft.agreements[agreement.id];
      const work = changed.routine!;
      delete work.progress;
      if (!evidence) { work.next = null; return; }
      changed.evidence = evidence;
      work.remaining--;
      if (work.remaining === 0) { changed.state = 'fulfilled'; work.next = null; }
      else work.next = draft.minute + work.interval;
    });
    if (!evidence || routine.remaining === 1) agreement.parties.forEach(actor => wake(actor, event.id));
  }
}
