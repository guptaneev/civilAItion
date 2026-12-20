import type { Route } from './router.ts';
import { BenchBoard, BenchModel } from './BenchBoard.tsx';
import { BenchCompare } from './BenchCompare.tsx';

/** The bench pages behind one lazy import (main.tsx), so a build that does not route here does not carry them. */
export default function BenchRoutes({ route }: { route: Extract<Route, { page: 'bench' | 'bench-model' | 'bench-compare' }> }) {
  if (route.page === 'bench-compare') return <BenchCompare key={route.a + '|' + route.b} a={route.a} b={route.b} year={route.year}/>;
  if (route.page === 'bench-model') return <BenchModel key={route.name} name={route.name}/>;
  return <BenchBoard/>;
}
