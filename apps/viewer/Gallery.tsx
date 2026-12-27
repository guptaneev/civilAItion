import { ArrowRight, Boxes, Clock3, Home, Landmark, LoaderCircle, Monitor, Moon, Sparkles, Sun, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Run } from '../../packages/contracts/index.ts';
import { isPublic, staticSite } from './api.ts';
import { developerFlag } from './router.ts';
import { galleryOrder, galleryStats, listRuns, loadCuration, runSummary } from './gallery.ts';
import type { RunSummary } from './gallery.ts';
import { seasonNames } from './play.ts';
import { Research } from './Research.tsx';

export function Brand() {
  return <a href="#/" className="pv-brand" aria-label="civilAItion, all settlements"><span className="pv-brand-mark" aria-hidden="true"><Boxes size={16}/></span><span>civil<em>AI</em>tion</span></a>;
}

// ---------------------------------------------------------------- theme

type Theme = 'system' | 'light' | 'dark';
const themeKey = 'civil:theme';
export function storedTheme(): Theme { try { const value = localStorage.getItem(themeKey); return value === 'light' || value === 'dark' ? value : 'system'; } catch { return 'system'; } }
export function applyTheme(theme: Theme) {
  if (theme === 'system') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = theme;
  try { if (theme === 'system') localStorage.removeItem(themeKey); else localStorage.setItem(themeKey, theme); } catch { /* Not remembered. */ }
}
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const next: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
  const Icon = theme === 'light' ? Sun : theme === 'dark' ? Moon : Monitor;
  return <button type="button" className="pv-icon-button" aria-label={'Theme: ' + theme + ' (switch to ' + next[theme] + ')'} title={'Theme: ' + theme}
    onClick={() => { const value = next[theme]; setTheme(value); applyTheme(value); }}><Icon size={16}/></button>;
}

/** The developer studio link: always on a local server; on a public server only with `?dev=1`. */
export function DeveloperLink() {
  if (staticSite || (isPublic() && !developerFlag())) return null;
  return <a className="pv-dev-link" href="#/studio" title="The developer studio">Developer</a>;
}

// ---------------------------------------------------------------- gallery

const statIcons = { peak: <Users size={13}/>, households: <Home size={13}/>, kinds: <Landmark size={13}/>, generations: <Clock3 size={13}/> };

function Cover({ summary }: { summary: RunSummary }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    import('./cover.ts').then(({ renderCover }) => renderCover(summary.run.id, summary.run.head, summary.places, summary.people, summary.places.season))
      .then(value => { if (current) setUrl(value); }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [summary.run.id, summary.run.head]);
  return <div className="pv-cover" data-season={seasonNames[summary.places.season % 4]} data-rendered={!!url}>
    {url ? <img src={url} alt={'The settlement at year ' + summary.facts.year + ': ' + summary.facts.standing + ' buildings standing, ' + summary.facts.living + ' people'} width={880} height={560}/>
      : <div className="pv-cover-wait" aria-hidden="true">{failed ? <Landmark size={28}/> : <span className="pv-shimmer"/>}</div>}
  </div>;
}

function Card({ run, index }: { run: Run; index: number }) {
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => { runSummary(run).then(setSummary).catch(() => setError(true)); }, [run.id, run.head]);
  const href = '#/run/' + encodeURIComponent(run.id);
  return <li className={'pv-run-card' + (index === 0 ? ' featured' : '')} data-run={run.id}>
    <a href={href} className="pv-run-link" aria-label={'Watch ' + (summary?.title ?? run.label)}>
      {summary ? <Cover summary={summary}/> : <div className="pv-cover"><div className="pv-cover-wait"><span className="pv-shimmer"/></div></div>}
      <div className="pv-run-text">
        <p className="pv-kicker">{summary ? summary.place + ' · ' + summary.facts.year + ' years' + (run.mode === 'recorded' ? ' · recorded' : '') : run.mode === 'recorded' ? 'Recorded' : 'Live run'}</p>
        <h2>{summary?.title ?? run.label}</h2>
        <p className="pv-story">{summary ? summary.story : error ? 'Its records could not load.' : <span className="pv-line-wait"/>}</p>
        {summary && <ul className="pv-chips">
          {galleryStats(summary.facts).map(stat => <li key={stat.key} data-stat={stat.key} title={stat.tip}>{statIcons[stat.key]} {stat.text}</li>)}
        </ul>}
        <span className="pv-watch">Watch <ArrowRight size={15}/></span>
      </div>
    </a>
  </li>;
}

/** The landing page: the curated settlements, each with a cover render and a one-line story. */
export function Gallery() {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    document.title = 'civilAItion · Settlements of AI residents';
    Promise.all([listRuns(), loadCuration()]).then(([list, curated]) => setRuns(galleryOrder(list, curated)))
      .catch(failure => setError(failure instanceof Error ? failure.message : 'The settlements could not load.'));
  }, []);
  return <div className="pv pv-page pv-gallery">
    <header className="pv-topbar"><div className="pv-topbar-inner"><Brand/><span className="pv-spacer"/><ThemeToggle/><DeveloperLink/><a className="pv-button pv-start" href="#/create"><Sparkles size={14}/><span>Start your own</span></a></div></header>
    <main>
      <section className="pv-intro">
        <p className="pv-kicker">Recorded societies</p>
        <h1>Settlements built, governed and remembered by AI residents</h1>
        <p>Each settlement below began with a few founding households and was run for decades by language-model residents who argued, built, inherited and gave up on their own. Pick one and scrub through its history.</p>
      </section>
      {error && <div className="pv-notice" role="alert">{error}</div>}
      {!runs && !error && <p className="pv-muted pv-center"><LoaderCircle className="spin" size={16}/> Loading settlements…</p>}
      {runs && !runs.length && <div className="pv-empty"><h2>No settlements yet</h2><p>Start one of your own, and it appears here for you.</p><a className="pv-button" href="#/create">Start your own</a></div>}
      {runs && runs.length > 0 && <ul className="pv-run-grid">{runs.map((run, index) => <Card key={run.id} run={run} index={index}/>)}</ul>}
      <Research/>
    </main>
    <footer className="pv-footer"><span>civilAItion · every scene is a recorded state; replays use no model calls.</span><span className="pv-footer-links"><a href="#/create">{staticSite ? 'Start your own (runs locally with your OpenAI key)' : 'Start your own with your OpenAI key'}</a><DeveloperLink/></span></footer>
  </div>;
}
