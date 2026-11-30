import { Activity, ArrowDownRight, ArrowUpRight, Box, ChevronRight, ClipboardList, CloudRain, Construction, GitBranch, Handshake, Link2, ListFilter, MapPin, MessageSquare, Radio, Scale, ScanEye, TriangleAlert, Users, X } from 'lucide-react';
import { useState } from 'react';
import type { Category, Chronicle, Projection, World } from '../../packages/contracts/index.ts';
import { chronicleParticipants } from '../../packages/contracts/chronicle.ts';
import { residents } from '../../packages/contracts/residents.ts';
import { Avatar, MessageLink, relevantMessages } from './Network.tsx';
import { categoryLabels, day, getMessages, label, number, sceneNumber, stock, time, year } from './display.ts';
import type { Selection } from './display.ts';

const categoryIcons = { world: CloudRain, decision: ScanEye, message: MessageSquare, work: Construction, agreement: Handshake, ruling: Scale, failure: TriangleAlert };
const internal = new Set(['Scene boundary', 'Queue reconciled', 'Decision window', 'Scene complete']);
const filters = [['highlights', 'Highlights'], ['message', 'Messages'], ['work', 'Work'], ['agreement', 'Agreements'], ['decision', 'Decisions'], ['failure', 'Failures'], ['all', 'All receipts']] as const;
type Filter = typeof filters[number][0];
type Event = Projection['events'][number];
function isHighlight(event: Event) {
  return !internal.has(event.title) && (event.category === 'work' || event.category === 'agreement' || event.category === 'ruling' || event.category === 'failure' ||
    event.category === 'message' && (event.title.startsWith('Sent') || event.title.startsWith('Delivered') || event.title === 'Chronicle message') ||
    event.category === 'world' && ['warning', 'rain', 'clear', 'needs', 'chronicle'].includes(event.subject ?? ''));
}
export function Timeline({ projection, selected, inspect }: { projection: Projection; selected: Selection | null; inspect: (selection: Selection) => void }) {
  const [filter, setFilter] = useState<Filter>('highlights');
  const [cause, setCause] = useState(false);
  const [count, setCount] = useState(20);
  const message = selected?.type === 'message' ? selected.id : null;
  const events = projection.events.filter(event => {
    if (cause && message && !event.causes.includes(message) && event.subject !== message) return false;
    return filter === 'all' || (filter === 'highlights' ? isHighlight(event) : event.category === filter);
  }).reverse();
  return <section className="panel timeline-panel" aria-label="Causal timeline">
    <div className="panel-heading"><div className="panel-title"><Activity size={17}/><div><h2>Causal timeline</h2><p>Decisions, deliveries, and world effects</p></div></div><span className="subtle-count">{events.length} events</span></div>
    <div className="timeline-filters" aria-label="Timeline filters">{filters.slice(0, 5).map(([value, title]) => <button key={value} aria-pressed={value === filter} onClick={() => { setFilter(value); setCount(20); }}>{title}</button>)}
      <select aria-label="More timeline filters" value={filters.slice(5).some(([value]) => value === filter) ? filter : ''} onChange={event => { setFilter((event.target.value || 'highlights') as Filter); setCount(20); }}><option value="">More</option>{filters.slice(5).map(([value, title]) => <option value={value} key={value}>{title}</option>)}</select>
      {message && <button aria-pressed={cause} onClick={() => setCause(!cause)}><Link2 size={13}/> Cited message</button>}
    </div>
    <div className="timeline-events">
      {events.length === 0 && <div className="empty"><ListFilter size={21}/><p>No events match this view.</p><small>Step a scene or change the timeline filter.</small></div>}
      {events.slice(0, count).map(event => {
        const Icon = categoryIcons[event.category];
        return <button className={'timeline-row' + (selected?.type === 'event' && selected.id === event.id ? ' selected' : '')} key={event.id} onClick={() => inspect({ type: 'event', id: event.id })}>
          <time>{projection.world.chronicle ? year(event.minute) : <>{time(event.minute)}<small>{day(event.minute)}</small></>}</time>
          <span className={'category-icon ' + event.category}><Icon size={15}/></span>
          <div className="event-description"><strong>{event.title}</strong><span>{event.detail}</span></div>
          <span className={'category-tag ' + event.category}>{categoryLabels[event.category]}</span>
          <ChevronRight className="timeline-chevron" size={15}/>
        </button>;
      })}
      {events.length > count && <button className="show-more" onClick={() => setCount(count + 30)}>Show older events <ArrowDownRight size={14}/></button>}
    </div>
  </section>;
}
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="inspect-section"><h3>{title}</h3>{children}</section>;
}
function Pair({ name, value }: { name: string; value: React.ReactNode }) {
  return <div className="detail-pair"><span>{name}</span><strong>{value}</strong></div>;
}
function linkFor(world: World, projection: Projection, id: string): Selection | null {
  if (world.messages[id]) return { type: 'message', id };
  if (world.projects[id]) return { type: 'project', id };
  if (world.agreements[id]) return { type: 'agreement', id };
  if (world.decisions[id]) return { type: 'decision', id };
  if (world.receipts[id]) return { type: 'receipt', id };
  if (world.sites[id]) return { type: 'site', id };
  if (projection.events.some(event => event.id === id)) return { type: 'event', id };
  const event = projection.events.find(event => event.subject === id);
  return event ? { type: 'event', id: event.id } : null;
}
function Related({ ids, projection, inspect }: { ids: string[]; projection: Projection; inspect: (item: Selection) => void }) {
  return <>{[...new Set(ids)].map(id => {
    const item = linkFor(projection.world, projection, id);
    const event = projection.events.find(event => event.id === id);
    return item ? <button key={id} className="inspect-record" onClick={() => inspect(item)}><Link2 size={14}/><span><strong>{event?.title ?? label(item.type)}</strong><small className="mono">{id}</small></span><ChevronRight size={14}/></button> : <span key={id} className="unlinked mono">{id}</span>;
  })}</>;
}

