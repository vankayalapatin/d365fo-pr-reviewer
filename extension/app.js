// Shows the readable review inside GitHub's Files changed tab, with GitHub's own diff one click away.
import { buildReview } from './shared/review.js';
import { drawReview } from './shared/view.js';
import { openPull } from './pull.js';
import { diffParts, findLine, findFile, barHeight, moveTo } from './page.js';

const D365 = /Ax(Class|Table|Form|Enum|Edt|View|Query|Map|Menu|Report|DataEntityView|Security|LabelFile)/;
const MODE = 'd365-pr-review:view';
const HIDES = 'data-d365-review-hides';
const BACK = 'd365-pr-review:back';
const DIFF = /^#diff-([0-9a-f]{64})/;
const wait = ms => new Promise(done => setTimeout(done, ms));

const css = fetch(chrome.runtime.getURL('shared/view.css')).then(r => r.text());
const remember = mode => { try { localStorage.setItem(MODE, mode); } catch { /* storage is full or blocked */ } };
const remembered = () => { try { return localStorage.getItem(MODE); } catch { return null; } };

let tab = null; // the Files changed tab we are on, or null

// Where the reader was before a line link took them to GitHub's diff; kept over a reload, in this browser tab only.
const keepPlace = place => { try { place ? sessionStorage.setItem(BACK, JSON.stringify(place)) : sessionStorage.removeItem(BACK); } catch { /* storage is blocked */ } };
const keptPlace = key => { try { const p = JSON.parse(sessionStorage.getItem(BACK)); return p?.key === key ? p : null; } catch { return null; } };

// GitHub changes pages without reloading and redraws parts of them, so look again regularly.
setInterval(look, 400);
look();

function look() {
  const m = /^\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/(?:files|changes)\/?$/.exec(location.pathname);
  const key = m && `${m[1]}#${m[2]}`;
  if (tab && tab.key !== key) { close(tab); tab = null; }
  if (!m) return;
  tab ??= { key, repo: m[1], number: Number(m[2]), state: 'waiting', back: keptPlace(key), mode: remembered() === 'github' || DIFF.test(location.hash) ? 'github' : 'readable' };
  if (tab.state === 'waiting' && diffParts().length && D365.test((document.querySelector('main') ?? document.body).textContent)) start(tab);
  if (tab.state !== 'waiting') place(tab);
  followHash();
}

// The address changed: the reader pressed Back, or clicked a file in GitHub's own file list.
function followHash() {
  const t = tab;
  if (t?.state !== 'ready' || t.hash === location.hash) return;
  t.hash = location.hash;
  if (t.jumped && t.back && t.hash !== t.back.hash && !DIFF.test(t.hash)) goBack(t);
  else if (t.mode === 'readable' && DIFF.test(t.hash)) t.view.showFile(DIFF.exec(t.hash)[1]);
}
addEventListener('popstate', () => setTimeout(followHash));

// Clicking the same file again does not change the address, but should still lead there.
document.addEventListener('click', e => {
  if (tab?.state !== 'ready' || tab.mode !== 'readable' || e.ctrlKey || e.metaKey || !(e.target instanceof Element)) return;
  const row = e.target.closest('a[href*="#diff-"]') ?? e.target.closest('[role=treeitem]:not(:has([role=treeitem]))')?.querySelector('a[href*="#diff-"]');
  const file = DIFF.exec(row?.hash ?? '')?.[1];
  if (file) setTimeout(() => { if (tab?.mode === 'readable' && tab.view) { tab.hash = location.hash; tab.view.showFile(file); } }, 60);
}, true);

// GitHub adds more files while you scroll; hide them before they are painted.
new MutationObserver(() => { if (tab?.state === 'ready' && tab.mode === 'readable') place(tab); }).observe(document.body, { childList: true, subtree: true });

