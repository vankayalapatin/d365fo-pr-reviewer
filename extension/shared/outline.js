// Writes each changed object the way a reviewer reads it: what changed, what that does, what it is linked to.
// Everything here comes from the files themselves; nothing is guessed.
import { parseXml, value, keyOf } from './xml.js';
import { all, codeOnly, dataOf, nextIn as nextOf, signatureOf, tableLinks } from './code.js';
import { toObject, linker, pacer } from './links.js';
import { elementEffects, isTableOverride, methodEffects, numberEffects, propertyEffects, valueRemoved, WHEN } from './effects.js';
import { isQuiet } from './describe.js';

const FEW = 6;
const ORDER = [/^Ax(Enum|Edt)/, /^Ax(Table|View|Query|Map|Composite)/, /^AxDataEntity/, /^AxForm/, /^AxReport/, /^AxMenuItem/, /^Ax(Menu|Tile)/, /^AxClass|^AxMacro/, /^Ax(Workflow|Service)/, /^AxSecurity/];
const BASES = { AxEdtString: 'String', AxEdtReal: 'Real', AxEdtInt: 'Integer', AxEdtInt64: 'Int64', AxEdtDate: 'Date', AxEdtUtcDateTime: 'UtcDateTime', AxEdtEnum: 'Enum', AxEdtGuid: 'Guid', AxEdtContainer: 'Container', AxEdtTime: 'Time' };
const GROUPS = { AxQuerySimpleRootDataSource: 'Data source', AxQuerySimpleEmbeddedDataSource: 'Joined data source', AxQuerySimpleDataSourceRange: 'Range', AxViewIndex: 'Index', AxDataEntityViewKey: 'Key', AxFormPartReference: 'Form part', AxFormExtensionPartReference: 'Form part', AxTableDeleteAction: 'Delete action', AxTableField: 'Field', AxDataEntityViewField: 'Field', AxViewField: 'Field', AxTableIndex: 'Index', AxTableRelation: 'Relation', AxTableFieldGroup: 'Field group', AxTableFieldGroupExtension: 'Field group', AxFormControl: 'Control', AxFormExtensionControl: 'Control', AxFormDataSource: 'Data source', AxFormReferencedDataSource: 'Data source', AxMenuElement: 'Menu entry', AxMenuExtensionElement: 'Menu entry', AxSecurityPrivilegeReference: 'Privilege', AxSecurityDutyReference: 'Duty', AxTableIndexField: 'Index', AxTableRelationConstraint: 'Relation', AxEnumValue: '' };
const PARENTS = new Set(['AxTableIndexField', 'AxTableRelationConstraint', 'AxTableRelationConstraintField', 'AxTableRelationConstraintFixed', 'AxTableRelationConstraintRelatedFixed', 'AxDataEntityViewKeyField']);
// Layout and defaults that say nothing about behaviour. The full list is one click away in GitHub's diff.
const NOISE = /^(ConfigurationKey|Tags|RelatedTableRole|Role|FormControlExtension|AssetClassification|RelationshipType|Cardinality|AutoDeclaration|ElementPosition|HeightMode|WidthMode|VerticalSpacing|PositionType|PreviousSibling|FilterExpression|DynamicFields|DataSources|DataRelationName|IgnoreEDTRelation)$/;
const KEY_SETTINGS = { AxTable: ['TableGroup', 'TableType', 'SaveDataPerCompany', 'Extends', 'CacheLookup', 'PrimaryIndex', 'ReplacementKey', 'ValidTimeStateFieldType'], AxEdt: ['EnumType', 'StringSize', 'NoOfDecimals', 'Extends', 'ReferenceTable'], AxEnum: ['IsExtensible', 'UseEnumValue'], AxDataEntityView: ['DataManagementEnabled', 'DataManagementStagingTable', 'IsPublic', 'PublicEntityName', 'PublicCollectionName', 'IsReadOnly'], AxSecurityPolicy: ['PrimaryTable', 'Query', 'PolicyGroup', 'Operation', 'ContextType', 'RoleName'] };

