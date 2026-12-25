// Reads what one object's XML and X++ say: attributes, methods, hooks into standard code, relations.
import { child, value, keyOf } from './xml.js';

// Every part with this tag, at any depth.
export const all = (xml, tag, out = []) => { for (const c of xml?.children ?? []) { if (c.tag === tag) out.push(c); all(c, tag, out); } return out; };

// ---------- X++ ----------

// Blanks out comments and text, keeping length, so names inside them are never read as code.
export function codeOnly(source) {
  return source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, m => m.replace(/[^\n]/g, ' '));
}

function attributesAt(source) {
  const code = codeOnly(source);
  const found = [];
  let pos = 0;
  for (;;) {
    pos += /^\s*/.exec(code.slice(pos))[0].length;
    if (code[pos] !== '[') return { found, rest: pos };
    let depth = 0;
    let start = pos + 1;
    const end = (() => { for (let i = pos; i < code.length; i++) {
      if (/[[(]/.test(code[i])) depth++;
      else if (/[\])]/.test(code[i])) { depth--; if (!depth) { push(start, i); return i; } } else if (code[i] === ',' && depth === 1) { push(start, i); start = i + 1; }
    } return code.length; })();
    pos = end + 1;
  }
  function push(a, b) {
    const text = source.slice(a, b).replace(/\s+/g, ' ').trim();
    const m = /^([\w.]+?)(?:Attribute)?\s*(?:\((.*)\))?$/s.exec(text);
    if (m) found.push({ name: m[1].split('.').pop(), args: m[2] ?? '' });
  }
}

export function methodsOf(xml) {
  return all(xml, 'Method').map(m => {
    const raw = child(m, 'Source');
    const source = raw?.text.trim() ?? '';
    const { found, rest } = attributesAt(source);
    const line = (raw?.textLine ?? 1) + (/^\s*/.exec(raw?.text ?? '')[0].match(/\n/g)?.length ?? 0);
    return { name: value(m, 'Name') ?? '', attrs: found, source, body: source.slice(rest), offset: rest, line };
  });
}

export function declarationOf(xml) {
  const source = value(child(xml, 'SourceCode') ?? xml, 'Declaration') ?? '';
  // "using" lines come before the attributes.
  const cut = source.replace(/^\s*using\s[^;]*;/gm, m => ' '.repeat(m.length));
  const { found, rest } = attributesAt(cut);
  const code = codeOnly(cut).slice(rest);
  return { source, attrs: found, extends: /\bextends\s+(\w+)/i.exec(code)?.[1], implements: (/\bimplements\s+([\w\s.,]+)/i.exec(code)?.[1] ?? '').split(',').map(s => s.trim()).filter(Boolean) };
}

// ---------- what a method does ----------

const NOT_TYPES = /^(return|next|select|new|else|in|from|where|join|exists|notexists|outer|by|order|group|index|hint|is|as|case|throw|setting|forupdate|firstonly\d*|firstfast|delete_from|insert_recordset|update_recordset|crosscompany|public|private|protected|internal|static|final|void|client|server|asc|desc|const|readonly|var|do|using|count|sum|avg|minof|maxof)$/i;

export const lineAt = (m, index) => m.line + (m.source.slice(0, m.offset + index).match(/\n/g)?.length ?? 0);

// "(DPRiskRating, TransDate) → TransDate"
export function signatureOf(m) {
  const head = codeOnly(m.body).split('{')[0];
  const p = /(?:([\w.]+)\s+)?\w+\s*\(([\s\S]*)\)[^)]*$/.exec(head);
  if (!p) return '';
  const types = p[2].split(',').map(x => x.trim().split(/\s+/)[0]).filter(Boolean);
  return `(${types.join(', ')})${p[1] && !/^(void|public|private|protected|static|final|internal)$/i.test(p[1]) ? ` → ${p[1]}` : ''}`;
}

function variables(...sources) {
  const found = new Map();
  for (const code of sources.map(codeOnly)) for (const [, type, names] of code.matchAll(/\b([A-Za-z_]\w*)\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)(?=\s*[;=,)])/g)) {
    if (!NOT_TYPES.test(type)) for (const n of names.split(',').map(x => x.trim())) if (!NOT_TYPES.test(n) && !found.has(n.toLowerCase())) found.set(n.toLowerCase(), type);
  }
  return found;
}

const VERBS = { insert: 'inserts', update: 'updates', delete: 'deletes', write: 'writes' };

