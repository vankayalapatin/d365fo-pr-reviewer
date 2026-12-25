// Rebuilds both versions of every changed file from what GitHub shows a signed-in reader:
// the plain diff, plus the new version of edited files. Each rebuilt file is checked against
// the ID Git gave it, so a wrong version is never reviewed by mistake.
import { labelFileInfo } from './shared/labels.js';
import { objectAt, isProject, isUseful } from './shared/files.js';

const AT_ONCE = 12;
const MAX_PROJECTS = 200;

// ---------- the diff ----------

const linesOf = text => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

// Git writes unusual names as "a/caf\303\251.xml".
function plainName(name) {
  if (!name.startsWith('"')) return name.replace(/\t$/, '');
  const bytes = [];
  const inner = name.slice(1, name.lastIndexOf('"'));
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] !== '\\') { bytes.push(...new TextEncoder().encode(inner[i])); continue; }
    const octal = /^[0-7]{3}/.exec(inner.slice(i + 1));
    if (octal) { bytes.push(parseInt(octal[0], 8)); i += 3; } else { bytes.push(({ n: 10, t: 9, r: 13 })[inner[i + 1]] ?? inner.charCodeAt(i + 1)); i++; }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

// "diff --git a/x b/x": the only place the name appears when a file has no text changes.
function nameInHeader(rest) {
  if (rest.startsWith('"')) return plainName(/^"(?:[^"\\]|\\.)*"/.exec(rest)[0]).slice(2);
  return rest.slice(2, 2 + (rest.length - 5) / 2);
}

// [{ path, oldPath, status, oldId, newId, hunks: [{ newStart, newCount, lines: [op + text] }] }]
export function parseDiff(text) {
  const files = [];
  let file;
  let hunk;
  let oldLeft = 0;
  let newLeft = 0;
  for (let at = 0; at < text.length;) {
    let end = text.indexOf('\n', at);
    if (end < 0) end = text.length;
    const line = text.slice(at, end);
    at = end + 1;
    if (oldLeft > 0 || newLeft > 0) {
      const op = line[0] ?? ' ';
      if (op === '\\') { hunk.lines[hunk.lines.length - 1] = hunk.lines.at(-1).slice(0, -1); continue; }
      if (op !== '+') oldLeft--;
      if (op !== '-') newLeft--;
      hunk.lines.push(`${op}${line.slice(1)}\n`);
      if (op === '+') file.added++;
      if (op === '-') file.removed++;
    } else if (line.startsWith('diff --git ')) {
      const path = nameInHeader(line.slice(11));
      files.push(file = { path, oldPath: path, status: 'M', oldId: null, newId: null, hunks: [], added: 0, removed: 0 });
      hunk = null;
    } else if (!file) {
      throw new Error('GitHub did not send a diff');
    } else if (line[0] === '\\') {
      if (hunk) hunk.lines[hunk.lines.length - 1] = hunk.lines.at(-1).slice(0, -1);
    } else if (line.startsWith('@@ ')) {
      const m = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      oldLeft = Number(m[1] ?? 1);
      newLeft = Number(m[3] ?? 1);
      file.hunks.push(hunk = { newStart: Number(m[2]), newCount: newLeft, lines: [] });
    } else if (hunk) continue;
    else if (line.startsWith('new file mode')) file.status = 'A';
    else if (line.startsWith('deleted file mode')) file.status = 'D';
    else if (line.startsWith('rename from ')) { file.oldPath = plainName(line.slice(12)); file.status = 'R'; } else if (line.startsWith('rename to ')) file.path = plainName(line.slice(10));
    else if (line.startsWith('--- ') && line !== '--- /dev/null') file.oldPath = plainName(line.slice(4)).slice(2);
    else if (line.startsWith('+++ ') && line !== '+++ /dev/null') file.path = plainName(line.slice(4)).slice(2);
    else if (line.startsWith('index ')) [, file.oldId, file.newId] = /^index (\w+)\.\.(\w+)/.exec(line);
  }
  if (oldLeft > 0 || newLeft > 0) throw new Error('The diff from GitHub was cut off');
  return files;
}

const side = (file, skip) => file.hunks.flatMap(h => h.lines.filter(l => l[0] !== skip).map(l => l.slice(1))).join('');

