// Turns the raw before/after of one object into the rows a reviewer reads.
import { child, value, keyOf, isLeaf, allText } from './xml.js';
import { compare } from './compare.js';
import { toLines, lineDiff, onlyNearChanges } from './xpp.js';

const TYPE_NAMES = {
  AxTable: 'Table', AxTableExtension: 'Table extension', AxEdt: 'EDT', AxEdtExtension: 'EDT extension',
  AxEnum: 'Enum', AxEnumExtension: 'Enum extension', AxView: 'View', AxQuery: 'Query', AxMap: 'Map',
  AxDataEntityView: 'Data entity', AxDataEntityViewExtension: 'Data entity extension',
  AxForm: 'Form', AxFormExtension: 'Form extension', AxMenu: 'Menu', AxMenuExtension: 'Menu extension',
  AxMenuItemDisplay: 'Display menu item', AxMenuItemAction: 'Action menu item', AxMenuItemOutput: 'Output menu item',
  AxClass: 'Class', AxReport: 'Report', AxTile: 'Tile',
  AxSecurityPrivilege: 'Privilege', AxSecurityDuty: 'Duty', AxSecurityRole: 'Role',
  AxSecurityDutyExtension: 'Duty extension', AxSecurityRoleExtension: 'Role extension', AxSecurityPolicy: 'Security policy',
};
const NODE_NAMES = {
  AxTableField: 'field', AxTableIndex: 'index', AxTableRelation: 'relation', AxTableFieldGroup: 'field group',
  AxTableFieldGroupExtension: 'field group extension', AxEnumValue: 'enum value',
  AxViewField: 'field', AxViewIndex: 'index', AxDataEntityViewField: 'field', AxDataEntityViewKey: 'key',
  AxFormDataSource: 'data source', AxFormReferencedDataSource: 'data source', AxFormControl: 'control', AxFormExtensionControl: 'control',
  AxFormPartReference: 'form part', AxFormExtensionPartReference: 'form part',
  AxMenuElement: 'menu entry', AxMenuExtensionElement: 'menu entry',
  AxQuerySimpleRootDataSource: 'data source', AxQuerySimpleEmbeddedDataSource: 'joined data source', AxQuerySimpleDataSourceRange: 'range',
  AxSecurityPrivilegeReference: 'privilege', AxSecurityDutyReference: 'duty', AxSecurityRoleReference: 'role',
  AxWorkflowElementReference: 'workflow element',
};
const GRANTS = { Grant: '', GrantCurrentData: 'current data only', GrantPastData: 'past data only', GrantFutureData: 'future data only' };

export const typeName = tag => TYPE_NAMES[tag] ?? words(tag.replace(/^Ax/, ''));
export const nodeName = tag => NODE_NAMES[tag] ?? words(tag.replace(/^Ax/, '')).toLowerCase();
const words = s => s.replace(/([a-z])([A-Z])/g, '$1 $2');

// input: { type, name, path, status: 'A'|'M'|'D', before: xml|null, after: xml|null }
export function describe({ type, name, path, status, before, after }) {
  const item = {
    type, typeName: typeName(type), name, path, status,
    props: [], access: [], nodes: [], fieldGroups: [], code: [], parts: [], order: [],
    quiet: { comments: [], spacing: 0, moved: 0 },
    isTest: isTest(path, after ?? before),
  };
  if (before && after) describeEdit(item, before, after);
  else describeWhole(item, after ?? before, status === 'D' ? 'del' : 'add');
  item.access = accessRows(before, after);
  return item;
}

function isTest(path, xml) {
  const model = path.split('/').slice(-3, -2)[0] ?? '';
  return /Tests?$/.test(model) || /\bextends\s+SysTestCase\b/i.test(value(child(xml, 'SourceCode') ?? xml, 'Declaration') ?? '');
}

// ---------- access ----------

function grantsIn(xml) {
  const found = new Map();
  if (xml) (function walk(node) {
    for (const c of node.children) {
      if (c.children.length || c.tag in GRANTS) {
        if (/^AxSecurity(EntryPoint|DataEntity)\w*(Reference|Permission)$/.test(c.tag)) found.set(`${c.tag}|${keyOf(c)}`, { name: keyOf(c), line: c.line, text: grantText(c) });
        walk(c);
      }
    }
  })(xml);
  return found;
}

function grantText(node) {
  return node.children.filter(c => c.tag in GRANTS).map(g => {
    const list = want => g.children.filter(r => r.text.trim() === want).map(r => r.tag.toLowerCase());
    const parts = [list('Allow').join(', '), list('Deny').length ? `denied: ${list('Deny').join(', ')}` : ''].filter(Boolean).join('; ');
    return (parts || 'nothing') + (GRANTS[g.tag] ? ` (${GRANTS[g.tag]})` : '');
  }).join(' + ') || 'no access set';
}

