// Compares two versions of a D365 object by name, not by position in the file.
import { keyOf, isLeaf, isEmpty } from './xml.js';
import { editKind } from './xpp.js';

// Lists where position has a meaning. A move here is a real change; anywhere else it is noise.
const ORDER_MATTERS = {
  AxEnumValue: 'Enum value order',
  AxTableIndexField: 'Index field order',
  AxTableFieldGroupField: 'Field order in group',
  AxFormControl: 'Control order',
};

const isCode = node => node.tag === 'Source' || node.tag === 'Declaration';

function pairUp(node, name) {
  const map = new Map();
  for (const c of node.children) {
    const base = name(c);
    let key = base;
    for (let i = 2; map.has(key); i++) key = `${base}#${i}`;
    map.set(key, c);
  }
  return map;
}

// Returns a flat list of changes:
//   { kind: 'code' | 'comment' | 'spacing' | 'prop' | 'node' | 'order' | 'moved',
//     op: 'add' | 'del' | 'mod', path: [{ tag, key }], tag, before, after, node, line, oldLine }
export function compare(before, after) {
  const changes = [];
  walk(before, after, []);
  return changes;

  function walk(a, b, path) {
    const add = change => changes.push({ op: 'mod', path, line: b.line, oldLine: a.line, ...change });

    if (isCode(b)) {
      const kind = editKind(a.text, b.text);
      if (kind !== 'same') add({ kind, tag: b.tag, before: a, after: b });
      return;
    }
    for (const name of new Set([...Object.keys(a.attrs), ...Object.keys(b.attrs)])) {
      if (a.attrs[name] !== b.attrs[name]) {
        add({ kind: 'prop', tag: name === 'i:type' ? 'Type' : name, before: a.attrs[name], after: b.attrs[name] });
      }
    }
    if (isLeaf(a) && isLeaf(b)) {
      if (a.text.trim() !== b.text.trim()) add({ kind: 'prop', tag: b.tag, before: a.text.trim() || undefined, after: b.text.trim() || undefined });
      return;
    }

    const named = n => n.children.every(c => keyOf(c) !== undefined);
    if (named(a) && named(b)) walkNamed(a, b, path, add);
    else walkProperties(a, b, path, add);
  }

  function walkNamed(a, b, path, add) {
    const name = c => `${c.tag}|${keyOf(c)}`;
    const old = pairUp(a, name);
    const now = pairUp(b, name);
    const step = n => [...path, { tag: n.tag, key: keyOf(n) }];
    for (const [key, node] of old) if (!now.has(key)) add({ kind: 'node', op: 'del', path: step(node), tag: node.tag, node, oldLine: node.line });
    for (const [key, node] of now) {
      if (old.has(key)) walk(old.get(key), node, step(node));
      else add({ kind: 'node', op: 'add', path: step(node), tag: node.tag, node, line: node.line });
    }
    const wasOrder = [...old.keys()].filter(k => now.has(k));
    const isOrder = [...now.keys()].filter(k => old.has(k));
    if (wasOrder.some((k, i) => k !== isOrder[i])) {
      const meaning = ORDER_MATTERS[b.children[0].tag];
      const list = keys => keys.map(k => k.slice(k.indexOf('|') + 1)).join(', ');
      add({ kind: meaning ? 'order' : 'moved', tag: meaning ?? b.tag, before: list(wasOrder), after: list(isOrder) });
    }
  }

  function walkProperties(a, b, path, add) {
    const old = pairUp(a, c => c.tag);
    const now = pairUp(b, c => c.tag);
    for (const [key, node] of old) if (!now.has(key) && !isEmpty(node)) addWhole(node, 'del');
    for (const [key, node] of now) {
      if (!old.has(key)) { if (!isEmpty(node)) addWhole(node, 'add'); continue; }
      walk(old.get(key), node, isLeaf(node) && isLeaf(old.get(key)) ? path : [...path, { tag: node.tag }]);
    }
    function addWhole(node, op) {
      // A list that is new as a whole was empty before, so each item in it counts by name.
      if (node.children.length && node.children.every(c => keyOf(c) !== undefined)) {
        const none = { ...node, children: [], text: '' };
        walk(op === 'add' ? none : node, op === 'add' ? node : none, [...path, { tag: node.tag }]);
        return;
      }
      const text = node.text.trim();
      const place = op === 'add' ? { line: node.line } : { oldLine: node.line };
      if (isLeaf(node) && !isCode(node)) add({ kind: 'prop', tag: node.tag, before: op === 'del' ? text : undefined, after: op === 'add' ? text : undefined, ...place });
      else add({ kind: 'node', op, path: [...path, { tag: node.tag, key: keyOf(node) }], tag: node.tag, node, ...place });
    }
  }
}