export function Inspector({ projection, selected, inspect, clear }: { projection: Projection; selected: Selection | null; inspect: (item: Selection) => void; clear: () => void }) {
  const { world } = projection;
  let title = 'Residents', subtitle = 'Four independent decision-makers', content: React.ReactNode;
  let Icon = Users;
  const noData = <p className="inspect-empty">This record is outside the selected scene.</p>;
  if (!selected) {
    content = <><div className="resident-list">{residents.map(id => {
      const actor = world.actors[id], unread = getMessages(world).filter(message => message.delivery[id] !== undefined && message.read[id] === undefined).length;
      return <button key={id} onClick={() => inspect({ type: 'resident', id })}><Avatar actor={actor}/><span><strong>{actor.name}</strong><small>{actor.route ? 'In transit' : world.sites[actor.site].name}</small></span>{unread > 0 ? <span className="unread" title={unread + ' unread messages'}>{unread}</span> : <ChevronRight size={15}/>}</button>;
    })}</div>
    <Section title="World stocks"><div className="stock-pills">{(world.chronicle
      ? Object.entries(world.chronicle.reserves) : ['food', 'water', 'wood', 'reeds', 'clay'].map(material => [material, stock(world, material)] as const))
      .map(([material, amount]) => <div key={material}><small>{label(material)}</small><strong>{number.format(Math.round(amount))}</strong></div>)}</div></Section></>;
  } else if (selected.type === 'resident') {
    const actor = world.actors[selected.id], priority = actor.priorities.at(-1);
    const messages = getMessages(world).filter(item => item.sender === actor.id || item.delivery[actor.id] !== undefined).slice(-5).reverse();
    const opportunities = (projection.frontier?.opportunities ?? world.opportunities).find(item => item.actor === actor.id);
    title = actor.name; subtitle = 'Resident dossier'; Icon = Users;
    const home = world.chronicle?.society?.households[actor.id];
    const chronicleMessages = world.chronicle?.correspondence.filter(item => item.from === actor.id || item.to.includes(actor.id)).slice(-5).reverse() ?? [];
    content = world.chronicle ? <>
      <Section title={'Generation ' + (world.chronicle.generation + 1)}>
        <Pair name="Population" value={number.format(Math.round((home?.population ?? world.chronicle.population / 4) * 10) / 10)}/>
        {home && <><Pair name="Last annual shortage" value={Math.round(home.shortage * 100) + '%'}/>
          {Object.entries(home.stocks).map(([resource, amount]) => <Pair key={resource} name={label(resource) + ' reserves'} value={amount.toFixed(2)}/>)}</>}
      </Section>
      <Section title="Household correspondence">{chronicleMessages.map(message => <div className="note" key={message.id}>
        <strong>{world.actors[message.from].name} · Year {message.year}</strong><p>{message.text}</p>
        <Related ids={[message.id, ...(message.replyTo ? [message.replyTo] : [])]} projection={projection} inspect={inspect}/>
      </div>)}{!chronicleMessages.length && <p className="inspect-empty">No messages recorded.</p>}</Section>
    </> : <><div className="inspect-section"><Pair name="Mandate" value="Build a civilization."/><Pair name="Position" value={actor.route ? (actor.route.waitSince === undefined ? 'En route to ' : 'Waiting at ') + world.sites[actor.route.to].name : world.sites[actor.site].name}/>
      {actor.condition && <><Pair name="Wet exposure" value={Math.round(actor.condition.wetMinutes) + ' minutes'}/>
      <Pair name="Shelter in use" value={actor.condition.shelter ? world.projects[actor.condition.shelter]?.name ?? 'Unavailable' : 'None'}/></>}
      <Pair name="Decision opportunities" value={actor.opportunities}/><Pair name="Current work" value={actor.work ? world.projects[actor.work]?.name : 'None'}/>
      <Pair name="Priority" value={priority && priority.action !== 'retire' ? priority.text : 'None stated'}/>
      {actor.intention && <Pair name="Next intention" value={actor.intention.nextStep}/>}
      {opportunities && <Pair name="Latest turn" value={label(opportunities.state) + (opportunities.detail ? ' · ' + opportunities.detail : '')}/>}
      <button className="inspect-record" onClick={() => inspect({ type: 'site', id: actor.route?.to ?? actor.site })}><MapPin size={14}/><span><strong>Inspect location</strong></span><ChevronRight size={14}/></button>
    </div><Section title="Carried supplies"><div className="stock-pills">{Object.entries(actor.carrying).filter(([, count]) => count).map(([material, count]) => <div key={material}><small>{label(material)}</small><strong>{count}</strong></div>)}</div><Pair name="Unmet needs" value={actor.needs.food + ' food · ' + actor.needs.water + ' water'}/></Section>
    <Section title="Private correspondence">{messages.length ? messages.map(message => <MessageLink key={message.id} message={message} world={world} incoming={message.sender !== actor.id} click={() => inspect({ type: 'message', id: message.id })}/>) : <p className="inspect-empty">No accessible messages yet.</p>}</Section>
    <Section title="Priority history">{actor.priorities.length ? [...actor.priorities].reverse().map(item => <div className="note" key={item.id}><strong>{label(item.action)} · {item.text}</strong><p>{item.reason}</p><Related ids={item.references} projection={projection} inspect={inspect}/></div>) : <p className="inspect-empty">This resident has authored no priorities.</p>}</Section>
    {!!actor.facts.length && <Section title="Recent observations">{actor.facts.slice(-3).reverse().map(fact => <div className="note" key={fact.id}><strong>{fact.label} <small>{time(fact.minute)}</small></strong><p>{fact.detail}</p></div>)}</Section>}</>;
  } else if (selected.type === 'edge') {
    const messages = relevantMessages(getMessages(world), selected.from, selected.to).filter(message => selected.layer === 'authored' || message.delivery[selected.to] !== undefined && (selected.layer !== 'replies' || message.replyTo)).reverse();
    title = world.actors[selected.from].name + ' to ' + world.actors[selected.to].name; subtitle = 'Directed interaction'; Icon = Radio;
    const agreements = Object.values(world.agreements).filter(item => item.owner === selected.to && item.accepted.includes(selected.from) && (selected.layer !== 'fulfilled' || item.state === 'fulfilled'));
    const projects = world.actors[selected.to].recipes.map(id => world.projects[id]).filter(project => project.worker === selected.from);
    content = <>{!['knowledge', 'agreements', 'fulfilled'].includes(selected.layer ?? '') && <Section title="Messages">{messages.length ? messages.map(message => <MessageLink key={message.id} message={message} world={world} click={() => inspect({ type: 'message', id: message.id })}/>) : <p className="inspect-empty">No messages in this direction.</p>}</Section>}
      {agreements.length > 0 && <Section title="Consent and fulfillment"><Related ids={agreements.map(item => item.id)} projection={projection} inspect={inspect}/></Section>}
      {projects.length > 0 && <Section title="Shared recipes"><Related ids={projects.map(item => item.id)} projection={projection} inspect={inspect}/></Section>}</>;
  } else if (selected.type === 'message') {
    const message = world.messages[selected.id]; title = 'Message trace'; subtitle = 'Audience and causal references'; Icon = MessageSquare;
    content = message ? <><Section title={world.actors[message.sender].name + ' to ' + message.recipients.map(id => world.actors[id].name).join(', ')}><blockquote>{message.text}</blockquote><Pair name="Channel" value={message.channel === 'inbox' ? 'Settlement inbox' : label(message.channel)}/><Pair name="Authored" value={day(message.sent) + ' · ' + time(message.sent)}/>
      {message.recipients.map(id => <Pair key={id} name={world.actors[id].name} value={message.read[id] !== undefined ? 'Read at ' + time(message.read[id]!) : message.delivery[id] !== undefined ? 'Delivered at ' + time(message.delivery[id]!) : message.disposition[id] ? 'Out of range' : 'Pending delivery'}/>)}</Section>
      {message.replyTo && <Section title="In reply to"><Related ids={[message.replyTo]} projection={projection} inspect={inspect}/></Section>}
      <Section title="Linked records"><Related ids={projection.events.filter(event => event.causes.includes(message.id) || event.subject === message.id).map(event => event.id).concat(getMessages(world).filter(reply => reply.replyTo === message.id).map(reply => reply.id))} projection={projection} inspect={inspect}/></Section></> : noData;
  } else if (selected.type === 'event') {
    const event = projection.events.find(item => item.id === selected.id);
    title = event?.title ?? 'Timeline record'; subtitle = event ? (world.chronicle ? year(event.minute) : day(event.minute) + ' · ' + time(event.minute)) + ' · Scene ' + sceneNumber(event.scene) : 'Causal timeline'; Icon = event ? categoryIcons[event.category] : Activity;
    const subject = event?.subject ? linkFor(world, projection, event.subject) : null;
    content = event ? <><Section title={categoryLabels[event.category]}><p>{event.detail}</p>{event.actor && <Pair name="Actor" value={world.actors[event.actor].name}/>}
      {event.audience && <Pair name="Audience" value={event.audience.map(id => world.actors[id].name).join(', ')}/>}
      {subject && !(subject.type === 'event' && subject.id === event.id) && <button className="inspect-record" onClick={() => inspect(subject)}><ArrowUpRight size={14}/><span><strong>Open {subject.type}</strong><small className="mono">{event.subject}</small></span><ChevronRight size={14}/></button>}</Section>
      {event.assessment && <Section title="World assessment">
        <Pair name="Disposition" value={label(event.assessment.interpretation.disposition)}/>
        <Pair name="Proposed effect" value={event.assessment.interpretation.effect ? label(event.assessment.interpretation.effect.kind) : 'None'}/>
        <Pair name="Provider attempts" value={event.assessment.attempts.join(', ') || 'Local'}/>
        <div><strong>Assumptions</strong>{event.assessment.interpretation.assumptions.length
          ? <ul>{event.assessment.interpretation.assumptions.map((value, index) => <li key={index}>{value}</li>)}</ul>
          : <p className="inspect-empty">No assumptions recorded.</p>}</div>
      </Section>}
      <Section title="Recorded causes">{event.causes.length ? <Related ids={event.causes} projection={projection} inspect={inspect}/> : <p className="inspect-empty">No explicit causal reference.</p>}</Section></> : noData;
  } else if (selected.type === 'site') {
    const site = world.sites[selected.id]; title = site?.name ?? 'Site'; subtitle = 'Terrain and stock'; Icon = MapPin;
    const projects = Object.values(world.projects).filter(project => project.site === selected.id);
    content = site ? <><Section title="Site conditions"><p>{site.description}</p><Pair name="Standing capacity" value={site.capacity}/><Pair name="Storage capacity" value={site.storage + ' units'}/><Pair name="Base exposure" value={site.exposure + ' / 3'}/>
      <Pair name="Present" value={Object.values(world.actors).filter(actor => actor.site === site.id && !actor.route).map(actor => actor.name).join(', ') || 'None'}/></Section>
      <Section title="Stock lots">{Object.values(world.lots).filter(lot => lot.site === site.id).map(lot => <Pair key={lot.id} name={label(lot.material)} value={lot.quantity + ' units' + (lot.owner ? ' · ' + world.actors[lot.owner].name : '')}/>)}</Section>
      {projects.length > 0 && <Section title="Projects">{projects.map(project => <button className="inspect-record" key={project.id} onClick={() => inspect({ type: 'project', id: project.id })}><Box size={14}/><span><strong>{project.name}</strong><small>{label(project.stage)}</small></span><ChevronRight size={14}/></button>)}</Section>}</> : noData;
  } else if (selected.type === 'project') {
    const project = world.projects[selected.id]; title = project?.name ?? 'Project'; subtitle = 'Work and material provenance'; Icon = Construction;
    content = project ? <><Section title="Project state"><Pair name="Stage" value={label(project.stage)}/><Pair name="Site" value={world.sites[project.site].name}/><Pair name="Author" value={world.actors[project.author].name}/><Pair name="Labor" value={project.labor + ' minutes'}/><Pair name="Inputs" value={Object.entries(project.inputs).map(([item, qty]) => qty + ' ' + item).join(', ')}/><Pair name="Exposure reduction" value={project.stage === 'completed' ? project.effect : 'Pending'}/></Section>
      {project.experiment && <Section title="Measurement">
        <Pair name="Question" value={project.experiment.measurement}/>
        <Pair name="Predicted reduction" value={project.experiment.prediction}/>
        {project.experiment.storage
          ? <Pair name="Added storage" value={project.experiment.storage.observed ?? 'Pending'}/>
          : <Pair name="Measured reduction" value={project.experiment.observed ?? 'Pending'}/>}
        {project.experiment.conditions && <Pair name="Conditions fingerprint" value={<code>{project.experiment.conditions}</code>}/>}
        <Related ids={[project.experiment.proposal, project.experiment.recipe, project.experiment.precedent].filter((id): id is string => !!id)}
          projection={projection} inspect={inspect}/>
      </Section>}
      <Section title="Receipts"><Related ids={[project.receipt, project.ruling, ...projection.events.filter(event => event.subject === project.id).map(event => event.id)].filter((id): id is string => id !== null)} projection={projection} inspect={inspect}/></Section></> : noData;
  } else if (selected.type === 'agreement') {
    const agreement = world.agreements[selected.id]; title = 'Agreement'; subtitle = 'Consent and fulfillment'; Icon = Handshake;
    content = agreement ? <><Section title={label(agreement.state)}><p>{agreement.title}</p><Pair name="Participants" value={agreement.parties.map(id => world.actors[id].name).join(', ')}/><Pair name="Accepted by" value={agreement.accepted.map(id => world.actors[id].name).join(', ')}/>{agreement.exchange && <Pair name="Exchange" value={agreement.exchange.quantity + ' ' + agreement.exchange.giving + ' for ' + agreement.exchange.quantity + ' ' + agreement.exchange.receiving}/>} {agreement.shared && <><Pair name="Withdrawal limit" value={agreement.shared.limitPerResident + ' per resident'}/>{agreement.parties.filter(id => id !== agreement.owner).map(id => <Pair key={id} name={world.actors[id].name + ' withdrawn'} value={agreement.shared?.withdrawn[id] ?? 0}/>)}</>}{agreement.routine && <><Pair name="Occurrences remaining" value={agreement.routine.remaining}/>
      <Pair name="Backup" value={agreement.routine.backup ? world.actors[agreement.routine.backup].name : 'None named'}/>
      <Pair name="Next occurrence" value={agreement.routine.next === null ? 'Awaiting action' : day(agreement.routine.next) + ' · ' + time(agreement.routine.next)}/></>}
      <Pair name="Due" value={day(agreement.due) + ' · ' + time(agreement.due)}/></Section><Section title="Evidence"><Related ids={[agreement.target, ...(agreement.evidence ? [agreement.evidence] : [])]} projection={projection} inspect={inspect}/></Section></> : noData;
  } else if (selected.type === 'decision') {
    const plan = world.decisions[selected.id]; title = 'Decision record'; subtitle = 'Bounded resident envelope'; Icon = ClipboardList;
    content = plan ? <><Section title={world.actors[plan.actor].name + ' · ' + label(plan.source)}><p>{plan.envelope.rationale}</p>{plan.envelope.proposal && <><Pair name="Proposed action" value={plan.envelope.proposal.intent}/>
      <Pair name="Desired observation" value={plan.envelope.proposal.desiredObservation ?? 'Unspecified'}/>
      <Related ids={[plan.id + ':proposal']} projection={projection} inspect={inspect}/></>}<Pair name="Input digest" value={<code>{plan.digest}</code>}/><Pair name="Attempt IDs" value={plan.attempts.join(', ') || 'Local'}/></Section><Section title="Triggers and citations"><Related ids={[...plan.triggers, ...plan.envelope.references]} projection={projection} inspect={inspect}/></Section><Section title="Operation receipts"><Related ids={plan.envelope.operations.map(operation => plan.id + ':' + operation.id)} projection={projection} inspect={inspect}/></Section></> : noData;
  } else {
    const receipt = world.receipts[selected.id]; title = 'Operation receipt'; subtitle = 'World agent disposition'; Icon = Scale;
    content = receipt ? <><Section title={label(receipt.operation.op) + ' · ' + label(receipt.state)}><p>{receipt.detail}</p><Pair name="Target" value={receipt.operation.target}/></Section><Section title="Submitted by"><Related ids={[receipt.decision]} projection={projection} inspect={inspect}/></Section></> : noData;
  }
  return <aside className="panel inspector-panel" aria-label="Record inspector"><div className="panel-heading"><div className="panel-title"><Icon size={17}/><div><h2>{title}</h2><p>{subtitle}</p></div></div>{selected && <button className="icon-button ghost" onClick={clear} aria-label="Close inspector"><X size={17}/></button>}</div>{content}</aside>;
}

