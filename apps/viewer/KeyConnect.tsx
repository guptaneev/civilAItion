import { CircleAlert, CircleCheck, ExternalLink, KeyRound, LoaderCircle, LogOut } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Connector } from '../../packages/contracts/index.ts';
import { isPublic, read, send } from './api.ts';
import type { Session } from './api.ts';
import { capIssue, capLimits, keyLooksRight, money } from './create.ts';
import type { CapLimits } from './create.ts';
import { ensureSession } from './gallery.ts';

// The visitor's own OpenAI key, for the public pages ("Start your own", a live run, a fork). It reuses the provider
// routes as they are: POST /provider/connect sends the key once (with the session's dollar cap), POST /provider/test
// verifies it, POST /provider/spend-cap changes the cap, POST /provider/disconnect drops it. The key is held in this
// component's state only until it is sent, then cleared; it is never written to storage, the URL or the page.

export type Spend = { spent: number; spendCap: number; maxSpendCap: number };
export type Visitor = { session: Session | null; connector: Connector | null; spend: Spend | null; limits: CapLimits; error: string };
const fail = (failure: unknown, fallback: string) => failure instanceof Error ? failure.message : fallback;

/** The session, the provider's state and the visitor's spend (public mode), kept current. */
export function useVisitor() {
  const [state, setState] = useState<Visitor>({ session: null, connector: null, spend: null, limits: capLimits(null), error: '' });
  const refresh = async () => {
    try {
      const session = await ensureSession();
      const [connector, usage] = await Promise.all([read<Connector>('/provider/status'), read<{ visitor?: Spend }>('/usage')]);
      const spend = usage.visitor ?? session.spend ?? null;
      setState(previous => ({ ...previous, session, connector, spend, limits: previous.session ? previous.limits : capLimits(session.spend ?? null), error: '' }));
    } catch (failure) { setState(previous => ({ ...previous, error: fail(failure, 'The server could not be reached.') })); }
  };
  useEffect(() => { void refresh(); }, []);
  return { ...state, refresh, setConnector: (connector: Connector) => setState(previous => ({ ...previous, connector })),
    setSpend: (spend: Spend) => setState(previous => ({ ...previous, spend })) };
}
export type VisitorState = ReturnType<typeof useVisitor>;

/**
 * Step 1: paste a key, choose a dollar cap, connect and verify. `cap` is the dollar cap the page uses for the run (and,
 * in public mode, the session's cap on the server).
 */
