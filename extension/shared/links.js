// Follows real links between objects across the whole repo: what a menu item runs, what a form shows.
import { parseXml, child, value, keyOf } from './xml.js';
import { all, codeOnly, declarationOf, formTables, hooksOf, methodsOf } from './code.js';

const HAS_CODE = /^Ax(Class|Table|Form|DataEntityView|View|Query)$/;
// Lets the page breathe during long work. A timer would be slowed down in a hidden tab.
const turn = () => new Promise(done => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); done(); }; c.port2.postMessage(0); });
export function pacer() {
  let last = Date.now();
  return async () => { if (Date.now() - last > 40) { await turn(); last = Date.now(); } };
}

// One object with everything the rest of this file asks about it.
export function toObject({ path, model, type, name }, xml) {
  const decl = type === 'AxClass' ? declarationOf(xml) : { attrs: [], implements: [] };
  const o = { key: `${type}/${name}`, path, model, type, name, xml, base: name.split('.')[0], methods: HAS_CODE.test(type) ? methodsOf(xml) : [], decl };
  o.isTest = /Tests?$/.test(model) || (type === 'AxClass' && /^(SysTestCase|AtlTestCase)$/.test(decl.extends));
  o.hooks = hooksOf(o);
  return o;
}

// ---------- links ----------

