import { useEffect, useState } from 'react';

// Hash routes: `#/` the gallery, `#/run/<id>?year=&season=&moment=` a run page, `#/studio[/<id>]` the developer studio.
export type Route = { page: 'gallery' } | { page: 'run'; id: string } | { page: 'studio'; id: string | null };
export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#/, '').split('?')[0];
  const parts = path.split('/').filter(Boolean).map(part => { try { return decodeURIComponent(part); } catch { return part; } });
  if (parts[0] === 'run' && parts[1]) return { page: 'run', id: parts[1] };
  if (parts[0] === 'studio') return { page: 'studio', id: parts[1] ?? null };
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