// The tables a method reads and writes: [{ verb, table, where, how, line }]. own is the table that "this" stands for.
export function dataOf(m, declaration = '', own) {
  const code = codeOnly(m.body);
  const vars = variables(m.body, declaration);
  const tableOf = v => v.toLowerCase() === 'this' ? own : vars.get(v.toLowerCase());
  const tidy = (from, to, v) => m.body.slice(from, to).replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ' ').trim().replace(new RegExp(`\\b${v}\\.`, 'gi'), '').replace(/\b\w+::/g, '');
  const out = [];
  const selects = [];
  const whereIn = (from, text, v) => {
    const w = /\bwhere\b/i.exec(text);
    if (!w) return undefined;
    const rest = text.slice(w.index + 5);
    const end = /\b((exists|notexists|outer)\s+)?join\b|\b(order|group)\s+by\b/i.exec(rest)?.index ?? rest.length;
    const where = tidy(from + w.index + 5, from + w.index + 5 + end, v);
    return where.length > 110 ? `${where.slice(0, 100)}…` : where;
  };
  for (const s of code.matchAll(/\bselect\b([^;{]*)/gi)) {
    const from = s.index + 6;
    const head = s[1].split(/\bwhere\b|\bjoin\b|\border\s+by\b|\bgroup\s+by\b|\bindex\b/i)[0];
    const v = /\bfrom\s+(\w+)/i.exec(head)?.[1] ?? /(\w+)\s*(?:exists|notexists|outer)?\s*\)?\s*$/i.exec(head)?.[1];
    if (v && tableOf(v)) { selects.push({ v: v.toLowerCase(), at: s.index, where: whereIn(from, s[1], v) }); out.push({ verb: 'reads', table: tableOf(v), at: s.index }); }
    for (const j of s[1].matchAll(/\bjoin\s+(?:(?:forupdate|firstonly\d*|tableid|recid)\s+)*(?:[\w,\s]+\bfrom\s+)?(\w+)/gi)) if (tableOf(j[1])) out.push({ verb: 'reads', table: tableOf(j[1]), at: s.index });
  }
  for (const s of code.matchAll(/\b(update_recordset|delete_from|insert_recordset)\s+(?:(?:\w+)\s+)*?(\w+)\b(?=\s*(?:setting|where|join|exists|notexists|\(|;|index))([^;]*)/gi)) {
    if (tableOf(s[2])) out.push({ verb: { update_recordset: 'updates', delete_from: 'deletes', insert_recordset: 'inserts' }[s[1].toLowerCase()], table: tableOf(s[2]), where: whereIn(s.index + s[0].length - s[3].length, s[3], s[2]), at: s.index });
  }
  for (const s of code.matchAll(/\b(\w+)\s*\.\s*(do)?(insert|update|delete|write)\s*\(\s*\)/gi)) {
    const table = tableOf(s[1]);
    if (table) out.push({ verb: VERBS[s[3].toLowerCase()], table, how: s[2] ? s[3].toLowerCase() : undefined, where: /insert/i.test(s[3]) ? undefined : selects.filter(x => x.v === s[1].toLowerCase() && x.at < s.index).at(-1)?.where, at: s.index });
  }
  return out.sort((a, b) => a.at - b.at).map(d => ({ ...d, line: lineAt(m, d.at) }));
}

