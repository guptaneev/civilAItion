import { decision, operation } from '../../packages/scenarios/scripted.ts';

export const sentinel = 'sk-proj-test-secret-NEVER-STORE';
export function structured(value: unknown, options: { status?: string; type?: string } = {}) {
  return Response.json({
    status: options.status ?? 'completed',
    output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: options.type ?? 'output_text', text: JSON.stringify(value) }] }],
    usage: { input_tokens: 3000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1200 },
  }, { headers: { 'x-request-id': 'req_fixture' } });
}
export function requestDecision(input: string) {
  const view = JSON.parse(input) as { actor?: string; messages?: { id: string; sender: string; quotedText: string }[]; minute?: number };
  if (view.actor === 'ari' && view.minute === 0) return decision('Request a dry bundle.', [
    operation('ask', 'communicate', 'inbox', { to: ['bryn'], text: 'Bryn, can you bring reeds from the bank?' }),
  ]);
  const request = view.messages?.find(message => message.sender === 'ari' && message.quotedText.startsWith('Bryn,'));
  if (view.actor === 'bryn' && request && view.minute === 1) return decision('I can reply to the message I received.', [
    operation('reply', 'communicate', 'inbox', { to: ['ari'], replyTo: request.id, text: 'Ari, I can get some reeds.' }),
  ], { references: [request.id] });
  return decision('Observe this boundary.');
}
export const fakeResponses: typeof fetch = async (url, init) => {
  const target = String(url);
  if (target.startsWith('https://api.openai.com/v1/models/')) return Response.json({ id: target.split('/').at(-1) }, { headers: { 'x-request-id': 'req_metadata' } });
  if (target !== 'https://api.openai.com/v1/responses') throw new Error('Unexpected external request.');
  const body = JSON.parse(String(init?.body));
  if (body.text.format.name === 'civil_probe_v1') return structured({ ok: true });
  if (['civil_resident_v1', 'civil_smoke_inbox_v1'].includes(body.text.format.name)) return structured(requestDecision(body.input));
  if (body.text.format.name === 'civil_emergent_resident_v1') return structured({ ...requestDecision(body.input), proposal: null });
  if (body.text.format.name === 'civil_referee_v1') return structured({ disposition: 'trial', lower: 1, upper: 2, confidence: 'medium', explanation: 'Test result.' });
  throw new Error('Unexpected inference schema.');
};
