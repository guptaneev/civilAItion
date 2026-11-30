import { residents } from '../contracts/index.ts';
import type { Collaboration, CollaborationRevision, CollaborationTerms, Operation, Plan, Receipt, Resident, World, WorldEvent } from '../contracts/index.ts';
import { adjudicate, knownIds } from './actions.ts';
import type { Journal } from './journal.ts';
import { reviewJointPlan } from './feasibility.ts';

type Wake = (resident: Resident, cause: string) => void;

export function affectedResidents(terms: CollaborationTerms): Resident[] {
  const affected = new Set<Resident>();
  for (const { actor, action } of terms.steps) {
    affected.add(actor);
    if (action.kind === 'transfer') {
      const recipient = residents.find(resident => resident === action.destination);
      if (recipient) affected.add(recipient);
    }
  }
  return [...affected];
}

function legalTerms(world: World, thread: Collaboration, author: Resident, terms: CollaborationTerms) {
  const affected = affectedResidents(terms);
  if (affected.length < 2 || affected.some(actor => !thread.members.includes(actor))) {
    return 'List at least two affected thread members. Invite each person before assigning work or transferring to them.';
  }
  const known = knownIds(world, world.actors[author]);
  for (const { action } of terms.steps) {
    if (action.kind === 'visit' && !world.experiment) return 'This save requires separate move and observation steps.';
    if ((action.kind === 'move' || action.kind === 'visit') && !world.sites[action.target]) return 'The destination is unavailable. Choose a site from your map.';
    if (action.kind === 'transfer' && action.source !== 'hands' && (!known.has(action.source) || !world.lots[action.source])) {
      return 'Name a known stock lot, such as a lot reported in an observation, or use hands. A site ID alone does not identify stock.';
    }
    if (action.kind === 'transfer' && action.destination !== 'hands' && !world.sites[action.destination] &&
      !residents.some(actor => actor === action.destination)) return 'The receiving site or resident is unavailable.';
    if (action.kind === 'observe' && !known.has(action.target)) return 'Choose a known observation target.';
    if (action.kind === 'handoff' && action.target && !known.has(action.target)) return 'Choose a known target for the handoff evidence.';
  }
  return null;
}

function revision(plan: Plan, terms: CollaborationTerms, world: World): CollaborationRevision {
  return {
    author: plan.actor, decision: plan.id, terms,
    accepted: affectedResidents(terms).includes(plan.actor) ? [plan.actor] : [],
    reviewAt: world.minute + terms.reviewIn, state: 'proposed', cycle: 0, step: 0, next: null, pending: null, handoffScene: null, receipts: [],
    ...(world.experiment?.world === 'facilitation' ? { advisory: reviewJointPlan(world, terms) } : {}),
  };
}

function publish(journal: Journal, thread: Collaboration, title: string, detail: string, causes: string[], actor?: Resident) {
  const source = 's' + journal.scene + ':e' + (journal.events.length + 1);
  thread.updated = journal.world.minute;
  thread.recent = [...thread.recent.slice(-11), { actor, minute: thread.updated, text: detail, source }];
  return journal.emit({ category: 'agreement', title, detail, subject: thread.id, actor, audience: thread.members, causes },
    draft => { draft.collaborations![thread.id] = thread; });
}

function publishAdvisory(journal: Journal, thread: Collaboration, source: WorldEvent) {
  const warnings = thread.revisions.at(-1)?.advisory;
  if (warnings?.length) journal.emit({ category: 'ruling', title: 'World reviewed joint plan',
    detail: warnings.join(' '), subject: thread.id, audience: thread.members, causes: [source.id] });
}

