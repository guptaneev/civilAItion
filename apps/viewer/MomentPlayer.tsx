import { Clapperboard, RotateCcw, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { label } from './display.ts';
import { momentDuration, momentFrames, momentLabel, momentTemplate } from './play.ts';
import type { MomentFrame, MomentTemplate } from './play.ts';
import type { Moment } from '../../packages/contracts/settlement.ts';
import type { MomentView as MomentRecord } from './api.ts';
import { placeVariation } from './play.ts';

export function useReducedMotion() {
  const query = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const [reduced, setReduced] = useState(query?.matches ?? false);
  useEffect(() => {
    if (!query) return;
    const update = () => setReduced(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return reduced;
}

/** The structure a build-like template raises: the render family's silhouette, tinted by the codex kind's variation. */
function Structure({ family, hue }: { family: string | null; hue: number }) {
  const fill = { filter: 'hue-rotate(' + Math.round(hue * 360) + 'deg)' };
  if (family === 'field') return <g style={fill}><rect x="66" y="64" width="68" height="8"/>{[74, 90, 106, 122].map(x => <path key={x} d={'M' + x + ' 64 l3 -10 l3 10 Z'}/>)}</g>;
  if (family === 'water') return <g style={fill}><ellipse cx="100" cy="66" rx="26" ry="7"/><ellipse className="moment-water-surface" cx="100" cy="64" rx="20" ry="4"/></g>;
  if (family === 'wall') return <g style={fill}><rect x="60" y="48" width="80" height="24"/>{[60, 76, 92, 108, 124].map(x => <rect key={x} x={x} y="42" width="8" height="6"/>)}</g>;
  if (family === 'path') return <g style={fill}><path d="M40 72 L80 60 L120 60 L160 72 Z"/></g>;
  if (family === 'dock') return <g style={fill}><rect x="70" y="58" width="60" height="5"/>{[74, 100, 126].map(x => <rect key={x} x={x} y="63" width="3" height="9"/>)}</g>;
  if (family === 'shrine') return <g style={fill}><rect x="90" y="62" width="20" height="10"/><path d="M92 62 L100 30 L108 62 Z"/></g>;
  if (family === 'hall') return <g style={fill}><rect x="66" y="42" width="68" height="30"/><path d="M60 44 L100 22 L140 44 Z"/></g>;
  if (family === 'store') return <g style={fill}><rect x="80" y="50" width="40" height="22"/><rect x="76" y="44" width="48" height="6"/></g>;
  if (family === 'workshop') return <g style={fill}><rect x="76" y="46" width="48" height="26"/><rect x="112" y="34" width="6" height="12"/></g>;
  return <g style={fill}><rect x="80" y="40" width="40" height="32"/><path d="M74 42 L100 24 L126 42 Z"/></g>;
}
/** One frame of a template's stage. `phase` 0 is the start, 1 the end; the animated stage moves between them with CSS. */
function Stage({ template, kind, people, phase, animated, family = null, hue = 0 }: { template: MomentTemplate | null; kind: string; people: number; phase: number; animated: boolean; family?: string | null; hue?: number }) {
  const count = Math.max(1, Math.min(6, people));
  const figures = Array.from({ length: count }, (_, index) => index);
  const left = template === 'dispute' ? figures.filter(index => index % 2 === 0) : figures;
  const right = template === 'dispute' ? figures.filter(index => index % 2 === 1) : [];
  const built = template === 'build' || template === 'invention' ? phase : 1;
  const faded = template === 'abandon' ? phase : 0;
  const figure = (index: number, x: number, flip = false) => <g key={index} className="moment-figure" transform={'translate(' + x + ' 72)' + (flip ? ' scale(-1 1)' : '')}>
    <circle cx="0" cy="-16" r="4"/><path d="M-4 -11 L4 -11 L5 2 L-5 2 Z"/></g>;
  const physical = template === 'build' || template === 'repair' || template === 'damage' || template === 'abandon' || template === 'invention' || template === 'ceremony' || template === 'trade';
  const leaving = template === 'abandon' || template === 'departure';
  const ring = template === 'ceremony' || template === 'gathering' || template === 'teaching';
  return <svg viewBox="0 0 200 90" className={'moment-svg template-' + (template ?? 'other') + (animated ? ' animated' : '')} role="img" aria-label={label(template ?? 'moment') + ' stage'} data-family={family ?? undefined}>
    <rect className="moment-ground" x="0" y="72" width="200" height="18"/>
    {physical && <g className="moment-structure" style={animated ? undefined : { transform: 'scaleY(' + built + ')', opacity: 1 - faded * .6 }}>
      <Structure family={family} hue={hue}/>
      {template === 'repair' && <rect className="moment-patch" x="92" y="50" width="12" height="10"/>}
    </g>}
    {template === 'invention' && <g className="moment-spark">{[0, 1, 2, 3, 4].map(n => <circle key={n} cx={100 + Math.cos(n * 1.26) * 30} cy={36 + Math.sin(n * 1.26) * 14} r="2.2"/>)}</g>}
    {template === 'ceremony' && <g className="moment-flame"><path d="M97 70 l3 -12 l3 12 Z"/></g>}
    {template === 'trade' && <g className="moment-goods">{[0, 1, 2].map(n => <rect key={n} x={animated ? 40 + n * 10 : 40 + n * 10 + phase * 80} y={62 - n * 2} width="7" height="7"/>)}</g>}
    {template === 'event' && <g className="moment-sky"><circle cx="160" cy="18" r="9"/><path d="M20 30 Q60 10 100 30 T180 30" fill="none"/></g>}
    {template === 'damage' && (kind === 'flood'
      ? <rect className="moment-water" x="0" y={animated ? 66 : 72 - phase * 14} width="200" height="24"/>
      : kind === 'fire' ? <g className="moment-fire">{[86, 100, 112].map(x => <path key={x} d={'M' + x + ' 42 l5 -12 l5 12 Z'}/>)}</g>
        : <path className="moment-crack" d="M96 40 L102 52 L97 60 L104 72"/>)}
    {template === 'succession' && <circle className="moment-token" cx={animated ? 70 : 70 + phase * 60} cy="50" r="4"/>}
    <g className={'moment-people' + (template === 'arrival' ? ' arriving' : leaving ? ' leaving' : ring ? ' gathered' : '')}
      transform={animated ? undefined : template === 'arrival' ? 'translate(' + (-80 + phase * 80) + ' 0)' : template === 'departure' ? 'translate(' + phase * 90 + ' 0)' : undefined}>
      {template === 'succession' ? [figure(0, 62), figure(1, 138, true)]
        : left.map((index, n) => figure(index, (physical ? 30 : 60) + n * 16))}
      {right.map((index, n) => figure(index, 150 - n * 16, true))}
    </g>
  </svg>;
}
/** Family and colour shift for a moment's stage: the codex kind's, else the first place's family. */
function look(moment: Moment) {
  const record = moment as MomentRecord;
  const place = moment.places[0];
  const family = record.family ?? place?.archetype ?? null;
  const hue = place ? placeVariation({ name: place.name }).hue : record.codexKind ? placeVariation({ name: record.codexKind }).hue : 0;
  return { family, hue };
}

function Bubbles({ frames, duration }: { frames: MomentFrame[]; duration: number }) {
  const spoken = frames.filter(frame => frame.line);
  const step = duration / (spoken.length + 1);
  return <div className="moment-bubbles">{spoken.map((frame, index) =>
    <p key={index} className={'moment-bubble ' + (index % 2 ? 'right' : 'left')} style={{ animationDelay: (index * step) + 's', animationDuration: step * 1.6 + 's' }}>
      <strong>{frame.speaker}</strong> {frame.line}</p>)}</div>;
}

/** The static storyboard shown with reduced motion: one still per frame, same recorded content as the animation. */
export function MomentStoryboard({ moment }: { moment: Moment }) {
  const template = momentTemplate(moment);
  const frames = momentFrames(moment);
  return <ol className="storyboard" data-template={template ?? 'other'}>{frames.map((frame, index) => <li key={index} className="storyboard-frame">
    <Stage template={template} kind={moment.kind} people={moment.people.length} phase={frames.length > 1 ? index / (frames.length - 1) : 1} animated={false} {...look(moment)}/>
    {frame.line ? <p className="moment-bubble static"><strong>{frame.speaker}</strong> {frame.line}</p> : <p>{frame.caption}</p>}
  </li>)}</ol>;
}

/** Plays one recorded moment as a 3 to 8 second template animation, or a storyboard when motion is reduced. */
export function MomentView({ moment, reducedMotion }: { moment: Moment; reducedMotion: boolean }) {
  const [take, setTake] = useState(0);
  const template = momentTemplate(moment);
  const frames = momentFrames(moment);
  const duration = momentDuration(template, moment.lines.length, moment.durationMs);
  return <div className="moment-view" data-moment={moment.id} data-template={template ?? 'other'} data-duration={duration} data-source={(moment as MomentRecord).source ?? 'journal'}>
    <p className="place-summary">{momentLabel(moment as MomentRecord)} · year {moment.year} · season {moment.season + 1}</p>
    {reducedMotion ? <MomentStoryboard moment={moment}/> : <>
      <div className="moment-stage" key={take} style={{ '--moment-duration': duration + 's' } as React.CSSProperties}>
        <Stage template={template} kind={(moment as MomentRecord).eventKind ?? moment.kind} people={moment.people.length} phase={1} animated {...look(moment)}/>
        <Bubbles frames={frames} duration={duration}/>
        <p className="moment-caption">{frames[frames.length - 1].caption}</p>
      </div>
      <button type="button" className="text-button" onClick={() => setTake(n => n + 1)}><RotateCcw size={12}/> Replay ({duration.toFixed(1)}s)</button>
    </>}
    <p className="place-summary">{frames[0].caption}</p>
  </div>;
}

export function MomentPanel({ moment, close }: { moment: Moment; close: () => void }) {
  const reduced = useReducedMotion();
  return <section className="panel place-panel moment-panel" aria-label="Replay moment">
    <div className="panel-heading"><div className="panel-title"><Clapperboard size={17}/><div><h2>Replay moment</h2><p>{moment.title}</p></div></div>
      <button type="button" className="icon-button ghost" aria-label="Close moment" onClick={close}><X size={16}/></button></div>
    <div className="place-body"><p className="place-summary map-note" data-on-map="true">Playing on the map: the people who were there gather at {moment.places[0]?.name ?? 'their homes'}.</p>
      <MomentView moment={moment} reducedMotion={reduced}/></div>
  </section>;
}