// files: every object in the repo as { path, model, type, name }, with xml when it was read already.
// items: the described changes. old: path -> object before the change.
export async function buildOutline({ files, textOf, items, old, labelText, isMissingLabel, whole }) {
  const rest = pacer();
  const repo = new Map();
  for (const f of [...files].sort((a, b) => a.path < b.path ? -1 : 1)) {
    await rest();
    let { xml } = f;
    // An unchanged report only matters by name, and its file is large.
    if (!xml && f.type === 'AxReport') xml = { tag: f.type, attrs: {}, children: [], text: '' };
    try { xml ??= parseXml(textOf(f)); } catch { continue; }
    repo.set(f.path, toObject(f, xml));
  }
  const list = [...repo.values()];
  const { get, ext, links } = linker(repo);
  const ids = new Map(items.map((o, i) => [o.path, i]));
  const text = v => /^@\w+(:\w+)?$/.test(v ?? '') ? labelText(v) ?? v : v;
  const quoted = v => { const t = text(v); return t === undefined ? '' : t === v ? t : `"${t}"`; };

  // ---------- lookups over the whole repo ----------
  const users = new Map();
  for (const o of list) { await rest(); for (const [t, how] of links(o)) users.set(t, (users.get(t) ?? []).concat({ o, how })); }
  const tableOf = o => /^AxTableExtension$/.test(o.type) ? o.base : o.name;
  const fieldsBy = new Map(); // EDT or enum name -> table fields of that type
  const edtsBy = new Map(); // EDT or enum name -> EDTs built on it
  const put = (map, key, v) => { if (!key) return; const k = key.toLowerCase(); if (!map.has(k)) map.set(k, []); map.get(k).push(v); };
  for (const o of list) {
    if (/^AxTable(Extension)?$/.test(o.type)) for (const f of all(o.xml, 'AxTableField')) for (const t of new Set([value(f, 'ExtendedDataType'), value(f, 'EnumType')])) put(fieldsBy, t, { o, name: keyOf(f) });
    if (o.type === 'AxEdt') for (const t of new Set([value(o.xml, 'EnumType'), value(o.xml, 'Extends')])) put(edtsBy, t, o);
  }
  const storedIn = name => {
    const found = new Map();
    const seen = new Set();
    (function walk(n) {
      if (seen.has(n.toLowerCase())) return;
      seen.add(n.toLowerCase());
      for (const f of fieldsBy.get(n.toLowerCase()) ?? []) found.set(`${tableOf(f.o)}.${f.name}`, { name: `${tableOf(f.o)}.${f.name}`, id: ids.get(f.o.path) });
      for (const e of edtsBy.get(n.toLowerCase()) ?? []) walk(e.name);
    })(name);
    return [...found.values()];
  };

  // Which methods mention a changed name.
  const wanted = new Set();
  for (const o of items) {
    if (/^Ax(Enum|Edt)$/.test(o.type)) wanted.add(o.name.toLowerCase());
    if (o.status === 'M') for (const c of o.code) if (c.op === 'del') wanted.add(c.name.split(' › ').at(-1).toLowerCase());
    for (const x of [...o.nodes, ...o.props]) if (x.tag === 'AxTableField') wanted.add((x.on ?? x.name).toLowerCase());
  }
  const mentions = new Map(); // name -> [{ o, m, code }]
  if (wanted.size) for (const o of list) {
    if (o.isTest) continue;
    await rest();
    for (const m of o.methods) {
      const code = codeOnly(m.body);
      for (const w of new Set((code.match(/[A-Za-z_]\w*/g) ?? []).map(x => x.toLowerCase()))) if (wanted.has(w)) put(mentions, w, { o, m, code });
    }
  }
  const words = new Map();
  const wordsOf = o => { if (!words.has(o)) words.set(o, new Set((codeOnly([o.decl.source ?? '', ...o.methods.map(m => m.source)].join('\n')).match(/[A-Za-z_]\w*/g) ?? []).map(w => w.toLowerCase()))); return words.get(o); };
  // What a new field holds in records that already exist.
  function startValue(d) {
    const type = d.get('Type');
    if (type !== 'Enum') return { Int: '0', Int64: '0', Real: '0' }[type] ?? 'empty until something fills it';
    const name = d.get('EnumType') ?? value(get('AxEdt', d.get('ExtendedDataType'))?.xml, 'EnumType');
    const zero = /^NoYes$/i.test(name ?? '') || /^NoYesId$/i.test(d.get('ExtendedDataType') ?? '') ? 'No' : name && get('AxEnum', name) && numbers(get('AxEnum', name).xml).get(0);
    return zero ? `${zero} (value 0)` : 'value 0';
  }
  // [{ name: 'Class.method, method', id }]
  const places = found => {
    const by = new Map();
    for (const { o, m } of found) by.set(o, [...(by.get(o) ?? []), m.name]);
    return [...by].map(([o, names]) => ({ name: `${o.name}.${[...new Set(names)].join(', ')}`, id: ids.get(o.path) }));
  };
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const typeUse = name => places((mentions.get(name.toLowerCase()) ?? []).filter(x => new RegExp(`(?<![.\\w])${esc(name)}\\b`, 'i').test(x.code)));
  // Calls to a method that is gone, from X++ that also names its object.
  const callersOf = (o, method) => places((mentions.get(method.toLowerCase()) ?? []).filter(x => {
    if (x.o !== o && !wordsOf(x.o).has(tableOf(o).toLowerCase())) return false;
    const call = x.o === o ? `(?<![.\\w]|new\\s)(?:this\\s*\\.\\s*|${esc(o.name)}::)?` : `\\b${esc(o.name)}::`;
    const body = x.code.slice(x.code.indexOf('{'));
    return new RegExp(`${call}${esc(method)}\\s*\\(`, 'i').test(body) && !(x.o === o && x.m.name.toLowerCase() === method.toLowerCase());
  }));
  const fieldUse = (table, field) => {
    const t = table.toLowerCase();
    const near = (mentions.get(field.toLowerCase()) ?? []).filter(({ o }) => tableOf(o).toLowerCase() === t || wordsOf(o).has(t) || o.hooks.some(h => h.name.toLowerCase() === t) || (/^AxForm/.test(o.type) && links(o).size && all(o.xml, 'Table').some(x => x.text.trim().toLowerCase() === t)));
    const set = new RegExp(`\\b${esc(field)}\\s*=(?!=)`, 'i');
    return { written: places(near.filter(x => set.test(x.code))), read: places(near.filter(x => !set.test(x.code))) };
  };
  const shows = new Map(); // table.field -> forms and entities bound to it
  for (const o of list.filter(o => /^Ax(Form|DataEntityView)(Extension)?$/.test(o.type))) {
    const tables = new Map([...all(o.xml, 'AxFormDataSource'), ...all(o.xml, 'AxFormReferencedDataSource'), ...all(o.xml, 'AxFormDataSourceRoot'), ...all(o.xml, 'AxQuerySimpleRootDataSource'), ...all(o.xml, 'AxQuerySimpleEmbeddedDataSource')].map(d => [keyOf(d)?.toLowerCase(), value(d, 'Table') ?? keyOf(d)]));
    for (const tag of ['AxFormControl', 'FormControl', 'AxDataEntityViewField']) for (const c of all(o.xml, tag)) {
      const field = value(c, 'DataField');
      const source = value(c, 'DataSource');
      if (field && source) put(shows, `${tables.get(source.toLowerCase()) ?? source}.${field}`, o);
    }
  }
  const shownOn = (table, field) => {
    const direct = shows.get(`${table}.${field}`.toLowerCase()) ?? [];
    return [...new Map(direct.map(o => [`${o.base} ${/Entity/.test(o.type) ? 'data entity' : 'form'}`, { name: `${o.base} ${/Entity/.test(o.type) ? 'data entity' : 'form'}`, id: ids.get(o.path) }])).values()];
  };

  // Security and menus.
  const index = (objects, keysOf) => { const m = new Map(); for (const o of objects) for (const k of new Set(keysOf(o))) if (k) put(m, k, o); return m; };
  const named = (o, tag) => all(o.xml, tag).map(r => value(r, 'Name'));
  const privilegesFor = index(list.filter(o => o.type === 'AxSecurityPrivilege'), p => [...all(p.xml, 'ObjectName').map(n => n.text.trim()), ...named(p, 'AxSecurityDataEntityPermission')]);
  const dutiesWith = index(list.filter(o => /^AxSecurityDuty/.test(o.type)), d => named(d, 'AxSecurityPrivilegeReference'));
  const roles = list.filter(o => /^AxSecurityRole/.test(o.type));
  const rolesWith = index(roles, r => [...named(r, 'AxSecurityDutyReference'), ...named(r, 'AxSecurityPrivilegeReference')]);
  const from = (map, name) => map.get(name?.toLowerCase()) ?? [];
  const rolesOfDuty = d => [...from(rolesWith, d.name), ...(d.base === d.name ? [] : from(rolesWith, d.base))];
  const rolesOfPrivilege = p => [...new Set([...from(rolesWith, p.name), ...from(dutiesWith, p.name).flatMap(rolesOfDuty)])];
  const ref = o => ({ name: o.name, id: ids.get(o.path) });
  const placesOnMenu = new Map();
  for (const o of list) if (/^Ax(Menu|Tile|Form|Workflow)/.test(o.type) && !/^AxMenuItem/.test(o.type)) for (const tag of ['MenuItemName', 'MenuItem', 'SubmitToWorkflowMenuItem', 'ActionMenuItem', 'DocumentMenuItem']) for (const n of all(o.xml, tag)) if (n.text.trim()) put(placesOnMenu, n.text.trim(), o);
  const inCode = new Set();
  for (const o of list) if (!o.isTest) for (const s of [o.decl.source ?? '', ...o.methods.map(m => m.source)]) for (const m of s.matchAll(/\bmenuItem(?:Display|Action|Output)Str\s*\(\s*(\w+)/gi)) inCode.add(m[1].toLowerCase());
  const hasTests = list.some(o => o.isTest);
  const testWords = new Set();
  for (const o of list) if (o.isTest) for (const w of wordsOf(o)) testWords.add(w);

  // ---------- one object ----------
  const fact = (k, refs) => refs.length ? { k, refs: refs.slice(0, FEW), more: Math.max(0, refs.length - FEW) } : null;
  const LATE = /^(HelpText|DeveloperDocumentation|Help)$/;
  const settings = pairs => [...pairs.filter(([k]) => k === 'Label'), ...pairs.filter(([k]) => k !== 'Label' && !LATE.test(k)), ...pairs.filter(([k]) => LATE.test(k))].filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k} ${/^@/.test(v) ? quoted(v) : v}`).join(' · ');

  // One added or removed element, in words a developer uses.
  function elementText(n, d) {
    const take = k => { const v = d.get(k); d.delete(k); return v; };
    const lead = [];
    if (/Field$/.test(n.tag) && /^Ax(Table|DataEntityView|View)Field$/.test(n.tag)) {
      const type = take('Type'); const edt = take('ExtendedDataType'); const en = take('EnumType');
      lead.push([n.tag === 'AxTableField' ? type : undefined, edt && `EDT ${edt}`, en && en !== edt && `enum ${en}`].filter(Boolean).join(', '));
      const source = take('DataSource'); const field = take('DataField');
      if (field) lead.push(`from ${source ? `${source}.` : ''}${field}`);
    } else if (n.tag === 'AxTableIndex') {
      const loose = take('AllowDuplicates');
      lead.push(`${loose === 'Yes' ? 'allows duplicates' : 'unique'} on ${take('Fields') ?? 'no fields'}`);
    } else if (n.tag === 'AxTableRelation') {
      take('Type'); take('Index');
      lead.push(`to ${take('RelatedTable') ?? '?'}`);
      const by = take('Constraints'); if (by) lead.push(`by ${by}`);
    } else if (n.tag === 'AxEnumValue') { const number = take('Value'); if (!n.assigned) lead.push(`value ${number ?? 0}`); } else if (/^AxQuerySimple\w*DataSource$/.test(n.tag)) { const t = take('Table'); if (t && t !== n.name) lead.push(`table ${t}`); take('Relations'); }
    else if (/^AxForm(Extension)?Control$/.test(n.tag)) {
      const field = take('DataField'); const source = take('DataSource');
      take('Type');
      lead.push(field ? `shows ${source ? `${source}.` : ''}${field}` : '');
      const parent = take('Parent') ?? n.place?.at(-1); if (parent) lead.push(`under ${parent}`);
    } else if (/^AxMenu(Extension)?Element$/.test(n.tag)) { const item = take('MenuItemName'); if (item) lead.push(`opens ${item}`); const parent = take('Parent') ?? n.place?.at(-1); if (parent) lead.push(`under ${parent}`); take('Type'); }
    return { lead: lead.filter(Boolean).join(', '), settings: settings([...d].filter(([k]) => !NOISE.test(k) && !(k === 'Fields' && /DataSource/.test(n.tag))).map(([k, v]) => [k, v])) };
  }

  function write(item) {
    const now = repo.get(item.path);
    const was = old.get(item.path);
    const o = now ?? was;
    const edit = item.status === 'M';
    const fresh = item.status === 'A';
    const extension = /Extension$/.test(item.type);
    const table = o ? tableOf(o) : item.name;
    const out = { about: [], facts: [], effects: [], rows: [], missing: [], order: item.isTest ? 90 : (i => i < 0 ? 80 : i)(ORDER.findIndex(r => r.test(item.type))) };
    const addFact = (to, ...a) => { const f = fact(...a); if (f) to.push(f); };
    if (!o || item.error) return out;
    const { xml } = o;
    const v = k => value(xml, k);

    // ---------- what it is ----------
    if (KEY_SETTINGS[item.type] && !edit) {
      const base = BASES[xml.attrs['i:type']];
      out.about.push([base, settings(KEY_SETTINGS[item.type].map(k => [k, v(k)])), v('Label') && `Label ${quoted(v('Label'))}`].filter(Boolean).join(' · '));
    }
    if (/^AxMenuItem(Display|Action|Output)$/.test(item.type)) out.about.push([v('Object') && `Runs ${{ Class: 'class', SSRSReport: 'report', Query: 'query' }[v('ObjectType')] ?? 'form'} ${v('Object')}`, v('Parameters') && `Parameters ${v('Parameters')}`, v('Label') && `Label ${quoted(v('Label'))}`].filter(Boolean).join(' · '));
    if (item.type === 'AxClass') {
      const chain = o.hooks.find(h => h.how === 'chain');
      if (chain) out.about.push(`Chain of command on ${chain.type} ${chain.name}${chain.place ? `, ${chain.place} ${chain.inner}` : ''}`);
      if (o.hooks.some(h => h.how === 'plugin')) out.about.push(`Found and run by standard code: ${o.hooks.find(h => h.how === 'plugin').name}`);
      if (!edit && o.decl.extends) out.about.push(`Extends ${o.decl.extends}${o.decl.implements.length ? `, implements ${o.decl.implements.join(', ')}` : ''}`);
      const before = was?.hooks.find(h => h.how === 'chain');
      const id = h => h ? `${h.name}${h.inner ? `.${h.inner}` : ''}` : 'nothing';
      if (edit && was && id(before) !== id(chain)) out.effects.push({ risk: true, text: `ExtensionOf changed: ${id(before)} → ${id(chain)}` });
    }
    if (/^AxForm$/.test(item.type) && !edit) { const t = [...new Set(all(xml, 'AxFormDataSource').map(d => value(d, 'Table')).filter(Boolean))]; if (t.length) out.about.push(`Data sources: ${t.join(', ')}`); }
    if (item.type === 'AxQuery' && !edit) out.about.push(`Reads ${[...new Set(all(xml, 'Table').map(t => t.text.trim()).filter(Boolean))].join(', ')}`);

    // ---------- what leads to it ----------
    const leads = users.get(o) ?? [];
    const starts = leads.filter(x => /^Ax(MenuItem|Workflow|Service)/.test(x.o.type)).map(x => x.o);
    const status = x => { const i = ids.get(x.path); return i === undefined ? '' : { A: ' (new)', M: ' (changed)', D: ' (deleted)' }[items[i].status]; };
    if (/^Ax(Class|Form|Report)$/.test(item.type) && !item.isTest) {
      addFact(out.facts, 'Started by', starts.map(x => ({ name: `${KINDS[x.type] ?? 'service'} ${x.name}${status(x)}`, id: ids.get(x.path) })));
      const by = leads.filter(x => !starts.includes(x.o) && !x.o.isTest && x.o !== o).map(x => x.o);
      if (!starts.length || by.length) addFact(out.facts, 'Used by', by.map(ref));
    }
    if (/^Ax(Table|View|Query|Map)$/.test(item.type) && !edit) addFact(out.facts, 'Used by', leads.filter(x => !x.o.isTest).map(x => ref(x.o)));
    if (/^AxMenuItem(Display|Action|Output)$/.test(item.type)) {
      const on = from(placesOnMenu, item.name);
      addFact(out.facts, 'On', [...new Set(on)].map(x => ({ name: `${KINDS[x.type] ?? 'form'} ${x.base}`, id: ids.get(x.path) })));
      const p = from(privilegesFor, item.name);
      addFact(out.facts, 'Privileges', p.map(ref));
      addFact(out.facts, 'Roles', [...new Set(p.flatMap(rolesOfPrivilege))].map(x => ({ name: x.base, id: ids.get(x.path) })));
      if (fresh && whole) {
        if (!p.length) out.missing.push({ what: `Privilege for ${KINDS[item.type]}`, name: item.name });
        if (!on.length && !inCode.has(item.name.toLowerCase())) out.missing.push({ what: 'Menu or form that contains menu item', name: item.name });
      }
    }
    if (item.type === 'AxDataEntityView' && fresh && whole && !from(privilegesFor, item.name).length) out.missing.push({ what: 'Privilege for data entity', name: item.name });
    if (item.type === 'AxSecurityPrivilege' && item.status !== 'D') addFact(out.facts, 'Roles that have it', rolesOfPrivilege(o).map(x => ({ name: x.base, id: ids.get(x.path) })));
    if (/^AxSecurityDuty$/.test(item.type) && item.status !== 'D') addFact(out.facts, 'Roles that have it', [...new Set(rolesOfDuty(o))].map(x => ({ name: x.base, id: ids.get(x.path) })));
    if (/^Ax(Enum|Edt)$/.test(item.type)) {
      addFact(out.facts, 'Stored in', storedIn(item.name));
      if (item.type === 'AxEnum' || edit) addFact(out.facts, 'Used in', typeUse(item.name));
    }
    if (item.status === 'D') {
      const left = [...repo.values()].filter(x => !x.isTest && x.type === 'AxClass' && wordsOf(x).has(item.name.toLowerCase()));
      if (left.length && !extension && !get(item.type, item.name)) out.effects.push({ risk: true, text: `Still named in ${left.slice(0, FEW).map(x => x.name).join(', ')}` });
      if (item.type === 'AxTable') out.effects.push({ risk: true, text: 'What is stored in this table is lost.' });
      if (/^AxSecurity/.test(item.type)) out.effects.push({ risk: true, text: 'People who had access through it lose that access.' });
      if (item.isTest) out.effects.push({ risk: true, text: 'The tests in it no longer run.' });
    }

    // Extensible enums get their numbers in each environment.
    const assigned = item.type === 'AxEnumExtension' || (item.type === 'AxEnum' && /^(true|yes)$/i.test(v('IsExtensible') ?? ''));

    // ---------- what changed ----------
    const rows = new Map();
    const row = (tag, name, place = [], op = 'mod') => {
      const key = `${GROUPS[tag] ?? tag}|${place.join('/')}|${name}`;
      if (!rows.has(key)) rows.set(key, { op, kind: GROUPS[tag] ?? (tag ? tag.replace(/^Ax/, '').replace(/([a-z])([A-Z])/g, '$1 $2') : ''), name, text: [], facts: [], effects: [], tag, place });
      return rows.get(key);
    };
    const arrow = (a, b) => [a, b].map(x => x === undefined ? 'not set' : /^@/.test(x) ? quoted(x) : x).join(' → ');

    for (const n of item.nodes) {
      const d = new Map(n.details);
      if (PARENTS.has(n.tag) && n.place?.length) {
        const r = row(/Index/.test(n.tag) ? 'AxTableIndex' : /Key/.test(n.tag) ? 'AxDataEntityViewKey' : 'AxTableRelation', n.place.at(-1));
        r.text.push(`field ${n.name} ${n.op === 'add' ? 'added' : 'removed'}`);
        r.line ??= n.line;
        const index = /Index/.test(n.tag) && all(xml, 'AxTableIndex').find(i => keyOf(i) === n.place.at(-1));
        if (index && value(index, 'AllowDuplicates') !== 'Yes') r.effects.push({ risk: true, text: n.op === 'add' ? 'The index is unique: records that were refused as duplicates before can now be saved.' : `The index is unique: DB sync fails if existing ${table} records now hold duplicates.` });
        continue;
      }
      if (n.op === 'move') { const r = row(n.tag, n.name); r.text.unshift(`moved from ${n.from} to ${n.to}`); r.line = n.line; continue; }
      const r = row(n.tag, n.name, /^AxForm|^AxMenu/.test(n.tag) ? [] : n.place, n.op);
      r.op = n.op;
      r.line = n.line;
      const isField = n.tag === 'AxTableField';
      const existing = edit || (fresh && extension);
      const shown = new Map(d);
      if (isField && n.op === 'add' && existing) for (const k of ['Mandatory', 'AllowEdit']) if (!d.has(k)) shown.set(k, 'not set');
      const words = elementText({ ...n, assigned }, shown);
      r.text.push(words.lead);
      r.settings = words.settings;
      if (n.tag === 'AxEnumValue' && n.op === 'del' && edit) r.effects.push(...valueRemoved({ number: d.get('Value'), name: n.name, byNumber: numbers(xml), extensible: assigned }));
      else if (existing && item.status !== 'D') r.effects.push(...elementEffects({ type: item.type, tag: n.tag, op: n.op, name: n.name, details: d, table, starts: isField && /^AxTable(Extension)?$/.test(item.type) && !/Staging$/i.test(table) && !/TempDB|InMemory/.test(v('TableType') ?? '') ? startValue(d) : undefined }));
      if (isField && n.op === 'add' && existing) fieldFacts(r, table, n.name);
      if (isField && n.op === 'del' && edit) { const use = fieldUse(table, n.name); addFact(r.facts, 'Still named in', [...use.written, ...use.read]); }
      if (/Control$/.test(n.tag) && n.op === 'add' && d.get('DataField') && existing && d.get('AllowEdit') !== 'No') {
        const locked = list.some(x => /^AxTable(Extension)?$/.test(x.type) && tableOf(x) === d.get('DataSource') && all(x.xml, 'AxTableField').some(y => keyOf(y) === d.get('DataField') && value(y, 'AllowEdit') === 'No'));
        const use = locked ? [] : fieldUse(d.get('DataSource') ?? '', d.get('DataField')).written.filter(x => !x.name.startsWith(`${item.name}.`));
        if (use.length) r.effects.push({ risk: false, text: `Users can edit it here, and ${use.slice(0, 2).map(x => x.name).join(' and ')} also writes it` });
      }
      if (n.tag === 'AxDataEntityViewField' && n.op === 'add' && d.get('DataField') && whole) {
        const staging = extension ? null : get('AxTable', v('DataManagementStagingTable'));
        const parts = staging ? [staging, ...ext('AxTableExtension', staging.name)] : extension ? list.filter(x => x.type === 'AxTableExtension' && /Staging$/i.test(x.base) && x.base.toLowerCase().startsWith(o.base.replace(/Entity$/i, '').toLowerCase())) : null;
        if (parts && !parts.some(t => all(t.xml, 'AxTableField').some(f => keyOf(f)?.toLowerCase() === n.name.toLowerCase()))) out.missing.push({ what: 'Staging table field for', name: `${o.base}.${n.name}` });
      }
    }
    for (const p of item.props) {
      if (!edit) continue; // a new object's settings are listed apart
      const number = item.type === 'AxEnum' && p.prop === 'Value' && p.on;
      const r = p.on ? row(p.tag, p.on, /^AxForm|^AxMenu/.test(p.tag) ? [] : p.place) : row('', p.prop, ['object']);
      r.text.push(number ? `value ${p.before ?? 0} → ${p.after ?? 0}` : p.on ? `${p.prop} ${arrow(p.before, p.after)}` : arrow(p.before, p.after));
      r.line ??= p.line;
      r.effects.push(...(number ? numberEffects({ before: p.before, after: p.after, name: p.on, byNumber: numbers(xml), extensible: assigned }) : propertyEffects({ type: item.type, tag: p.tag, on: p.on, prop: p.prop, before: p.before, after: p.after, table })));
      if (p.tag === 'AxTableField' && p.on && p.prop !== 'Label' && p.prop !== 'HelpText' && !r.facts.length) fieldFacts(r, table, p.on);
    }
    const alike = new Map(); // the same edit in several field groups reads as one
    for (const g of item.fieldGroups) {
      const alone = g.add.length && !g.del.length && g.add.every(f => rows.has(`Field||${f}`));
      if (alone) { for (const f of g.add) (rows.get(`Field||${f}`).groups ??= []).push(g.name); continue; }
      const words = [g.add.length && `${g.add.join(', ')} added`, g.del.length && `${g.del.join(', ')} removed`].filter(Boolean).join(', ');
      alike.set(words, [...(alike.get(words) ?? []), g.name]);
    }
    for (const [words, groups] of alike) row('AxTableFieldGroup', groups.join(', ')).text.push(words);
    for (const x of item.order) {
      const r = row(x.what === 'Index field order' ? 'AxTableIndex' : x.what === 'Field order in group' ? 'AxTableFieldGroup' : x.tag ?? '', x.on || x.what, x.on ? [] : ['object']);
      r.text.push(`order ${x.before} → ${x.after}`);
      r.line ??= x.line;
    }
    for (const a of item.access) {
      const r = row('access', a.name, [], a.before === undefined ? 'add' : a.after === undefined ? 'del' : 'mod');
      r.kind = 'Access to';
      r.text.push(edit && a.before !== undefined ? `${a.before} → ${a.after ?? 'removed'}` : a.after ?? a.before);
      r.line = a.line;
      if (edit) {
        const who = item.type === 'AxSecurityPrivilege' ? rolesOfPrivilege(o).map(x => x.base) : [];
        r.effects.push({ risk: true, text: `${a.before === undefined ? 'New access' : a.after === undefined ? 'Access is taken away' : 'Access changes'} for ${who.length ? `${who.length === 1 ? 'role' : 'roles'} ${who.slice(0, FEW).join(', ')}${who.length > FEW ? ` and ${who.length - FEW} more` : ''}` : 'everyone who has this privilege'}` });
      }
    }
    // Delete rules read best as a sentence, wherever they are stored.
    if (/^AxTable/.test(item.type) && item.status !== 'D') {
      const before = new Map(tableLinks(was?.xml, table).map(l => [l.key, l]));
      const after = tableLinks(xml, table);
      const found = (l, text) => { const r = rows.get(`Relation||${l.name}`) ?? row(l.key.startsWith('action') ? 'AxTableDeleteAction' : 'AxTableRelation', l.name); r.line ??= l.line; r.effects.push({ risk: edit, text }); };
      for (const l of after) if (l.kind === 'delete' && before.get(l.key)?.rule !== l.rule) found(l, l.text);
      for (const [k, l] of before) if (l.kind === 'delete' && !after.some(x => x.key === k)) found({ ...l, line: undefined }, `The delete rule is gone. Before: ${l.text}`);
    }

    // ---------- X++ ----------
    const own = /^AxTable$/.test(item.type) ? item.name : o.hooks.find(h => h.how === 'chain' && h.type === 'table')?.name;
    const names = new Set(o.methods.map(m => m.name.toLowerCase()));
    for (const c of item.code) {
      const short = c.name.split(' › ').at(-1);
      const m = now?.methods.find(x => x.name === short);
      const before = was?.methods.find(x => x.name === short);
      const declaration = /^class ?declaration$/i.test(short);
      const r = { op: c.op, kind: declaration ? '' : 'method', name: declaration ? 'class declaration' : c.name, text: [], facts: [], effects: [], code: { lines: c.lines, line: c.line } };
      const data = m ? dataOf(m, o.decl.source ?? '', own) : [];
      if (m) {
        const hook = o.hooks.find(h => h.how === 'event' && h.method === short);
        const oldHook = was?.hooks.find(h => h.how === 'event' && h.method === short);
        const where = h => h && `${h.text}${h.text.includes(h.name) ? '' : ` in ${h.name}`}${h.inner ? ` (${h.place} ${h.inner})` : ''}`;
        const chain = o.hooks.find(h => h.how === 'chain');
        const n = chain && nextOf(m);
        if (hook) r.text.push(`Runs ${where(hook)}`);
        else if (n) r.text.push(`Runs ${WHEN[n.when]}`);
        else if (!item.isTest && !(edit && c.op === 'mod')) r.text.push(signatureOf(m).replace(/^\(\)( → )?/, (x, to) => to ? 'returns ' : '').replace(/^\(Args\)$/, ''));
        if (edit && oldHook && where(oldHook) !== where(hook)) r.effects.push({ risk: true, text: `It ran ${where(oldHook)}; ${hook ? `now ${where(hook)}` : 'now no event calls it'}` });
        if (item.type === 'AxTable' && c.op === 'add' && edit && isTableOverride(short)) r.text.push(`now overrides the standard ${short}()`);
        r.text.push(...dataText(data));
        const calls = [...new Set((codeOnly(m.body).match(/\b\w+(?=\s*\()/g) ?? []).map(w => w.toLowerCase()))].filter(w => names.has(w) && w !== short.toLowerCase());
        if (!edit && item.type === 'AxClass' && calls.length && calls.length <= 5) r.text.push(`calls ${calls.map(w => o.methods.find(x => x.name.toLowerCase() === w).name).join(', ')}`);
        const other = [...new Map([...codeOnly(m.body).matchAll(/\b(\w+)\s*::\s*(\w+)\s*\(/g)].filter(x => get('AxClass', x[1]) && x[1].toLowerCase() !== item.name.toLowerCase()).map(x => [`${x[1]}::${x[2]}`.toLowerCase(), `${x[1]}::${x[2]}`])).values()];
        if (other.length && !(edit && c.op === 'mod')) r.text.push(`calls ${other.slice(0, 4).join(', ')}${other.length > 4 ? ` and ${other.length - 4} more` : ''}`);
        if (item.isTest && c.op === 'mod') r.text.push(...c.lines.filter(l => l.op !== ' ' && /\bassert\w+\s*\(/i.test(l.text)).slice(0, 4).map(l => `${l.op === '+' ? 'now checks' : 'no longer checks'} ${l.text.trim().replace(/^this\./, '').replace(/;$/, '')}`));
      }
      if (!declaration || c.op === 'mod') r.effects.push(...(item.isTest && c.op === 'del' ? [{ risk: true, text: 'This test no longer runs.' }] : methodEffects({ code: c, now: m, old: before, object: o, data, callers: c.op === 'del' && edit ? callersOf(o, short) : [] })));
      if (item.status === 'D') r.effects = [];
      if (declaration && !edit) out.declaration = r.code; else out.rows.push(r);
    }

    out.rows = [...[...rows.values()].sort((a, b) => rank(a) - rank(b)).map(r => ({ op: r.op, kind: r.kind, name: r.name, line: r.line, text: r.text.filter(Boolean), settings: r.settings, facts: r.facts, effects: unique(r.effects), groups: r.groups, place: r.place?.filter(p => p !== 'object') })), ...out.rows.map(r => ({ ...r, text: r.text.filter(Boolean), effects: unique(r.effects) }))];
    if (!edit) { out.settings = item.props.map(p => [p.prop, text(p.after ?? p.before)]); out.parts = item.parts.map(p => ({ ...p, rows: p.rows.map(([n, d]) => [n, (d ?? '').replace(/@\w+:\w+/g, id => labelText(id) ?? id)]) })); }
    if (item.type === 'AxClass' && fresh && whole && hasTests && !item.isTest && !testWords.has(item.name.toLowerCase()) && !o.decl.attrs.some(a => a.name === 'DataContract') && !o.hooks.length && o.methods.length) out.missing.push({ what: 'Test that uses', name: item.name });
    for (const id of item.labels) if (item.status !== 'D' && isMissingLabel(id)) out.missing.push({ what: 'Label', name: id });
    return out;

    function fieldFacts(r, t, field) {
      const use = fieldUse(t, field);
      const on = shownOn(t, field);
      addFact(r.facts, 'Written by', use.written);
      addFact(r.facts, 'Read by', use.read);
      addFact(r.facts, 'Shown on', on);
      if (r.op === 'add' && whole && !/Staging$/i.test(t) && !use.written.length && !use.read.length && !on.length) out.missing.push({ what: 'Form, data entity or X++ that uses field', name: `${t}.${field}` });
    }
  }

  const result = [];
  for (const item of items) {
    await rest();
    try { result.push({ ...write(item), quiet: isQuiet(item) }); } catch (e) {
      // One odd object must not stop the review of the others.
      result.push({ about: [], facts: [], effects: [], rows: [], missing: [], order: 80, quiet: false, error: `This object could not be explained (${e.message}). Review it in GitHub.` });
    }
  }
  return result;
}

const KINDS = { AxMenuItemDisplay: 'display menu item', AxMenuItemAction: 'action menu item', AxMenuItemOutput: 'output menu item', AxMenu: 'menu', AxMenuExtension: 'menu', AxForm: 'form', AxFormExtension: 'form', AxTile: 'tile', AxWorkflowTemplate: 'workflow', AxWorkflowApproval: 'workflow approval', AxWorkflowTask: 'workflow task', AxWorkflowAutomatedTask: 'workflow automated task', AxService: 'service', AxServiceGroup: 'service group' };
const RANKS = ['AxEnumValue', 'AxTableField', 'AxDataEntityViewField', 'AxTableIndex', 'AxTableRelation', 'AxTableDeleteAction'];
const rank = r => LAST.test(r.name) && !r.kind ? 99 : r.effects.some(e => e.risk) ? RANKS.indexOf(r.tag) : r.tag === '' ? 20 : r.tag === 'AxTableFieldGroup' ? 40 : (i => i < 0 ? 30 : i)(RANKS.indexOf(r.tag));
const LAST = /^(DeveloperDocumentation|HelpText|Tags|Visibility)$/;
const numbers = xml => new Map(all(xml, 'AxEnumValue').map(e => [Number(value(e, 'Value') ?? 0), keyOf(e)]));
const unique = effects => [...new Map(effects.map(e => [e.text + (e.line ?? ''), e])).values()].sort((a, b) => b.risk - a.risk);

function dataText(data) {
  const out = new Map();
  for (const d of data) {
    if (d.verb === 'reads') continue;
    const key = `${d.verb} ${d.table}${d.where ? ` where ${d.where}` : ''}`;
    if (![...out.keys()].some(k => k.startsWith(key))) out.set(key, 1);
  }
  const changed = new Set(data.filter(d => d.verb !== 'reads').map(d => d.table));
  const reads = [...new Set(data.filter(d => d.verb === 'reads' && !changed.has(d.table)).map(d => d.table))];
  const plain = new Map(); // verb -> tables without a condition
  const text = [];
  for (const k of out.keys()) {
    const m = /^(\w+) (\w+)$/.exec(k);
    if (!m) text.push(k);
    else if (plain.has(m[1])) plain.get(m[1]).push(m[2]);
    else { plain.set(m[1], [m[2]]); text.push(plain.get(m[1])); }
  }
  const verb = l => [...plain].find(([, x]) => x === l)[0];
  return [...text.map(t => Array.isArray(t) ? `${verb(t)} ${t.join(', ')}` : t), reads.length && `reads ${reads.slice(0, 5).join(', ')}${reads.length > 5 ? ` and ${reads.length - 5} more` : ''}`].filter(Boolean);
}
