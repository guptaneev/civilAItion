import { Baby, Swords, ChevronLeft, ChevronRight, CloudLightning, DoorOpen, Fence, Flag, Flame, Footprints, GraduationCap, Hammer, Lightbulb, Pause, Play, Sparkles, Sprout, TriangleAlert, Users, Waves } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useMemo } from 'react';
import type { Highlight } from './highlights.ts';
import type { EraBand, Milestone, MilestoneKind } from './milestones.ts';
import { milestoneLabels, milestoneTone, nextMilestone, previousMilestone, thinMilestones } from './milestones.ts';

export const milestoneIcons: Record<MilestoneKind, LucideIcon> = {
  invention: Sparkles, build: Hammer, ruin: Fence, birth: Baby, death: Flame, coming_of_age: Sprout, succession: Flag, technique: Lightbulb,
  arrival: Footprints, departure: DoorOpen, council: Users, flood: Waves, storm: CloudLightning, damage: TriangleAlert, teaching: GraduationCap, claim: Swords,
};
const percent = (year: number, horizon: number) => horizon <= 0 ? 0 : Math.max(0, Math.min(100, year / horizon * 100));
/** Axis labels every 10 or 25 years. */
const axisYears = (horizon: number) => { const step = horizon > 60 ? 25 : 10; return Array.from({ length: Math.floor(horizon / step) + 1 }, (_, n) => n * step); };

/**
 * The run page's timeline: era bands with their narrated titles, milestone markers (the heaviest as icons above the
 * track), the recorded span and the year scrubber (a native range input, so it works with a keyboard and a screen
 * reader), with previous/next milestone and play-through controls.
 */