async function start(t) {
  t.state = 'loading';
  t.host = shadowBox(await css, 'review');
  t.switch = shadowBox(`${await css}
    .pill{position:fixed;right:20px;bottom:20px;z-index:100;display:flex;gap:4px;align-items:center;padding:4px;background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:8px;box-shadow:0 4px 14px #0003;font:14px/1.4 -apple-system,"Segoe UI",sans-serif}
    .pill button{border:0;background:none;border-radius:6px;padding:8px 12px;min-height:36px;cursor:pointer}
    .pill button[aria-pressed=true]{background:var(--sel);font-weight:600}.pill button:disabled{cursor:default;color:var(--mute)}
    .pill span{padding:0 10px;color:var(--mute)}`, 'pill');
  t.switch.box.setAttribute('role', 'group');
  t.switch.box.setAttribute('aria-label', 'How to show the changes');
  t.switch.box.addEventListener('click', e => {
    const mode = e.target.closest('button')?.dataset.mode;
    if (mode === 'retry') run(t);
    else if (mode === 'back') goBack(t);
    else if (mode) { t.mode = mode; remember(mode); forget(t); place(t); }
  });
  t.host.box.addEventListener('click', e => {
    const link = e.target.closest('a[target]');
    if (!link || e.ctrlKey || e.metaKey || e.shiftKey || !link.hash.startsWith('#diff-')) return;
    e.preventDefault();
    showLine(t, link);
  });
  await run(t);
}

async function run(t) {
  t.state = 'loading';
  t.message = 'Reading the changes';
  place(t);
  try {
    const source = await openPull({
      number: t.number,
      getDiff: async () => {
        const answer = await chrome.runtime.sendMessage({ type: 'diff', repo: t.repo, number: t.number });
        if (!answer || answer.error) throw new Error(answer?.error ?? 'No answer from the extension. Reload the page');
        return answer.text;
      },
      getText: (path, options) => getText(t.repo, path, options),
      getRepo: (commit, onProgress) => getRepo(t.repo, commit, onProgress),
      onProgress: message => { t.message = message; if (t === tab) drawSwitch(t); },
    });
    if (t !== tab) return;
    const review = { ...await buildReview(source, 'base', 'head'), host: location.host, repo: t.repo, number: t.number, notes: source.notes };
    if (!review.objects.length && !review.labels.length) { close(t); t.state = 'nothing'; return; }
    t.view = drawReview(t.host.box, review);
    t.hash = location.hash;
    t.state = 'ready';
    // Coming back from a line after GitHub reloaded the page.
    if (t.back && t.back.hash !== t.hash) { if (t.mode === 'readable') { place(t); goBack(t); } else forget(t); }
    // Do not swap the page under someone who is writing a comment.
    if (/^(TEXTAREA|INPUT)$/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable) t.mode = 'github';
  } catch (e) {
    t.state = 'failed';
    t.message = e.message;
  }
  if (t === tab) place(t);
}

// Same-origin requests, so GitHub sees the reader's own sign-in and nothing more.
async function getText(repo, path, { json } = {}) {
  for (let wait = 1000; ; wait *= 2) {
    const response = await fetch(`https://github.com/${repo}/${path}`, { headers: json ? { Accept: 'application/json' } : {} });
    if (response.status === 404) return null;
    if (response.ok) return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer());
    if (wait > 8000 || (response.status !== 429 && response.status < 500)) throw new Error(`GitHub answered ${response.status}`);
    await new Promise(done => setTimeout(done, wait));
  }
}

// The background worker downloads the repo and sends its text back in parts.
function getRepo(repo, commit, onProgress) {
  return new Promise((done, fail) => {
    const files = new Map();
    const port = chrome.runtime.connect({ name: 'repo' });
    port.onDisconnect.addListener(() => fail(new Error('the download stopped')));
    port.onMessage.addListener(m => {
      for (const [path, text] of m.files ?? []) files.set(path, text);
      if (m.bytes) onProgress(`Reading the repo: ${Math.round(m.bytes / 1e6)} MB`);
      if (!m.done && !m.error) return;
      m.done ? done(files) : fail(new Error(m.error));
      port.disconnect();
    });
    port.postMessage({ repo, commit });
  });
}

// ---------- on the page ----------

function shadowBox(styles, name) {
  const outer = document.createElement('div');
  const root = outer.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = styles;
  const box = document.createElement('div');
  box.className = name;
  root.append(style, box);
  outer.style.setProperty('--top', '76px'); // below GitHub's own bars; measured once they are in place
  return { outer, box };
}

