import { ChevronRight, Clapperboard, Pause, Play, Sparkles, X } from 'lucide-react';
import type { MomentView } from './api.ts';
import type { PersonSummary } from '../../packages/contracts/settlement.ts';
import { highlightCard, prose } from './display.ts';
import type { Highlight } from './highlights.ts';
import { highlightText } from './highlights.ts';
import { milestoneTone } from './milestones.ts';
import { seasonNames } from './play.ts';
import { milestoneIcons } from './Timeline.tsx';

/**
 * The run's highlights under the timeline: a "Play the story" button that plays them in order, and one card per
 * highlight (its kind, year and what happened) that plays it on its own.
 */
export function HighlightsStrip({ highlights, active, touring, play, stop, open }: { highlights: Highlight[]; active: string | null; touring: boolean;
  play: () => void; stop: () => void; open: (item: Highlight) => void }) {
  if (!highlights.length) return null;
  return <section className="pv-highlight-strip" aria-label="Highlights">
    <div className="hl-head">
      <h2><Sparkles size={15}/> Highlights</h2>
      <button type="button" className="pv-play hl-play" aria-pressed={touring} onClick={touring ? stop : play}>
        {touring ? <Pause size={15} fill="currentColor"/> : <Play size={15} fill="currentColor"/>}<span>{touring ? 'Stop the story' : 'Play the story'}</span></button>
    </div>
    <ol className="hl-list">{highlights.map(item => {
      const Icon = milestoneIcons[item.kind];
      return <li key={item.id}><button type="button" className="hl-item" data-tone={milestoneTone[item.kind]} data-highlight={item.id} data-kind={item.kind}
        aria-current={active === item.id ? 'true' : undefined} onClick={() => open(item)} title={'Play: ' + prose(item.title)}>
        <span className="hl-icon"><Icon size={15}/></span>
        <span className="hl-text"><small>Year {item.year}</small><em>{item.reason}</em><strong>{prose(item.title)}</strong></span>
      </button></li>;
    })}</ol>
  </section>;
}

/** The title card over the map while a highlight plays: what happened, who was there and, from the record, why. */
export function HighlightCard({ item, moment, people, index, total, touring, next, stop }: { item: Highlight; moment: MomentView | null; people: PersonSummary[]; index: number; total: number; touring: boolean;
  next: (() => void) | null; stop: () => void }) {
  // Who, what and why in plain words (display.ts); the quote is the record's own first line, when there is one.
  const card = highlightCard(item, moment, people);
  const text = { ...highlightText(item, moment), title: card.title, who: card.who || highlightText(item, moment).who };
  const quote = highlightText(item, moment).why;
  const Icon = milestoneIcons[item.kind];
  return <div className="pv-title-card" data-occludes="" data-tone={milestoneTone[item.kind]} data-highlight={item.id} role="note" aria-label="Highlight">
    <p className="tc-kicker"><span className="tc-icon"><Icon size={14}/></span>{text.kicker}<span className="tc-count">{index + 1} of {total}</span></p>
    <h2>{text.title}</h2>
    <p className="tc-when">Year {item.year}, {seasonNames[item.season % 4]}{text.who ? ' · ' + text.who : ''}</p>
    {card.why && <p className="tc-reason">{card.why}</p>}
    {quote && <p className="tc-why">{quote}</p>}
    <div className="tc-actions">
      {touring && next && <button type="button" className="pv-link" onClick={next}>Next highlight <ChevronRight size={14}/></button>}
      {touring ? <button type="button" className="pv-link" onClick={stop}><X size={13}/> Stop</button>
        : next && <button type="button" className="pv-link" onClick={next}><Clapperboard size={13}/> Next highlight</button>}
    </div>
  </div>;
}
