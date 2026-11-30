// Payloads shaped exactly like docs/settlement-v1-api.md, for viewer tests while the routes are unbuilt.
import type { FounderProfile, Place } from '../../packages/contracts/settlement.ts';
import type { PlaceDetail, PlacesResponse, ThreadDetail } from '../../apps/viewer/api.ts';
import * as play from './settlement-play.ts';

export const founders: FounderProfile[] = [
  { name: 'Ari', age: 34, values: ['fairness', 'foresight'], temperament: 'patient, plans ahead',
    skills: [{ name: 'building', level: 3 }, { name: 'farming', level: 2 }],
    relationships: [{ seat: 'seat-2', score: 2, note: 'old friend' }, { seat: 'seat-3', score: 0 }],
    household: { name: "Ari's household", members: [{ name: 'Ari', age: 34 }, { name: 'Lin', age: 31 }, { name: 'Pell', age: 6 }] },
    stocks: { food: 12, timber: 6, tools: 2 } },
  { name: 'Bryn', age: 41, values: ['security'], temperament: 'cautious',
    skills: [{ name: 'carpentry', level: 4 }],
    relationships: [{ seat: 'seat-1', score: 2 }],
    household: { name: "Bryn's household", members: [{ name: 'Bryn', age: 41 }, { name: 'Tam', age: 17 }] },
    stocks: { food: 10, timber: 10 } },
  { name: 'Cato', age: 28, values: ['independence', 'trade'], temperament: 'restless, quick to argue',
    skills: [{ name: 'fishing', level: 3 }, { name: 'trading', level: 2 }],
    relationships: [{ seat: 'seat-4', score: -1, note: 'disputed the landing' }],
    household: { name: "Cato's household", members: [{ name: 'Cato', age: 28 }] },
    stocks: { food: 8, reeds: 6 } },
  { name: 'Dara', age: 52, values: ['tradition'], temperament: 'warm, stubborn',
    skills: [{ name: 'pottery', level: 4 }, { name: 'healing', level: 2 }],
    relationships: [],
    household: { name: "Dara's household", members: [{ name: 'Dara', age: 52 }, { name: 'Oren', age: 24 }, { name: 'Sefa', age: 22 }] },
    stocks: { food: 14, clay: 10 } },
];

export const places: PlacesResponse = {
  revision: 42, year: 8, season: 1,
  places: [
    { id: 'place:3:1', name: 'Raised grain store', archetype: 'store', zone: 'high-ground',
      position: [6.1, -10.4], status: 'in_use', condition: 0.93, capacity: 40,
      owners: [{ kind: 'household', id: 'h-ari' }], access: 'rule:3:2', built: 1, threads: 2 },
    { id: 'place:1:1', name: "Ari's house", archetype: 'dwelling', zone: 'high-ground',
      position: [-4, -8], status: 'in_use', condition: 0.71, capacity: 6,
      owners: [{ kind: 'household', id: 'h-ari' }], access: null, built: 0, threads: 0 },
    { id: 'place:5:2', name: 'Reed landing', archetype: 'dock', zone: 'riverbank',
      position: [3, 9.5], status: 'damaged', condition: 0.3, capacity: 4,
      owners: [], access: null, built: 2, threads: 1 },
  ],
};

const store: Place = {
  id: 'place:3:1', name: 'Raised grain store', purpose: 'keep grain above the flood line', archetype: 'store', zone: 'high-ground',
  position: [6.1, -10.4], capacity: 40, condition: 0.93, status: 'in_use', exposure: 0.2,
  owners: [{ kind: 'household', id: 'h-ari' }], builders: ['ari', 'bryn'],
  maintainers: [{ by: { kind: 'household', id: 'h-bryn' }, agreement: 'thread:1:1', from: 1, to: null }],
  access: 'rule:3:2', holdings: { food: 22 }, yield: {}, built: 1, project: 'project:2:1', history: [],
};

export const storeDetail: PlaceDetail = {
  revision: 42, place: store,
  history: [
    { year: 0, season: 0, kind: 'planned', text: 'Planned by Ari and Bryn', threads: ['thread:1:1'], project: 'project:2:1' },
    { year: 1, season: 2, kind: 'built', text: 'Built year 1 by Ari and Bryn', threads: ['thread:1:1'], project: 'project:2:1',
      odds: { success: 62, partial: 28, failure: 10 }, rolled: 'success', roll: 41 },
    { year: 5, season: 3, kind: 'rule', text: 'Access limited to owners after a shortage', threads: ['thread:4:2'], rule: 'rule:3:2' },
    { year: 7, season: 1, kind: 'survived', text: 'Survived the spring flood', threads: [], event: 'event:6:1' },
  ],
  maintenance: [{ text: "Maintained years 1 to present by Bryn's household", by: { kind: 'household', id: 'h-bryn' }, agreement: 'thread:1:1', from: 1, to: null }],
  threads: [
    { id: 'thread:1:1', topic: 'build a raised grain store', status: 'agreed', tier: 'routine', rounds: 1, parties: ['ari', 'bryn'], significance: 7.5, role: 'built' },
    { id: 'thread:4:2', topic: 'who may draw from the store', status: 'agreed', tier: 'contested', rounds: 4, parties: ['ari', 'bryn', 'cato'], significance: 6.1, role: 'rule' },
  ],
  rule: {
    id: 'rule:3:2', kind: 'access', text: 'Only owner households may draw grain', terms: { kind: 'access', who: 'owners', households: ['h-ari'], share: 'some' },
    parties: ['ari', 'bryn', 'cato'], places: ['place:3:1'], zone: null, start: 5, end: null, thread: 'thread:4:2', revisions: [],
  },
};

