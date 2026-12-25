// Draws a review inside any element. Used by the saved page and by the browser extension.
const OPEN_UP_TO = 25; // with more objects than this, each one starts as a single line
const ROWS = 15;
const NAMES = 12;

export function drawReview(root, DATA) {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt() + ';');
  const count = (n, one, many = one + 's') => n.toLocaleString('en') + ' ' + (n === 1 ? one : many);
  const name = s => esc(s).replace(/([a-z0-9])([A-Z])|([._])(?=\w)/g, (m, a, b, c) => c ? c + '<wbr>' : a + '<wbr>' + b);
  const STATUS = { A: 'new', M: 'changed', D: 'deleted' };
  const OP = { add: 'new', del: 'removed', mod: '' };
  const O = DATA.objects;
  const groups = DATA.changes.map(c => ({ ...c, ids: O.map((o, i) => i).filter(i => O[i].change === c.name).sort((a, b) => O[a].quiet - O[b].quiet || O[a].order - O[b].order || O[a].typeName.localeCompare(O[b].typeName) || O[a].name.localeCompare(O[b].name)) }));
  const small = O.length <= OPEN_UP_TO;
  const byPath = new Map(O.map((o, i) => [o.path, i]));

  // A tick belongs to one exact version of an object, so a new push clears it only where content changed.
  const STORE = 'd365-pr-review:' + (DATA.repo ?? 'local');
  const read = new Set((() => { try { return JSON.parse(localStorage.getItem(STORE)) ?? []; } catch { return []; } })());
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify([...read].slice(-5000))); } catch { /* storage is full or blocked */ } };
  const tick = o => o.anchor.slice(0, 16) + ':' + o.version.slice(0, 16);

  // ---------- small pieces ----------
  const url = (anchor, line, side = 'R') => 'https://' + DATA.host + '/' + DATA.repo + '/pull/' + DATA.number + '/files#diff-' + anchor + (line ? side + Number(line) : '');
  const link = (words, anchor, line, side) => DATA.number ? '<a href="' + esc(url(anchor, line, side)) + '" target="_blank" rel="noopener"' + (line ? ' title="Show this line in the GitHub diff"' : '') + '>' + words + '</a>' : line ? '<span class="q">' + words + '</span>' : '';
  const lineLink = (o, line, side) => line ? ' ' + link('line ' + Number(line), o.anchor, line, side) : '';
  const go = (id, words) => '<button class="go" data-go="' + id + '">' + name(words) + '</button>';
  const word = op => OP[op] ? '<span class="s-' + op + '">' + OP[op] + '</span>' : '';
  const ref = r => r.id === undefined ? name(r.name) : go(r.id, r.name);
  const facts = list => list.map(f => '<p class="fact"><span>' + esc(f.k) + '</span> ' + f.refs.map(ref).join(', ') + (f.more ? ' and ' + f.more + ' more' : '') + '</p>').join('');
  const effects = (o, list) => list.map(e => '<p class="' + (e.risk ? 'risk' : 'then') + '">' + (e.risk ? '<b title="Check this">!</b> ' : '') + esc(e.text) + lineLink(o, e.line) + '</p>').join('');

  // ---------- one object ----------
  function pre(code) {
    return '<pre>' + code.lines.map(l => l.op === '~' ? '<div class="z"><i></i><u></u><u>…</u></div>' : '<div class="' + (l.op === '+' ? 'p' : l.op === '-' ? 'm' : '') + '"><i>' + Number(l.line) + '</i><u>' + (l.op === '-' ? '−' : l.op === '+' ? '+' : '') + '</u><u>' + (esc(l.text) || ' ') + '</u></div>').join('') + '</pre>';
  }
  // Edits open by themselves when they are short; whole new methods open on a click.
  const starts = r => r.op === 'mod' && r.code.lines.length <= 60;
  function row(o, id, r, n) {
    const whole = o.status !== 'M' && !/Extension$/.test(o.type);
    const op = r.op === 'del' && whole ? '' : whole ? '' : word(r.op);
    const text = r.text.map(esc).join('; ');
    const shown = r.code && starts(r);
    const title = r.code && r.code.lines.length ? '<button class="code" data-code="' + id + ':' + n + '" aria-expanded="' + shown + '">' + name(r.name) + '</button>' : '<b>' + name(r.name) + '</b>';
    return '<div class="row"><div class="nm">' + (r.kind && r.kind !== 'method' ? '<span>' + esc(r.kind) + '</span> ' : '') + title + '</div><div class="tx">'
      + '<p>' + [op, text].filter(Boolean).join(', ') + lineLink(o, r.code ? r.code.line : r.line, r.op === 'del' ? 'L' : 'R') + '</p>'
      + (r.settings ? '<p class="q">' + esc(r.settings) + '</p>' : '')
      + (r.groups ? '<p class="fact"><span>Added to field group</span> ' + esc(r.groups.join(', ')) + '</p>' : '')
      + (r.place?.length ? '<p class="fact"><span>In</span> ' + esc(r.place.join(' › ')) + '</p>' : '')
      + effects(o, r.effects) + facts(r.facts) + '</div><div class="x">' + (shown ? pre(r.code) : '') + '</div></div>';
  }
  function body(id) {
    const o = O[id];
    if (o.error) return '<p class="risk"><b>!</b> ' + esc(o.error) + '</p>';
    const out = [o.about.filter(Boolean).map(t => '<p>' + esc(t) + '</p>').join(''), effects(o, o.effects), facts(o.facts)];
    const rows = o.rows.map((r, n) => ({ r, n }));
    // A long list starts with what needs a look.
    const first = rows.length <= ROWS ? rows : rows.filter(({ r }) => r.code || r.effects.some(e => e.risk));
    for (const x of rows) if (first.length < ROWS && !first.includes(x)) first.push(x);
    first.sort((a, b) => a.n - b.n);
    const rest = rows.filter(x => !first.includes(x));
    out.push(first.map(x => row(o, id, x.r, x.n)).join(''));
    if (rest.length) out.push('<details><summary>' + rest.length + ' more: ' + esc(rest.slice(0, 4).map(x => x.r.name).join(', ')) + (rest.length > 4 ? '…' : '') + '</summary>' + rest.map(x => row(o, id, x.r, x.n)).join('') + '</details>');
    if (o.declaration?.lines.length) out.push('<details><summary>Class declaration</summary>' + pre(o.declaration) + '</details>');
    for (const p of o.parts ?? []) out.push('<details><summary>' + esc(p.title) + ' (' + p.rows.length + ')</summary><ul>' + p.rows.map(([n, d]) => '<li><b>' + name(n) + '</b> ' + esc(d) + '</li>').join('') + '</ul></details>');
    if (o.settings?.length) out.push('<details><summary>All properties (' + o.settings.length + ')</summary><ul>' + o.settings.map(([k, v]) => '<li><b>' + esc(k) + '</b> ' + esc(v) + '</li>').join('') + '</ul></details>');
    if (o.quietText) out.push('<p class="q">Not shown: ' + esc(o.quietText) + '.</p>');
    return out.join('') || '<p class="q">Nothing in it needs explaining. Open it in GitHub to see the file.</p>';
  }
  const opened = new Set(O.map((o, i) => i).filter(i => small && !O[i].quiet && !read.has(tick(O[i]))));
  const risks = o => o.effects.filter(e => e.risk).length + o.rows.reduce((n, r) => n + r.effects.filter(e => e.risk).length, 0) + (o.error ? 1 : 0);
  function article(id) {
    const o = O[id];
    const on = opened.has(id);
    const first = [...o.effects, ...o.rows.flatMap(r => r.effects)].find(e => e.risk)?.text;
    const names = o.rows.map(r => r.name).filter(n => n !== 'class declaration');
    const brief = o.error ? 'could not be read' : o.quiet ? o.quietText || 'no change in content' : first ?? (names.length ? '' : o.about[0] ?? '') + names.slice(0, 6).join(', ') + (names.length > 6 ? ' and ' + (names.length - 6) + ' more' : '');
    const n = risks(o);
    return '<article data-id="' + id + '" class="' + (on ? '' : 'shut') + '"><header><button class="hd" data-open="' + id + '" aria-expanded="' + on + '"><span class="ty">' + esc(o.isTest && o.type === 'AxClass' ? 'Test class' : o.typeName) + '</span> <b>' + name(o.name) + '</b> <span class="s-' + o.status + '">' + STATUS[o.status] + '</span><span class="brief">' + (n ? '<b class="mark" title="' + count(n, 'thing') + ' to check">!</b> ' : '') + esc(brief) + '</span></button>'
      + link('GitHub diff', o.anchor) + '<label><input type="checkbox" data-done="' + id + '"' + (read.has(tick(o)) ? ' checked' : '') + '>Reviewed</label></header><div class="bd">' + (on ? body(id) : '') + '</div></article>';
  }

  // ---------- the page ----------
  function missing(ids) {
    const by = new Map();
    for (const i of ids) for (const m of O[i].missing) by.set(m.what, [...(by.get(m.what) ?? []), [i, m.name]]);
    const list = l => l.map(([i, n]) => go(i, n)).join(', ');
    const lines = [...by].map(([what, l]) => { const u = [...new Map(l.map(x => [x[1], x])).values()]; return '<li>' + esc(what) + ' ' + list(u.slice(0, NAMES)) + (u.length > NAMES ? '<details><summary>and ' + (u.length - NAMES) + ' more</summary>' + list(u.slice(NAMES)) + '</details>' : '') + '</li>'; });
    return lines.length ? '<section class="none"><h3>Not found</h3><ul>' + lines.join('') + '</ul></section>' : '';
  }
  function group(g, i) {
    const commits = g.commits.length ? '<details><summary>Commits (' + g.commits.length + ')</summary><ul>' + g.commits.slice(0, 50).map(c => '<li>' + esc(c.subject) + '</li>').join('') + (g.commits.length > 50 ? '<li>and ' + (g.commits.length - 50) + ' more</li>' : '') + '</ul></details>' : '';
    const all = !small && g.ids.length <= 150 ? '<button class="go" data-all="' + i + '">Open all</button>' : '';
    return '<section data-group="' + i + '"><h2>' + esc(g.name) + ' <small>' + count(g.ids.length, 'object') + '</small> ' + all + '</h2>' + (groups.length > 1 ? commits : '') + g.ids.map(article).join('') + missing(g.ids) + '</section>';
  }
  function labels() {
    if (!DATA.labels.length && !DATA.translations.length) return '';
    const words = [['add', 'new'], ['mod', 'changed'], ['del', 'removed']].map(([op, w]) => [DATA.labels.filter(l => l.op === op).length, w]).filter(x => x[0]).map(x => x.join(' ')).join(', ');
    const lost = DATA.labels.filter(l => l.stillUsed);
    const line = l => '<div class="row"><div class="nm"><b>' + name(l.id) + '</b></div><div class="tx"><p>' + [word(l.op), (l.op === 'mod' ? '<del>' + esc(l.before) + '</del> ' : '') + esc(l.after ?? l.before)].filter(Boolean).join(' ') + '</p>' + (l.stillUsed ? '<p class="risk"><b>!</b> Removed, but still used in the code</p>' : '') + (l.usedBy.length ? '<p class="fact"><span>Used by</span> ' + l.usedBy.slice(0, 4).map(p => go(byPath.get(p), O[byPath.get(p)].name)).join(', ') + (l.usedBy.length > 4 ? ' and ' + (l.usedBy.length - 4) + ' more' : '') + '</p>' : '') + '</div></div>';
    const rest = DATA.labels.filter(l => !l.stillUsed);
    return '<section id="labels"><h2>Labels <small>' + words + '</small></h2>' + lost.map(line).join('') + (rest.length ? '<details' + (rest.length <= 8 ? ' open' : '') + '><summary>Label texts</summary>' + rest.map(line).join('') + '</details>' : '')
      + DATA.translations.map(t => '<p class="q">' + esc(t.file) + ' ' + esc(t.lang) + ': ' + count(t.count, 'label') + ' changed</p>').join('') + '</section>';
  }
  function others() {
    const files = DATA.otherFiles;
    return files.length ? '<section id="other"><details><summary>Other files (' + files.length + ')</summary><ul>' + files.map(f => '<li><span class="s-' + f.status + '">' + STATUS[f.status] + '</span> ' + (link(esc(f.path), f.anchor) || esc(f.path)) + (f.read ? ' <span class="q">listed under Labels</span>' : '') + '</li>').join('') + '</ul></details></section>' : '';
  }
  const done = g => g.ids.filter(i => read.has(tick(O[i]))).length;
  const nav = () => groups.map((g, i) => '<button data-jump="' + i + '"><b>' + esc(g.name) + '</b><span>' + (done(g) ? done(g) + ' of ' + g.ids.length + ' reviewed' : count(g.ids.length, 'object')) + '</span></button>').join('');
  const side = groups.length > 1 || !small;
  root.innerHTML = (DATA.notes ?? []).map(n => '<p class="note">' + esc(n) + '</p>').join('') + '<div class="app' + (side ? ' wide' : '') + '">'
    + (side ? '<nav aria-label="Projects"><input type="search" id="find" placeholder="Find an object" aria-label="Find an object"><div id="list">' + nav() + '</div></nav>' : '')
    + '<div id="page">' + groups.map(group).join('') + '<p id="nothing" class="q" hidden>No changed object has that name.</p>' + labels() + others() + '</div></div>';

  // ---------- behaviour ----------
  const $ = q => root.querySelector(q);
  const cardOf = id => $('article[data-id="' + id + '"]');
  function toggle(id, on) {
    const a = cardOf(id);
    if (on) { opened.add(id); const b = a.querySelector('.bd'); if (!b.innerHTML) b.innerHTML = body(id); } else opened.delete(id);
    a.classList.toggle('shut', !on);
    a.querySelector('[data-open]').setAttribute('aria-expanded', on);
  }
  function search(text) {
    if (!$('#find')) return;
    if ($('#find').value !== text) $('#find').value = text;
    const want = text.trim().toLowerCase();
    let hits = 0;
    root.querySelectorAll('section[data-group]').forEach(s => {
      let any = 0;
      s.querySelectorAll('article').forEach(a => { const hit = O[a.dataset.id].name.toLowerCase().includes(want); a.hidden = !hit; any += hit; });
      s.hidden = !any;
      hits += any;
    });
    root.querySelectorAll('.none,#labels,#other').forEach(e => { e.hidden = !!want; });
    $('#nothing').hidden = hits > 0;
  }
  function toObject(id) {
    if (cardOf(id).hidden) search('');
    toggle(id, true);
    cardOf(id).scrollIntoView();
  }

  root.addEventListener('click', e => {
    const t = e.target.closest('[data-go],[data-open],[data-code],[data-all],[data-jump]');
    if (!t) return;
    const d = t.dataset;
    if (d.go) toObject(Number(d.go));
    else if (d.open) toggle(Number(d.open), !opened.has(Number(d.open)));
    else if (d.all) groups[d.all].ids.forEach(i => toggle(i, true));
    else if (d.jump) { search(''); $('section[data-group="' + d.jump + '"]').scrollIntoView(); } else {
      const box = t.closest('.row').querySelector('.x');
      const on = !box.innerHTML;
      const [id, n] = d.code.split(':').map(Number);
      box.innerHTML = on ? pre(O[id].rows[n].code) : '';
      t.setAttribute('aria-expanded', on);
    }
  });
  root.addEventListener('change', e => {
    if (e.target.dataset?.done === undefined) return;
    const id = Number(e.target.dataset.done);
    if (e.target.checked) read.add(tick(O[id])); else read.delete(tick(O[id]));
    save();
    toggle(id, !e.target.checked);
    if ($('#list')) $('#list').innerHTML = nav();
  });
  $('#find')?.addEventListener('input', e => search(e.target.value));

  return {
    // Opens the place of one file, given GitHub's ID for it. Returns false when it is not in this review.
    showFile(anchor) {
      const id = O.findIndex(o => o.anchor === anchor);
      if (id >= 0) toObject(id);
      else if (DATA.otherFiles.some(f => f.anchor === anchor)) { search(''); const s = $('#other'); s.querySelector('details').open = true; s.scrollIntoView(); } else return false;
      return true;
    },
    // Remembers one link, and finds it again later, also after a reload.
    place(a) {
      const id = a.closest('article')?.dataset.id;
      return { id, hash: a.hash, nth: [...(id ? cardOf(id) : root).querySelectorAll('a')].filter(x => x.hash === a.hash).indexOf(a) };
    },
    find(place) {
      if (place.id !== undefined && !cardOf(place.id)) return null;
      if (place.id !== undefined) { if (cardOf(place.id).hidden) search(''); toggle(Number(place.id), true); }
      const a = [...(place.id === undefined ? root : cardOf(place.id)).querySelectorAll('a')].filter(x => x.hash === place.hash)[place.nth];
      for (let e = a?.parentElement; e && e !== root; e = e.parentElement) if (e.tagName === 'DETAILS') e.open = true;
      return a ?? null;
    },
  };
}
