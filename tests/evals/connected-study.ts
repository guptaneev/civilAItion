import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { Connector, EmergentSetup, EngineProfile, Projection, Run, SocietyExperiment, Variant } from '../../packages/contracts/index.ts';
import { chronicleSetupSchema, requestLimits } from '../../packages/contracts/index.ts';
import { chronicleYearMinutes } from '../../packages/contracts/limits.ts';
import { metrics } from '../../packages/sim/index.ts';

const { values } = parseArgs({ options: {
  'max-requests': { type: 'string' }, output: { type: 'string' }, emergent: { type: 'boolean' }, vision: { type: 'boolean' },
  'resume-from': { type: 'string' }, repeats: { type: 'string', default: '3' }, 'study-name': { type: 'string', default: 'Vision study' },
  'coordination-probe': { type: 'boolean' },
  'consent-probe': { type: 'boolean' },
  'society-matrix': { type: 'boolean' }, 'society-arm': { type: 'string' }, seed: { type: 'string', default: 'river-042' },
  chronicle: { type: 'boolean' }, founders: { type: 'boolean' }, 'profile-pair': { type: 'boolean' }, years: { type: 'string', default: '1000' },
  'review-years': { type: 'string', default: '25' }, 'generation-years': { type: 'string', default: '25' },
  days: { type: 'string', default: '3' }, port: { type: 'string', default: '5173' },
} });
const matrix = values['society-matrix'];
const measuredVision = values.vision || matrix;
if ((values.founders || values['profile-pair']) && !values.chronicle) throw new Error('Founders trials require --chronicle.');
if (values['profile-pair'] && !values.founders) throw new Error('A proficiency pair requires --founders.');
const chronicle = values.chronicle ? chronicleSetupSchema.parse({
  ...(values.founders ? { society: 'v3' } : {}), years: Number(values.years), reviewYears: Number(values['review-years']), generationYears: Number(values['generation-years']),
}) : undefined;
const emergent = values.emergent || measuredVision || !!chronicle;
const limit = Number(values['max-requests']), port = Number(values.port);
if (!Number.isInteger(limit) || limit < 4 || limit > (matrix ? requestLimits.run * 12 : chronicle ? requestLimits.run * 6
  : values.vision ? requestLimits.run * 9 : emergent ? requestLimits.run * 4 : 100)) throw new Error('Specify a bounded request allowance for the selected study.');
const days = Number(values.days);
const repeats = Number(values.repeats);
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 3) throw new Error('Choose one to three repeats per vision condition.');
const studyName = values['study-name']!.trim();
if (!studyName || studyName.length > 48) throw new Error('Use a study name of up to 48 characters.');
if ((values['coordination-probe'] || values['consent-probe']) && !values.vision) throw new Error('The live probes use the vision report.');
if (values['society-arm'] && !matrix) throw new Error('Select a society condition only with the society matrix.');
if (values['coordination-probe'] && values['consent-probe']) throw new Error('Select a single live probe.');
if (!Number.isInteger(days) || days < 2 || days > 14) throw new Error('Choose a multi-day window between two and fourteen days.');
const seed = values.seed!.trim();
if (!seed || seed.length > 64) throw new Error('Choose a valid seed.');
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid loopback port.');
const origin = 'http://127.0.0.1:' + port;
const base = origin + '/api/v1';

async function get<T>(path: string): Promise<T> {
  const response = await fetch(base + path, { redirect: 'error' });
  if (!response.ok) throw new Error(path + ' returned HTTP ' + response.status);
  return response.json() as Promise<T>;
}
const connector = await get<Connector>('/provider/status');
if (connector.state !== 'ready') throw new Error('A verified, connected OpenAI project is required.');
const baseline = await get<{ token: string; emergentProtocol?: string }>('/session');
if (emergent && !baseline.emergentProtocol) throw new Error('Start the current emergent server before dispatching study requests.');
const headers = { 'content-type': 'application/json', origin, 'x-civil-session': baseline.token };
async function post<T>(path: string, input: object): Promise<T> {
  const response = await fetch(base + path, { method: 'POST', redirect: 'error', headers,
    body: JSON.stringify({ ...input, commandId: randomUUID() }) });
  const payload = await response.json() as { error?: string; result?: T };
  if (!response.ok || payload.result === undefined) throw new Error(payload.error ?? 'Command returned HTTP ' + response.status);
  return payload.result;
}

