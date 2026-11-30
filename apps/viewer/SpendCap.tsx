import { CirclePlay, Wallet, X } from 'lucide-react';
import { useState } from 'react';
import { dollars } from './display.ts';

/** Shown on a paused live run: raise the run's dollar cap (POST /saves/:id/spend-cap), then resume playback. */
export function SpendCapControl({ spend, spendCap, reason, busy, submit, close }: {
  spend?: number; spendCap?: number; reason?: string; busy?: boolean; submit: (dollars: number) => void; close?: () => void;
}) {
  const suggested = Math.ceil(((spendCap ?? 20_000_000) * 1.5) / 1_000_000);
  const [value, setValue] = useState(suggested);
  return <form className="notice spend-cap" role="status" onSubmit={event => { event.preventDefault(); submit(value); }}>
    <Wallet size={16}/>
    <span>{reason ?? 'The run is paused at its dollar cap.'} {spend !== undefined && <small>Spent {dollars(spend)}{spendCap !== undefined ? ' of ' + dollars(spendCap) : ''}.</small>}</span>
    <label className="field inline">New cap (USD)<input type="number" aria-label="New dollar cap" min={0.01} max={100} step={0.01} required value={value}
      onChange={event => setValue(event.target.valueAsNumber)}/></label>
    <button className="button primary" disabled={busy}><CirclePlay size={14}/> Raise spend cap and resume</button>
    {close && <button type="button" className="icon-button ghost" aria-label="Close spending cap" onClick={close}><X size={14}/></button>}
  </form>;
}