export function ChronicleOverview({ chronicle, moments, seek }: { chronicle: Chronicle; moments: Event[]; seek: (scene: number) => void }) {
  const practices = Object.values(chronicle.practices);
  const work = practices.filter(p => chronicleParticipants(p.terms, chronicle.settings.society).length > 1 && p.effectiveYears > 0).length;
  const landmarks = moments.filter(event => event.snapshot?.kind === 'exchange' || event.snapshot?.kind === 'archive' ||
    event.title === 'Generational succession' || event.title === 'Practice enacted' && event.subject &&
      chronicle.practices[event.subject] && chronicleParticipants(chronicle.practices[event.subject].terms, chronicle.settings.society).length > 1).slice(-5).reverse();
  return <section className="panel chronicle-overview" aria-label="Civilization chronicle">
    <div className="panel-heading"><div className="panel-title"><Activity size={16}/><div><h2>Civilization chronicle</h2>
      <p>{chronicle.collapseYear === null ? 'Population ' + number.format(Math.round(chronicle.population)) : 'Collapsed in year ' + chronicle.collapseYear}</p>
    </div></div></div>
    <div className="chronicle-stats">
      <div><strong>{chronicle.shortageYears}</strong><small>Shortage years</small></div>
      <div><strong>{work}</strong><small>Joint practices with effects</small></div>
      <div><strong>{practices.filter(practice => practice.recorded).length}</strong><small>Archived practices</small></div>
    </div>
    {chronicle.society && <div className="chronicle-households" aria-label="Household reserves">
      <div className="chronicle-household-row" aria-hidden="true"><span>Household</span><span>Food</span><span>Water</span><span>Material</span></div>
      {residents.map(id => {
        const home = chronicle.society!.households[id];
        return <div className="chronicle-household-row" key={id}>
          <span>{label(id)}{home.shortage >= .15 && <span className="household-shortage" title={number.format(Math.round(home.shortage * 100)) + '% of needs unmet'}>Shortage</span>}</span>
          <span>{home.stocks.food.toFixed(1)}</span><span>{home.stocks.water.toFixed(1)}</span><span>{home.stocks.material.toFixed(1)}</span>
        </div>;
      })}
    </div>}
    {landmarks.length > 0 && <div className="chronicle-moments"><h3>Milestones</h3>{landmarks.map(event =>
      <button className="inspect-record" key={event.id} onClick={() => seek(event.scene)}>
        <GitBranch size={14}/><span><strong>{event.title}</strong><small>{year(event.minute)} · {event.detail}</small></span><ChevronRight size={14}/>
      </button>)}</div>}
    {practices.length > 0 && <div className="chronicle-moments"><h3>Recent practices</h3>
      {practices.slice(-4).reverse().map(practice => <details className="inspect-empty" key={practice.id}>
        <summary>{practice.terms.title} · {label(practice.status)}</summary>
        <p>{practice.terms.purpose}</p>
        <p>{practice.accepted.map(label).join(', ') || (practice.status === 'offered' ? 'Awaiting consent' : 'No consent recorded')} · {practice.effectiveYears} years with a measured effect{practice.recorded ? ' · Archived' : ''}</p>
      </details>)}
    </div>}
  </section>;
}
export function WorldStatus({ projection }: { projection: Projection }) {
  const { world, frontier } = projection;
  const history = world.opportunities, listed = frontier?.opportunities ?? history;
  if (!frontier) return null;
  return <section className="frontier" role="status"><GitBranch size={17}/><div><strong>{frontier.deferred ? 'Decision window paused' : 'Resolving scene ' + sceneNumber(frontier.scene)}</strong><p>{frontier.deferred ?? (listed.length ? listed.map(item => world.actors[item.actor].name + ' · ' + item.state).join(' / ') : 'Applying local world transitions.')}</p></div></section>;
}