// Where our code runs compared with the standard code it wraps.
export function nextIn(method) {
  const code = codeOnly(method.body);
  const at = /\bnext\s+\w+\s*\(/.exec(code);
  if (!at) return null;
  const open = code.indexOf('{');
  const headers = [];
  let last = open + 1;
  for (let i = open + 1; i < at.index; i++) {
    if (code[i] === '{') { headers.push(code.slice(last, i)); last = i + 1; } else if (code[i] === '}') { headers.pop(); last = i + 1; } else if (code[i] === ';' && !/\bfor\s*\([^)]*$/.test(code.slice(last, i))) last = i + 1;
  }
  const loop = /\b(if|else|while|for|switch|do)\b/;
  const conditional = headers.some(h => loop.test(h)) || /\b(if|while|for)\b/.test(code.slice(last, at.index));
  const lineStart = Math.max(code.lastIndexOf(';', at.index), code.lastIndexOf('{', at.index), code.lastIndexOf('}', at.index)) + 1;
  const before = code.slice(open + 1, lineStart).replace(/^\s*[\w.]+\s+\w+(\s*,\s*\w+)*(\s*=[^;]*)?;/gm, '').replace(/\btry\b|[{}\s]/g, '');
  const after = code.slice(code.indexOf(';', at.index) + 1).replace(/\breturn\s*\w*\s*;/g, '').replace(/[{}\s]/g, '');
  return { conditional, when: before && after ? 'before and after' : before ? 'before' : after ? 'after' : 'around' };
}

// ---------- hooks into standard code ----------

const TARGETS = { tablestr: 'table', classstr: 'class', formstr: 'form', formdatasourcestr: 'form', formdatafieldstr: 'form', formcontrolstr: 'form', dataentityviewstr: 'entity', viewstr: 'view', mapstr: 'map', querystr: 'query' };
const PLACE = { formdatasourcestr: 'data source', formdatafieldstr: 'field', formcontrolstr: 'control' };
const EVENT_WORDS = { Inserted: 'after a record is inserted', Inserting: 'before a record is inserted', Updated: 'after a record is updated', Updating: 'before a record is updated', Deleted: 'after a record is deleted', Deleting: 'before a record is deleted', ValidatedWrite: 'after a record is checked for saving', ValidatingWrite: 'before a record is checked for saving', ModifiedField: 'after a field changes', Initialized: 'after it opens', Initializing: 'before it opens', PostRun: 'after it is shown', Clicked: 'when it is clicked', Modified: 'after the value changes', Lookup: 'when its list opens', Activated: 'when a record is selected', QueryExecuting: 'before its data is read', QueryExecuted: 'after its data is read' };

function strCall(text) {
  const m = /(\w+Str)\s*\(\s*([^()]*)\)/i.exec(text ?? '');
  const fn = m?.[1].toLowerCase();
  if (!TARGETS[fn]) return null;
  const [name, ...inner] = m[2].split(',').map(s => s.trim());
  return { type: TARGETS[fn], name, place: PLACE[fn], inner: inner.join('.') };
}

// Returns every way this class is called by standard code.
export function hooksOf(o) {
  if (o.type !== 'AxClass') return [];
  const { decl, methods } = o;
  const hooks = [];
  const target = strCall(decl.attrs.find(a => a.name === 'ExtensionOf')?.args);
  if (target) hooks.push({ how: 'chain', ...target });
  if (/^NumberSeqApplicationModule$/.test(decl.extends)) return [{ how: 'plugin', type: 'plugin', name: 'Number sequence setup' }];
  for (const m of methods) for (const a of m.attrs) {
    if (!/EventHandler$|^SubscribesTo$|^(Post|Pre)HandlerFor$/.test(a.name)) continue;
    const t = strCall(a.args);
    if (!t) continue;
    const member = /(?:static)?(?:method|delegate)Str\s*\(\s*\w+\s*,\s*(\w+)/i.exec(a.args)?.[1];
    const event = /EventType::(\w+)/.exec(a.args)?.[1];
    hooks.push({ how: 'event', ...t, method: m.name, text: a.name === 'SubscribesTo' ? `when ${t.name} raises ${member}` : a.name === 'PostHandlerFor' ? `after ${t.name}.${member}()` : a.name === 'PreHandlerFor' ? `before ${t.name}.${member}()` : `${EVENT_WORDS[event] ?? `on ${event}`}` });
  }
  const exported = decl.attrs.find(a => a.name === 'Export')?.args;
  if (exported) hooks.push({ how: 'plugin', type: 'plugin', name: /IFeature\w*/.test(exported) ? 'Feature management' : /(\w+)['"\s)]*$/.exec(exported)?.[1] ?? 'the Export attribute' });
  if (!exported && decl.implements.some(i => /Provider$/.test(i))) hooks.push({ how: 'plugin', type: 'plugin', name: decl.implements.find(i => /Provider$/.test(i)) });
  return hooks;
}

export const formTables = xml => [...new Set([...all(xml, 'AxFormDataSource'), ...all(xml, 'AxFormReferencedDataSource'), ...all(xml, 'AxFormDataSourceRoot')].map(d => value(d, 'Table')).filter(Boolean))];

// Relations and delete rules, from both places F&O stores them, as one kind of sentence.
export function tableLinks(xml, table) {
  const out = [];
  if (!xml) return out;
  for (const r of all(xml, 'AxTableRelation')) {
    const to = value(r, 'RelatedTable');
    if (!to) continue;
    const on = all(r, 'AxTableRelationConstraint').map(c => value(c, 'Field')).filter(Boolean).join(', ');
    const must = /ExactlyOne/.test(value(r, 'RelatedTableCardinality') ?? '');
    const rule = value(r, 'OnDelete');
    out.push({ key: 'relation ' + keyOf(r), name: keyOf(r), to, line: r.line, kind: 'relation', text: `Each record ${must ? 'belongs to one' : 'can point to one'} ${to}${on ? ` (by ${on})` : ''}.` });
    if (rule && rule !== 'None') out.push({ key: 'delete ' + keyOf(r), name: keyOf(r), to, line: child(r, 'OnDelete').line, kind: 'delete', rule, text: deleteText(rule, to, table) });
  }
  for (const d of all(xml, 'AxTableDeleteAction')) {
    const to = value(d, 'Table') || keyOf(d);
    const rule = value(d, 'DeleteAction');
    if (rule && rule !== 'None') out.push({ key: 'action ' + keyOf(d), name: keyOf(d), to, line: d.line, kind: 'delete', rule, text: deleteText(rule, table, to) });
  }
  return out;
}
const deleteText = (rule, parent, kids) => ({
  Cascade: `Deleting a ${parent} record also deletes its ${kids} records.`,
  Restricted: `A ${parent} record cannot be deleted while ${kids} records point to it.`,
  CascadeRestricted: `A ${parent} record cannot be deleted directly while ${kids} records point to it. When it is deleted as part of a larger delete, they go too.`,
}[rule] ?? `Delete rule ${rule} between ${parent} and ${kids}.`);
