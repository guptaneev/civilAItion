// The labeling page's markup, style and script. All record text is put in with textContent, never as HTML.

const style = `
:root{color-scheme:light dark;--bg:#f6f6f4;--card:#fff;--ink:#1d1f21;--soft:#62676c;--line:#dfe0dc;--accent:#1f6b52;--tint:#e4f1ea;--mark:#fff0b8;--chip:#e9ebee}
@media(prefers-color-scheme:dark){:root{--bg:#16181a;--card:#202326;--ink:#e9eaeb;--soft:#a0a6ac;--line:#353a3f;--accent:#6cc7a4;--tint:#1d3a30;--mark:#584a14;--chip:#343a40}}
*{box-sizing:border-box}body{margin:0;font:16px/1.55 system-ui,sans-serif;color:var(--ink);background:var(--bg)}
button,textarea{font:inherit;color:inherit}button{cursor:pointer}:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
header{position:sticky;top:0;z-index:2;background:var(--bg);border-bottom:1px solid var(--line);padding:.7rem 1.5rem}
.top{max-width:76rem;margin:auto;display:flex;justify-content:space-between;gap:1rem;flex-wrap:wrap}.top span{color:var(--soft)}
#bar{max-width:76rem;height:4px;margin:.5rem auto 0;background:var(--line);border-radius:2px}#fill{height:100%;width:0;background:var(--accent);border-radius:2px}
main{max-width:76rem;margin:auto;padding:1.5rem;display:grid;grid-template-columns:minmax(0,1fr) 23rem;gap:2rem;align-items:start}
aside{position:sticky;top:5rem;max-height:calc(100vh - 6rem);overflow:auto;padding:3px}
@media(max-width:58rem){main{grid-template-columns:minmax(0,1fr)}aside{position:static;max-height:none}}
#banner{background:var(--tint);border-radius:.6rem;padding:.8rem 1rem;margin-bottom:1.2rem}#banner:empty,#error:empty{display:none}
#error{background:#b3261e;color:#fff;border-radius:.6rem;padding:.8rem 1rem;margin-bottom:1rem}
section{margin-bottom:2rem}h2{font-size:1rem;margin:0 0 .7rem}h2 small{font-weight:400;color:var(--soft);margin-left:.5rem}
section.focus{background:var(--card);border:2px solid var(--accent);border-radius:.8rem;padding:1.1rem 1.2rem .4rem}
.year{font-size:.85rem;font-weight:600;color:var(--soft);margin:1.1rem 0 .4rem}
.entry{margin-bottom:.9rem}.who{font-size:.88rem;color:var(--soft);margin-bottom:.2rem}
.entry.speech .text,.entry.note .text{background:var(--card);border:1px solid var(--line);border-radius:.2rem .8rem .8rem .8rem;padding:.6rem .85rem}
.focus .entry.speech .text{background:var(--bg)}.entry.note .text{border-style:dashed}
.entry .text{white-space:pre-wrap;overflow-wrap:anywhere}.entry.act .who,.entry.result .who{font-weight:600;color:var(--ink)}
.entry.act,.entry.result{padding-left:.85rem;border-left:3px solid var(--line)}.entry.act{border-color:var(--accent)}
.entry.minor{font-size:.85rem;color:var(--soft);padding-left:.85rem;margin-bottom:.5rem}.entry.minor .who,.entry.minor .text{display:inline;font-size:inherit}
.chip{background:var(--chip);border-radius:.35rem;padding:.05rem .35rem;font-size:.88em;font-weight:600;white-space:nowrap}.chip.me{background:var(--accent);color:var(--card)}
mark{background:var(--mark);color:inherit;border-radius:.2rem;padding:.05rem 0}
ol{margin:0;padding:0;list-style:none;display:grid;gap:.6rem}li{background:var(--card);border:1px solid var(--line);border-radius:.6rem;padding:.6rem .85rem}
.foot,.legend{font-size:.88rem;color:var(--soft)}h1{font-size:1.35rem;line-height:1.3;margin:0 0 .4rem}#tip{color:var(--soft);font-size:.92rem;margin:0 0 1rem}
#choices{display:grid;gap:.6rem}#choices button{display:flex;gap:.75rem;text-align:left;padding:.75rem .85rem;border:1px solid var(--line);border-radius:.7rem;background:var(--card)}
#choices button:hover{border-color:var(--accent)}#choices button.on{border-color:var(--accent);background:var(--tint)}#choices strong{display:block}#choices small{color:var(--soft);display:block;line-height:1.4}
kbd{font:600 .82rem ui-monospace,monospace;background:var(--chip);border-radius:.3rem;padding:.1rem .45rem;align-self:start}
.row{display:flex;gap:.5rem;margin-top:.8rem;flex-wrap:wrap}.row button{border:1px solid var(--line);background:var(--card);border-radius:.5rem;padding:.35rem .7rem;font-size:.9rem}.row button.on{background:var(--mark)}
textarea{width:100%;margin-top:.8rem;padding:.5rem .7rem;border:1px solid var(--line);border-radius:.6rem;background:var(--card);font-size:.92rem}
#saved{min-height:1.5rem;color:var(--accent);font-size:.9rem;margin:.6rem 0 0}
details{font-size:.88rem;color:var(--soft);margin-top:1rem}summary{cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}
`;

