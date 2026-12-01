import { useState } from 'react';
import { GraduationCap, Users } from 'lucide-react';
import type { PeopleResponse } from '../../packages/contracts/settlement.ts';
import { familyTree, householdColor, seatTenure, teachings } from './play.ts';
import type { TreeNode } from './play.ts';
import { glossary, seatLabel } from './display.ts';
import { FamilyTree } from './FamilyTree.tsx';
import { NEXT, SPEAKS } from './family-layout.ts';

const treeModeKey = 'civil.people.treeMode';
function storedMode(): 'tree' | 'list' {
  try { return localStorage.getItem(treeModeKey) === 'list' ? 'list' : 'tree'; } catch { return 'tree'; }
}

function Branch({ node, colors }: { node: TreeNode; colors: (household: string) => string }) {
  const { person } = node;
  return <li data-person={person.id} data-alive={person.alive}>
    <div className="tree-person"><i style={{ background: colors(person.household) }}/>
      <strong>{person.name}</strong>
      <small>b. {person.born}{person.died !== null ? ' · d. ' + person.died : person.alive ? ' · age ' + person.age : ' · left' + (person.left != null ? ' ' + person.left : '')} · gen {person.generation}</small>
      {person.seat && <span className="seat-badge" title={seatLabel(person.seat)}>{SPEAKS}</span>}
      {person.heirTo.length > 0 && <span className="seat-badge heir" title={person.heirTo.map(seatLabel).join(', ')}>{NEXT}</span>}
      {person.alive && person.roles.length > 0 && <small className="tree-roles">{person.roles.join(', ')}</small>}
      {node.partners.length > 0 && <small> with {node.partners.map(partner => partner.name).join(', ')}</small>}
    </div>
    {node.children.length > 0 && <ul>{node.children.map(child => <Branch key={child.person.id} node={child} colors={colors}/>)}</ul>}
  </li>;
}

/**
 * Family tree (drawn as a tree, with the indented list as a fallback), then the council, households, who taught whom and
 * world defaults folded away until opened, as recorded at the selected year. `locate` lets the person card show a home on the map.
 */
export function PeopleView({ data, openRecord, locate }: { data: PeopleResponse; openRecord?: (id: string) => void; locate?: (place: string) => void }) {
  const [mode, setMode] = useState<'tree' | 'list'>(storedMode);
  const choose = (next: 'tree' | 'list') => { setMode(next); try { localStorage.setItem(treeModeKey, next); } catch { /* per-viewer convenience only */ } };
  const colors = (household: string) => householdColor(data.households, household);
  const tree = familyTree(data.people);
  const taught = teachings(data.people);
  const living = data.people.filter(person => person.alive);
  const names = new Map(data.people.map(person => [person.id, person.name]));
  return <div className="people-view" data-year={data.year}>
    <p className="place-summary">{living.length} living · {data.households.filter(house => house.living > 0).length} households{data.households.some(house => house.living === 0) ? ' (' + data.households.filter(house => house.living === 0).length + ' died out)' : ''} · year {data.year}</p>
    <section className="inspect-section people-tree">
      <div className="people-tree-head"><h3>Family tree</h3>
        <div className="people-tree-switch" role="group" aria-label="Show the family as">
          <button type="button" aria-pressed={mode === 'tree'} onClick={() => choose('tree')}>Tree</button>
          <button type="button" aria-pressed={mode === 'list'} onClick={() => choose('list')}>List</button>
        </div>
      </div>
      {!tree.length ? <p className="place-summary">No one is recorded yet.</p>
        : mode === 'tree' ? <FamilyTree data={data} locate={locate}/>
        : <ul className="family-tree">{tree.map(node => <Branch key={node.person.id} node={node} colors={colors}/>)}</ul>}
    </section>
    <details className="inspect-section people-more"><summary>Council <small>· who speaks for each family</small></summary>
      <p className="place-summary">{glossary.council.text}</p>
      <ul className="history-lines">{data.seats.map(seat => {
        const tenure = seatTenure(seat);
        return <li key={seat.id} className="history-line" data-seat={seat.id}>
          <p><strong>{seatLabel(seat.id)}</strong> · {seat.holderName ?? (seat.holder ? names.get(seat.holder) ?? seat.holder : 'vacant')} <small>since year {tenure.from}{tenure.reason ? ' · ' + tenure.reason : ''}</small></p>
          <p><small>Heir: {seat.heirName ?? (seat.heir ? names.get(seat.heir) ?? seat.heir : 'none named')}</small>
            {seat.history.length > 1 && <small> · held by {seat.history.map(entry => names.get(entry.holder) ?? entry.holder).join(' → ')}</small>}</p>
        </li>;
      })}</ul>
    </details>
    <details className="inspect-section people-more"><summary>Households <small>· {data.households.length}</small></summary>
      <ul className="household-list">{data.households.map(household => <li key={household.id} data-household={household.id}>
        <i style={{ background: colors(household.id) }}/><strong>{household.name}</strong>
        <small>{household.living} living{(household.seats ?? (household.seat ? [household.seat] : [])).length ? ' · ' + (household.seats ?? [household.seat]).map(seat => seatLabel(String(seat))).join(', ') : ''}{household.short ? ' · short of food' : ''}</small>
        <small>{household.members.filter(id => living.some(person => person.id === id)).map(id => names.get(id) ?? id).join(', ')}</small>
      </li>)}</ul>
    </details>
    <details className="inspect-section people-more"><summary><GraduationCap size={13}/> Who taught whom <small>· {taught.length}</small></summary>
      {taught.length ? <ul className="history-lines">{taught.map(item => <li key={item.learner + item.skill} className="history-line" data-teacher={item.teacher} data-learner={item.learner}>
        <time>Year {item.year}</time><p>{item.teacherName} taught {item.learnerName} {item.skill} <small>· level {item.level}</small></p>
      </li>)}</ul> : <p className="place-summary">No teaching is recorded by this year.</p>}
    </details>
    {data.defaults.length > 0 && <details className="inspect-section people-more"><summary>World defaults <small>· what happens when no one decides</small></summary>
      <ul className="history-lines">{data.defaults.map(rule => <li key={rule.id} className="history-line kind-rule"><p>{rule.text}</p>
        {rule.thread && openRecord && <p className="history-threads"><button type="button" className="text-button" data-record={rule.thread} onClick={() => openRecord(rule.thread!)}>changed by {rule.thread}</button></p>}
      </li>)}</ul>
    </details>}
  </div>;
}

export function PeoplePanel({ data, year, error, openRecord }: { data: PeopleResponse | null; year: number; error?: string; openRecord?: (id: string) => void }) {
  return <section className="panel place-panel" aria-label="People">
    <div className="panel-heading"><div className="panel-title"><Users size={17}/><div><h2>People</h2><p>Year {year}</p></div></div></div>
    <div className="place-body">
      {error ? <p className="place-summary">{error}</p> : data ? <PeopleView data={data} openRecord={openRecord}/> : <p className="place-summary">Loading people…</p>}
    </div>
  </section>;
}
