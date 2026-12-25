// Decides which "change" each object belongs to.
//   1. A brand new model with many objects is one change.
//   2. The Visual Studio project that lists the object.
//   3. What the object refers to, when projects do not help.

const SPLIT_OVER = 15;       // only split a catch-all project when it holds more changed objects than this
const CATCH_ALL = 0.8;       // a project listing this share of everything is a catch-all
const TOO_BIG = 150;         // no single change should be larger than this
const NEW_MODEL_MIN = 100;

const extensionTarget = o => {
  if (/Extension$/.test(o.type)) return o.name.replace(/\..*$/, '');
  return /ExtensionOf\s*\(\s*\w+\s*\(\s*(\w+)/i.exec(o.text)?.[1];
};

// Which changed objects mention which others.
export function findReferences(objects) {
  const byName = new Map();
  objects.forEach((o, i) => {
    const key = o.name.toLowerCase();
    if (!key.includes('.')) byName.set(key, [...(byName.get(key) ?? []), i]);
  });
  return objects.map((o, i) => {
    const hits = new Set();
    for (const word of o.words) for (const j of byName.get(word.toLowerCase()) ?? []) if (j !== i) hits.add(j);
    return hits;
  });
}

function connections(objects, refs) {
  const links = objects.map(() => new Map());
  const link = (i, j, w) => {
    links[i].set(j, (links[i].get(j) ?? 0) + w);
    links[j].set(i, (links[j].get(i) ?? 0) + w);
  };
  const usedBy = objects.map(() => 0);
  refs.forEach(set => set.forEach(j => usedBy[j]++));
  // Something used everywhere says little about where its users belong.
  refs.forEach((set, i) => set.forEach(j => link(i, j, 1 / Math.log2(2 + usedBy[j]))));
  const targets = new Map();
  objects.forEach((o, i) => {
    const t = extensionTarget(o)?.toLowerCase();
    if (t) targets.set(t, [...(targets.get(t) ?? []), i]);
  });
  for (const list of targets.values()) for (let k = 1; k < list.length; k++) link(list[0], list[k], 0.5);
  return links;
}

// Louvain clustering: objects with more links between them than expected end up together.
function cluster(links) {
  const own = links.map((_, i) => i);
  const weight = links.map(m => [...m.values()].reduce((a, b) => a + b, 0));
  const total = weight.reduce((a, b) => a + b, 0) || 1;
  const sum = [...weight];
  for (let moved = true, round = 0; moved && round < 50; round++) {
    moved = false;
    for (let i = 0; i < links.length; i++) {
      const near = new Map();
      for (const [j, w] of links[i]) if (j !== i) near.set(own[j], (near.get(own[j]) ?? 0) + w);
      sum[own[i]] -= weight[i];
      let best = own[i];
      let gain = (near.get(best) ?? 0) - (sum[best] * weight[i]) / total;
      for (const [c, w] of near) {
        const g = w - (sum[c] * weight[i]) / total;
        if (g > gain + 1e-9) { gain = g; best = c; }
      }
      sum[best] += weight[i];
      if (best !== own[i]) { own[i] = best; moved = true; }
    }
  }
  const ids = [...new Set(own)];
  if (ids.length === links.length) return own;
  const index = new Map(ids.map((c, i) => [c, i]));
  const merged = ids.map(() => new Map());
  links.forEach((m, i) => m.forEach((w, j) => {
    const a = index.get(own[i]);
    const b = index.get(own[j]);
    merged[a].set(b, (merged[a].get(b) ?? 0) + w);
  }));
  const upper = cluster(merged);
  return own.map(c => upper[index.get(c)]);
}

// "D365FinanceToolbox_BatchAlerts" -> "Batch Alerts", but "Proj001" stays "Proj001".
export function projectNames(names) {
  let prefix = names[0] ?? '';
  for (const n of names) while (!n.startsWith(prefix)) prefix = prefix.slice(0, -1);
  return new Map(names.map(n => {
    const rest = n.slice(prefix.length);
    const cut = names.length > 1 && rest && (/^[_\-. ]/.test(rest) || /[_\-. ]$/.test(prefix) || (names.includes(prefix) && /^[A-Z]/.test(rest)));
    return [n, cut ? rest.replace(/[_\-. ]+/g, ' ').trim().replace(/([a-z])([A-Z])/g, '$1 $2') : n];
  }));
}

// objects: [{ type, name, model, text, words }]; projects: Map('axclass/name' -> Set of project names)
// Returns [{ name, how }] in the same order.
export function groupObjects(objects, projects, newModels, refs = findReferences(objects)) {
  const size = new Map();
  for (const set of projects.values()) for (const p of set) size.set(p, (size.get(p) ?? 0) + 1);
  const listed = [...size.values()].reduce((a, b) => a + b, 0);
  const pretty = projectNames([...size.keys()]);
  const result = objects.map(o => {
    const model = newModels.has(o.model) && objects.filter(x => x.model === o.model).length >= NEW_MODEL_MIN;
    if (model) return { name: `New model: ${o.model}`, how: 'model' };
    const found = projects.get(`${o.type}/${o.name}`.toLowerCase());
    if (!found) return null;
    const project = [...found].sort((a, b) => size.get(a) - size.get(b) || a.localeCompare(b))[0];
    return { name: pretty.get(project), project, how: 'project' };
  });

  // Objects in no project join the change they are most connected to. Rounds, because a
  // new menu item may only lead to a new class, which in turn leads to a placed table.
  const links = connections(objects, refs);
  for (let joined = true; joined;) {
    joined = false;
    const placed = [...result];
    placed.forEach((r, i) => {
      if (r) return;
      const votes = new Map();
      for (const [j, w] of links[i]) if (placed[j]) votes.set(placed[j].name, { group: placed[j], w: (votes.get(placed[j].name)?.w ?? 0) + w });
      const best = [...votes.values()].sort((a, b) => b.w - a.w)[0];
      if (best) { result[i] = { ...best.group, how: 'references' }; joined = true; }
    });
  }
  result.forEach((r, i) => { result[i] = r ?? { name: 'Not in a project', how: 'none' }; });

  // A catch-all group is split into connected pieces.
  let clusters;
  for (const name of new Set(result.map(r => r.name))) {
    const members = result.map((r, i) => (r.name === name ? i : -1)).filter(i => i >= 0);
    const { project, how } = result[members[0]];
    const catchAll = how === 'none' || (project && size.get(project) / listed > CATCH_ALL);
    if (how === 'model' || !((catchAll && members.length > SPLIT_OVER) || members.length > TOO_BIG)) continue;
    clusters ??= cluster(links);
    const pieces = new Map();
    for (const i of members) pieces.set(clusters[i], [...(pieces.get(clusters[i]) ?? []), i]);
    const prefix = catchAll ? '' : `${name}: `;
    const taken = new Set();
    for (const list of pieces.values()) {
      const score = i => members.filter(j => refs[j].has(i)).length + (/^Ax(Table|Form)$/.test(objects[i].type) ? 1.5 : 0);
      const centre = objects[[...list].sort((a, b) => score(b) - score(a))[0]].name;
      let label = list.length < 3 ? `${prefix}Smaller items` : `${prefix}Around ${centre}`;
      if (list.length >= 3 && taken.has(label)) label += ` (${list.length})`;
      taken.add(label);
      list.forEach(i => { result[i] = { name: label, how: 'references' }; });
    }
  }
  return result.map(({ name, how }) => ({ name, how }));
}
