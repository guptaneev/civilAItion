import { ArrowDownLeft, ArrowUpRight, MessageSquare, Network as NetworkIcon } from 'lucide-react';
import { useState } from 'react';
import { residents } from '../../packages/contracts/residents.ts';
import type { Message, Resident, World } from '../../packages/contracts/index.ts';
import { getMessages } from './display.ts';
import type { Selection } from './display.ts';

type Filter = NonNullable<Extract<Selection, { type: 'edge' }>['layer']>;
const edgeOptions: [Filter, string][] = [['delivered', 'Delivered messages'], ['authored', 'Authored messages'], ['replies', 'Linked replies'], ['knowledge', 'Knowledge sharing'], ['agreements', 'Consent'], ['fulfilled', 'Fulfilled work']];
const points: Record<Resident, [number, number]> = { ari: [116, 82], bryn: [484, 82], cato: [116, 238], dara: [484, 238] };
const width = 600, height = 320;

type Edge = { from: Resident; to: Resident; count: number };
function graphEdges(world: World, filter: Filter): Edge[] {
  const count = new Map<string, Edge>();
  function add(from: Resident, to: Resident) {
    if (from === to) return;
    const id = from + '-' + to, edge = count.get(id);
    if (edge) edge.count++; else count.set(id, { from, to, count: 1 });
  }
  if (filter === 'knowledge') {
    for (const actor of Object.values(world.actors)) for (const id of actor.recipes) {
      const from = world.projects[id]?.worker;
      if (from) add(from, actor.id);
    }
  } else if (filter === 'agreements' || filter === 'fulfilled') {
    for (const agreement of Object.values(world.agreements)) {
      if (filter === 'fulfilled' ? agreement.state !== 'fulfilled' : !['active', 'fulfilled'].includes(agreement.state)) continue;
      for (const person of agreement.accepted) add(person, agreement.owner);
    }
  } else {
    for (const message of getMessages(world)) {
      if (filter === 'replies' && !message.replyTo) continue;
      for (const person of message.recipients) if (filter === 'authored' || message.delivery[person] !== undefined) add(message.sender, person);
    }
  }
  return [...count.values()];
}
function curve(from: Resident, to: Resident, reciprocal: boolean) {
  const [ax, ay] = points[from], [bx, by] = points[to];
  const dx = bx - ax, dy = by - ay;
  const span = Math.hypot(dx, dy);
  const x = dx / span, y = dy / span;
  const a = Math.min(Math.abs(61 / x), Math.abs(26 / y)), b = a + 5;
  const start = [ax + x * a, ay + y * a], end = [bx - x * b, by - y * b];
  const offset = reciprocal ? 50 : Math.abs(dy) > 0 && Math.abs(dx) > 0 ? 19 : 0;
  const center = [(start[0] + end[0]) / 2 - y * offset, (start[1] + end[1]) / 2 + x * offset];
  return { d: 'M ' + start.join(' ') + ' Q ' + center.join(' ') + ' ' + end.join(' '),
    marker: [(start[0] + end[0]) / 4 + center[0] / 2, (start[1] + end[1]) / 4 + center[1] / 2] };
}

export function Avatar({ actor, size = 32 }: { actor: { name: string; color: string }; size?: number }) {
  return <span className="avatar" style={{ '--resident': actor.color, width: size, height: size } as React.CSSProperties}>{actor.name[0]}</span>;
}
export function relevantMessages(messages: Message[], from: Resident, to: Resident) {
  return messages.filter(message => message.sender === from && message.recipients.includes(to));
}

export function NetworkView({ world, selection, inspect }: { world: World; selection: Selection | null; inspect: (item: Selection) => void }) {
  const [filter, setFilter] = useState<Filter>('delivered');
  const edges = graphEdges(world, filter), deliveredCount = edges.reduce((sum, edge) => sum + edge.count, 0);
  return <section className="panel network-panel" aria-label="Communication network">
    <div className="panel-heading">
      <div className="panel-title"><NetworkIcon size={17} /><div><h2>Communication network</h2><p>Directed interactions between residents</p></div></div>
      <select aria-label="Network layer" value={filter} onChange={event => setFilter(event.target.value as Filter)}>{edgeOptions.map(([value, title]) => <option key={value} value={value}>{title}</option>)}</select>
    </div>
    <div className="network-body">
      <div className="network-canvas">
        <svg className="network-lines" viewBox={'0 0 ' + width + ' ' + height} preserveAspectRatio="none" aria-label="Directed resident connections">
          <defs>{residents.map(id => <marker key={id} id={'arrow-' + id} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path d="M1 1 7 4 1 7" fill="none" stroke={world.actors[id].color} strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" /></marker>)}</defs>
          {edges.map(({ from, to }) => {
            const selected = selection?.type === 'edge' && selection.from === from && selection.to === to;
            const { d } = curve(from, to, edges.some(edge => edge.from === to && edge.to === from));
            return <g key={from + to} className={'network-edge' + (selected ? ' selected' : '')} style={{ '--resident': world.actors[from].color } as React.CSSProperties} aria-hidden="true">
              <path d={d} className="edge-target" onClick={() => inspect({ type: 'edge', from, to, layer: filter })}/><path d={d} className="edge-line" markerEnd={'url(#arrow-' + from + ')'}/>
            </g>;
          })}
        </svg>
        {edges.map(({ from, to, count }) => {
          const selected = selection?.type === 'edge' && selection.from === from && selection.to === to;
          const { marker } = curve(from, to, edges.some(edge => edge.from === to && edge.to === from));
          return <button type="button" key={from + to} className="edge-count" aria-pressed={selected}
            style={{ left: marker[0] / width * 100 + '%', top: marker[1] / height * 100 + '%', '--resident': world.actors[from].color } as React.CSSProperties}
            aria-label={world.actors[from].name + ' to ' + world.actors[to].name + ', ' + count} onClick={() => inspect({ type: 'edge', from, to, layer: filter })}>{count}</button>;
        })}
        {residents.map(id => {
          const actor = world.actors[id], [x, y] = points[id];
          const selected = selection?.type === 'resident' && selection.id === id;
          return <button type="button" key={id} className={'network-node' + (selected ? ' selected' : '')} aria-pressed={selected} style={{ left: x / width * 100 + '%', top: y / height * 100 + '%', '--resident': actor.color } as React.CSSProperties} onClick={() => inspect({ type: 'resident', id })}>
            <Avatar actor={actor} /><span><strong>{actor.name}</strong><small>{actor.route ? 'In transit' : world.unavailable.includes(id) ? 'Away' : world.sites[actor.site].name}</small></span>
          </button>;
        })}
      </div>
    </div>
    <div className="panel-footer network-key"><span><span className="direction-key"><ArrowUpRight size={13} /></span> Direction of contact</span><span><span className="edge-key">2</span> Interaction count</span><strong><MessageSquare size={13} /> {deliveredCount} {filter === 'delivered' ? 'deliveries' : 'interactions'}</strong></div>
  </section>;
}

export function MessageLink({ message, world, click, incoming }: { message: Message; world: World; click: () => void; incoming?: boolean }) {
  const Icon = incoming ? ArrowDownLeft : ArrowUpRight;
  return <button className="inspect-record" onClick={click}><Icon size={14}/><span><strong>{world.actors[message.sender].name} to {message.recipients.map(id => world.actors[id].name).join(', ')}</strong><small>{message.text}</small></span></button>;
}