export const buildThread: ThreadDetail = {
  revision: 42,
  thread: {
    id: 'thread:1:1', topic: 'build a raised grain store', kind: 'action', tier: 'routine', status: 'agreed',
    proposer: 'ari', parties: ['ari', 'bryn'], awaiting: [], responses: { bryn: 'accept' },
    revisions: [{ n: 1, by: 'ari', terms: { verb: 'build', object: 'a raised grain store', people: ['ari', 'bryn'], zone: 'high-ground', place: null, offer: null, rule: null }, year: 0, season: 0 }],
    rounds: 1, reopenings: { era: 0, count: 0 }, reopen: [], places: ['place:3:1'], opened: { year: 0, season: 0 }, closed: { year: 0, season: 0 },
    charge: 0, recent: [], messageCount: 2, produced: { project: 'project:2:1', place: 'place:3:1' },
  },
  messages: [
    { id: 'thread:1:1:m1', from: 'ari', kind: 'open', text: 'The low cache flooded. Let us raise a store on the high ground.', year: 0, season: 0, revision: 1, scene: 1 },
    { id: 'thread:1:1:m2', from: 'bryn', kind: 'accept', text: 'I will cut the posts.', year: 0, season: 0, revision: 1, scene: 2 },
  ],
  revisions: [{ n: 1, by: 'ari', terms: { verb: 'build', object: 'a raised grain store', people: ['ari', 'bryn'], zone: 'high-ground', place: null, offer: null, rule: null },
    text: 'build · a raised grain store · Ari and Bryn', year: 0, season: 0 }],
  produced: { project: 'project:2:1', place: 'place:3:1', rule: 'rule:2:2' },
  people: { ari: 'Ari', bryn: 'Bryn' },
};

/** A fake fetch that serves the API doc's routes from the fixtures and records each request. */
export function fakeSettlementApi() {
  const calls: { method: string; url: string; body?: unknown; headers?: HeadersInit }[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: init?.headers });
    const path = new URL(url, 'http://local').pathname;
    if (method === 'GET' && path === '/api/v1/settlement/founders') return json(200, { founders });
    if (method === 'POST' && path === '/api/v1/saves') {
      const body = JSON.parse(String(init!.body));
      return json(200, { disposition: 'created', result: { id: 'run-1', label: body.label, engine: body.engine, settlement: body.settlement, mode: body.mode, seed: body.seed } });
    }
    if (method === 'GET' && path === '/api/v1/saves/run-1/places') return json(200, places);
    if (method === 'GET' && path === '/api/v1/saves/run-1/places/' + encodeURIComponent('place:3:1')) return json(200, storeDetail);
    if (method === 'GET' && path === '/api/v1/saves/run-1/threads/' + encodeURIComponent('thread:1:1')) return json(200, buildThread);
    if (method === 'GET' && path === '/api/v1/saves/run-1/people') return json(200, play.people);
    if (method === 'GET' && path === '/api/v1/saves/run-1/eras') return json(200, play.eras);
    if (method === 'GET' && path === '/api/v1/saves/run-1/moments') return json(200, play.moments);
    if (method === 'GET' && path === '/api/v1/saves/run-1/moments/index') return json(200, play.momentIndex);
    if (method === 'GET' && path === '/api/v1/saves/run-1/fork-options') return json(200, play.forkOptions);
    if (method === 'GET' && path === '/api/v1/settlement/scenarios') return json(200, { scenarios: play.scenarios() });
    if (method === 'POST' && path === '/api/v1/saves/run-1/forks/settlement') {
      const body = JSON.parse(String(init!.body));
      return json(200, { disposition: 'created', result: { id: 'run-2', label: body.label, engine: 'settlement-v1', mode: body.mode, fork: { parent: 'run-1', at: body.at, change: body.change } } });
    }
    if (method === 'POST' && path === '/api/v1/saves/run-1/spend-cap') {
      const body = JSON.parse(String(init!.body));
      return json(200, { disposition: 'applied', result: { run: { attempted: 900, limit: 2000, spend: 25_000_000, spendCap: body.spendCap } } });
    }
    return json(404, { error: 'Not found: ' + method + ' ' + path });
  };
  return { fetch, calls };
}
