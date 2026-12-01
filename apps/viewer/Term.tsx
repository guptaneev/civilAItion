import { useId, useState } from 'react';
import { glossary } from './display.ts';
import type { GlossaryWord } from './display.ts';
import './term.css';

/**
 * A word with a small "?" that explains it (glossary in display.ts). Hover or focus shows the explanation; a tap
 * toggles it on touch screens. The explanation is also the button's accessible description.
 */
export function Term({ word, children }: { word: GlossaryWord; children?: React.ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const entry = glossary[word];
  return <span className="pv-term" data-term={word}>
    {children ?? entry.term}
    <button type="button" className="pv-term-q" aria-label={'What is ' + entry.term.toLowerCase() + '?'} aria-describedby={id} aria-expanded={open}
      onClick={event => { event.stopPropagation(); event.preventDefault(); setOpen(value => !value); }} onBlur={() => setOpen(false)}>?</button>
    <span role="tooltip" id={id} className={'pv-term-tip' + (open ? ' open' : '')}>{entry.text}</span>
  </span>;
}