export function applyCollaboration(journal: Journal, plan: Plan, review: Wake, view: World = journal.world) {
  const action = plan.envelope.collaboration;
  if (!action || !journal.world.collaborations) return;
  const actor = plan.actor;
  const complain = (detail: string) => {
    const event = journal.emit({ category: 'failure', title: 'Collaboration action blocked', detail, actor, audience: [actor], causes: [plan.id] }, draft => {
      draft.actors[actor].proposalFeedback = { minute: draft.minute, disposition: 'blocked', detail, proposal: plan.id };
    });
    review(actor, event.id);
  };
  if (action.kind === 'open') {
    const members = [...new Set([actor, ...action.invite])];
    if (members.length < 2) return complain('Invite at least one other resident.');
    const thread: Collaboration = { id: 'thread:' + plan.id, objective: action.objective, members, recent: [], shared: [], revisions: [], updated: journal.world.minute };
    if (action.terms) {
      const error = legalTerms(journal.world, thread, actor, action.terms);
      if (error) return complain(error);
      thread.revisions.push(revision(plan, action.terms, journal.world));
    }
    const event = publish(journal, thread, action.terms ? 'Opened a thread with proposed terms' : 'Opened a collaboration thread', thread.objective, [plan.id], actor);
    publishAdvisory(journal, thread, event);
    members.filter(member => member !== actor).forEach(member => review(member, event.id));
    return;
  }
  const stored = journal.world.collaborations[action.thread];
  const seen = view.collaborations?.[action.thread];
  if (!stored?.members.includes(actor) || !seen?.members.includes(actor)) return complain('This collaboration thread is unavailable.');
  const thread = structuredClone(stored);
  const current = thread.revisions.at(-1);
  if (action.kind === 'note') {
    const known = knownIds(view, view.actors[actor]);
    if (action.references.some(reference => !known.has(reference))) return complain('Share evidence that is visible to you.');
    thread.shared = [...new Set([...thread.shared, ...action.references])];
    const event = publish(journal, thread, 'Posted a thread update', action.text, [plan.id, ...action.references], actor);
    thread.members.filter(member => member !== actor).forEach(member => review(member, event.id));
    return;
  }
  if (action.revision !== seen.revisions.length || action.revision !== thread.revisions.length) {
    return complain('The terms changed. Review the current revision before responding.');
  }
  if (action.kind === 'propose') {
    if (current?.state === 'active') return complain('Withdraw from the active terms or wait for a review before replacing them.');
    const error = legalTerms(journal.world, thread, actor, action.terms);
    if (error) return complain(error);
    if (current?.state === 'proposed' || current?.state === 'blocked') current.state = 'superseded';
    thread.revisions.push(revision(plan, action.terms, journal.world));
    const event = publish(journal, thread, 'Proposed collaboration terms', 'Revision ' + thread.revisions.length + ' · ' + thread.objective,
      [plan.id, ...(current ? [current.decision, ...current.receipts.slice(-4)] : [])], actor);
    publishAdvisory(journal, thread, event);
    affectedResidents(action.terms).filter(member => member !== actor).forEach(member => review(member, event.id));
    return;
  }
  if (!current || !affectedResidents(current.terms).includes(actor)) return complain('You have no assigned responsibility in these terms.');
  if (action.kind === 'report') {
    const step = current.terms.steps[current.step];
    const receipt = journal.world.receipts[action.receipt];
    const receiptScene = Number(/^s(\d+):/.exec(receipt?.decision ?? '')?.[1] ?? 0);
    if (current.state !== 'active' || current.handoffScene === null || step.actor !== actor || step.action.kind !== 'handoff' ||
      receipt?.state !== 'completed' || receipt.actor !== actor || receiptScene < current.handoffScene ||
      receipt.operation.op !== step.action.evidence || (step.action.target && receipt.operation.target !== step.action.target) ||
      thread.revisions.some(item => item.receipts.includes(receipt.id))) {
      return complain('Report a new completed receipt matching your current handoff.');
    }
    completeStep(journal, thread, current, receipt, actor, 'Reported handoff evidence');
    return;
  }
  if (action.kind === 'accept') {
    if (current.state !== 'proposed' || current.accepted.includes(actor)) return;
    current.accepted.push(actor);
    if (affectedResidents(current.terms).every(member => current.accepted.includes(member))) {
      current.state = 'active';
      current.next = journal.world.minute + 1;
    }
    publish(journal, thread, current.state === 'active' ? 'Collaboration terms ratified' : 'Accepted collaboration responsibility',
      'Revision ' + action.revision + ' · ' + thread.objective, [plan.id, current.decision], actor);
    return;
  }
  if (action.kind === 'decline' && current.state === 'proposed') current.state = 'declined';
  else if (action.kind === 'withdraw' && (current.state === 'active' || current.state === 'blocked')) current.state = 'withdrawn';
  else return complain('This revision is no longer open to that transition.');
  current.next = null;
  const event = publish(journal, thread, current.state === 'declined' ? 'Declined collaboration terms' : 'Withdrew collaboration consent',
    'Revision ' + action.revision + ' · ' + thread.objective, [plan.id, current.decision], actor);
  thread.members.filter(member => member !== actor).forEach(member => review(member, event.id));
}