type Attempt = { run: string; purpose: string; status: string; cost: number | null; reserve: number; input: number | null; output: number | null };
type Condition = { variant: Variant; label: string; engine?: EngineProfile; setup?: EmergentSetup; arm?: string; repeat?: number };
const arms: { arm: string; residents: EmergentSetup['residents'] }[] = values['consent-probe'] ? [
  { arm: 'consent preference', residents: {
    ari: { priority: 'I prefer concrete, consented joint plans. When useful, I invite someone and propose ordered responsibilities using the collaboration field.' },
    bryn: { priority: 'When another resident offers joint work, I want to read the terms and decide whether to accept, counter, or decline.' },
  } },
] : values['coordination-probe'] ? [
  { arm: 'coordination priority', residents: { ari: {
    priority: 'When joint work would help, I prefer to record the conversation in a shared thread and invite others to decide what they want to do.',
  } } },
] : [
  { arm: 'baseline', residents: {} },
  { arm: 'reed skill', residents: { bryn: { skills: ['Experience weaving wet reeds.'] } } },
  { arm: 'shelter priority', residents: { ari: { priority: 'My initial priority is establishing a dry shelter.' } } },
];
const experimentArms: SocietyExperiment[] = (['open-ended', 'continuity'] as const).flatMap(resident =>
  (['adjudication', 'facilitation'] as const).map(world => ({ resident, world, environment: 'variable-weather', interruptions: true })));
const selectedArms = values['society-arm'] ? experimentArms.filter(arm => arm.resident + '/' + arm.world === values['society-arm']) : experimentArms;
if (!selectedArms.length) throw new Error('Unknown resident-instruction and world-role combination.');
const founderArms = values['profile-pair'] ? ['baseline', 'water proficiency'] as const : ['open-ended', 'continuity'] as const;
const conditions: Condition[] = chronicle ?
  Array.from({ length: repeats }, (_, index) => founderArms.map((arm): Condition => ({
    arm, repeat: index + 1, variant: 'riverbank', engine: 'emergent-v1',
    label: studyName + ' · ' + arm + ' · repeat ' + (index + 1),
    setup: { days, residents: arm === 'water proficiency' ? { bryn: { proficiencies: { water: 1.5 } } } : {}, chronicle,
      experiment: { resident: arm === 'continuity' ? 'continuity' : 'open-ended', world: 'adjudication', environment: 'initial-storm' } },
  }))).flat() : matrix ?
  Array.from({ length: repeats }, (_, index) => selectedArms.map((experiment): Condition => {
    const arm = experiment.resident + ' / ' + experiment.world;
    const suffix = ' · ' + arm + ' · repeat ' + (index + 1);
    return { arm, repeat: index + 1, variant: 'riverbank', engine: 'emergent-v1',
      label: studyName.slice(0, 80 - suffix.length) + suffix, setup: { days, residents: {}, experiment } };
  })).flat() : values.vision ?
  Array.from({ length: repeats }, (_, index) => arms.map(({ arm, residents }): Condition => ({
    arm, repeat: index + 1, variant: 'riverbank', engine: 'emergent-v1',
    label: studyName + ' · ' + arm + ' · repeat ' + (index + 1), setup: { days, residents },
  }))).flat() : emergent ?
  Array.from({ length: 4 }, (_, index) => ({
    variant: 'riverbank', engine: 'emergent-v1',
    label: 'Emergent study · ' + (index % 2 ? 'edited profile' : 'baseline') + ' · repeat ' + (Math.floor(index / 2) + 1),
    setup: { days, residents: index % 2 ? { bryn: { skills: ['Experience weaving wet reeds.'] } } : {} },
  })) : [
  { variant: 'riverbank', label: 'Riverbank live study · first run' },
  { variant: 'riverbank', label: 'Riverbank live study · repeat 1' },
  { variant: 'riverbank', label: 'Riverbank live study · repeat 2' },
  { variant: 'terraced', label: 'Riverbank live study · terraced variant' },
];
if (limit < conditions.length || limit > conditions.length * requestLimits.run) throw new Error('Each condition needs a valid separate request cap.');
const targetMinute = chronicle ? chronicle.years * chronicleYearMinutes : emergent ? days * 1440 : 360;
type Trial = { run: Run; projection: Projection; stop: string; cap: number; condition: Condition };
type Checkpoint = Pick<Projection, 'revision' | 'complete' | 'completionReason' | 'frontier'> & { minute: number };
const trials: Trial[] = [];
type Previous = { id: string; label: string; committedThrough: number; stop: string; cap: number; attempts: number };
const resuming = values['resume-from'] ? JSON.parse(readFileSync(values['resume-from'], 'utf8')) as {
  protocol: string; targetMinute: number; measurements: Previous[];
} : undefined;
if (resuming && (!values.vision || resuming.protocol !== baseline.emergentProtocol || resuming.targetMinute !== targetMinute ||
  resuming.measurements.length !== conditions.length || conditions.some((condition, index) => resuming.measurements[index].label !== condition.label))) {
  throw new Error('The prior study does not match this vision protocol, time window, and trial order.');
}
const saved = resuming ? new Map((await get<{ saves: Run[] }>('/saves')).saves.map(run => [run.id, run])) : undefined;