function accessRows(before, after) {
  const old = grantsIn(before);
  const now = grantsIn(after);
  const rows = [];
  for (const [key, g] of now) if (old.get(key)?.text !== g.text) rows.push({ name: g.name, before: old.get(key)?.text, after: g.text, line: g.line });
  for (const [key, g] of old) if (!now.has(key)) rows.push({ name: g.name, before: g.text, oldLine: g.line });
  return rows;
}

const isAccess = c => c.tag in GRANTS || c.path.some(p => p.tag in GRANTS) || /^AxSecurity(EntryPoint|DataEntity)\w*(Reference|Permission)$/.test(c.tag);

// ---------- edited objects ----------

function describeEdit(item, before, after) {
  const groups = new Map();
  for (const c of findMoves(compare(before, after))) {
    const where = c.path.map(p => p.key).filter(Boolean);
    if (c.kind === 'comment') item.quiet.comments.push(where.at(-1) ?? 'class declaration');
    else if (c.kind === 'spacing') item.quiet.spacing++;
    else if (c.kind === 'moved') item.quiet.moved++;
    else if (isAccess(c)) continue; // shown by accessRows
    else if (c.kind === 'code') item.code.push(editedCode(c, where));
    else if (c.kind === 'node' && (c.tag === 'Method' || c.tag === 'Source' || c.tag === 'Declaration')) item.code.push(wholeCode(c.node, where.join(' › ') || 'class declaration', c.op));
    else if (c.kind === 'order') item.order.push({ what: c.tag, ...at(c.path), before: c.before, after: c.after, line: c.line });
    else if (c.kind === 'prop') item.props.push({ ...at(c.path), prop: c.tag, before: shorten(c.before), after: shorten(c.after), line: c.line });
    else if (c.kind === 'move') item.nodes.push({ op: 'move', tag: c.tag, name: where.at(-1), details: [], from: c.from, to: c.to, line: c.line, place: [] });
    else if (c.tag === 'AxTableFieldGroupField') {
      const key = c.path.slice(0, -1).findLast(p => p.key)?.key ?? '';
      if (!groups.has(key)) groups.set(key, { name: key, add: [], del: [] });
      groups.get(key)[c.op].push(where.at(-1));
    } else item.nodes.push({ ...nodeRow(c.node, c.op, where.at(-1)), ...inside(c.path) });
  }
  item.fieldGroups = [...groups.values()];
}

// A form control that is gone in one place and new in another was moved: report the move and what else changed in it.
function findMoves(changes) {
  const isControl = c => c.kind === 'node' && c.tag === 'AxFormControl';
  const collect = op => {
    const found = new Map();
    for (const c of changes) if (isControl(c) && c.op === op) (function walk(node, parent) {
      if (keyOf(node)) found.set(keyOf(node), { node, parent, change: c });
      for (const x of child(node, 'Controls')?.children ?? []) walk(x, keyOf(node));
    })(c.node, c.path.filter(p => p.key).at(-2)?.key ?? 'the design');
    return found;
  };
  const old = collect('del');
  const now = collect('add');
  const moved = [...now.keys()].filter(k => old.has(k) && old.get(k).parent !== now.get(k).parent);
  const same = new Set([...now.keys()].filter(k => old.has(k)));
  if (!same.size) return changes;
  const alone = node => ({ ...node, children: node.children.filter(c => c.tag !== 'Controls') });
  const out = changes.filter(c => !(isControl(c) && same.has(keyOf(c.node))));
  for (const k of moved) out.push({ kind: 'move', op: 'mod', tag: 'AxFormControl', path: [{ tag: 'AxFormControl', key: k }], from: old.get(k).parent, to: now.get(k).parent, line: now.get(k).node.line });
  for (const k of same) out.push(...compare(alone(old.get(k).node), alone(now.get(k).node)).map(c => ({ ...c, path: [{ tag: 'AxFormControl', key: k }, ...c.path] })));
  // Controls inside a moved group that are really new or gone.
  for (const [set, other, op] of [[old, now, 'del'], [now, old, 'add']]) for (const [k, x] of set) if (!other.has(k) && other.has(x.parent) && same.has(x.parent)) out.push({ kind: 'node', op, tag: 'AxFormControl', node: x.node, path: [{ tag: 'AxFormControl', key: x.parent }, { tag: 'AxFormControl', key: k }], line: x.node.line });
  return out;
}

// The named element a change belongs to, and what that element sits in.
function at(path) {
  const named = path.filter(p => p.key);
  return { on: named.at(-1)?.key ?? '', tag: named.at(-1)?.tag, ...inside(path) };
}
function inside(path) {
  const named = path.filter(p => p.key).slice(0, -1);
  return { place: named.map(p => p.key), placeTag: named.at(-1)?.tag };
}

function editedCode(c, where) {
  const lines = onlyNearChanges(lineDiff(toLines(c.before.text, c.before.textLine), toLines(c.after.text, c.after.textLine)));
  const first = lines.find(l => l.op === '+') ?? lines.find(l => l.op === ' ');
  return { name: c.tag === 'Declaration' ? 'class declaration' : where.join(' › '), op: 'mod', lines, line: first?.line };
}

