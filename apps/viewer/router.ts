import { useEffect, useState } from 'react';

// Hash routes: `#/` the gallery, `#/run/<id>?year=&season=&moment=` a run page, `#/create[?fork=<id>]` "Start your own",
// `#/studio[/<id>]` the developer studio, and the bench pages (local server with CIVIL_BENCH=1): `#/bench`, `#/bench/model/<name>`,
// `#/bench/compare?a=<cell>&b=<cell>&year=`.
export type Route = { page: 'gallery' } | { page: 'run'; id: string } | { page: 'create' } | { page: 'studio'; id: string | null }
  | { page: 'bench' } | { page: 'bench-model'; name: string } | { page: 'bench-compare'; a: string; b: string; year: number | null };
export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#/, '').split('?')[0];
  const parts = path.split('/').filter(Boolean).map(part => { try { return decodeURIComponent(part); } catch { return part; } });
  if (parts[0] === 'bench') {
    if (parts[1] === 'model' && parts[2]) return { page: 'bench-model', name: parts[2] };
    if (parts[1] === 'compare') {
      const query = new URLSearchParams(hash.split('?')[1] ?? ''), year = query.get('year');
      return { page: 'bench-compare', a: query.get('a') ?? '', b: query.get('b') ?? '', year: year !== null && /^\d{1,3}$/.test(year) ? Number(year) : null };
    }
    return { page: 'bench' };
  }
  if (parts[0] === 'run' && parts[1]) return { page: 'run', id: parts[1] };
  if (parts[0] === 'studio') return { page: 'studio', id: parts[1] ?? null };
  if (parts[0] === 'create') return { page: 'create' };
  return { page: 'gallery' };
}
export function navigate(hash: string) { if (location.hash !== hash) location.hash = hash; }
export function useRoute() {
  const [route, setRoute] = useState(() => parseRoute(location.hash));
  useEffect(() => {
    const update = () => setRoute(previous => { const next = parseRoute(location.hash); return JSON.stringify(next) === JSON.stringify(previous) ? previous : next; });
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  return route;
}
/** `?dev=1` (in the page query or the hash query): shows the developer studio link on a public server. */
export function developerFlag(search = typeof location === 'undefined' ? '' : location.search, hash = typeof location === 'undefined' ? '' : location.hash) {
  const query = (text: string) => new URLSearchParams(text).get('dev') === '1';
  return query(search.replace(/^\?/, '')) || query(hash.split('?')[1] ?? '');
}
