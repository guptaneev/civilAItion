import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { ChevronsDownUp, ChevronsUpDown, Maximize2, MapPin, Minimize2, Minus, Plus, Scan, Search, X } from 'lucide-react';
import type { PeopleResponse, PersonId } from '../../packages/contracts/settlement.ts';
import { householdColor } from './play.ts';
import { GHOST_W, NEXT, NODE_H, NODE_W, SPEAKS, hostChain, isNewcomer, layoutTree, lifeLine, personFacts, rowLabel } from './family-layout.ts';
import type { LaidNode, Layout, TreePerson } from './family-layout.ts';
import './family-tree.css';

type View = { k: number; x: number; y: number };
const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
const MIN_K = 0.1, MAX_K = 1.8;

/**
 * The family as a genealogical tree at the selected year: founding households at the top, couples joined, children below,
 * one row per generation, newcomers entering from the side. Drag to move, pinch or Ctrl+scroll to zoom, fold branches,
 * search, and click anyone for a card.
 */
export function FamilyTree({ data, locate }: { data: PeopleResponse; locate?: (place: string) => void }) {
  const people = data.people as TreePerson[];
  const order = useMemo(() => data.households.map(house => house.id), [data.households]);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const layout = useMemo(() => layoutTree(people, collapsed, order), [people, collapsed, order]);
  const { model } = layout;
  const color = useCallback((household: string) => householdColor(data.households, household), [data.households]);
  const [selected, setSelected] = useState<PersonId | null>(null);
  const [query, setQuery] = useState('');
  const [hit, setHit] = useState(0);
  const [full, setFull] = useState(false);
  const [view, setView] = useState<View | null>(null);
  const [focus, setFocus] = useState<{ id: PersonId; serial: number; top?: boolean } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  if (selected && !model.people.has(selected)) setSelected(null);

  const size = () => ({ w: box.current?.clientWidth ?? 800, h: box.current?.clientHeight ?? 560 });
  const fitView = useCallback((all = false): View => {
    const { w, h } = size();
    if (all) {
      // Leave a gutter on the left for the row labels.
      const gutter = w > 640 ? 150 : 90;
      const k = clamp(Math.min((w - gutter) / layout.width, (h - 30) / layout.height), MIN_K, 1);
      return { k, x: gutter + (w - gutter - layout.width * k) / 2, y: 4 };
    }
    // Readable cards first: the whole tree when it fits at a comfortable size, else the founders' row in the middle.
    const k = clamp(Math.min(w / layout.width, (h - 30) / layout.height), 0.8, 1);
    if (layout.width * k <= w) return { k, x: (w - layout.width * k) / 2, y: 4 };
    // Too wide to show whole at a readable size: start on the first founding family, its founders at the top.
    const first = layout.units.find(unit => unit.id === layout.model.roots[0]);
    const mid = first ? first.x + first.w / 2 : layout.width / 2;
    return { k, x: clamp(w / 2 - mid * k, w - layout.width * k, 0), y: 4 };
  }, [layout]);
  // A first view once there is a box to measure; a new run or year keeps the current view.
  useEffect(() => { if (!view) setView(fitView()); }, [view, fitView]);

  const matches = useMemo(() => {
    const text = query.trim().toLowerCase();
    if (!text) return [];
    return people.filter(person => person.name.toLowerCase().includes(text)).sort((a, b) => a.born - b.born).map(person => person.id);
  }, [people, query]);
  const matchSet = useMemo(() => new Set(matches), [matches]);

  /** Open the branches above someone, select them and bring them to the middle of the view. */
  const goTo = useCallback((id: PersonId, select = true) => {
    const chain = hostChain(model, id);
    setCollapsed(previous => chain.some(unit => previous.has(unit)) ? new Set([...previous].filter(unit => !chain.includes(unit))) : previous);
    if (select) setSelected(id);
    setFocus(previous => ({ id, serial: (previous?.serial ?? 0) + 1, top: !select }));
  }, [model]);
  useEffect(() => {
    if (!focus) return;
    const node = layout.nodes.find(item => item.kind === 'person' && item.person === focus.id);
    if (!node) return;
    const { w, h } = size();
    setView(previous => {
      const k = Math.max(previous?.k ?? 1, 0.7);
      // A family opened from the legend shows from its top row down; a person sits mid-view, clear of their card.
      if (focus.top) { const unit = layout.units.find(item => item.id === node.unit); return { k, x: w / 2 - (unit ? unit.x + unit.w / 2 : node.x) * k, y: 40 - node.y * k }; }
      return { k, x: w / 2 - (node.x + node.w / 2) * k - (w > 640 ? 150 : 0), y: h / 2 - (node.y + node.h / 2) * k };
    });
  }, [focus, layout]);

  // Zoom with Ctrl/Cmd+wheel or a trackpad pinch; sideways scrolling pans; plain vertical scrolling scrolls the page
  // (inside the enlarged view it pans).
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      const rect = element.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const px = event.clientX - rect.left, py = event.clientY - rect.top;
        setView(previous => {
          if (!previous) return previous;
          const k = clamp(previous.k * Math.exp(-event.deltaY * 0.0025), MIN_K, MAX_K);
          return { k, x: px - (px - previous.x) * k / previous.k, y: py - (py - previous.y) * k / previous.k };
        });
      } else if (full || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        event.preventDefault();
        setView(previous => previous && { ...previous, x: previous.x - event.deltaX, y: previous.y - (full ? event.deltaY : 0) });
      }
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [full]);
  useEffect(() => {
    if (!full) return;
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { setFull(false); setView(null); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [full]);

  // Drag to pan (one pointer), pinch to zoom (two).
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ moved: boolean; pinch: number | null; x: number; y: number }>({ moved: false, pinch: null, x: 0, y: 0 });
  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest('.ft-card, .ft-tools, .ft-legend, button, input')) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    drag.current = { moved: false, pinch: null, x: event.clientX, y: event.clientY };
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const last = pointers.current.get(event.pointerId);
    if (!last) return;
    const dx = event.clientX - last.x, dy = event.clientY - last.y;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y), rect = event.currentTarget.getBoundingClientRect();
      const px = (a.x + b.x) / 2 - rect.left, py = (a.y + b.y) / 2 - rect.top;
      if (drag.current.pinch) {
        const ratio = distance / drag.current.pinch;
        setView(previous => {
          if (!previous) return previous;
          const k = clamp(previous.k * ratio, MIN_K, MAX_K);
          return { k, x: px - (px - previous.x) * k / previous.k, y: py - (py - previous.y) * k / previous.k };
        });
      }
      drag.current.pinch = distance; drag.current.moved = true;
      return;
    }
    // Capture only once it is a drag, so a plain click still reaches the card under the pointer.
    if (!drag.current.moved && Math.abs(event.clientX - drag.current.x) + Math.abs(event.clientY - drag.current.y) > 4) { drag.current.moved = true; event.currentTarget.setPointerCapture(event.pointerId); }
    setView(previous => previous && { ...previous, x: previous.x + dx, y: previous.y + dy });
  };
  const up = (event: ReactPointerEvent<HTMLDivElement>) => { pointers.current.delete(event.pointerId); if (pointers.current.size < 2) drag.current.pinch = null; };

  const zoomBy = (factor: number) => {
    const { w, h } = size();
    setView(previous => {
      if (!previous) return previous;
      const k = clamp(previous.k * factor, MIN_K, MAX_K);
      return { k, x: w / 2 - (w / 2 - previous.x) * k / previous.k, y: h / 2 - (h / 2 - previous.y) * k / previous.k };
    });
  };
  const toggle = (unit: string) => setCollapsed(previous => { const next = new Set(previous); if (next.has(unit)) next.delete(unit); else next.add(unit); return next; });
  const pick = (id: PersonId) => { if (!drag.current.moved) setSelected(previous => previous === id ? null : id); };
  const onKey = (event: ReactKeyboardEvent, id: PersonId) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelected(id); } };

  const searchKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || !matches.length) return;
    const index = hit % matches.length;
    goTo(matches[index]); setHit(index + 1);
  };
  useEffect(() => setHit(0), [query]);

  const relatives = useMemo(() => {
    if (!selected) return new Set<PersonId>();
    const facts = personFacts(model, selected);
    return new Set([...facts.parents, ...facts.partners, ...facts.children].map(item => item.id));
  }, [model, selected]);
  const roots = model.roots.map(id => model.units.get(id)!);
  const v = view ?? { k: 1, x: 0, y: 0 };
  const living = people.filter(person => person.alive).length;

  const tree = <div className={'ft' + (full ? ' ft-full' : '')} data-year={data.year} data-people={people.length} role={full ? 'dialog' : undefined} aria-label={full ? 'Family tree' : undefined}>
    <div className="ft-tools">
      <label className="ft-search"><Search size={14}/>
        <input type="search" value={query} placeholder="Find a person" aria-label="Find a person in the family tree"
          onChange={event => setQuery(event.target.value)} onKeyDown={searchKey}/>
        {query.trim() && <small>{matches.length ? matches.length + ' found · Enter to go' : 'no one'}</small>}
      </label>
      <div className="ft-buttons">
        <button type="button" title="Zoom out" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.25)}><Minus size={14}/></button>
        <button type="button" title="Zoom in" aria-label="Zoom in" onClick={() => zoomBy(1.25)}><Plus size={14}/></button>
        <button type="button" title="Show the whole tree" aria-label="Show the whole tree" onClick={() => setView(fitView(true))}><Scan size={14}/></button>
        <button type="button" title="Fold every family to its founders" onClick={() => { setCollapsed(new Set(roots.filter(unit => unit.children.length).map(unit => unit.id))); setView(null); }}><ChevronsDownUp size={14}/> Founders only</button>
        <button type="button" title="Open every branch" onClick={() => { setCollapsed(new Set()); setView(null); }}><ChevronsUpDown size={14}/> Open all</button>
        <button type="button" title={full ? 'Back to the page (Esc)' : 'Enlarge the tree'} aria-label={full ? 'Close the enlarged tree' : 'Enlarge the tree'} onClick={() => { setFull(value => !value); setView(null); }}>
          {full ? <Minimize2 size={14}/> : <Maximize2 size={14}/>}</button>
      </div>
    </div>
    <ul className="ft-legend" aria-label="Families">
      {roots.map(unit => <li key={unit.id} className="ft-family">
        <button type="button" data-family={unit.id} title="Show this family" onClick={() => goTo(unit.members[0], false)}>
          <i style={{ background: color(unit.household) }}/>{familyName(unit.members.map(id => model.people.get(id)!), unit.kind === 'arrival')}
          {collapsed.has(unit.id) && <small> (folded)</small>}
        </button>
        {unit.children.length > 0 && <button type="button" className="ft-fold" data-unit={unit.id} aria-pressed={collapsed.has(unit.id)}
          aria-label={(collapsed.has(unit.id) ? 'Open ' : 'Fold ') + familyName(unit.members.map(id => model.people.get(id)!), false) + '\'s branch'}
          title={(collapsed.has(unit.id) ? 'Open' : 'Fold') + ' this family\'s branch'} onClick={() => toggle(unit.id)}>{collapsed.has(unit.id) ? <Plus size={12}/> : <Minus size={12}/>}</button>}
      </li>)}
    </ul>
    <p className="ft-key" aria-label="How to read the tree">
      <span><svg width="22" height="10" aria-hidden="true"><path d="M1,5H21" className="ft-line ft-marriage"/></svg> partners</span>
      <span><svg width="14" height="12" aria-hidden="true"><path d="M7,0V12" className="ft-line ft-descent"/></svg> their children below</span>
      <span><i className="ft-key-dead"/> died</span>
      <span><i className="ft-key-left"/> left the settlement</span>
      <span><svg width="16" height="14" aria-hidden="true" className="ft-newcomer"><circle cx="7" cy="7" r="6"/><path d="M3,7H11M8,4L11,7L8,10"/></svg> came from outside</span>
      <span><i className="ft-key-ghost"/> name ↗ drawn with their partner's family</span>
      <span><i className="ft-key-badge"/> {SPEAKS}</span>
    </p>
    <div className="ft-viewport" ref={box} style={full ? undefined : { height: `min(${Math.round(clamp(layout.height * 0.85 + 50, 300, 640))}px, 72vh)` }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      onClick={event => { if (!drag.current.moved && (event.target as Element).classList.contains('ft-bg')) setSelected(null); }}>
      <svg className="ft-svg" role="img" aria-label={`Family tree at year ${data.year}: ${people.length} people, ${living} living`}>
        <defs>
          <marker id="ft-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0L10,5L0,10z" className="ft-arrowhead"/></marker>
        </defs>
        <rect className="ft-bg" width="100%" height="100%"/>
        <g transform={`translate(${v.x},${v.y}) scale(${v.k})`}>
          {layout.rows.map(row => <rect key={row.row} className={'ft-band' + (row.row % 2 ? ' odd' : '')} x={-4000} width={layout.width + 8000} y={row.y - 30} height={112}/>)}
          {layout.lines.map((line, i) => <path key={i} d={line.d} className={'ft-line ft-' + line.kind} markerEnd={line.kind === 'arrival' ? 'url(#ft-arrow)' : undefined}/>)}
          {layout.units.filter(unit => unit.kind === 'arrival' && !model.units.get(unit.id)!.host).map(unit =>
            <text key={unit.id} className="ft-arrival-label" x={unit.x + unit.w + 50} y={unit.y + NODE_H / 2 + 4}>came from outside</text>)}
          {layout.nodes.map(node => node.kind === 'ghost'
            ? <Ghost key={node.id} node={node} name={model.people.get(node.person)!.name} go={() => { if (!drag.current.moved) goTo(node.person); }}/>
            : <PersonCard key={node.id} node={node} person={model.people.get(node.person)!} color={color(model.people.get(node.person)!.household)}
              newcomer={isNewcomer(model.people.get(node.person)!, model)} selected={selected === node.person} related={relatives.has(node.person)}
              match={matchSet.has(node.person)} dim={matches.length > 0 && !matchSet.has(node.person)} pick={pick} onKey={onKey}/>)}
          {layout.units.filter(unit => unit.hasChildren).map(unit => {
            const cx = unit.x + unit.w / 2, cy = unit.y + NODE_H + 26;
            return <g key={'t' + unit.id} className={'ft-toggle' + (unit.collapsed ? ' folded' : '')} data-unit={unit.id} role="button" tabIndex={0}
              aria-label={(unit.collapsed ? 'Show ' + unit.hidden + ' descendants' : 'Fold this branch')}
              onClick={event => { event.stopPropagation(); if (!drag.current.moved) toggle(unit.id); }}
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(unit.id); } }}>
              <title>{unit.collapsed ? 'Show ' + unit.hidden + ' descendants' : 'Fold this branch'}</title>
              {unit.collapsed ? <><rect x={cx - 26} y={cy - 9} width={52} height={18} rx={9}/><text x={cx} y={cy + 4}>+{unit.hidden}</text></>
                : <><circle cx={cx} cy={cy} r={8}/><path d={`M${cx - 4},${cy}H${cx + 4}`}/></>}
            </g>;
          })}
        </g>
      </svg>
      <ol className="ft-rows" aria-hidden="true">
        {layout.rows.map(row => <li key={row.row} style={{ top: v.y + (row.y - 26) * v.k }}>{rowLabel(row.row)}</li>)}
      </ol>
      <p className="ft-hint">Drag to move · {typeof navigator !== 'undefined' && /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'}+scroll or pinch to zoom · click anyone</p>
      {selected && model.people.has(selected) && <PersonDetails layout={layout} id={selected} data={data} color={color} close={() => setSelected(null)} go={goTo} locate={locate}/>}
    </div>
  </div>;
  // Enlarged, the tree covers the page from document.body (an ancestor with a transform would otherwise clip it).
  return full && typeof document !== 'undefined' ? createPortal(tree, document.body) : tree;
}

