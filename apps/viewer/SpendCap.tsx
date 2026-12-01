import { CirclePlay, Wallet, X } from 'lucide-react';
import { useState } from 'react';
import { dollars } from './display.ts';

/**
 * Shown on a paused live run: raise the run's dollar cap (POST /saves/:id/spend-cap), then resume playback. It starts
 * as a one-line notice so the map stays above the fold; "Raise cap" opens the form. `startOpen` opens it at once (the
 * player asked for it from the toolbar).
 */
export function SpendCapControl({ spend, spendCap, reason, busy, submit, close, startOpen = false }: {
  spend?: number; spendCap?: number; reason?: string; busy?: boolean; submit: (dollars: number) => void; close?: () => void; startOpen?: boolean;
}) {
  const suggested = Math.ceil(((spendCap ?? 20_000_000) * 1.5) / 1_000_000);
  const [value, setValue] = useState(suggested);
  const [open, setOpen] = useState(startOpen);
  const spent = spend !== undefined && <small>Spent {dollars(spend)}{spendCap !== undefined ? ' of ' + dollars(spendCap) : ''}.</small>;
  if (!open) return <div className="notice spend-cap compact" role="status" data-open="false">
    <Wallet size={14}/><span>{reason ?? 'The run is paused at its dollar cap.'} {spent}</span>
    <button type="button" className="text-button raise-cap" onClick={() => setOpen(true)}>Raise cap…</button>
    {close && <button type="button" className="icon-button ghost" aria-label="Close spending cap" onClick={close}><X size={14}/></button>}
  </div>;
  return <form className="notice spend-cap" role="status" data-open="true" onSubmit={event => { event.preventDefault(); submit(value); }}>
    <Wallet size={16}/>
    <span>{reason ?? 'The run is paused at its dollar cap.'} {spent}</span>
    <label className="field inline">New cap (USD)<input type="number" aria-label="New dollar cap" min={0.01} max={100} step={0.01} required value={value}
      onChange={event => setValue(event.target.valueAsNumber)}/></label>
    <button className="button primary" disabled={busy}><CirclePlay size={14}/> Raise spend cap and resume</button>
    <button type="button" className="icon-button ghost" aria-label={close ? 'Close spending cap' : 'Collapse spending cap'} onClick={() => close ? close() : setOpen(false)}><X size={14}/></button>
  </form>;
}