export function Milestones({ projection, inspect }: { projection: Projection; inspect: (item: Selection) => void }) {
  const { world, events } = projection;
  const evidence = events.filter(item => item.title === 'Routine work handed off' || item.title === 'Routine work missed' ||
    ['Proposal had no committed effect', 'Collaboration terms ratified', 'Completed collaboration cycle', 'Collaboration step blocked'].includes(item.title) ||
    (item.title === 'Routine work performed' && world.agreements[item.subject ?? '']?.evidence &&
      item.causes.includes(world.agreements[item.subject ?? ''].evidence!)) ||
    (item.title.startsWith('Completed ') && world.projects[item.subject ?? '']?.experiment));
  return <section className="panel" style={{ marginBottom: 16 }}>
    <div className="panel-heading"><div className="panel-title"><Activity size={16}/><div><h2>Development evidence</h2>
      <p>Measured designs, repeated work, and interruptions</p></div></div></div>
    <div className="resident-list">{evidence.length ? evidence.slice(-8).reverse().map(event =>
      <button key={event.id} type="button" onClick={() => inspect({ type: 'event', id: event.id })}>
        <Activity size={15}/><span><strong>{event.title}</strong><small>{day(event.minute)} · {time(event.minute)} · {event.detail}</small></span>
        <ChevronRight size={15}/>
      </button>) : <p className="inspect-empty">Evidence appears as residents test ideas and follow through on arrangements.</p>}</div>
  </section>;
}

export function CollaborationThreads({ projection, inspect }: { projection: Projection; inspect: (item: Selection) => void }) {
  const { world } = projection;
  const threads = Object.values(world.collaborations ?? {}).sort((a, b) => b.updated - a.updated);
  if (!threads.length) return null;
  return <section className="panel" style={{ marginBottom: 16 }}>
    <div className="panel-heading"><div className="panel-title"><Handshake size={16}/><h2>Collaboration threads</h2></div></div>
    <div className="resident-list">{threads.map(thread => {
      const current = thread.revisions.at(-1);
      return <details key={thread.id} className="inspect-empty">
        <summary>{thread.objective} · {current ? label(current.state) : 'Discussion'}</summary>
        <p>{thread.members.map(id => world.actors[id].name).join(', ')}</p>
        {current && <><p>Revision {thread.revisions.length} · {current.cycle} completed cycles</p>
          <p>Accepted by {current.accepted.map(id => world.actors[id].name).join(', ') || 'no participants yet'}</p>
          <Related ids={current.receipts.slice(-6)} projection={projection} inspect={inspect}/></>}
        <Related ids={thread.recent.slice(-8).map(item => item.source)} projection={projection} inspect={inspect}/>
      </details>;
    })}</div>
  </section>;
}
