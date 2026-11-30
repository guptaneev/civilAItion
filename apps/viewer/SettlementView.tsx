import { Landmark, LoaderCircle } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import type { World } from '../../packages/contracts/index.ts';
import { settlementPlaces } from './api.ts';
import type { PlacesResponse } from './api.ts';
import { PlaceHistoryPanel, PlaceList } from './PlaceHistory.tsx';
import { whenLabel } from './settlement.ts';

const SettlementMap = lazy(() => import('./SettlementMap.tsx'));

/** The phase 2 settlement-v1 surface: places on the map, and each place's history and threads. */
export function SettlementView({ save, revision, world }: { save: string; revision: number; world: World }) {
  const [places, setPlaces] = useState<PlacesResponse | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    settlementPlaces(save, { at: revision }).then(value => { if (current) { setPlaces(value); setError(''); } })
      .catch(failure => { if (current) setError(failure instanceof Error ? failure.message : 'The places could not load.'); });
    return () => { current = false; };
  }, [save, revision]);
  const subtitle = places ? whenLabel(places.year, places.season) + ' · scene ' + places.revision : 'Loading places';
  return <div className="chronicle-grid">
    <Suspense fallback={<div className="panel map-placeholder"><LoaderCircle className="spin" size={21}/><span>Loading settlement map</span></div>}>
      <SettlementMap world={world} places={places?.places ?? []} subtitle={subtitle} selected={selected} select={setSelected}/>
    </Suspense>
    {selected ? <PlaceHistoryPanel save={save} place={selected} at={revision} close={() => setSelected(null)}/>
      : <section className="panel place-panel" aria-label="Places">
        <div className="panel-heading"><div className="panel-title"><Landmark size={17}/><div><h2>Places</h2><p>{subtitle}</p></div></div></div>
        <div className="place-body">
          {error && <div className="notice danger" role="alert">{error}</div>}
          {places ? <PlaceList places={places.places} select={setSelected}/> : !error && <p className="place-summary"><LoaderCircle className="spin" size={15}/> Loading places…</p>}
        </div>
      </section>}
  </div>;
}