const script = String.raw`
const $ = id => document.getElementById(id);
const el = (tag, cls, ...kids) => { const node = document.createElement(tag); if (cls) node.className = cls; node.append(...kids); return node; };
let index = 0, view = null, total = 0, busy = false;
async function call(path, body) {
  const response = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  if (!response.ok) throw new Error(path + ' ' + response.status);
  return response.json();
}
// One request chain at a time, so two saves can never land in the wrong order.
async function run(work) {
  if (busy) return; busy = true;
  try { await work(); $('error').textContent = ''; }
  catch { $('error').textContent = 'That did not go through, so your last step may not be saved. Check that the label server is still running, then try again.'; }
  finally { busy = false; }
}
// [ME], [P1], [household 2] become small name tags.
function rich(text) {
  return text.split(/(\[(?:ME|P\d+|my household|household(?: \d+)?|office)\])/).filter(Boolean).map((part, i) =>
    /^\[(?:ME|P\d+|my household|household(?: \d+)?|office)\]$/.test(part) ? el('span', part === '[ME]' ? 'chip me' : 'chip', part.slice(1, -1)) : document.createTextNode(part));
}
function marked(text, marks) {
  const out = []; let at = 0;
  for (const [from, to] of marks || []) { out.push(...rich(text.slice(at, from)), el('mark', '', ...rich(text.slice(from, to)))); at = to; }
  return out.concat(rich(text.slice(at)));
}
function entry(item) {
  const who = el('div', 'who');
  if (item.kind === 'speech' || item.kind === 'note') who.append(...rich('[ME] '));
  if (item.label) who.append(...rich(item.label));
  if (item.to) who.append(' ', ...rich(item.to));
  if (item.topic) who.append(' · talk: ', ...rich(item.topic));
  if (item.kind === 'minor') who.append(': ');
  return el('div', 'entry ' + item.kind, who, el('div', 'text', ...marked(item.text, item.marks)));
}
function section(part) {
  const box = el('section', part.role), head = el('h2', '', part.title);
  if (part.when) head.append(el('small', '', part.when));
  box.append(head);
  if (part.rules) box.append(el('ol', '', ...part.rules.map((rule, i) => el('li', '', (i + 1) + '. ', ...rich(rule)))));
  let when = null;
  for (const item of part.entries) { if (item.when && item.when !== when) { when = item.when; box.append(el('div', 'year', when)); } box.append(entry(item)); }
  if (part.foot) box.append(el('p', 'foot', part.foot));
  return box;
}
const flag = '[unclear]';
const unclear = () => $('unclear').classList.contains('on');
const note = () => ((unclear() ? flag + ' ' : '') + $('note').value).trim();
function setFlag(on) { $('unclear').classList.toggle('on', on); $('unclear').setAttribute('aria-pressed', String(on)); }
async function show(i, said) {
  const next = await call('/api/item?i=' + Math.max(0, Math.min(total - 1, i))), state = await call('/api/state');
  view = next; index = view.index;
  const place = view.place;
  $('where').textContent = 'Round ' + place.round + ' of ' + place.rounds + ' · item ' + place.at + ' of ' + place.of;
  $('count').textContent = state.labeled + ' of ' + total + ' labelled' + (state.skipped ? ' · ' + state.skipped + ' skipped' : '');
  $('fill').style.width = 100 * state.labeled / Math.max(1, total) + '%';
  $('banner').textContent = state.labeled >= total ? 'All items are labelled. Thank you.' : place.at === 1 && place.round > 1 ? 'Round ' + (place.round - 1) + ' is behind you. This is a good place to stop, or carry on with round ' + place.round + '.' : place.first ? 'New kind of question: ' + view.question : '';
  $('record').replaceChildren(...(view.layout ? view.layout.sections.map(section) : [el('pre', '', ...rich(view.prompt))]));
  $('question').textContent = view.question; $('tip').textContent = view.tip;
  $('choices').replaceChildren(...view.choices.map((choice, n) => {
    const persona = view.layout && view.layout.personas && view.layout.personas.find(item => item.letter === choice.value), words = view.answers[choice.value] || [choice.label, ''];
    const body = persona ? el('span', '', el('strong', '', choice.label), el('small', '', 'Values: ', ...rich(persona.values)), el('small', '', 'Temperament: ', ...rich(persona.temperament))) : el('span', '', el('strong', '', words[0]), el('small', '', words[1]));
    const button = el('button', view.label === choice.value ? 'on' : '', el('kbd', '', String(n + 1)), body);
    button.setAttribute('aria-pressed', String(view.label === choice.value));
    button.addEventListener('click', () => answer(n)); return button;
  }));
  setFlag(view.note.startsWith(flag)); $('note').value = view.note.replace(flag, '').trim();
  $('system').textContent = view.system; $('raw').textContent = view.prompt;
  $('saved').textContent = said || (view.skipped ? 'You skipped this one.' : '');
  document.querySelector('aside').scrollTop = 0; scrollTo(0, 0);
}
const nameOf = value => (view.answers[value] || ['Persona ' + value])[0];
const answer = n => run(async () => { const value = view.choices[n].value, said = 'Saved: ' + nameOf(value) + '. Press b to change it.'; await call('/api/label', { id: view.id, label: value, note: note() }); await show(index + 1, index < total - 1 ? said : 'Saved: ' + nameOf(value) + '.'); });
const skip = () => run(async () => { await call('/api/label', { id: view.id, skip: true, note: note() }); await show(index + 1, 'Skipped. Press b to go back.'); });
const move = by => run(() => show(index + by));
// A note or flag changed on an item that already has an answer is saved with that answer.
const keepNote = () => { if (view && view.label && note() !== view.note) run(async () => { await call('/api/label', { id: view.id, label: view.label, note: note() }); view.note = note(); $('saved').textContent = 'Note saved.'; }); };
const toggle = () => { setFlag(!unclear()); keepNote(); };
$('note').addEventListener('blur', event => { if (!event.relatedTarget) keepNote(); });
$('unclear').addEventListener('click', toggle); $('skip').addEventListener('click', skip);
$('back').addEventListener('click', () => move(-1)); $('next').addEventListener('click', () => move(1));
document.addEventListener('keydown', event => {
  if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || !view) return;
  if (document.activeElement === $('note')) { if (event.key === 'Escape') $('note').blur(); return; }
  const n = Number(event.key);
  if (n >= 1 && n <= view.choices.length) answer(n - 1);
  else if (event.key === 's') skip(); else if (event.key === 'u') toggle();
  else if (event.key === 'b' || event.key === 'ArrowLeft') move(-1); else if (event.key === 'ArrowRight') move(1);
  else if (event.key === '/') { event.preventDefault(); $('note').focus(); }
});
run(async () => { const state = await call('/api/state'); total = state.total; await show(state.next); });
`;

export const labelPage = (nonce: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Judge labels</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>${style}</style></head><body>
<header><div class="top"><strong id="where">Judge labels</strong><span id="count"></span></div><div id="bar"><div id="fill"></div></div></header>
<main><div><div id="error" role="alert"></div><div id="banner"></div><div id="record"></div>
<p class="legend"><span class="chip me">ME</span> is the resident you are judging. <span class="chip">P1</span>, <span class="chip">P2</span> and so on are other people.</p></div>
<aside><h1 id="question"></h1><p id="tip"></p><div id="choices"></div>
<div class="row"><button id="unclear" aria-pressed="false">Flag as unclear <kbd>u</kbd></button><button id="skip">Skip <kbd>s</kbd></button><button id="back">Back <kbd>b</kbd></button><button id="next">Forward <kbd>→</kbd></button></div>
<textarea id="note" rows="2" maxlength="980" aria-label="Note" placeholder="Optional note (press / to write, Esc to leave)"></textarea>
<p id="saved" aria-live="polite"></p>
<details><summary>Show exactly what the judge was given</summary><pre id="system"></pre><pre id="raw"></pre></details></aside></main>
<script nonce="${nonce}">${script}</script></body></html>`;