const note = (message: string) => process.stderr.write(message + '\n');
async function conduct(condition: Condition, index: number): Promise<Trial> {
  const cap = Math.floor(limit / conditions.length) + (index < limit % conditions.length ? 1 : 0);
  const { arm: _arm, repeat: _repeat, ...settings } = condition;
  const previous = resuming?.measurements[index];
  const run = previous ? saved!.get(previous.id) : await post<Run>('/saves', { ...settings, mode: 'live', seed, policy: 'selective', cap });
  if (!run) throw new Error('The study save is unavailable.');
  if (emergent && run.protocol !== baseline.emergentProtocol) throw new Error('The server protocol changed during the study.');
  const path = '/saves/' + run.id;
  const viewer = randomUUID();
  let generation = 0;
  const checkpoint = () => get<Checkpoint>(path + '/status');
  let status = await checkpoint();
  if (previous) {
    if (run.label !== previous.label || run.seed !== seed || status.minute !== previous.committedThrough || run.cap > cap) {
      throw new Error('The existing study save moved or its allowance is outside the selected ceiling.');
    }
    if (previous.stop !== 'The request allowance is exhausted.') return { run, projection: await get<Projection>(path + '/snapshot'), stop: previous.stop, cap: run.cap, condition };
    if (run.cap <= previous.cap) throw new Error('Raise the capped study save allowance before resuming.');
  }
  let stop = 'observation window reached';
  note(condition.label + (previous ? ' resumed' : ' started') + ' with a ' + run.cap + '-request cap.');
  while (status.minute < targetMinute && !status.complete) {
    const authorization = { viewer, generation: ++generation, visible: true };
    const renewal = setInterval(() => {
      void post(path + '/playback', { ...authorization, action: 'renew' }).catch(() => {});
    }, 3000);
    try {
      const outcome = await post<{ blocked: boolean }>(path + '/scenes/next', { ...authorization, expected: status.revision });
      status = await checkpoint();
      if (outcome.blocked) { stop = status.frontier?.deferred ?? 'decision frontier blocked'; break; }
    } catch (failure) {
      stop = failure instanceof Error ? failure.message : 'Study step interrupted.';
      break;
    } finally {
      clearInterval(renewal);
    }
  }
  if (status.complete && status.minute < targetMinute) {
    stop = status.completionReason ?? 'recording completed before the observation window';
  }
  const projection = await get<Projection>(path + '/snapshot');
  note(condition.label + ' reached simulated ' + (chronicle ? 'year ' + projection.world.chronicle?.year : 'minute ' + projection.world.minute) + ' · ' + stop);
  return { run, projection, stop, cap: run.cap, condition };
}
const concurrency = matrix || chronicle ? 4 : values.vision ? 3 : 1;
for (let offset = 0; offset < conditions.length; offset += concurrency) {
  const batch = await Promise.all(conditions.slice(offset, offset + concurrency).map((condition, index) => conduct(condition, offset + index)));
  trials.push(...batch);
  if (batch.some(({ stop }) => /quota|credential|connection|storage|permission|estimated-spend/i.test(stop))) break;
}