export function linker(objects) {
  const by = new Map();
  for (const o of objects.values()) by.set(o.key.toLowerCase(), o);
  const get = (type, name) => name && by.get(`${type}/${name}`.toLowerCase());
  const byBase = new Map();
  for (const o of objects.values()) if (/Extension$/.test(o.type)) byBase.set(`${o.type}/${o.base}`.toLowerCase(), [...(byBase.get(`${o.type}/${o.base}`.toLowerCase()) ?? []), o]);
  const ext = (type, name) => byBase.get(`${type}/${name}`.toLowerCase()) ?? [];
  const added = new Map();
  const fieldsAdded = o => { if (!added.has(o)) added.set(o, new Set(all(o.xml, 'AxTableField').map(f => keyOf(f)?.toLowerCase()))); return added.get(o); };

  function links(o) {
    const out = new Map();
    const to = (target, how) => { if (target && target !== o && !out.has(target)) out.set(target, how); };
    const { xml, type } = o;
    const v = tag => value(xml, tag);
    if (/^AxMenuItem/.test(type)) {
      const run = /^(\w+)\.\w+$/.exec(v('Parameters') ?? '')?.[1];
      const object = v('Object');
      if (/Controller$/.test(object ?? '') && run) to(get('AxClass', run), 'runs');
      else to(get({ Class: 'AxClass', SSRSReport: 'AxReport', Query: 'AxQuery' }[v('ObjectType')] ?? 'AxForm', object), 'opens');
      return out;
    }
    if (/^AxWorkflow/.test(type)) {
      (function walk(n) { for (const c of n.children) { if (!c.children.length && c.tag !== 'Name' && /^\w+$/.test(c.text.trim())) { const t = c.text.trim();
        for (const kind of /MenuItem$/.test(c.tag) ? ['AxMenuItemAction', 'AxMenuItemDisplay'] : c.tag === 'ElementName' ? ['AxWorkflowApproval', 'AxWorkflowTask', 'AxWorkflowAutomatedTask'] : /Handler$|^Document$/.test(c.tag) ? ['AxClass'] : []) to(get(kind, t), 'uses'); } walk(c); } })(xml);
      return out;
    }
    if (type === 'AxService') { to(get('AxClass', v('Class')), 'calls'); return out; }
    if (type === 'AxServiceGroup') { all(xml, 'Service').forEach(s => to(get('AxService', s.text.trim()), 'offers')); return out; }

    // Tables behind a form, entity, query or view.
    const tables = type === 'AxForm' ? formTables(xml) : /^Ax(DataEntityView|Query|View)$/.test(type) ? all(xml, 'Table').map(t => t.text.trim()).filter(Boolean) : [];
    const words = new Set((codeOnly([value(child(xml, 'SourceCode') ?? xml, 'Declaration') ?? '', ...o.methods.map(m => m.source)].join('\n')).match(/[A-Za-z_]\w*/g) ?? []).map(w => w.toLowerCase()));
    if (type === 'AxDataEntityView') to(get('AxTable', v('DataManagementStagingTable')), 'imports through');
    for (const t of new Set(tables)) { to(get('AxTable', t) ?? get('AxView', t), 'reads and writes'); for (const e of ext('AxTableExtension', t)) if ([...fieldsAdded(e)].some(f => words.has(f) || all(xml, 'DataField').some(d => d.text.trim().toLowerCase() === f))) to(e, 'uses the new fields of'); }
    if (/^Ax(Form|DataEntityView)Extension$/.test(type)) {
      const used = new Set(all(xml, 'DataField').map(d => d.text.trim().toLowerCase()));
      const sources = new Set(all(xml, 'DataSource').map(d => d.text.trim().toLowerCase()));
      for (const s of new Set([...sources, o.base.toLowerCase()])) for (const e of ext('AxTableExtension', s)) if ([...fieldsAdded(e)].some(f => used.has(f))) to(e, 'shows the new fields of');
      for (const d of all(xml, 'AxFormDataSource').concat(all(xml, 'AxFormReferencedDataSource'))) to(get('AxTable', value(d, 'Table')), 'reads and writes');
      if (type === 'AxDataEntityViewExtension') for (const e of ext('AxTableExtension', o.base.replace(/Entity$/, '') + 'Staging')) to(e, 'imports through (matched by name)');
      all(xml, 'MenuItemName').forEach(m => ['AxMenuItemDisplay', 'AxMenuItemAction'].forEach(k => to(get(k, m.text.trim()), 'button opens')));
    }
    if (type === 'AxForm') {
      all(xml, 'MenuItemName').forEach(m => ['AxMenuItemDisplay', 'AxMenuItemAction', 'AxMenuItemOutput'].forEach(k => to(get(k, m.text.trim()), 'button opens')));
      all(xml, 'WorkflowType').forEach(w => to(get('AxWorkflowTemplate', w.text.trim()), 'button opens'));
    }

    // Display methods that an extension class adds to a table.
    if (type === 'AxTableExtension') for (const d of all(xml, 'DataField')) if (d.text.includes('.')) to(get('AxClass', d.text.trim().split('.')[0]), 'shows a method of');

    // Data types.
    if (/^Ax(Table|TableExtension|Edt|EdtExtension)$/.test(type)) for (const tag of ['ExtendedDataType', 'EnumType', 'Extends']) all(xml, tag).forEach(e => { to(get('AxEdt', e.text.trim()), 'typed by'); to(get('AxEnum', e.text.trim()), 'typed by'); });

    // Names used in code.
    if (type !== 'AxTable' && !/Extension$/.test(type)) for (const w of words) {
      if (w === o.name.toLowerCase()) continue;
      to(by.get('axclass/' + w), 'uses');
      for (const k of ['axtable/', 'axview/', 'axdataentityview/']) to(by.get(k + w), 'uses');
      to(by.get('axquery/' + w), 'uses');
      to(by.get('axenum/' + w), 'typed by');
      to(by.get('axedt/' + w), 'typed by');
      for (const e of byBase.get('axenumextension/' + w) ?? []) if (all(e.xml, 'AxEnumValue').some(x => words.has(keyOf(x)?.toLowerCase()))) to(e, 'typed by');
      for (const e of byBase.get('axtableextension/' + w) ?? []) if ([...fieldsAdded(e)].some(f => words.has(f))) to(e, 'uses the new fields of');
    }
    // A table's own code: only the classes it calls.
    if (type === 'AxTable') for (const w of words) to(by.get('axclass/' + w), 'uses');
    if (type === 'AxClass') for (const h of o.hooks) for (const e of h.type === 'table' ? ext('AxTableExtension', h.name) : []) if ([...fieldsAdded(e)].some(f => words.has(f))) to(e, 'uses the new fields of');
    return out;
  }
  const cache = new Map();
  return { get, ext, byBase, links: o => { if (!cache.has(o)) cache.set(o, links(o)); return cache.get(o); } };
}