export function Timeline({ year, head, horizon, eras, milestones, playing, change, open, play, compact = false, highlights = [], active = null }: {
  year: number; head: number; horizon: number; eras: EraBand[]; milestones: Milestone[]; playing: boolean;
  change: (year: number) => void; open: (milestone: Milestone) => void; play: () => void; compact?: boolean;
  /** The run's highlights: drawn larger, above everything else, and never thinned away. */
  highlights?: Highlight[]; active?: string | null;
}) {
  const span = Math.max(1, horizon, head);
  const featured = useMemo(() => new Set(highlights.map(item => item.id)), [highlights]);
  // Fewer marks: one per bucket (the heaviest), no minor ones, and never one under a highlight.
  const shown = useMemo(() => thinMilestones(milestones.filter(item => item.year <= head && item.weight >= 2 && !featured.has(item.id)), span, compact ? 18 : 36, 1),
    [milestones, head, span, compact, featured]);
  const pins = shown.filter(item => item.weight >= 4);
  const dots = shown.filter(item => item.weight < 4);
  const stars = highlights.filter(item => item.year <= head);
  const era = eras.find(band => year >= band.from && year <= band.to);
  const previous = previousMilestone(milestones, year), next = nextMilestone(milestones.filter(item => item.year <= head), year);
  return <section className="pv-timeline" aria-label="Timeline" data-year={year}>
    <div className="tl-controls">
      <div className="tl-buttons">
        <button type="button" className="pv-icon-button" aria-label={previous ? 'Previous milestone: ' + previous.title + ', year ' + previous.year : 'No earlier milestone'} title="Previous milestone ([)"
          disabled={!previous} onClick={() => previous && open(previous)}><ChevronLeft size={18}/></button>
        <button type="button" className="pv-play" aria-pressed={playing} onClick={play} title={playing ? 'Pause (space)' : 'Play the years (space)'}>
          {playing ? <Pause size={16} fill="currentColor"/> : <Play size={16} fill="currentColor"/>}<span>{playing ? 'Pause' : year >= head ? 'Play from the founding' : 'Play'}</span></button>
        <button type="button" className="pv-icon-button" aria-label={next ? 'Next milestone: ' + next.title + ', year ' + next.year : 'No later milestone'} title="Next milestone (])"
          disabled={!next} onClick={() => next && open(next)}><ChevronRight size={18}/></button>
      </div>
      <div className="tl-readout" aria-live="polite"><strong>Year {year}</strong>{era && <span>{era.title}</span>}</div>
      <nav className="tl-eras-jump" aria-label="Jump to era">{eras.filter(band => band.from <= head).map(band => <button type="button" key={band.era} aria-current={band === era ? 'true' : undefined}
        onClick={() => change(band.from)} title={band.title}>{band.era === 0 ? 'Founding' : 'Era ' + (band.era + 1)}</button>)}</nav>
    </div>
    <div className="tl-body">
      <div className="tl-bands" aria-hidden="true">{eras.map(band => <span key={band.era} className={'tl-band' + (band.era % 2 ? ' odd' : '') + (band === era ? ' current' : '') + (band.from > head ? ' future' : '')} data-era={band.era}
        style={{ left: percent(band.from, span) + '%', width: (percent(Math.min(band.to + 1, span), span) - percent(band.from, span)) + '%' }}><span>{band.title}</span></span>)}</div>
      <div className="tl-pins">{stars.map(item => { const Icon = milestoneIcons[item.kind]; return <button type="button" tabIndex={-1} key={item.id} className="tl-pin tl-star" data-tone={milestoneTone[item.kind]}
        data-kind={item.kind} data-milestone={item.id} data-highlight="" aria-current={active === item.id ? 'true' : undefined} style={{ left: percent(item.year, span) + '%' }}
        title={'Highlight · year ' + item.year + ' · ' + item.reason + ': ' + item.title} aria-label={'Highlight: ' + item.reason + ', year ' + item.year} onClick={() => open(item)}><Icon size={14} strokeWidth={2.3}/></button>; })}
        {pins.map(item => { const Icon = milestoneIcons[item.kind]; return <button type="button" tabIndex={-1} key={item.id} className="tl-pin" data-tone={milestoneTone[item.kind]}
        data-kind={item.kind} data-milestone={item.id} style={{ left: percent(item.year, span) + '%' }} title={'Year ' + item.year + ' · ' + milestoneLabels[item.kind] + ': ' + item.title}
        aria-label={milestoneLabels[item.kind] + ', year ' + item.year} onClick={() => open(item)}><Icon size={12} strokeWidth={2.2}/></button>; })}</div>
      <div className="tl-track">
        <span className="tl-recorded" style={{ width: percent(head, span) + '%' }}/>
        <span className="tl-progress" style={{ width: percent(year, span) + '%' }}/>
        {dots.map(item => <button type="button" tabIndex={-1} key={item.id} className="tl-dot" data-tone={milestoneTone[item.kind]} data-kind={item.kind} data-weight={item.weight} data-milestone={item.id}
          style={{ left: percent(item.year, span) + '%' }} title={'Year ' + item.year + ' · ' + milestoneLabels[item.kind] + ': ' + item.title} aria-label={milestoneLabels[item.kind] + ', year ' + item.year}
          onClick={() => open(item)}/>)}
        <span className="tl-head" style={{ left: percent(year, span) + '%' }} aria-hidden="true"/>
        <input type="range" className="tl-range" aria-label="Year" min={0} max={Math.max(0, head)} step={1} value={Math.min(year, head)} disabled={head <= 0}
          aria-valuetext={'Year ' + year + (era ? ', ' + era.title : '')} style={{ width: percent(head, span) + '%' }}
          onChange={event => change(event.target.valueAsNumber)}/>
      </div>
      <div className="tl-axis" aria-hidden="true">{axisYears(span).map(value => <span key={value} style={{ left: percent(value, span) + '%' }}>{value}</span>)}
        {head < span && <span className="tl-unrecorded" style={{ left: percent(head, span) + '%' }}>recorded to year {head}</span>}</div>
    </div>
  </section>;
}