const commonMinute = Math.min(targetMinute, ...trials.map(item => item.projection.world.minute));
function development(projection: Projection) {
  const { world, events } = projection;
  return {
    proposals: Object.values(world.decisions).flatMap(plan => plan.envelope.proposal
      ? [{ id: plan.id, actor: plan.actor, intent: plan.envelope.proposal.intent }] : []),
    activities: events.filter(event => event.title.startsWith('Routine work ') || event.title === 'Completed collaboration cycle')
      .map(({ id, minute, title, actor, subject, causes }) => ({ id, minute, title, actor, subject, causes })),
    completedWork: Object.values(world.receipts).filter(receipt => receipt.state === 'completed' &&
      ['transfer', 'work', 'observe'].includes(receipt.operation.op)).length,
    outwardProvision: Object.values(world.receipts).filter(receipt => receipt.state === 'completed' &&
      receipt.operation.op === 'transfer' && receipt.operation.destination !== 'hands' &&
      ['food', 'water'].includes(receipt.operation.material ?? '')).length,
  };
}
const measurements = await Promise.all(trials.map(async ({ run, projection, cap, stop, condition }, index) => {
  const measured = projection.scenes.filter(scene => scene.minute <= commonMinute).at(-1)!;
  const path = '/saves/' + run.id;
  const history = await get<Projection>(path + '/snapshot?at=' + measured.number);
  const replay = await get<{ valid: boolean; scenes: unknown[] }>(path + '/replay');
  const booked = (await get<{ attempts: Attempt[] }>('/usage/attempts?run=' + run.id)).attempts;
  const fullDevelopment = development(projection);
  const inspected = projection.events.filter(event => event.title.startsWith('Completed ') ||
    event.title.startsWith('Routine work ') || event.title === 'Resident used a tested structure' ||
    event.title === 'Agreement accepted' || event.subject === 'needs' || event.title === 'Proposal had no committed effect' ||
    event.title.startsWith('World interpretation'));
  const fullWorld = projection.world;
  const chronicleEvidence = fullWorld.chronicle ? {
    practices: Object.values(fullWorld.chronicle.practices),
    infrastructure: fullWorld.chronicle.infrastructure,
    households: fullWorld.chronicle.society?.households,
    correspondence: fullWorld.chronicle.correspondence,
    milestones: projection.events.filter(event => event.snapshot || ['Practice enacted', 'Practice accepted', 'Practice declined', 'Generational succession',
      'Settlement collapsed', 'Chronicle action blocked', 'Practice outcome'].includes(event.title))
      .map(event => ({ ...event, year: event.minute / chronicleYearMinutes })),
    checkpoints: await Promise.all(Array.from({ length: 10 }, (_, i) => Math.ceil(chronicle!.years * (i + 1) / 10))
      .filter(year => year <= fullWorld.chronicle!.year).map(async year => {
        const scene = projection.scenes.findLast(scene => scene.minute <= year * chronicleYearMinutes)!;
        const checkpoint = await get<Projection>(path + '/snapshot?at=' + scene.number);
        return metrics(checkpoint.world).chronicle!;
      })),
  } : undefined;
  const vision = measuredVision ? {
    structuresUsed: projection.events.filter(event => event.title === 'Resident used a tested structure').length,
    disturbances: projection.events.filter(event => ['warning', 'rain', 'return', 'absence'].includes(event.subject ?? '') &&
      event.category === 'world' && event.detail.startsWith('Scheduled ')).map(({ id, minute, title }) => ({ id, minute, title })),
    collaborations: Object.values(fullWorld.collaborations ?? {}).map(thread => {
      const milestones = projection.events.filter(event => event.subject === thread.id && [
        'Collaboration terms ratified', 'Completed collaboration cycle', 'Collaboration step blocked', 'Reported handoff evidence',
        'World reviewed joint plan', 'Collaboration waiting for access',
      ].includes(event.title));
      return { id: thread.id, objective: thread.objective, members: thread.members, revisions: thread.revisions,
        milestones, completedOnDays: [...new Set(milestones.filter(event => event.title === 'Completed collaboration cycle')
          .map(event => Math.floor(event.minute / 1440) + 1))] };
    }),
    structures: Object.values(fullWorld.projects).map(({ id, name, author, site, stage, started, completed, effect }) =>
      ({ id, name, author, site, stage, started, completed, effect, storage: fullWorld.projects[id].experiment?.storage?.observed })),
    agreements: Object.values(fullWorld.agreements).map(({ id, title, owner, parties, accepted, state, routine }) =>
      ({ id, title, owner, parties, accepted, state, routine })),
    evidence: inspected.map(({ id, minute, title, detail, actor, subject, causes, assessment }) =>
      ({ id, minute, title, detail, actor, subject, causes, assessment })),
    daily: await Promise.all(Array.from({ length: days }, (_, i) => (i + 1) * 1440)
      .filter(minute => minute <= fullWorld.minute).map(async minute => {
        const scene = projection.scenes.findLast(scene => scene.minute <= minute)!;
        const day = (await get<Projection>(path + '/snapshot?at=' + scene.number)).world;
        const state = metrics(day);
        return { minute, scene: scene.number, through: day.minute, needs: state.needs, unmetHours: day.totals.unmet,
          deliveries: state.delivered, remaining: state.remaining,
          projects: Object.values(day.projects).filter(project => project.stage === 'completed').length,
          activeAgreements: Object.values(day.agreements).filter(agreement => agreement.state === 'active').length };
      })),
  } : undefined;
  return {
    id: run.id, label: run.label, arm: condition.arm, repeat: condition.repeat, condition: run.variant, model: run.model, engine: run.engine, setup: run.setup, protocol: run.protocol,
    versions: history.world.versions, ruleSet: history.world.ruleSet, cap, stop, committedThrough: projection.world.minute,
    committedRoutines: Object.values(projection.world.agreements).filter(agreement => agreement.routine)
      .map(agreement => ({ id: agreement.id, state: agreement.state, evidence: agreement.evidence, remaining: agreement.routine!.remaining })),
    measurementScene: measured.number, metrics: metrics(history.world), fullMetrics: metrics(projection.world), replay: replay.valid,
    development: development(history), fullDevelopment, vision, chronicleEvidence, initial: resuming?.measurements[index] && {
      committedThrough: resuming.measurements[index].committedThrough, cap: resuming.measurements[index].cap,
      attempts: resuming.measurements[index].attempts, stop: resuming.measurements[index].stop,
    },
    completedWorkPerRequest: booked.length ? fullDevelopment.completedWork / booked.length : null,
    attempts: booked.length, microdollars: booked.reduce((sum, attempt) => sum + (attempt.cost ?? 0), 0),
    unsettled: booked.reduce((sum, attempt) => sum + (attempt.cost === null ? attempt.reserve : 0), 0),
    dispositions: Object.fromEntries([...new Set(booked.map(attempt => attempt.status))]
      .map(status => [status, booked.filter(attempt => attempt.status === status).length])),
  };
}));
const result = { seed, protocol: emergent ? baseline.emergentProtocol : undefined, targetMinute, commonMinute, limit, plannedTrials: conditions.length, measurements };
const text = JSON.stringify(result, null, 2) + '\n';
if (values.output) writeFileSync(values.output, text, { mode: 0o600 });
process.stdout.write(text);