function familyName(members: TreePerson[], arrival: boolean) {
  const names = members.slice(0, 2).map(person => person.name).join(' & ') + (members.length > 2 ? ' +' + (members.length - 2) : '');
  return arrival ? names + ' (newcomers)' : names;
}

function PersonCard({ node, person, color, newcomer, selected, related, match, dim, pick, onKey }: { node: LaidNode; person: TreePerson; color: string; newcomer: boolean;
  selected: boolean; related: boolean; match: boolean; dim: boolean; pick: (id: PersonId) => void; onKey: (event: ReactKeyboardEvent, id: PersonId) => void }) {
  const state = person.died != null ? 'dead' : person.alive ? 'alive' : 'left';
  const badge = person.seat ? SPEAKS : person.heirTo.length ? NEXT : null;
  // The heir's badge is shortened on the card so neighbouring badges never run into each other; the full words are in its label.
  const shown = person.seat ? SPEAKS : 'next to speak';
  const name = person.name.length > 15 ? person.name.slice(0, 14) + '…' : person.name;
  return <g className={['ft-person', 'is-' + state, selected && 'selected', related && 'related', match && 'match', dim && 'dim'].filter(Boolean).join(' ')}
    transform={`translate(${node.x},${node.y})`} data-person={person.id} data-row={node.row} role="button" tabIndex={0}
    aria-label={person.name + ', ' + lifeLine(person) + (badge ? ', ' + badge : '')} aria-pressed={selected}
    onClick={event => { event.stopPropagation(); pick(person.id); }} onKeyDown={event => onKey(event, person.id)}>
    <title>{`${person.name} · ${person.householdName}`}</title>
    <rect className="ft-box" width={NODE_W} height={NODE_H} rx={8}/>
    <rect className="ft-house" width={6} height={NODE_H} rx={3} style={{ fill: color }}/>
    <text className="ft-name" x={14} y={20}>{name}</text>
    <text className="ft-life" x={14} y={37}>{lifeLine(person)}</text>
    {newcomer && <g className="ft-newcomer" transform={`translate(${NODE_W - 18},6)`}><title>{'Came from beyond the settlement' + (person.arrived != null ? ' in year ' + person.arrived : '')}</title>
      <circle cx={6} cy={6} r={7}/><path d="M1,6H10M7,3L10,6L7,9"/></g>}
    {state === 'left' && <g className="ft-left-mark" transform={`translate(${NODE_W - 18},${NODE_H - 18})`}><title>Left the settlement</title><path d="M1,6H11M8,3L11,6L8,9"/></g>}
    {badge && <g className={'ft-badge' + (person.seat ? '' : ' heir')} transform={`translate(${NODE_W / 2},${NODE_H})`}>
      <rect x={-(shown.length * 2.9 + 8)} y={-8} width={shown.length * 5.8 + 16} height={16} rx={8}/><text y={4}>{shown}</text></g>}
  </g>;
}