export function KeyConnect({ visitor, cap, setCap, compact = false }: { visitor: VisitorState; cap: number; setCap: (dollars: number) => void; compact?: boolean }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState<'connect' | 'cap' | 'disconnect' | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const hosted = isPublic();
  const ready = visitor.connector?.state === 'ready';
  const capProblem = capIssue(cap, visitor.limits);
  const savedCap = visitor.spend ? visitor.spend.spendCap / 1e6 : null;

  async function connect(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const secret = key.trim();
    setError(''); setNote('');
    if (!keyLooksRight(secret)) { setError('That does not look like an OpenAI API key. Keys start with sk- and have no spaces.'); return; }
    if (capProblem) { setError(capProblem); return; }
    setBusy('connect');
    // The key leaves the page in this one request; the field is cleared at once, whatever the answer.
    const sending = send<Connector & { spendCap?: number }>('/provider/connect', { secret, verify: false, ...(hosted ? { spendCap: Math.round(cap * 1e6) } : {}) });
    setKey('');
    if (input.current) input.current.value = '';
    try {
      const connected = await sending;
      visitor.setConnector(connected);
      const tested = await send<Connector>('/provider/test');
      visitor.setConnector(tested);
      if (tested.state !== 'ready') setError(plainFailure(tested));
      await visitor.refresh();
    } catch (failure) {
      setError(fail(failure, 'The key could not be connected.'));
      await visitor.refresh();
    } finally { setBusy(null); }
  }
  async function changeCap() {
    if (busy || capProblem) return;
    setBusy('cap'); setError(''); setNote('');
    try {
      if (hosted) visitor.setSpend(await send<Spend>('/provider/spend-cap', { spendCap: Math.round(cap * 1e6) }));
      setNote('Your cap is now ' + money(cap) + '.');
    } catch (failure) { setError(fail(failure, 'The cap could not be changed.')); } finally { setBusy(null); }
  }
  async function disconnect() {
    if (busy) return;
    setBusy('disconnect'); setError(''); setNote('');
    try { visitor.setConnector(await send<Connector>('/provider/disconnect')); setNote('Your key was dropped from the server.'); }
    catch (failure) { setError(fail(failure, 'The key could not be disconnected.')); } finally { setBusy(null); }
  }

  const capField = <label className="pv-field pv-cap-field"><span>Spending cap (USD)</span>
    <span className="pv-money"><span aria-hidden="true">$</span><input type="number" inputMode="decimal" aria-label="Spending cap in US dollars" min={visitor.limits.minDollars} max={visitor.limits.maxDollars} step={0.01}
      value={Number.isFinite(cap) ? cap : ''} onChange={event => setCap(event.target.valueAsNumber)} disabled={busy !== null}/></span>
    <small>Calls stop before they would pass this. Up to {money(visitor.limits.maxDollars)} on this server{visitor.spend && visitor.spend.spent > 0 ? '; ' + money(visitor.spend.spent / 1e6) + ' spent so far this session' : ''}.</small></label>;

  return <div className={'pv-key' + (compact ? ' compact' : '')} data-state={visitor.connector?.state ?? 'loading'}>
    {ready ? <div className="pv-key-ready" role="status">
      <span className="pv-key-badge"><CircleCheck size={18}/></span>
      <div><strong>Your key is connected and verified</strong><p>It is held in the server’s memory for this tab only, and used only for your own runs.</p></div>
      <button type="button" className="pv-ghost-button" onClick={() => void disconnect()} disabled={busy !== null}>{busy === 'disconnect' ? <LoaderCircle className="spin" size={14}/> : <LogOut size={14}/>}<span>Disconnect</span></button>
    </div> : <form className="pv-key-form" onSubmit={event => void connect(event)} autoComplete="off" noValidate>
      <label className="pv-field"><span>Your OpenAI API key</span>
        <input ref={input} type="password" name="openai-project-key" aria-label="OpenAI API key" placeholder="sk-proj-…" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
          data-lpignore="true" data-1p-ignore="true" value={key} onChange={event => setKey(event.target.value)} disabled={busy !== null}/>
      </label>
      {!compact && capField}
      <div className="pv-key-actions">
        <button className="pv-button" disabled={busy !== null || !key.trim()}>{busy === 'connect' ? <><LoaderCircle className="spin" size={14}/> Verifying…</> : <><KeyRound size={14}/> Connect and verify</>}</button>
        {compact && <small className="pv-dim">Cap {money(cap)}</small>}
      </div>
    </form>}
    {ready && !compact && <div className="pv-key-cap">{capField}
      {savedCap !== null && Math.abs(savedCap - cap) > 0.004 && <button type="button" className="pv-button subtle" onClick={() => void changeCap()} disabled={busy !== null || !!capProblem}>Set cap to {Number.isFinite(cap) ? money(cap) : '…'}</button>}</div>}
    {error && <p className="pv-inline-error" role="alert"><CircleAlert size={15}/>{error}</p>}
    {note && !error && <p className="pv-inline-note" role="status">{note}</p>}
    {!compact && <KeyFacts/>}
  </div>;
}

/** A failed verification in plain words (the server's detail, without codes). */
function plainFailure(connector: Connector) {
  if (connector.code === 'unauthorized' || /401|invalid|incorrect/i.test(connector.detail)) return 'OpenAI did not accept that key. Check that you copied the whole key and that it is active.';
  if (connector.code === 'quota') return 'OpenAI says this key has no credit left. Add credit or raise its limit on OpenAI’s side, then try again.';
  return connector.detail || 'The key could not be verified.';
}

export function KeyFacts() {
  return <ul className="pv-key-facts">
    <li>Your key goes only to this server, which keeps it in memory for this browser tab’s session and uses it only for your own runs.</li>
    <li>It is never saved, logged, exported or shown back. It is dropped when you disconnect, close or reload the tab, or stay idle for 20 minutes.</li>
    <li>No one else’s runs can use it, and you can watch your spend against your cap as the years generate.</li>
    <li>For a second safeguard, <a className="pv-link" href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer noopener">create a project key <ExternalLink size={12}/></a> just for this, and <a className="pv-link" href="https://platform.openai.com/settings/organization/limits" target="_blank" rel="noreferrer noopener">set a budget limit on OpenAI’s side <ExternalLink size={12}/></a>.</li>
  </ul>;
}
