// Puts the pieces together: a source of files + two versions in, review data out.
// The source is a local clone (src/git.js) or a pull request on GitHub (extension/pull.js).
import { parseXml, allText } from './xml.js';
import { describe, wordsIn, labelsIn } from './describe.js';
import { parseLabels, labelFileInfo, compareLabels } from './labels.js';
import { groupObjects } from './group.js';
import { toObject, pacer } from './links.js';
import { buildOutline } from './outline.js';
import { objectAt } from './files.js';

export async function buildReview(clone, base, head, { lang = 'en-US' } = {}) {
  const files = clone.changedFiles(base, head);
  const atHead = clone.listFiles(head);
  const atBase = clone.listFiles(base);

  // Read all needed files in one go.
  const wanted = [];
  const changed = files.map(f => ({ ...f, object: objectAt(f.path), label: labelFileInfo(f.path) }));
  for (const f of changed) if (f.object || f.label) wanted.push(f.before, f.after);
  const labelFiles = [...atHead].filter(([p]) => labelFileInfo(p)?.lang.toLowerCase() === lang.toLowerCase());
  const projectFiles = [...atBase, ...atHead].filter(([p]) => p.endsWith('.rnrproj'));
  for (const [, id] of [...labelFiles, ...projectFiles]) wanted.push(id);
  // Unchanged objects show where a change is stored, used and started from, and who has access.
  const everyObject = [...atHead].map(([path, id]) => ({ path, id, ...objectAt(path) })).filter(f => f.type);
  for (const f of everyObject) if (f.type !== 'AxReport') wanted.push(f.id);
  const content = await clone.readFiles(wanted);

  // Lookups that rules and the page need.
  const labels = new Map();
  const labelPrefixes = new Set();
  for (const [path, id] of labelFiles) {
    const { file } = labelFileInfo(path);
    labelPrefixes.add(file.toLowerCase());
    for (const [key, l] of parseLabels(content.get(id) ?? '')) labels.set(`@${file}:${key}`.toLowerCase(), l.text);
  }
  const projects = new Map();
  for (const [path, id] of projectFiles) {
    const project = path.split('/').pop().replace(/\.rnrproj$/, '');
    for (const [, type, name] of (content.get(id) ?? '').matchAll(/<Content\s+Include="(Ax\w+)\\([^"]+)"/g)) {
      const key = `${type}/${name.replace(/\.xml$/i, '')}`.toLowerCase();
      projects.set(key, (projects.get(key) ?? new Set()).add(project));
    }
  }
  const newModels = new Set(files.filter(f => f.status === 'A').map(f => /(?:^|\/)Descriptor\/([^/]+)\.xml$/.exec(f.path)?.[1]).filter(Boolean));
  const isMissingLabel = id => labelPrefixes.has(id.slice(1).split(':')[0].toLowerCase()) && !labels.has(id.toLowerCase());

  // Objects.
  const objects = [];
  const now = new Map(); // path -> XML after the change
  const old = new Map(); // path -> object before the change
  const rest = pacer();
  for (const f of changed.filter(f => f.object)) {
    await rest();
    let item;
    let xml;
    try {
      if ([f.before, f.after].some(id => id && !content.has(id))) throw new Error('its content is not available as text');
      const before = f.before && parseXml(content.get(f.before));
      const after = f.after && parseXml(content.get(f.after));
      xml = after || before;
      item = describe({ ...f.object, path: f.path, status: f.status, before, after });
      item.labels = labelsIn(xml);
      if (after) now.set(f.path, after);
      if (before) old.set(f.path, toObject({ path: f.path, ...f.object }, before));
    } catch (e) {
      // Never drop a file: show it, with the reason it could not be read.
      item = describe({ ...f.object, path: f.path, status: f.status, before: null, after: { tag: f.object.type, attrs: {}, children: [], text: '' } });
      item.labels = new Set();
      item.error = `This file could not be read (${e.message}). Review it in GitHub.`;
    }
    Object.assign(item, { model: f.object.model, version: f.after ?? 'deleted', text: xml ? allText(xml) : '', words: xml ? wordsIn(xml) : new Set() });
    objects.push(item);
  }
  // Which Visual Studio project each object belongs to.
  const placed = groupObjects(objects, projects, newModels);
  objects.forEach((o, i) => Object.assign(o, { change: placed[i].name }));
  const commits = clone.commits(base, head);
  const changes = [...new Set(placed.map(p => p.name))].map(name => {
    const own = objects.filter(o => o.change === name);
    const paths = own.map(o => o.path);
    return { name, size: own.length, commits: commits.filter(c => paths.some(p => c.files.has(p))).map(c => ({ id: c.id, subject: c.subject })) };
  }).sort((a, b) => b.size - a.size || a.name.localeCompare(b.name));

  // Labels.
  const labelUsers = new Map(); // label id -> indexes of objects that show it
  objects.forEach((o, i) => new Set([...o.labels].map(l => l.toLowerCase())).forEach(l => labelUsers.set(l, (labelUsers.get(l) ?? []).concat(i))));
  const labelRows = [];
  const translations = [];
  for (const f of changed.filter(f => f.label)) {
    const rows = compareLabels(content.get(f.before) ?? '', content.get(f.after) ?? '');
    if (f.label.lang.toLowerCase() !== lang.toLowerCase()) { translations.push({ lang: f.label.lang, file: f.label.file, count: rows.length }); continue; }
    for (const r of rows) {
      const id = `@${f.label.file}:${r.id}`;
      const users = [...new Set((labelUsers.get(id.toLowerCase()) ?? []).map(i => objects[i].path))].sort();
      labelRows.push({ ...r, id, usedBy: users, stillUsed: r.op === 'del' && clone.contains(head, id) });
    }
  }

  // A file that could not be read is left out of the links, but still shown.
  const broken = new Set(objects.filter(o => o.error).map(o => o.path));
  objects.sort((a, b) => a.path < b.path ? -1 : 1);
  const outline = await buildOutline({
    files: everyObject.filter(f => !broken.has(f.path)).map(f => ({ ...f, xml: now.get(f.path) })),
    textOf: f => content.get(f.id) ?? '',
    items: objects,
    old,
    labelText: id => labels.get(id.toLowerCase()),
    isMissingLabel,
    whole: clone.whole ?? true, // false when only the pull request itself could be read
  });
  const anchors = new Map(await Promise.all(changed.map(async f => [f.path, await anchor(f.path)])));
  return {
    files: files.length,
    ...clone.lineCounts(base, head),
    changes,
    whole: clone.whole ?? true,
    objects: objects.map((o, i) => ({
      type: o.type, typeName: o.typeName, name: o.name, path: o.path, status: o.status, isTest: o.isTest, error: o.error, change: o.change,
      version: o.version, anchor: anchors.get(o.path), quietText: quietText(o.quiet), ...outline[i],
    })),
    labels: labelRows,
    translations,
    otherFiles: changed.filter(f => !f.object).map(f => ({ path: f.path, status: f.status, anchor: anchors.get(f.path), read: !!f.label })),
  };
}

function quietText({ comments, spacing, moved }) {
  return [comments.length && `only comments changed in ${comments.join(', ')}`, spacing && `only spacing changed in ${spacing} ${spacing === 1 ? 'method' : 'methods'}`, moved && `${moved} ${moved === 1 ? 'list' : 'lists'} reordered, with no effect`].filter(Boolean).join('; ');
}

// GitHub names each file's place on the Files changed page after the SHA-256 of its path.
async function anchor(path) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(path));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}