function Ghost({ node, name, go }: { node: LaidNode; name: string; go: () => void }) {
  return <g className="ft-stub" transform={`translate(${node.x},${node.y})`} data-ghost={node.person} role="button" tabIndex={0}
    onClick={event => { event.stopPropagation(); go(); }} onKeyDown={event => { if (event.key === 'Enter') go(); }}>
    <title>{`${name} is drawn with their partner's family: click to go there`}</title>
    <rect width={GHOST_W} height={node.h} rx={node.h / 2}/>
    <text x={GHOST_W / 2} y={node.h / 2 + 4}>{name.length > 9 ? name.slice(0, 8) + '…' : name} ↗</text>
  </g>;
}

function PersonDetails({ layout, id, data, color, close, go, locate }: { layout: Layout; id: PersonId; data: PeopleResponse; color: (household: string) => string;
  close: () => void; go: (id: PersonId) => void; locate?: (place: string) => void }) {
  const facts = personFacts(layout.model, id);
  const { person } = facts;
  const node = layout.nodes.find(item => item.kind === 'person' && item.person === id);
  const home = data.households.find(house => house.id === person.household)?.home ?? null;
  const list = (items: { id: PersonId; name: string }[]) => items.length
    ? items.map((item, i) => <span key={item.id}>{i > 0 && ', '}<button type="button" className="ft-link" onClick={() => go(item.id)}>{item.name}</button></span>) : <span className="ft-muted">none recorded</span>;
  const unit = layout.model.units.get(layout.model.unitOf.get(id) ?? '');
  const founder = unit?.kind === 'founding' && node?.row === 0 && !facts.parents.length && !facts.newcomer;
  return <aside className="ft-card" aria-label={'About ' + person.name} onPointerDown={event => event.stopPropagation()}>
    <header>
      <i style={{ background: color(person.household) }}/>
      <div><h4>{person.name}</h4><p>{person.householdName}{facts.newcomer ? ' · came from outside' : node ? ' · ' + rowLabel(node.row).toLowerCase().replace(/^their children$/, 'founders\' children') : ''}</p></div>
      <button type="button" className="ft-close" aria-label="Close" onClick={close}><X size={14}/></button>
    </header>
    <p className="ft-life-line">{person.died != null ? `Born year ${person.born}, died year ${person.died} at ${person.age}`
      : person.alive ? `Born year ${person.born}, ${person.age} years old in year ${data.year}`
      : `Born year ${person.born}, left the settlement${person.left != null ? ' in year ' + person.left : ''}`}</p>
    {(founder || facts.newcomer) && <p className="ft-note">{founder ? 'One of the founders.' : 'Came from beyond the settlement' + (person.arrived != null ? ' in year ' + person.arrived : '') + '.'}</p>}
    {(person.seat || person.heirTo.length > 0) && <p className="ft-badges">
      {person.seat && <span className="ft-pill">{SPEAKS}</span>}{person.heirTo.length > 0 && <span className="ft-pill heir">{NEXT}</span>}</p>}
    <dl>
      <dt>Parents</dt><dd>{facts.parents.length ? list(facts.parents) : <span className="ft-muted">{founder ? 'founder' : facts.newcomer ? 'not from here'
        : person.origin ? 'a child of ' + (data.households.find(house => house.id === person.origin)?.name ?? 'a founding household') + ' at the founding' : 'none recorded'}</span>}</dd>
      <dt>{facts.partners.length > 1 ? 'Partners' : 'Partner'}</dt><dd>{list(facts.partners)}</dd>
      <dt>Children</dt><dd>{list(facts.children)}</dd>
      {person.alive && person.roles.length > 0 && <><dt>Work</dt><dd>{person.roles.join(', ')}</dd></>}
      {facts.learned.length > 0 && <><dt>Skills</dt><dd><ul className="ft-skills">{facts.learned.map(skill => <li key={skill.skill}>
        {skill.skill} <span className="ft-muted">(level {skill.level})</span>{skill.teacher
          ? <> · learned from <button type="button" className="ft-link" onClick={() => go(skill.teacher!)}>{skill.teacherName}</button>{skill.year ? ' in year ' + skill.year : ''}</>
          : <span className="ft-muted">{skill.year > 0 ? ' · picked up in year ' + skill.year : ' · known from the start'}</span>}
      </li>)}</ul></dd></>}
    </dl>
    {locate && home && person.alive && <button type="button" className="ft-locate" onClick={() => locate(home)}><MapPin size={14}/> Show their home on the map</button>}
  </aside>;
}