// The old version is the new version with the diff applied backwards.
export function undoDiff(after, hunks) {
  const now = linesOf(after);
  const out = [];
  let at = 0;
  for (const h of hunks) {
    const start = h.newCount ? h.newStart - 1 : h.newStart;
    for (; at < start; at++) out.push(now[at]);
    for (const l of h.lines) {
      if (l[0] !== '-' && now[at++] !== l.slice(1)) throw new Error('The diff does not fit this version of the file');
      if (l[0] !== '+') out.push(l.slice(1));
    }
  }
  for (; at < now.length; at++) out.push(now[at]);
  return out.join('');
}

// Git's own ID for a file's content; the diff holds the first characters of it.
export async function hasId(text, id) {
  const body = new TextEncoder().encode(text);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', all)), b => b.toString(16).padStart(2, '0')).join('');
  return !!id && hash.startsWith(id);
}

// ---------- the pull request ----------

const isWanted = path => !!objectAt(path) || !!labelFileInfo(path) || isProject(path);

async function inParallel(items, work) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}

// getDiff() returns the diff text. getRepo(commit) returns Map(path -> text) of every file isUseful() names,
// in one download; without it only the changed files are read. getText(path under the repo, { json }) returns text, or null when it is not there.
// Returns a source for buildReview, plus notes on anything that could not be read.
export async function openPull({ number, getDiff, getText, getRepo, onProgress = () => {} }) {
  onProgress('Downloading the changes');
  const files = parseDiff(await getDiff());
  const content = new Map();
  const notes = [];
  const oldKey = f => `${f.oldId}:${f.oldPath}`;
  const newKey = f => `${f.newId}:${f.path}`;

  // Added and deleted files are complete in the diff.
  const edited = [];
  for (const f of files.filter(f => isWanted(f.path) || isWanted(f.oldPath))) {
    if (f.status === 'A' && (f.hunks.length || isEmptyId(f.newId))) content.set(newKey(f), side(f, '-'));
    else if (f.status === 'D' && (f.hunks.length || isEmptyId(f.oldId))) content.set(oldKey(f), side(f, '+'));
    else if (f.status === 'M' || f.status === 'R') edited.push(f);
  }

  let whole = null;
  const raw = (commit, path) => getText(`raw/${commit}/${path.split('/').map(encodeURIComponent).join('/')}`);
  const load = async (f, commit) => {
    // The download may differ in line ends from what Git stores, so its ID decides if it can be used.
    const local = whole?.get(f.path);
    const after = local !== undefined && (!f.newId || await hasId(local, f.newId)) ? local : await raw(commit, f.path);
    if (after === null) return false;
    if (f.newId && !await hasId(after, f.newId)) return false;
    const before = undoDiff(after, f.hunks);
    if (f.oldId && !await hasId(before, f.oldId)) return false;
    f.newId ??= 'same';
    f.oldId ??= 'same';
    content.set(newKey(f), after);
    content.set(oldKey(f), before);
    return true;
  };

  const probe = edited.find(f => f.newId && f.hunks.length);
  const commit = await findHead(number, getText, probe && (c => load(probe, c).catch(() => false)));
  if (!commit) {
    if (edited.length) throw new Error('The latest version of this pull request could not be found. Reload the page and try again');
    notes.push('The rest of the repo could not be read, so only labels and projects in this pull request were used.');
  }
  if (commit && getRepo) {
    onProgress('Reading the repo');
    try { whole = await getRepo(commit, onProgress); } catch (e) {
      notes.push(`The rest of the repo could not be read (${e.message}), so links only cover objects in this pull request, and “not found” leaves out menus, privileges and tests.`);
    }
  }
  let done = 0;
  const failed = [];
  await inParallel(edited.filter(f => f !== probe), async f => {
    if (!await load(f, commit).catch(() => false)) failed.push(f.path);
    onProgress(`Reading edited files: ${++done} of ${edited.length}`);
  });
  if (failed.length) notes.push(`${failed.length} edited ${failed.length === 1 ? 'file' : 'files'} could not be read. ${failed.length === 1 ? 'It is' : 'They are'} marked below; review ${failed.length === 1 ? 'it' : 'them'} in the GitHub diff.`);

  // The rest of the repo: which project lists what, and the label text the changes use.
  const changedNow = new Map(files.filter(f => f.status !== 'D').map(f => [f.path, f]));
  const atHead = new Map([...changedNow].filter(([p]) => isWanted(p)).map(([p, f]) => [p, newKey(f)]));
  const atBase = new Map(files.filter(f => f.status !== 'A' && isProject(f.oldPath)).map(f => [f.oldPath, oldKey(f)]));
  for (const [p, text] of whole ?? []) if (!changedNow.has(p) && isUseful(p)) {
    content.set(`head:${p}`, text);
    atHead.set(p, `head:${p}`);
    if (isProject(p)) atBase.set(p, `head:${p}`);
  }
  if (commit && !whole) {
    onProgress('Reading projects and labels');
    let paths = null;
    try { paths = JSON.parse(await getText(`tree-list/${commit}`, { json: true })).paths; } catch { /* noted below */ }
    if (!Array.isArray(paths)) {
      notes.push('The list of files in the repo could not be read, so only labels and projects in this pull request were used.');
    } else {
      const used = new Set();
      for (const text of content.values()) for (const [, file] of text.matchAll(/@(\w+):\w/g)) used.add(file.toLowerCase());
      const projects = paths.filter(p => p.endsWith('.rnrproj') && !changedNow.has(p));
      if (projects.length > MAX_PROJECTS) notes.push(`The repo has ${projects.length} other projects; the first ${MAX_PROJECTS} were read.`);
      const extra = [...projects.slice(0, MAX_PROJECTS), ...paths.filter(p => !changedNow.has(p) && labelFileInfo(p)?.lang === 'en-US' && used.has(labelFileInfo(p).file.toLowerCase()))];
      let missed = 0;
      await inParallel(extra, async p => {
        const text = await raw(commit, p).catch(() => null);
        if (text === null) { missed++; return; }
        content.set(`head:${p}`, text);
        atHead.set(p, `head:${p}`);
        if (p.endsWith('.rnrproj')) atBase.set(p, `head:${p}`);
      });
      if (missed) notes.push(`${missed} project or label ${missed === 1 ? 'file' : 'files'} could not be read, so some groups or label text may be missing.`);
    }
  }
  onProgress('Comparing');

  const total = key => files.reduce((n, f) => n + f[key], 0);
  return {
    notes,
    head: commit,
    whole: !!whole,
    // A renamed object is a deleted one plus a new one, as in the command.
    changedFiles: () => files.flatMap(f => f.status === 'R'
      ? [{ path: f.oldPath, status: 'D', before: oldKey(f), after: null }, { path: f.path, status: 'A', before: null, after: newKey(f) }]
      : [{ path: f.path, status: f.status, before: f.status === 'A' ? null : oldKey(f), after: f.status === 'D' ? null : newKey(f) }]),
    listFiles: which => which === 'head' ? atHead : atBase,
    readFiles: () => content,
    commits: () => [], // GitHub has its own Commits tab
    lineCounts: () => ({ added: total('added'), removed: total('removed') }),
    contains: (which, id) => {
      const word = new RegExp(`${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
      return [...atHead].some(([p, key]) => objectAt(p) && word.test(content.get(key) ?? ''));
    },
  };
}

const isEmptyId = id => !!id && 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391'.startsWith(id);

// The newest commit. GitHub lists commits on a page and in the patch; the one whose files
// match the diff is the right one.
async function findHead(number, getText, fits) {
  const tried = new Set();
  const attempt = async list => {
    for (const id of list) {
      if (tried.has(id) || tried.size >= 12) continue;
      tried.add(id);
      if (!fits || await fits(id)) return id;
    }
    return null;
  };
  const page = await getText(`pull/${number}/commits`).catch(() => null) ?? '';
  const linked = [...page.matchAll(/\/commits\/([0-9a-f]{40})\b/g)].map(m => m[1]).reverse();
  const named = [...page.matchAll(/(?:head|end)\w*(?:oid|sha)\W+([0-9a-f]{40})\b/gi)].map(m => m[1]);
  return await attempt([...new Set([...named, ...linked])])
    ?? await attempt([...new Set([...page.matchAll(/\b[0-9a-f]{40}\b/g)].map(m => m[0]).reverse())]);
}