function wholeCode(node, name, op) {
  const source = node.tag === 'Method' ? child(node, 'Source') : node;
  const lines = source?.textLine ? toLines(source.text, source.textLine) : [];
  const indent = Math.min(...lines.filter(l => l.text).map(l => l.text.search(/\S/)));
  return { name, op, line: lines[0]?.line, lines: lines.map(l => ({ op: op === 'add' ? '+' : '-', text: l.text.slice(indent), line: l.line })) };
}

function shorten(text) {
  if (text === undefined || (text.length <= 300 && !text.includes('\n'))) return text;
  const count = text.split('\n').length;
  return `${text.trim().slice(0, 120)}… (${count} ${count === 1 ? 'line' : 'lines'}, open in GitHub to read)`;
}

// One added or removed item, with its settings on a single line.
function nodeRow(node, op, name) {
  const details = [];
  const inner = child(node, 'FormControl') ?? child(node, 'MenuElement') ?? child(node, 'FormPartReference');
  const kind = (inner ?? node).attrs['i:type'];
  if (kind) details.push(['Type', kind.replace(/^Ax(TableField|FormControl|Form|MenuElement|DataEntityView)?/, '').replace(/Control$/, '') || kind]);
  (function walk(n, depth) {
    for (const c of n.children) {
      if (isLeaf(c)) {
        if (c.text.trim() && c.tag !== 'Name' && !(c.tag === 'Type' && kind)) details.push([c.tag, shorten(c.text.trim())]);
      } else if (c.children.every(x => keyOf(x) !== undefined)) details.push([c.tag, c.children.map(keyOf).join(', ')]);
      else if (depth < 2) walk(c, depth + 1);
    }
  })(node, 0);
  return { op, tag: node.tag, kind: nodeName(node.tag), name: name || keyOf(node) || '(no name)', details, line: op === 'add' ? node.line : undefined };
}

// ---------- new and deleted objects ----------

const LISTED = new Set(Object.keys(NODE_NAMES).filter(t => t !== 'AxFormControl' && t !== 'AxTableFieldGroup'));

function describeWhole(item, xml, op) {
  const parts = new Map();
  const part = (title, name, detail) => {
    if (!parts.has(title)) parts.set(title, []);
    parts.get(title).push([name, detail]);
  };
  const before = op === 'del';
  for (const c of xml.children) {
    if (isLeaf(c) && c.text.trim() && c.tag !== 'Name') item.props.push({ on: '', place: [], prop: c.tag, [before ? 'before' : 'after']: shorten(c.text.trim()), line: before ? undefined : c.line });
  }
  (function walk(node, path, insideRow) {
    for (const c of node.children) {
      const key = keyOf(c);
      let inRow = insideRow;
      if (c.tag === 'Method') { item.code.push(wholeCode(c, [...path, key].join(' › '), op)); continue; }
      if (c.tag === 'Declaration' || (c.tag === 'Source' && node.tag !== 'Method')) { if (c.text.trim()) item.code.push(wholeCode(c, 'class declaration', op)); continue; }
      if (c.tag in GRANTS || /^AxSecurity(EntryPoint|DataEntity)/.test(c.tag)) continue;
      if (isLeaf(c)) continue;
      if (c.tag === 'AxFormControl') {
        const kind = (c.attrs['i:type'] ?? '').replace(/^AxForm|Control$/g, '');
        const field = value(c, 'DataField');
        part('Controls', key ?? '(no name)', [kind, field && `shows ${field}`, value(c, 'Caption') ?? value(c, 'Label') ?? value(c, 'Text')].filter(Boolean).join(', '));
      } else if (c.tag === 'AxTableFieldGroup') {
        part('Field groups', key ?? '(no name)', (child(c, 'Fields')?.children ?? []).map(keyOf).join(', ') || 'empty');
        inRow = true;
      } else if (LISTED.has(c.tag)) {
        item.nodes.push(nodeRow(c, op, key));
        inRow = true;
      } else if (key && !insideRow && c.tag !== 'Control' && c.tag !== 'DataSource') {
        part('Other parts', key, nodeName(c.tag));
        inRow = true;
      }
      walk(c, c.tag === 'Control' || c.tag === 'DataSource' ? [...path, key] : path, inRow);
    }
  })(xml, [], false);
  item.parts = [...parts].map(([title, rows]) => ({ title, rows }));
}

export const wordsIn = xml => new Set(allText(xml).match(/[A-Za-z_]\w+/g) ?? []);
export const labelsIn = xml => new Set(allText(xml).match(/@\w+:\w+/g) ?? []);

// Nothing in this object needs reading: only comments, spacing or meaningless moves.
export const isQuiet = o => o.status === 'M' && !o.error && !['props', 'access', 'nodes', 'fieldGroups', 'code', 'order'].some(k => o[k].length);