function place(t) {
  if (t.state === 'nothing' || !t.switch) return;
  if (!t.switch.outer.isConnected) document.body.append(t.switch.outer);
  const { colorMode } = document.documentElement.dataset;
  for (const { outer } of [t.host, t.switch]) outer.dataset.theme = /^(light|dark)$/.test(colorMode) ? colorMode : 'auto';
  const readable = t.state === 'ready' && t.mode === 'readable';
  const parts = diffParts(t.host.outer);
  if (parts.length && (t.host.outer.nextElementSibling !== parts[0] || !t.host.outer.isConnected)) parts[0].before(t.host.outer);
  if (t.host.outer.hidden === readable) t.host.outer.hidden = !readable;
  const hide = new Set(readable ? parts : []);
  for (const e of document.querySelectorAll(`[${HIDES}]`)) if (!hide.has(e)) e.removeAttribute(HIDES);
  for (const e of hide) if (!e.hasAttribute(HIDES)) e.setAttribute(HIDES, '');
  if (readable && t.host.outer.getBoundingClientRect().top < 0) {
    const bars = barHeight(t.host.outer);
    if (bars !== null && bars !== t.bars) { t.bars = bars; t.host.outer.style.setProperty('--top', `${bars + 12}px`); }
  }
  drawSwitch(t);
}

function drawSwitch(t) {
  const button = (mode, text) => `<button data-mode="${mode}"${mode === 'back' ? '' : ` aria-pressed="${t.mode === mode}"`}>${text}</button>`;
  const html = t.state === 'ready' ? (t.mode === 'github' && t.back ? button('back', '← Back to where you were') : button('readable', 'Readable')) + button('github', 'GitHub diff')
    : t.state === 'failed' ? '<span role="alert"></span><button data-mode="retry">Try again</button>' : '<span role="status"></span>';
  if (t.drawn !== html) t.switch.box.innerHTML = t.drawn = html;
  const span = t.switch.box.querySelector('span');
  const message = t.state === 'failed' ? `Readable view: ${t.message}.` : `${t.message}…`;
  if (span && span.textContent !== message) span.textContent = message;
}

// Shows one line in GitHub's diff, and remembers the way back.
async function showLine(t, link) {
  t.back = { key: t.key, ...t.view.place(link), top: link.getBoundingClientRect().top };
  t.jumped = true;
  keepPlace(t.back);
  t.mode = 'github'; // for now only; the reader's usual choice stays as it was
  place(t);
  const { hash } = link;
  history.pushState(history.state, '', hash);
  t.hash = hash;
  findFile(hash)?.scrollIntoView();
  // GitHub draws the lines of a file once it is on screen.
  for (let i = 0; i < 10; i++) {
    const line = findLine(hash);
    if (line) return line.scrollIntoView({ block: 'center' });
    await wait(150);
    if (t !== tab || t.mode !== 'github' || location.hash !== hash) return;
  }
  location.reload(); // GitHub has not loaded that file yet; it finds the line itself on load
}

// Returns to the link that was clicked, at the same height in the window.
async function goBack(t) {
  const { back } = t;
  t.mode = 'readable';
  if (location.hash === back.hash) history.replaceState(history.state, '', location.pathname + location.search);
  t.hash = location.hash;
  forget(t);
  place(t);
  const link = t.view.find(back);
  if (!link) return;
  // GitHub may redraw the page or scroll on its own after a Back, so wait for our view and settle twice.
  for (let i = 0; !link.checkVisibility() && i < 50; i++) await wait(100);
  for (const ms of [0, 60, 250]) {
    if (ms) await wait(ms);
    if (t !== tab || t.mode !== 'readable' || !link.isConnected) return;
    link.focus({ preventScroll: true }); // shows which one it was
    moveTo(link, back.top);
  }
}

function forget(t) {
  t.back = null;
  t.jumped = false;
  keepPlace(null);
}

function close(t) {
  t.host?.outer.remove();
  t.switch?.outer.remove();
  document.querySelectorAll(`[${HIDES}]`).forEach(e => e.removeAttribute(HIDES));
}
