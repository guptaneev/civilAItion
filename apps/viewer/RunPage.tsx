import { ArrowLeft, BookOpen, Bug, ChevronDown, Clapperboard, Gavel, GitFork, Home, Landmark, LoaderCircle, MessageSquare, Sparkles, Sun, Users, X } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Run } from '../../packages/contracts/index.ts';
import type { ErasResponse, PeopleResponse, PlaceDetail, ThreadDetail } from '../../packages/contracts/settlement.ts';
import { staticSite } from './api.ts';
import { FullAppNotice } from './StaticNotice.tsx';
import { settlementBeats, settlementCodex, settlementEras, settlementLaws, settlementMomentIndex, settlementMoments, settlementPeople, settlementPlace, settlementPlaceViews, settlementThread } from './api.ts';
import type { MomentView, PlacesView, PlaceView } from './api.ts';
import { historyText, label, prose, roleLabel, statusLabel, threadTitle } from './display.ts';
import { listRuns, placeName, runFacts, runTitle, loadCuration } from './gallery.ts';
import type { Curation } from './gallery.ts';
import type { Effect, Milestone } from './milestones.ts';
import { collectMilestones, eraBands, livingAt, milestoneLabels, milestoneTone, nextMilestone, passedMilestone, previousMilestone } from './milestones.ts';
import { useReducedMotion } from './MomentPlayer.tsx';
import { PeopleView } from './PeoplePanel.tsx';
import { householdMarkers, momentDuration, momentTemplate, pinYear, seasonNames, villagerLayout, yearView } from './play.ts';
import { ThreadView } from './PlaceHistory.tsx';
import { conditionLabel, whenLabel } from './settlement.ts';
import type { MapMoment } from './SettlementMap.tsx';
import { milestoneIcons, Timeline } from './Timeline.tsx';
import { CodexPanel, LawsPanel } from './WorldPanels.tsx';
import { Brand, DeveloperLink, ThemeToggle } from './Gallery.tsx';
import { navigate } from './router.ts';
import { LivePanel } from './LiveRun.tsx';
import { ForkFounder } from './ForkFounder.tsx';
import type { Highlight } from './highlights.ts';
import { pickHighlights } from './highlights.ts';
import { HighlightCard, HighlightsStrip } from './Highlights.tsx';

const SettlementMap = lazy(() => import('./SettlementMap.tsx'));
const message = (failure: unknown, fallback: string) => failure instanceof Error ? failure.message : fallback;

/** Loads a value for a key, dropping stale responses; keeps the last value while the next loads. */
function useLoad<T>(key: string | null, load: () => Promise<T>) {
  const [state, setState] = useState<{ key: string | null; value: T | null; error: string }>({ key: null, value: null, error: '' });
  useEffect(() => {
    if (key === null) return;
    let current = true;
    load().then(value => { if (current) setState({ key, value, error: '' }); })
      .catch(failure => { if (current) setState(previous => ({ key, value: previous.value, error: message(failure, 'Could not load.') })); });
    return () => { current = false; };
  }, [key]);
  return state;
}

/** A moment for a milestone the journal has no moment for (a coming of age derived from the people list). */
function derivedMoment(milestone: Milestone, people: PeopleResponse | null, places: PlaceView[]): MomentView {
  const person = milestone.person!;
  const household = people?.households.find(item => item.id === person.household);
  const home = places.find(place => place.id === household?.home);
  const family = (people?.people ?? []).filter(item => item.household === person.household && item.alive && item.id !== person.id).slice(0, 5);
  return { id: milestone.id, kind: 'gathering', record: 'person:' + person.id, scene: 0, year: milestone.year, season: milestone.season, title: milestone.title,
    places: home ? [{ id: home.id, name: home.name, archetype: home.archetype, zone: home.zone, position: home.position, before: null, after: null }] : [],
    people: [{ id: person.id, name: person.name, household: person.household, part: 'subject' }, ...family.map(item => ({ id: item.id, name: item.name, household: item.household, part: 'party' as const }))],
    lines: [], thread: null, event: null, project: null, durationMs: 5000, source: 'event' };
}

function readQuery() {
  const query = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const number = (key: string) => { const value = query.get(key); return value === null || value === '' || !/^\d+$/.test(value) ? null : Number(value); };
  return { year: number('year'), season: number('season'), moment: query.get('moment'), debug: query.get('debug') === '1', play: query.get('play') === '1' };
}

type Section = 'story' | 'people' | 'places' | 'codex';
/** A moment on the map; a highlight plays it dramatically (slower camera, vignette, title card). */
type Playing = MapMoment;
/** How long a highlight holds the map before the story moves on, in ms. */
const highlightHold = (moment: MomentView, reduced: boolean) => reduced ? 6500 : ((momentDuration(momentTemplate(moment), moment.lines.length, moment.durationMs) + 1.4) * 1.5 + 1.6) * 1000;

