import { actorView, residentInstructions } from '../../packages/agency/view.ts';
import type { Provider } from '../../packages/agency/provider.ts';
import type { Run, SceneInput } from '../../packages/contracts/index.ts';
import { compareReplays, prepareScene, runScene } from '../../packages/sim/index.ts';
import type { Store } from '../../packages/store/index.ts';

export async function runProviderSmoke(store: Store, provider: Provider, run: Run) {
  const validSession = provider.sessionPermit();
  const initial = store.scene(run.id, run.head)!;
  let stage = 'connection probe';
  let requestId: string | undefined;
  const base = () => {
    const usage = store.usage(run.id);
    return { run: run.id, attempts: usage.run!.attempted, limit: run.cap, requestId, usage };
  };

  try {
    const probe = await provider.test('smoke:' + run.id, run.id, validSession);
    requestId = probe.requestId;
    if (probe.state !== 'ready' || !validSession()) throw new Error(probe.detail);
    stage = 'Ari request';
    const first = prepareScene(initial.state, 1);
    const ari = first.turns.find(turn => turn.actor === 'ari')!;
    const a = await provider.infer('smoke_inbox', run.id, ari.id,
      residentInstructions + '\nTransport fixture: send exactly one inbox message to bryn asking for reeds. Take no other actions.',
      actorView(first.journal.world, 'ari'), validSession, false);
    requestId = a.requestId;
    if (!a.ok) throw new Error(a.detail);
    const input: SceneInput = { decisions: [{ ...ari, result: { envelope: a.value, attempts: a.attempts } }], rulings: {}, routines: true };
    const one = runScene(initial.state, 1, input).scene;
    store.commit(run.id, one);

    stage = 'Bryn reply';
    const second = prepareScene(one.state, 2);
    const request = Object.values(second.journal.world.messages).find(message => message.sender === 'ari' && message.recipients.length === 1 && message.delivery.bryn !== undefined);
    if (!request) throw new Error('Ari’s request was not accepted and delivered to Bryn.');
    const bryn = second.turns.find(turn => turn.actor === 'bryn')!;
    const b = await provider.infer('smoke_inbox', run.id, bryn.id,
      residentInstructions + '\nTransport fixture: send exactly one inbox reply to Ari, include the original message ID in replyTo, and address the request. Take no other actions.',
      actorView(second.journal.world, 'bryn'), validSession, false);
    requestId = b.requestId;
    if (!b.ok) throw new Error(b.detail);
    const two = runScene(one.state, 2, { decisions: [{ ...bryn, result: { envelope: b.value, attempts: b.attempts } }], rulings: {}, routines: true }).scene;
    store.commit(run.id, two);

    stage = 'delivery and replay';
    const three = runScene(two.state, 3, { decisions: [], rulings: {}, routines: true }).scene;
    store.commit(run.id, three);
    const all = Object.values(three.state.messages);
    const replies = all.filter(message => message.sender === 'bryn' && message.replyTo === request.id && message.recipients.length === 1 && message.delivery.ari !== undefined);
    if (all.length !== 2 || replies.length !== 1) throw new Error('Bryn’s reply was not delivered to Ari with the original request ID.');
    if (!compareReplays(store.history(run.id, 3)).valid) throw new Error('The recorded exchange could not be replayed.');
    return { ...base(), passed: true as const, deliveredRequest: request.id, deliveredReply: replies[0].id };
  } catch (failure) {
    return { ...base(), passed: false as const, stage, detail: failure instanceof Error ? failure.message : 'The smoke test stopped.' };
  }
}
