import { ArrowLeft, ExternalLink, Sparkles } from 'lucide-react';
import { useEffect } from 'react';
import { fullAppLink } from './api.ts';
import { Brand, ThemeToggle } from './Gallery.tsx';

/** The static gallery's answer to anything that needs a server: "Start your own", forks and the studio. No key form. */
export function FullAppNotice({ compact = false }: { compact?: boolean }) {
  const body = <>
    <p>Generating your own settlement needs the full app. <a className="pv-link" href={fullAppLink} target="_blank" rel="noopener noreferrer">Run it locally <ExternalLink size={12}/></a> with your own OpenAI key.</p>
    {!compact && <p className="pv-muted">This site is the published gallery: the recorded settlements replay here with no server and no model calls.</p>}
  </>;
  return <div className="pv-full-app" data-static-notice="">{body}</div>;
}

/** The page shown for `#/create` and `#/studio` on the static gallery. */
export function StaticOnlyPage() {
  useEffect(() => { document.title = 'Start your own · civilAItion'; }, []);
  return <div className="pv pv-page">
    <header className="pv-topbar"><div className="pv-topbar-inner"><a href="#/" className="pv-back" aria-label="All settlements"><ArrowLeft size={16}/></a><Brand/><span className="pv-spacer"/><ThemeToggle/></div></header>
    <main className="pv-empty" aria-label="Start your own">
      <Sparkles size={24}/>
      <h1>Start your own settlement</h1>
      <FullAppNotice/>
      <p className="pv-full-app-actions"><a className="pv-button" href={fullAppLink} target="_blank" rel="noopener noreferrer">How to run it locally <ExternalLink size={14}/></a><a className="pv-link" href="#/">Back to the gallery</a></p>
    </main>
  </div>;
}