function completeStep(journal: Journal, thread: Collaboration, current: CollaborationRevision, receipt: Receipt, actor: Resident, title: string) {
  current.receipts.push(receipt.id);
  current.pending = null;
  delete current.pendingVisit;
  current.handoffScene = null;
  current.step++;
  if (current.step < current.terms.steps.length) current.next = journal.world.minute + 1;
  else {
    current.cycle++;
    const repeat = current.terms.repeat;
    if (repeat && current.cycle < repeat.count) {
      current.step = 0;
      current.next = journal.world.minute + repeat.interval;
    } else {
      current.state = 'completed';
      current.next = null;
    }
  }
  publish(journal, thread, title, receipt.detail, [current.decision, receipt.id], actor);
  if (current.step === 0 || current.state === 'completed') {
    publish(journal, thread, 'Completed collaboration cycle', thread.objective + ' · cycle ' + current.cycle, [current.decision, receipt.id], actor);
  }
}

export function collaborationTimes(world: World) {
  return Object.values(world.collaborations ?? {}).flatMap(thread => {
    const current = thread.revisions.at(-1);
    if (!current || !['proposed', 'active'].includes(current.state)) return [];
    return current.next === null ? [current.reviewAt] : [current.reviewAt, current.next];
  });
}

export function runCollaborations(journal: Journal, wake: Wake) {
  for (const stored of Object.values(journal.world.collaborations ?? {})) {
    const thread = structuredClone(stored);
    const current = thread.revisions.at(-1);
    if (!current || (current.state !== 'active' && current.state !== 'proposed')) continue;
    const minute = journal.world.minute;
    if (minute >= current.reviewAt) {
      current.state = 'expired';
      current.next = null;
      const event = publish(journal, thread, 'Collaboration review due', 'The deadline passed. Review completed steps before proposing new terms.', [current.decision, ...current.receipts.slice(-4)]);
      affectedResidents(current.terms).forEach(actor => wake(actor, event.id));
      continue;
    }
    if (current.state !== 'active' || current.handoffScene !== null ||
      (current.next !== null && current.next > minute)) continue;
    const step = current.terms.steps[current.step];
    const { actor, action } = step;
    const block = (detail: string, cause?: string) => {
      current.state = 'blocked';
      current.next = null;
      if (journal.world.experiment?.world === 'facilitation') {
        current.advisory = reviewJointPlan(journal.world, { ...current.terms, steps: current.terms.steps.slice(current.step) });
        detail = 'Step ' + (current.step + 1) + ' (' + actor + '): ' + detail + (current.advisory[0] ? ' Review: ' + current.advisory[0] : '');
      }
      const event = publish(journal, thread, 'Collaboration step blocked', detail,
        [current.decision, ...current.receipts.slice(-4), ...(cause ? [cause] : [])], actor);
      affectedResidents(current.terms).forEach(member => wake(member, event.id));
    };
    const prior = current.pending ? journal.world.receipts[current.pending] : undefined;
    if (prior?.state === 'scheduled') continue;
    if (prior?.state === 'completed' && !current.pendingVisit) {
      completeStep(journal, thread, current, prior, actor, 'Completed collaboration step');
      continue;
    }
    const person = journal.world.actors[actor];
    const unavailable = journal.world.unavailable.includes(actor);
    const occupied = !!person.work || !!person.route || journal.world.blocked.includes(person.site);
    if (journal.world.experiment?.world === 'facilitation' && (unavailable || occupied && action.kind !== 'handoff')) {
      const release = Math.max(
        unavailable ? journal.world.schedule.find(event => event.kind === 'return' && (event.actor ?? 'bryn') === actor)?.minute ?? Infinity : minute,
        person.route?.end ?? minute, person.work ? journal.world.projects[person.work]?.finish ?? Infinity : minute,
        journal.world.blocked.includes(person.site) ? journal.world.schedule.find(event => event.kind === 'open_site' && event.site === person.site)?.minute ?? Infinity : minute,
      );
      if (release > minute && release < current.reviewAt) {
        current.next = release;
        publish(journal, thread, 'Collaboration waiting for access',
          'The accepted step can wait until the known availability or access change at minute ' + release + '.', [current.decision], actor);
        continue;
      }
    }
    if (unavailable) { block('The assigned resident is unavailable.'); continue; }
    if (action.kind === 'handoff') {
      current.handoffScene = journal.scene;
      current.next = null;
      const event = publish(journal, thread, 'Collaboration handoff ready', action.request, [current.decision, ...current.receipts.slice(-1)], actor);
      wake(actor, event.id);
      continue;
    }
    if (occupied) {
      block('The assigned resident is already occupied, traveling, or at a closed site.');
      continue;
    }
    const visitTravel = action.kind === 'visit' && person.site !== action.target;
    if (current.pendingVisit && prior?.state === 'completed') current.receipts.push(prior.id);
    const operation: Operation = {
      id: 'joint:' + thread.revisions.length + ':' + current.cycle + ':' + current.step + (visitTravel ? ':travel' : ''),
      op: action.kind === 'visit' ? (visitTravel ? 'move' : 'observe') : action.kind, target: action.kind === 'transfer' ? action.source : action.target,
      destination: action.kind === 'transfer' ? action.destination : null, material: action.kind === 'transfer' ? action.material : null,
      quantity: action.kind === 'transfer' ? action.quantity : null, text: null, to: [], replyTo: null, dependsOn: [], kind: null,
    };
    const author = journal.world.decisions[current.decision];
    const receipt = adjudicate(journal, { ...author, actor }, operation, {}, new Map(), current.accepted);
    if (receipt?.state === 'scheduled') {
      current.pending = receipt.id;
      if (visitTravel) current.pendingVisit = true;
      current.next = null;
      publish(journal, thread, 'Started collaboration travel', receipt.detail, [current.decision, receipt.id], actor);
    } else if (receipt?.state === 'completed') completeStep(journal, thread, current, receipt, actor, 'Completed collaboration step');
    else block(receipt?.detail ?? 'The required operation is unavailable.', receipt?.id);
  }
}

export function shareProposalFeedback(journal: Journal, plan: Plan) {
  const action = plan.envelope.collaboration;
  if (!action || !journal.world.collaborations) return;
  const stored = journal.world.collaborations[action.kind === 'open' ? 'thread:' + plan.id : action.thread];
  const feedback = journal.world.actors[plan.actor].proposalFeedback;
  if (feedback?.proposal !== plan.id || !stored?.members.includes(plan.actor)) return;
  const source = journal.events.findLast(event => event.subject === plan.id + ':proposal');
  publish(journal, structuredClone(stored), 'Shared world feedback', feedback.detail, [plan.id, ...(source ? [source.id] : [])], plan.actor);
}