/** The public run page: the settlement as the hero, a timeline with eras and milestones, and the story below. */
export function RunPage({ id }: { id: string }) {
  const initial = useMemo(readQuery, [id]);
  const reducedMotion = useReducedMotion();
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [error, setError] = useState('');
  const [curation, setCuration] = useState<Curation | null>(null);
  useEffect(() => { listRuns().then(setRuns).catch(failure => setError(message(failure, 'The runs could not load.'))); loadCuration().then(setCuration); }, []);
  // A live run's head moves as its years are written (LivePanel follows the feed); everything keyed on the head reloads.
  const [liveHead, setLiveHead] = useState<number | null>(null);
  const listed = runs?.find(item => item.id === id) ?? null;
  const run = listed && liveHead !== null && liveHead > listed.head ? { ...listed, head: liveHead } : listed;
  const [forking, setForking] = useState(false);
  const head = useLoad<PlacesView>(run ? 'head:' + run.id + '@' + run.head : null, () => settlementPlaceViews(run!.id, { at: run!.head }));
  const headYear = head.value?.year ?? 0;
  const [pinned, setPinned] = useState<number | null>(initial.year);
  const [lens, setLens] = useState<number | null>(initial.season);
  const view = yearView(pinned, headYear, run?.head ?? 0);
  const year = view.year;
  const places = useLoad<PlacesView>(run && head.value ? view.key : null, () => settlementPlaceViews(id, view.query));
  const people = useLoad<PeopleResponse>(run && head.value ? view.key : null, () => settlementPeople(id, view.query));
  const headPeople = useLoad<PeopleResponse>(run ? 'hp:' + run.head : null, () => settlementPeople(id, { at: run!.head }));
  const eras = useLoad<ErasResponse>(run ? 'eras:' + run.head : null, () => settlementEras(id, run!.head));
  const index = useLoad(run ? 'index:' + run.head : null, () => settlementMomentIndex(id, run!.head));
  const beats = useLoad(run ? 'beats:' + run.head : null, () => settlementBeats(id, run!.head));
  // Secondary panels are closed until asked for; the map, the timeline and the "now" card stay in view.
  const [sections, setSections] = useState<Set<Section>>(() => new Set());
  const toggleSection = (key: Section, open?: boolean) => setSections(previous => { const next = new Set(previous); if (open ?? !next.has(key)) next.add(key); else next.delete(key); return next; });
  const openSection = (key: Section) => { toggleSection(key, true); window.setTimeout(() => document.getElementById('section-' + key)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60); };
  const codex = useLoad(sections.has('codex') ? 'codex:' + view.key : null, () => settlementCodex(id, view.query));
  const [debug, setDebug] = useState(initial.debug);
  const laws = useLoad(debug ? 'laws' : null, settlementLaws);

  const milestones = useMemo(() => collectMilestones(index.value?.markers ?? [], beats.value?.beats ?? [], headPeople.value?.people ?? [], headYear),
    [index.value, beats.value, headPeople.value, headYear]);
  // Curated runs may carry hand-written era titles and summaries (public/gallery.json `eras`); where one is written it wins over the narrator's.
  const curatedEras = useMemo(() => {
    const written = curation?.eras?.[id];
    if (!eras.value || !written) return eras.value;
    return { ...eras.value, eras: eras.value.eras.map(era => !written[String(era.era)] ? era : { ...era, narration: { ...written[String(era.era)], cites: [] } }) };
  }, [eras.value, curation, id]);
  // The run's most dramatic moments: a curated list (public/gallery.json `highlights`) or picked from its records.
  const highlights = useMemo(() => pickHighlights(milestones, beats.value?.beats ?? [], headPeople.value?.people ?? [],
    { until: headYear, curated: (curation as (Curation & { highlights?: Record<string, string[]> }) | null)?.highlights?.[id] }),
  [milestones, beats.value, headPeople.value, headYear, curation, id]);
  const highlightIds = useMemo(() => new Set(highlights.map(item => item.id)), [highlights]);
  const bands = useMemo(() => eraBands(curatedEras?.eras ?? []), [curatedEras]);
  const shown = places.value;
  const villagers = useMemo(() => people.value && shown ? villagerLayout(people.value.people, people.value.households, shown.places, {}) : [], [people.value, shown]);
  const households = useMemo(() => people.value && shown ? householdMarkers(people.value.households, villagers, shown.places) : [], [people.value, villagers, shown]);
  const facts = useMemo(() => run && shown && people.value ? runFacts(run, shown, people.value) : null, [run, shown, people.value]);
  const recordedSeason = shown?.season ?? 1;
  const season = lens ?? recordedSeason;
  const yearMilestones = milestones.filter(item => item.year === year);
  const weather = { flood: yearMilestones.some(item => item.kind === 'flood'), rain: yearMilestones.some(item => item.kind === 'storm' || item.kind === 'flood') };

  // ---------------------------------------------------------------- moments and milestones
  const [playing, setPlaying] = useState<Playing | null>(null);
  const [active, setActive] = useState<Milestone | null>(null);
  const serial = useRef(0);
  const openMilestone = useCallback(async (milestone: Milestone, options: { pin?: boolean; follow?: boolean } = {}) => {
    const mine = ++serial.current;
    if (options.pin !== false) setPinned(pinYear(milestone.year, headYear));
    setActive(milestone);
    const dramatic = highlightIds.has(milestone.id);
    // A person's moments can take a second to load: never leave the previous milestone's card over the new year.
    setPlaying(previous => previous && previous.moment.year === milestone.year ? previous : null);
    try {
      let moment: MomentView | null = null;
      for (const record of [milestone.record, ...(milestone.fallbacks ?? [])]) {
        if (!record || moment) continue;
        const found = await settlementMoments(id, { record }).catch(() => null);
        const list = (found?.moments ?? []) as MomentView[];
        moment = list.find(item => item.id === milestone.id) ?? list.find(item => item.year === milestone.year) ?? list[0] ?? null;
      }
      if (!moment && milestone.person) moment = derivedMoment(milestone, headPeople.value, shown?.places ?? []);
      if (serial.current !== mine) return;
      // A milestone dated by its decision (a new kind agreed in year 2) can play the build that finished later (year 4):
      // follow the moment forward so the map and the caption show the same year.
      if (moment && options.pin !== false && options.follow !== false && moment.year > milestone.year) setPinned(pinYear(moment.year, headYear));
      if (moment) setPlaying(previous => ({ moment: moment!, run: (previous?.run ?? 0) + 1, effect: milestone.effect, label: milestoneLabels[milestone.kind], dramatic }));
    } catch (failure) { if (serial.current === mine) setError(message(failure, 'The moment could not load.')); }
  }, [id, headYear, headPeople.value, shown, highlightIds]);
  const playRecord = useCallback(async (record: string, inYear: number | null, effect?: Effect) => {
    try {
      const found = await settlementMoments(id, { record });
      const list = found.moments as MomentView[];
      const moment = list.find(item => inYear === null || item.year === inYear) ?? list[0];
      if (!moment) return false;
      setPinned(pinYear(moment.year, headYear));
      setActive(null);
      setPlaying(previous => ({ moment, run: (previous?.run ?? 0) + 1, effect: effect ?? null }));
      return true;
    } catch { return false; }
  }, [id, headYear]);
  const [tour, setTour] = useState<number | null>(null);
  const closeMoment = () => { serial.current++; setPlaying(null); setActive(null); setTour(null); };
  // While a moment plays the map shows its recorded season; the switch follows.
  const shownSeason = playing ? playing.moment.season % 4 : season;

  // ---------------------------------------------------------------- play the story: the highlights in order
  const featured: Highlight | null = active && playing?.dramatic ? highlights.find(item => item.id === active.id) ?? null : null;
  const featuredIndex = featured ? highlights.indexOf(featured) : -1;
  // The map is the stage: bring it into view when a highlight starts from the strip below it.
  const showStage = () => { const hero = document.querySelector('.pv-hero'); if (hero && hero.getBoundingClientRect().top < 0) hero.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' }); };
  const playHighlight = (item: Highlight) => { setHistory(false); scrubbing.current = false; showStage(); void openMilestone(item); };
  const startTour = (from = 0) => { if (!highlights.length) return; setHistory(false); scrubbing.current = false; showStage(); setTour(from); };
  useEffect(() => {
    if (tour === null) return;
    const item = highlights[tour];
    if (!item) { setTour(null); return; }
    void openMilestone(item);
  }, [tour]);
  useEffect(() => {
    if (tour === null || !playing?.dramatic || active?.id !== highlights[tour]?.id) return;
    const timer = window.setTimeout(() => setTour(n => n === null ? null : n + 1 < highlights.length ? n + 1 : null), highlightHold(playing.moment, reducedMotion));
    return () => window.clearTimeout(timer);
  }, [tour, playing?.run]);
  const nextHighlight = featuredIndex >= 0 && featuredIndex + 1 < highlights.length
    ? () => { if (tour !== null) setTour(featuredIndex + 1); else playHighlight(highlights[featuredIndex + 1]); } : null;


  // A moment named in the link plays once the milestones are known.
  const linked = useRef(initial.moment);
  const [linkSerial, setLinkSerial] = useState(0);
  // A link to this run with another year, season or moment (the hash changes, the page stays).
  useEffect(() => {
    const follow = () => {
      if (!location.hash.startsWith('#/run/' + id)) return;
      const next = readQuery();
      setPinned(next.year); setLens(next.season); setDebug(next.debug);
      if (next.moment) { linked.current = next.moment; setLinkSerial(n => n + 1); }
    };
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, [id]);
  useEffect(() => {
    if (!linked.current || !index.value || !beats.value || !headPeople.value) return;
    const found = milestones.find(item => item.id === linked.current);
    linked.current = null;
    if (found) void openMilestone(found);
  }, [milestones, linkSerial]);

  // Scrubbing past a milestone plays it once the scrub settles (the heaviest one passed going forward).
  const settled = useRef<number | null>(null);
  const scrubbing = useRef(false);
  useEffect(() => {
    if (!head.value) return;
    if (settled.current === null) { settled.current = year; return; }
    if (!scrubbing.current) { settled.current = year; return; }
    const timer = window.setTimeout(() => {
      scrubbing.current = false;
      const passed = passedMilestone(milestones, settled.current ?? year, year);
      settled.current = year;
      if (passed) void openMilestone(passed, { pin: false });
    }, 520);
    return () => window.clearTimeout(timer);
  }, [year, head.value]);
  const scrub = (next: number) => { scrubbing.current = true; if (playing || tour !== null) closeMoment(); setPinned(pinYear(next, headYear)); };
  const jump = (next: number) => { scrubbing.current = false; closeMoment(); setPinned(pinYear(next, headYear)); };

  // ---------------------------------------------------------------- play through the years
  const [history, setHistory] = useState(false);
  useEffect(() => {
    if (!history) return;
    if (year >= headYear) { setHistory(false); return; }
    const next = year + 1;
    const big = milestones.filter(item => item.year === next && item.weight >= 4).sort((a, b) => b.weight - a.weight)[0];
    const wait = playing && !reducedMotion ? (momentDuration(momentTemplate(playing.moment), playing.moment.lines.length, playing.moment.durationMs) + 1.6) * 1000 : reducedMotion ? 1500 : 900;
    const timer = window.setTimeout(() => {
      scrubbing.current = false;
      setPinned(pinYear(next, headYear));
      if (big) void openMilestone(big, { pin: false }); else if (playing) setPlaying(null);
    }, wait);
    return () => window.clearTimeout(timer);
  }, [history, year, headYear, playing?.run]);
  const togglePlay = () => {
    if (history) { setHistory(false); return; }
    closeMoment();
    setTour(null);
    if (year >= headYear) { scrubbing.current = false; setPinned(0); }
    setHistory(true);
  };

  // Keyboard: [ and ] step between milestones, space plays, arrows move a year (when the timeline is not focused).
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest('input, textarea, select, [contenteditable]') && !(target as HTMLInputElement).classList?.contains('tl-range')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === ']') { const next = nextMilestone(milestones.filter(item => item.year <= headYear), year); if (next) void openMilestone(next); }
      else if (event.key === '[') {
        // Stepping back stays at the milestone's own year (a kind agreed in year 7 and built in year 8 shows year 7), so [ never lands forward.
        const previous = previousMilestone(milestones, active ? Math.min(active.year, year) : year); if (previous) void openMilestone(previous, { follow: false });
      }
      else if (event.key === ' ' && !target.closest('button, a, summary')) { event.preventDefault(); togglePlay(); }
      else if (event.key === 'Escape') closeMoment();
      else return;
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  // The link keeps the year and season lens, so a view can be shared.
  useEffect(() => {
    if (!run) return;
    const query = new URLSearchParams();
    if (pinned !== null) query.set('year', String(pinned));
    if (lens !== null) query.set('season', String(lens));
    if (debug) query.set('debug', '1');
    const hash = '#/run/' + id + (query.size ? '?' + query : '');
    if (location.hash !== hash) history_replace(hash);
  }, [pinned, lens, debug, run]);

  // ---------------------------------------------------------------- selection
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => { setSelected(null); setPinned(initial.year); setLens(initial.season); }, [id]);
  const [ready, setReady] = useState(false);
  const title = run ? runTitle(run, curation ?? undefined) : '';
  useEffect(() => { document.title = title ? title + ' · civilAItion' : 'civilAItion'; }, [title]);
  const era = bands.find(band => year >= band.from && year <= band.to);
  const living = headPeople.value ? livingAt(headPeople.value.people, year) : people.value?.people.filter(person => person.alive).length ?? 0;

  if (runs && !run) return <div className="pv pv-page"><TopBar/><main className="pv-empty"><h1>This settlement is not here</h1><p>It may have been removed, or the link is from another server.</p><a className="pv-button" href="#/">Back to the gallery</a></main></div>;
  return <div className="pv pv-page pv-run" data-ready={ready}>
    <TopBar title={title} debug={debug} toggleDebug={() => setDebug(on => !on)}/>
    {error && <div className="pv-notice" role="alert">{error}<button type="button" aria-label="Dismiss" onClick={() => setError('')}><X size={14}/></button></div>}
    <section className="pv-hero" aria-label="Settlement" data-dramatic={playing?.dramatic && !reducedMotion ? 'true' : undefined} data-highlight={featured?.id}
      data-tone={featured ? milestoneTone[featured.kind] : undefined}>
      <Suspense fallback={<HeroPlaceholder/>}>
        {shown ? <SettlementMap variant="hero" places={shown.places} villagers={villagers} households={households} year={year} subtitle={whenLabel(shown.year, shown.season)}
          selected={selected} select={place => { setSelected(place); openSection('places'); }} reducedMotion={reducedMotion} season={season} weather={weather}
          playing={playing} closeMoment={closeMoment} replayMoment={() => setPlaying(previous => previous && { ...previous, run: previous.run + 1 })} onReady={() => setReady(true)}>
          <div className="pv-hero-title" data-occludes="">
            <p className="pv-kicker">{run ? placeName(run) : ''}{run?.mode === 'recorded' ? ' · recorded' : ''}</p>
            <h1>{title || 'Loading…'}</h1>
            <p className="pv-hero-year"><span className="pv-year-number">Year {year}</span>{era && <span className="pv-era-name">{era.title}</span>}</p>
            <ul className="pv-stats" aria-label="This year">
              <li><Users size={13}/><strong>{living}</strong> people</li>
              <li><Home size={13}/><strong>{facts?.households ?? '–'}</strong> households</li>
              <li><Landmark size={13}/><strong>{facts?.standing ?? '–'}</strong> standing</li>
              {facts && facts.ruins > 0 && <li><strong>{facts.ruins}</strong> ruins</li>}
            </ul>
          </div>
          <details className="pv-lens" data-occludes="">
            <summary aria-label={'Season shown: ' + seasonNames[shownSeason]} title="Show the year in another season"><Sun size={13}/><span>{seasonNames[shownSeason]}</span><ChevronDown size={13}/></summary>
            <div role="group" aria-label="Season shown">
              {seasonNames.map((name, n) => <button type="button" key={name} aria-pressed={shownSeason === n} data-season={name}
                title={n === recordedSeason ? 'The recorded season of this snapshot' : 'Show the year in ' + name}
                onClick={event => { setLens(n === recordedSeason ? null : n); (event.currentTarget.closest('details') as HTMLDetailsElement | null)?.removeAttribute('open'); }}>{name}{n === recordedSeason ? <i aria-label="recorded"/> : null}</button>)}
            </div>
          </details>
          {featured && !reducedMotion && <div className="pv-vignette" aria-hidden="true"/>}
          {featured && <HighlightCard key={featured.id} item={featured} moment={playing?.moment ?? null} people={headPeople.value?.people ?? []} index={featuredIndex} total={highlights.length} touring={tour !== null}
            next={nextHighlight} stop={closeMoment}/>}
        </SettlementMap> : <HeroPlaceholder/>}
      </Suspense>
    </section>
    <div className="pv-timeline-wrap">
      <Timeline year={year} head={headYear} horizon={run?.settlement?.years ?? headYear} eras={bands} milestones={milestones} playing={history}
        highlights={highlights} active={active?.id ?? null}
        change={scrub} open={milestone => { setHistory(false); setTour(null); void openMilestone(milestone); }} play={togglePlay}/>
      <HighlightsStrip highlights={highlights} active={featured?.id ?? null} touring={tour !== null} play={() => startTour(0)} stop={closeMoment}
        open={item => { setTour(null); playHighlight(item); }}/>
      {!staticSite && run?.mode === 'live' && <LivePanel key={run.id} run={run} headYear={headYear} horizon={run.settlement?.years ?? headYear} autoplay={initial.play}
        follow={next => setLiveHead(previous => previous === null || next > previous ? next : previous)} open={(record, inYear) => void playRecord(record, inYear)}/>}
    </div>
    <main className="pv-content">
      <div className="pv-main-col">
        <ThisYear year={year} era={era ?? null} milestones={yearMilestones} active={active} open={milestone => { setTour(null); void openMilestone(milestone); }}
          previous={previousMilestone(milestones, year)} next={nextMilestone(milestones.filter(item => item.year <= headYear), year)}/>
        <div className="pv-sections">
          <Fold id="story" title="The story, era by era" hint={bands.length ? bands.filter(band => band.from <= headYear).length + ' eras' : ''} icon={BookOpen} open={sections.has('story')} toggle={() => toggleSection('story')}>
            <Story eras={curatedEras ?? null} bands={bands} year={year} head={headYear} jump={jump}
              open={(record, inYear) => { if (record.startsWith('place:')) { setSelected(record); openSection('places'); return; } void playRecord(record, inYear); }}/>
          </Fold>
          <Fold id="people" title="People and families" hint={living ? living + ' living in year ' + year : ''} icon={Users} open={sections.has('people')} toggle={() => toggleSection('people')}>
            {people.value ? <div className="pv-legacy"><PeopleView data={people.value} openRecord={record => void playRecord(record, null)}
              locate={place => { setSelected(place); toggleSection('places', true); document.querySelector('.pv-hero')?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' }); }}/></div> : <Loading what="people"/>}
          </Fold>
          <Fold id="places" title="Places" hint={facts ? facts.standing + ' standing' + (facts.ruins ? ', ' + facts.ruins + ' ruins' : '') : ''} icon={Landmark} open={sections.has('places')} toggle={() => toggleSection('places')}>
            {selected ? <PlaceCard save={id} place={selected} at={shown?.revision} view={shown?.places.find(place => place.id === selected) ?? null}
              close={() => setSelected(null)} jump={jump} playRecord={playRecord}/>
              : shown ? <PlaceGrid places={shown.places} select={setSelected}/> : <Loading what="places"/>}
          </Fold>
          <Fold id="codex" title="How it works" hint="the kinds of places and skills this world invented" icon={Sparkles} open={sections.has('codex')} toggle={() => toggleSection('codex')}>
            <div className="pv-legacy"><CodexPanel codex={codex.value} error={codex.error} play={record => void playRecord(record, null)} open={record => void playRecord(record, null)}/></div>
          </Fold>
        </div>
      </div>
      <aside className="pv-side">
        {run?.mode === 'recorded' && <section className="pv-card pv-what-if" aria-label="Fork this run">
          <h2>What if one founder were different?</h2>
          <p className="pv-muted">Change a founder and let the residents write a new history, on your own OpenAI key.</p>
          {staticSite ? <FullAppNotice compact/> : <button type="button" className="pv-button" onClick={() => setForking(true)}><GitFork size={15}/> Change a founder</button>}
        </section>}
        {debug && <DebugPanel run={run} view={shown} head={head.value} milestones={milestones.length} markers={index.value?.markers.length ?? 0} laws={laws}/>}
      </aside>
    </main>
    {!staticSite && forking && run && <ForkFounder run={run} title={title} year={year} scene={shown && shown.year === year ? shown.revision : null} horizon={run.settlement?.years ?? headYear} close={() => setForking(false)}/>}
  </div>;
}
// Kept outside the component: `history` is a state name there.
const history_replace = (hash: string) => { try { window.history.replaceState(null, '', hash); } catch { /* Sandboxed frames refuse; the link just does not update. */ } };

function TopBar({ title, debug, toggleDebug }: { title?: string; debug?: boolean; toggleDebug?: () => void }) {
  return <header className="pv-topbar"><div className="pv-topbar-inner">
    <a href="#/" className="pv-back" aria-label="All settlements"><ArrowLeft size={16}/></a>
    <Brand/>
    {title && <span className="pv-crumb" aria-hidden="true">{title}</span>}
    <span className="pv-spacer"/>
    {toggleDebug && <button type="button" className="pv-ghost-button" aria-pressed={!!debug} onClick={toggleDebug} title="Show the developer details"><Bug size={15}/><span>Details</span></button>}
    <ThemeToggle/>
    <DeveloperLink/>
    <a className="pv-button pv-start" href="#/create"><Sparkles size={14}/><span>Start your own</span></a>
  </div></header>;
}
function HeroPlaceholder() {
  return <div className="pv-hero-placeholder" aria-busy="true"><div className="pv-shimmer"/><span><LoaderCircle className="spin" size={18}/> Raising the settlement…</span></div>;
}
const Loading = ({ what }: { what: string }) => <p className="pv-muted"><LoaderCircle className="spin" size={15}/> Loading {what}…</p>;

/** A secondary panel, closed until asked for. */
function Fold({ id, title, hint, icon: Icon, open, toggle, children }: { id: string; title: string; hint?: string; icon: typeof Users; open: boolean; toggle: () => void; children: React.ReactNode }) {
  return <section className="pv-fold" id={'section-' + id} data-open={open}>
    <h2><button type="button" aria-expanded={open} aria-controls={'fold-' + id} onClick={toggle}>
      <Icon size={16}/><span className="pv-fold-title">{title}</span>{hint && <small>{hint}</small>}<ChevronDown size={16} className="pv-fold-chevron"/></button></h2>
    {open && <div className="pv-fold-body" id={'fold-' + id} role="region" aria-label={title}>{children}</div>}
  </section>;
}

/** What is happening now: the year, its era in a few lines, and the year's milestones. */
function ThisYear({ year, era, milestones, active, open, previous, next }: { year: number; era: ReturnType<typeof eraBands>[number] | null; milestones: Milestone[]; active: Milestone | null;
  open: (milestone: Milestone) => void; previous: Milestone | null; next: Milestone | null }) {
  // One line per distinct event (three plans given up in one year read once, "3 times"); plans that never stood sink below real events.
  const groups = new Map<string, { milestone: Milestone; times: number }>();
  for (const milestone of milestones) {
    const key = milestone.kind + '|' + prose(milestone.title);
    const group = groups.get(key);
    if (group) group.times++; else groups.set(key, { milestone, times: 1 });
  }
  const minor = (milestone: Milestone) => milestone.kind === 'ruin' && /^(abandoned site|failed|gave up)/i.test(milestone.title) ? 1 : 0;
  const shown = [...groups.values()].sort((a, b) => minor(a.milestone) - minor(b.milestone) || b.milestone.weight - a.milestone.weight).slice(0, 5);
  const item = ({ milestone, times }: { milestone: Milestone; times: number }) => { const Icon = milestoneIcons[milestone.kind]; return <li key={milestone.id}>
    <button type="button" className="pv-milestone" data-tone={milestoneTone[milestone.kind]} aria-current={active?.id === milestone.id ? 'true' : undefined} data-milestone={milestone.id} onClick={() => open(milestone)}>
      <span className="pv-milestone-icon"><Icon size={14}/></span><span><small>{milestoneLabels[milestone.kind]} · {seasonNames[milestone.season % 4]}</small><strong>{prose(milestone.title)}{times > 1 ? <span className="pv-times"> · {times} times</span> : null}</strong></span>
      <Clapperboard size={14} className="pv-play-hint" aria-hidden="true"/></button></li>; };
  return <section className="pv-card pv-now" aria-label={'What is happening in year ' + year}>
    <header><p className="pv-kicker">What's happening now</p><h2>Year {year}{era ? <span> · {era.title}</span> : null}</h2></header>
    {era?.summary && <p className="pv-now-era">{era.summary}</p>}
    {shown.length ? <ul className="pv-milestones">{shown.map(item)}</ul> : <p className="pv-muted">Nothing marked this year. Step to the next milestone, or play the story.</p>}
    <div className="pv-jumps">
      {previous && <button type="button" className="pv-link" onClick={() => open(previous)}>← {milestoneLabels[previous.kind]}, year {previous.year}</button>}
      {next && <button type="button" className="pv-link" onClick={() => open(next)}>{milestoneLabels[next.kind]}, year {next.year} →</button>}
    </div>
  </section>;
}

function Story({ eras, bands, year, head, jump, open }: { eras: ErasResponse | null; bands: ReturnType<typeof eraBands>; year: number; head: number; jump: (year: number) => void; open: (record: string, year: number | null) => void }) {
  if (!eras) return <Loading what="the story"/>;
  return <ol className="pv-eras">{eras.eras.filter(era => era.from <= head).map((era, n) => {
    const band = bands[n];
    const current = year >= era.from && year <= era.to;
    return <li key={era.era} className={'pv-era' + (current ? ' current' : '')} data-era={era.era}>
      <header><p className="pv-kicker">{era.era === 0 ? 'The founding' : 'Era ' + (era.era + 1)} · years {era.from} to {Math.min(era.to, head)}</p>
        <h3>{band?.title ?? era.title}</h3></header>
      <p>{band?.summary ?? prose(era.summary)}</p>
      <ul className="pv-counts">{era.counts.built > 0 && <li>{era.counts.built} built</li>}{era.counts.births > 0 && <li>{era.counts.births} born</li>}
        {era.counts.deaths > 0 && <li>{era.counts.deaths} died</li>}{era.counts.rules > 0 && <li>{era.counts.rules} rules</li>}{era.counts.successions > 0 && <li>{era.counts.successions} successions</li>}</ul>
      {era.highlights.length > 0 && <ul className="pv-highlights">{era.highlights.slice(0, 4).sort((a, b) => a.year - b.year).map(highlight => <li key={highlight.record + highlight.year}>
        <button type="button" className="pv-link" onClick={() => open(highlight.record, highlight.year)}><span className="pv-when">Year {highlight.year}</span> {prose(highlight.text)}</button></li>)}</ul>}
      <button type="button" className="pv-button subtle" onClick={() => jump(era.from)} disabled={current && year === era.from}>Go to year {era.from}</button>
    </li>;
  })}</ol>;
}

function PlaceGrid({ places, select }: { places: PlaceView[]; select: (id: string) => void }) {
  const built = places.filter(place => !place.neverStood);
  const standing = built.filter(place => place.status !== 'abandoned'), ruins = built.filter(place => place.status === 'abandoned');
  const tile = (place: PlaceView) => <li key={place.id}><button type="button" data-place={place.id} onClick={() => select(place.id)}>
    <strong>{place.name}</strong><small>{place.kind?.name ?? label(place.archetype)} · {place.status === 'abandoned' ? 'ruin' : conditionLabel(place.condition)}{typeof place.built === 'number' ? ' · year ' + place.built : ''}</small></button></li>;
  return <div className="pv-places">
    <h3>Standing <span>{standing.length}</span></h3><ul className="pv-place-grid">{standing.map(tile)}</ul>
    {ruins.length > 0 && <details><summary>Ruins <span>{ruins.length}</span></summary><ul className="pv-place-grid">{ruins.map(tile)}</ul></details>}
  </div>;
}

/** One place: what it is, and the decision behind it, with a jump back to the year it was made. */
function PlaceCard({ save, place, at, view, close, jump, playRecord }: { save: string; place: string; at?: number; view: PlaceView | null; close: () => void; jump: (year: number) => void;
  playRecord: (record: string, year: number | null, effect?: Effect) => Promise<boolean> }) {
  const detail = useLoad<PlaceDetail>(place + '@' + (at ?? ''), () => settlementPlace(save, place, at));
  const [thread, setThread] = useState<ThreadDetail | null>(null);
  useEffect(() => setThread(null), [place]);
  const value = detail.value?.place.id === place ? detail.value : null;
  const decision = value ? [...value.threads].sort((a, b) => Number(b.role === 'built') - Number(a.role === 'built') || b.significance - a.significance)[0] : undefined;
  const opened = (decision as (typeof decision & { opened?: { year: number; season: number } }) | undefined)?.opened;
  const founding = view?.founding;
  async function goToDecision() {
    if (!decision) return;
    const year = opened?.year ?? null;
    if (year !== null) jump(year);
    settlementThread(save, decision.id).then(setThread).catch(() => {});
    await playRecord(decision.id, year, 'council');
  }
  return <article className="pv-card pv-place-card" aria-label={'Place: ' + (view?.name ?? place)} data-place={place}>
    <header><div><p className="pv-kicker">{view?.kind?.name ?? (view ? label(view.archetype) : '')}{view?.kind?.invented ? ' · invented' : ''}</p><h3>{view?.name ?? value?.place.name ?? place}</h3></div>
      <button type="button" className="pv-icon-button" aria-label="Close place" onClick={close}><X size={16}/></button></header>
    {view && <ul className="pv-counts"><li>{view.status === 'abandoned' ? 'Ruin' : label(view.status)}</li><li>{conditionLabel(view.condition)}</li>{typeof view.built === 'number' && <li>Built year {view.built}</li>}<li>Shelters {view.capacity}</li></ul>}
    {view?.purpose && <p>{view.purpose}</p>}
    {founding && <p className="pv-muted">A founding condition: it stood when the settlement began, not built by a decision.</p>}
    {!value && !detail.error && <Loading what="its history"/>}
    {detail.error && <p className="pv-muted">{detail.error}</p>}
    {decision && <section className="pv-decision">
      <h4><Gavel size={14}/> The decision behind it</h4>
      <p><strong>{threadTitle(decision.topic)}</strong><br/><small>{roleLabel(decision.role)} · {statusLabel(decision.status)} · {decision.parties.length} {decision.parties.length === 1 ? 'party' : 'parties'}{opened ? ' · opened ' + whenLabel(opened.year, opened.season) : ''}</small></p>
      <button type="button" className="pv-button" onClick={() => void goToDecision()} data-decision={decision.id}><MessageSquare size={14}/> Go back to the decision{opened ? ' · year ' + opened.year : ''}</button>
    </section>}
    {thread && <div className="pv-legacy pv-thread"><ThreadView detail={thread}/></div>}
    {value && value.history.length > 0 && <details className="pv-history"><summary>History · {value.history.length} entries</summary>
      <ol>{value.history.slice(-12).map((line, n) => <li key={n}><span className="pv-when">{whenLabel(line.year, line.season)}</span> {historyText(line.text)}</li>)}</ol></details>}
  </article>;
}

function DebugPanel({ run, view, head, milestones, markers, laws }: { run: Run | null; view: PlacesView | null; head: PlacesView | null; milestones: number; markers: number;
  laws: { value: Parameters<typeof LawsPanel>[0]['laws']; error: string } }) {
  const [stats, setStats] = useState<Record<string, string>>({});
  useEffect(() => {
    const read = () => { const body = document.querySelector<HTMLElement>('.map-hero .terrain-body'); if (body) setStats(Object.fromEntries(Object.entries(body.dataset).map(([key, value]) => [key, value ?? '']))); };
    read();
    const timer = window.setInterval(read, 1500);
    return () => window.clearInterval(timer);
  }, []);
  return <section className="pv-card pv-debug" aria-label="Developer details">
    <h2>Details</h2>
    <dl>
      <dt>Run</dt><dd><code>{run?.id}</code></dd>
      <dt>Mode · seed</dt><dd>{run?.mode} · <code>{run?.seed}</code></dd>
      <dt>Head</dt><dd>scene {run?.head} · year {head?.year}, {seasonNames[(head?.season ?? 0) % 4]}</dd>
      <dt>Shown</dt><dd>scene {view?.revision} · year {view?.year}, {seasonNames[(view?.season ?? 0) % 4]}</dd>
      <dt>Milestones</dt><dd>{milestones} of {markers} recorded moments</dd>
      {Object.entries(stats).filter(([key]) => !['moment', 'momentCaption'].includes(key)).flatMap(([key, value]) => [<dt key={key + 'k'}>{key}</dt>, <dd key={key + 'v'}><code>{value || '–'}</code></dd>])}
    </dl>
    {!staticSite && <p><a className="pv-link" href={'#/studio/' + (run?.id ?? '')} onClick={() => navigate('#/studio/' + (run?.id ?? ''))}>Open in the studio</a></p>}
    <details><summary>Still hardcoded</summary><div className="pv-legacy"><LawsPanel laws={laws.value} error={laws.error}/></div></details>
  </section>;
}
