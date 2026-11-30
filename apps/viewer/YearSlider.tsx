import { CalendarRange } from 'lucide-react';
import { label } from './display.ts';
import { trackPercent } from './play.ts';
import type { SliderMarker, SliderTick } from './play.ts';

/** The jump-back slider: one stop per year up to the head year, with era and generation ticks and event markers. */
export function YearSlider({ year, max, ticks, markers, following, change, latest, openMoment }: {
  year: number; max: number; ticks: SliderTick[]; markers: SliderMarker[]; following: boolean;
  change: (year: number) => void; latest: () => void; openMoment?: (marker: SliderMarker) => void;
}) {
  const shownTicks = ticks.filter(tick => tick.year <= max);
  const shownMarkers = markers.filter(marker => marker.year <= max);
  return <section className="panel year-slider" aria-label="Year slider" data-year={year}>
    <div className="year-slider-top">
      <span className="panel-title"><CalendarRange size={16}/><strong>Year {year}</strong><small>{following ? 'latest' : 'jumped back'}</small></span>
      {!following && <button type="button" className="text-button" onClick={latest}>Latest</button>}
    </div>
    <div className="year-track">
      <input type="range" aria-label="Year" min={0} max={Math.max(0, max)} step={1} value={Math.min(year, max)} disabled={max <= 0}
        onChange={event => change(event.target.valueAsNumber)} style={{ '--seek': trackPercent(year, max) + '%' } as React.CSSProperties}/>
      <div className="year-ticks" aria-hidden="true">{shownTicks.map(tick =>
        <span key={tick.kind + tick.year} className={'year-tick tick-' + tick.kind} data-year={tick.year} style={{ left: trackPercent(tick.year, max) + '%' }} title={tick.label + ' · year ' + tick.year}/>)}</div>
      <div className="year-markers">{shownMarkers.map(marker =>
        <button type="button" key={marker.id + '@' + marker.year} className={'year-marker marker-' + (marker.template ?? 'other')} data-moment={marker.id} data-record={marker.record}
          style={{ left: trackPercent(marker.year, max) + '%' }} title={'Year ' + marker.year + ' · ' + marker.text}
          aria-label={'Year ' + marker.year + ': ' + (marker.template ? label(marker.template) : 'moment')}
          onClick={() => { change(marker.year); openMoment?.(marker); }}/>)}</div>
    </div>
    <div className="year-legend">{shownTicks.filter(tick => tick.kind === 'era').map(tick =>
      <button type="button" className="text-button" key={tick.year} onClick={() => change(tick.year)}>{tick.label}</button>)}
      {shownTicks.some(tick => tick.kind === 'generation') && <small><i className="legend-generation"/> generations</small>}
      {shownTicks.some(tick => tick.kind === 'handover') && <small><i className="legend-handover"/> seat handovers</small>}
    </div>
  </section>;
}
