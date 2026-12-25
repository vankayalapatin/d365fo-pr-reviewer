// What a change does to existing data, code and people. Each entry is a fixed sentence for one kind of change.
// risk: true means "check this before approving". Add an effect by adding a line.
import { codeOnly, lineAt, nextIn, signatureOf } from './code.js';

const yes = v => /^(yes|true)$/i.test(v ?? '');
const no = v => /^no$/i.test(v ?? '');
const risk = (text, line) => ({ risk: true, text, line });
const info = (text, line) => ({ risk: false, text, line });
const TEMP = /^(TempDB|InMemory)$/;

// ---------- properties ----------

// c: { type, tag, on, prop, before, after, table, line }. type is the object's type, tag the element's.
export function propertyEffects(c) {
  const { type, prop, before, after } = c;
  const field = c.tag === 'AxTableField';
  const out = [];
  const add = (...e) => out.push(...e);
  if (field && prop === 'Mandatory') yes(after)
    ? add(risk(`Existing ${c.table} records can have no value here. The form and data entities will then refuse to save them. insert() and update() in X++ do not check it.`))
    : yes(before) && add(info('Records can now be saved without a value.'));
  if (prop === 'StringSize') {
    if (Number(after) < Number(before)) add(risk('Shorter: longer values that are already stored no longer fit.'));
  }
  if (/^(ExtendedDataType|EnumType|Type|i:type)$/.test(prop) && field) add(risk('The type changes. Check that the stored values still fit.'));
  if (prop === 'Extends' && /^AxEdt$/.test(type)) add(risk('Size and type now come from another EDT. Check that the stored values still fit.'));
  if (prop === 'NoOfDecimals' && Number(after) < Number(before)) add(info('Fewer decimals are shown.'));
  if (c.tag === 'AxTableIndex' && prop === 'AllowDuplicates' && !yes(after)) add(risk(`Now unique. DB sync fails if existing ${c.table} records hold duplicates.`));
  if (c.tag === 'AxTableIndex' && prop === 'AllowDuplicates' && yes(after)) add(risk('No longer unique, so duplicates can be saved.'));
  if (c.tag === 'AxTableIndex' && prop === 'Enabled' && no(after)) add(risk('The index is off. If it was unique, duplicates can now be saved.'));
  if (type === 'AxTable' && !c.on) {
    if (prop === 'SaveDataPerCompany') add(risk(no(after) ? 'Records of all companies become one shared set.' : 'Records are now kept per company.'));
    if (prop === 'TableType') add(risk(TEMP.test(after ?? '') ? 'The table no longer keeps data.' : `The table type changes from ${before ?? 'Regular'}.`));
    if (/^(PrimaryIndex|ReplacementKey)$/.test(prop)) add(info('Changes how records of this table are identified in other tables and on forms.'));
    if (prop === 'ValidTimeStateFieldType') add(risk('Changes whether the table keeps history by date.'));
  }
  if (type === 'AxEnum' && prop === 'IsExtensible' && yes(after)) add(risk('Each environment now assigns its own numbers. X++ must not compare them with < or > or use a fixed number.'));
  if (c.tag === 'AxDataEntityViewField' && prop === 'AllowEdit') add(yes(after) || !after ? risk('Imports and OData can now write this field.') : info('Imports and OData can no longer change this field.'));
  if (c.tag === 'AxDataEntityViewField' && prop === 'Mandatory' && yes(after)) add(risk('Imports without a value for this field now fail.'));
  if (/^AxDataEntityView/.test(type) && !c.on) {
    if (prop === 'IsPublic') add(yes(after) ? risk('Other systems can now reach it through OData.') : risk('Other systems can no longer reach it through OData.'));
    if (/^Public(Entity|Collection)Name$/.test(prop)) add(risk('The OData name changes, so existing integrations stop finding it.'));
    if (prop === 'IsReadOnly') add(info(yes(after) ? 'Can no longer be written.' : 'Can now be written.'));
  }
  if (/^AxFormControl$|^AxFormExtensionControl$|^AxExtensionModification$/.test(c.tag ?? '') || (/^AxForm/.test(type) && c.on)) {
    if (prop === 'Visible') add(info(no(after) ? 'Users no longer see it.' : 'Users now see it.'));
    if (/^(AllowEdit|Enabled)$/.test(prop)) add(info(no(after) ? 'Users can no longer change it here.' : 'Users can now change it here.'));
  }
  if (/^AxMenuItem/.test(type) && /^(Object|ObjectType|Parameters|EnumTypeParameter|EnumParameter)$/.test(prop)) add(risk('The same button or menu entry now runs something else.'));
  if (/^AxSecurityPolicy$/.test(type)) add(risk('Changes which records people can see.'));
  return out;
}

// ---------- added and removed elements ----------

// c: { type, tag, op, name, details: Map, table }. The object itself already existed.
export function elementEffects(c) {
  const { type, tag, op, details } = c;
  const gone = op === 'del';
  if (tag === 'AxTableField') {
    if (gone) return [risk(`What is stored in this field is lost. Anything that uses it stops compiling.`)];
    return yes(details.get('Mandatory'))
      ? [risk(`Existing ${c.table} records have no value here. The form and data entities will refuse to save them until they do. insert() and update() in X++ do not check it.`)]
      : c.starts ? [info(`Existing ${c.table} records: ${c.starts}`)] : [];
  }
  if (tag === 'AxTableIndex') {
    if (gone) return [yes(details.get('AllowDuplicates')) ? info('Queries that relied on it can get slower.') : risk('It was unique, so duplicates can now be saved.')];
    return yes(details.get('AllowDuplicates')) || no(details.get('Enabled')) ? [] : [risk(`Unique. DB sync fails if existing ${c.table} records hold duplicates.`)];
  }
  if (tag === 'AxTableRelation' && gone) return [info('Lookups, joins and checks that used this relation change.')];
  if (tag === 'AxDataEntityViewField') return gone ? [risk('Imports, exports and OData calls that use this field stop working.')] : [];
  if (tag === 'AxDataEntityViewKey') return [risk('Changes how imports and OData find an existing record.')];
  if (tag === 'AxSecurityPrivilegeReference' || tag === 'AxSecurityDutyReference') {
    const who = /Role/.test(type) ? `Everyone with the role ${c.table}` : `Every role with the duty ${c.table}`;
    return [risk(`${who} ${gone ? 'loses' : 'gets'} this access.`)];
  }
  if (gone && /^AxForm/.test(tag) && type === 'AxForm') return [info('Extensions and X++ that use it stop compiling.')];
  if (gone && /^AxMenu(Element|ExtensionElement)$/.test(tag)) return [info('Users no longer find it on this menu.')];
  return [];
}

// A changed enum number. byNumber: what each number means after the change.
const ASSIGNED = 'The enum is extensible, so each environment assigns its own numbers and this one is not used.';
export function numberEffects({ before, name, byNumber, extensible }) {
  if (extensible) return [info(ASSIGNED)];
  const now = byNumber.get(Number(before ?? 0));
  return [risk(now ? `Existing records stored as ${Number(before ?? 0)} (${name}) will now read as ${now}.` : `Existing records stored as ${Number(before ?? 0)} (${name}) no longer match any value.`)];
}
export const valueRemoved = ({ number, name, byNumber, extensible }) => {
  if (extensible) return [risk(`Existing records that hold ${name} no longer match any value.`)];
  const now = byNumber.get(Number(number ?? 0));
  return [risk(now ? `Existing records stored as ${Number(number ?? 0)} (${name}) will now read as ${now}.` : `Existing records stored as ${Number(number ?? 0)} (${name}) no longer match any value.`)];
};

// ---------- X++ ----------

const isComment = text => /^\s*(\/\/|\/\*|\*)/.test(text);
const SKIPS = {
  skipdatamethods: 'insert(), update() and delete() on the table do not run', skipevents: 'table events and their handlers do not run', skipdatabaselog: 'the change is not written to the database log',
  skipdeleteactions: 'delete actions do not run', skipdeletemethod: 'delete() on the table does not run', skipaosvalidation: 'aosValidate methods do not run', skipbusinessevents: 'no business events are sent',
};
const CONVERTS = /\b(real2int|str2int|str2num|any2int|trunc|round|decRound|roundUp|roundDown)\s*\(/i;
const SYSTEM = /^(insert|update|delete|write|validateWrite|validateDelete|validateField|modifiedField|initValue|init|run|close|closeOk|clicked|modified|active|executeQuery|lookup|jumpRef|create)$/i;
// What super() does in a table method, and so what is missing without it.
const TABLE_METHOD = {
  insert: 'the record is not inserted', update: 'the record is not updated', delete: 'the record is not deleted', write: 'the record is not saved',
  validatewrite: 'mandatory fields and other standard checks do not run', validatedelete: 'delete actions no longer block the delete', validatefield: 'the standard field check does not run',
  aosvalidateinsert: 'the standard checks do not run', aosvalidateupdate: 'the standard checks do not run', aosvalidatedelete: 'the standard checks do not run', aosvalidateread: 'the standard checks do not run',
};
export const isTableOverride = name => name.toLowerCase() in TABLE_METHOD || /^(initValue|modifiedField|initFromSmartMatch|renamePrimaryKey|postLoad)$/i.test(name);
const OVERRIDES = /^(insert|update|delete|write|validate(Write|Delete|Field)|aosValidate(Insert|Update|Delete|Read)|modifiedField|initValue|init|run|close|closeOk|canClose|clicked|modified|active|executeQuery|lookup|jumpRef|create|caption|defaultField|linkActive)$/i;
const CALL = /\bsuper\s*\(|\bnext\s+\w+\s*\(/;

// code: the described method with its lines. now and old: the method in both versions, either may be missing.
export function methodEffects({ code, now, old, object, data, callers = [] }) {
  const out = [];
  if (code.op === 'del') {
    if (callers.length) return [risk(`Still called in ${callers.map(c => c.name).slice(0, 4).join(', ')}${callers.length > 4 ? ` and ${callers.length - 4} more` : ''}`)];
    return OVERRIDES.test(code.name.split(' › ').at(-1)) && !object.hooks.length ? [info('Was an override, so the standard behaviour applies again.')] : [];
  }
  const plus = code.lines.filter(l => l.op === '+' && !isComment(l.text)).map(l => ({ ...l, bare: codeOnly(l.text) }));
  const minus = code.lines.filter(l => l.op === '-' && !isComment(l.text)).map(l => ({ ...l, bare: codeOnly(l.text) }));
  const edited = code.op === 'mod';
  const fresh = new Set(plus.map(l => l.line));

  if (now) {
    for (const d of data) if (d.how && fresh.has(d.line)) out.push(risk(`do${d.how[0].toUpperCase()}${d.how.slice(1)}() skips ${d.table}.${d.how}() and its extensions`, d.line));
    const chain = object.hooks.find(h => h.how === 'chain');
    if (chain) {
      const n = nextIn(now);
      const before = old && nextIn(old);
      const at = lineAt(now, 0);
      const isStatic = /\bstatic\b/.test(codeOnly(now.body).split('{')[0]);
      if (n?.conditional && !before?.conditional) out.push(risk('Calls next only under a condition, so the standard code can be skipped', at));
      if (!n && !isStatic && (chain.place || SYSTEM.test(now.name)) && !(old && !before)) out.push(risk('Never calls next, so the standard code does not run', at));
      if (edited && n && before && !n.conditional && n.when !== before.when) out.push(risk(`Our code now runs ${WHEN[n.when]}, before it ran ${WHEN[before.when]}`, at));
    } else if (object.type === 'AxTable' && TABLE_METHOD[now.name.toLowerCase()] && !edited) {
      if (!CALL.test(codeOnly(now.body))) out.push(risk(`Never calls super(), so ${TABLE_METHOD[now.name.toLowerCase()]}`, lineAt(now, 0)));
    } else if (edited) {
      const had = minus.some(l => CALL.test(l.bare));
      const has = plus.some(l => CALL.test(l.bare));
      if (had && !has && !CALL.test(codeOnly(now.body))) out.push(risk(TABLE_METHOD[now.name.toLowerCase()] && object.type === 'AxTable' ? `No longer calls super(), so ${TABLE_METHOD[now.name.toLowerCase()]}` : 'No longer calls super()', lineAt(now, 0)));
      else if (had && has) out.push(risk('The call to super() moved or changed', plus.find(l => CALL.test(l.bare)).line));
    }
    if (edited && old && signatureOf(old) !== signatureOf(now)) out.push(risk(`Parameters or return type changed: ${signatureOf(old)} before, ${signatureOf(now)} now. Callers must match.`, lineAt(now, 0)));
    if (edited && old) {
      const level = m => /\b(public|protected|internal|private)\b/i.exec(codeOnly(m.body).split('(')[0])?.[1].toLowerCase() ?? 'public';
      const [was, is] = [level(old), level(now)];
      if (was !== is) out.push({ risk: ['public', 'protected', 'internal', 'private'].indexOf(is) > ['public', 'protected', 'internal', 'private'].indexOf(was), text: `Was ${was}, now ${is}${is === 'public' ? '' : `: X++ outside ${{ protected: 'the class and its subclasses', internal: 'the model', private: 'the class' }[is]} can no longer call it`}`, line: lineAt(now, 0) });
    }
    attributes(now, old, out);
  }
  for (const l of plus) {
    for (const [, name, value] of l.bare.matchAll(/\.\s*(skip\w+)\s*\(\s*(\w*)/gi)) if (SKIPS[name.toLowerCase()] && !/^false$/i.test(value)) out.push(risk(`${name}(): ${SKIPS[name.toLowerCase()]}`, l.line));
    if (/\b(createStatement|executeUpdate(WithParameters)?)\s*\(|\bforceLiterals\b/i.test(l.bare)) out.push(risk('Runs SQL directly or uses forceLiterals', l.line));
    if (/\b(info|warning|error|checkFailed)\s*\(\s*(strFmt\s*\(\s*)?["'][^"'@]*[A-Za-z]{2}/i.test(l.text)) out.push(info('Text is not in a label', l.line));
    if (/SuppressBPWarning/i.test(l.text)) out.push(info(`Suppresses a best practice warning: ${/SuppressBPWarning\w*\s*\(\s*['"]([^'"]+)/i.exec(l.text)?.[1] ?? l.text.trim()}`, l.line));
  }
  const swallowed = /\bcatch\b(\s*\([^)]*\))?\s*\{\s*\}/.test(plus.map(l => l.bare).join('\n'));
  if (swallowed) out.push(risk('Empty catch: errors disappear', plus.find(l => /\bcatch\b/.test(l.bare)).line));
  if (edited) {
    const tts = [...plus, ...minus].find(l => /\btts(begin|commit|abort)\b/i.test(l.bare));
    if (tts) out.push(risk('ttsbegin, ttscommit or ttsabort changed', plus.includes(tts) ? tts.line : undefined));
    const convert = plus.find(l => CONVERTS.test(l.bare));
    if (convert && minus.length && !minus.some(l => CONVERTS.test(l.bare))) out.push(risk(`Values are now rounded or cut off: ${cutTo(convert.text.trim())}`, convert.line));
  }
  return out;
}

const cutTo = t => t.length > 90 ? `${t.slice(0, 85)}…` : t;

export const WHEN = { before: 'before the standard code', after: 'after the standard code', 'before and after': 'before and after the standard code', around: 'around the standard code' };

function attributes(now, old, out) {
  const get = (m, name) => m?.attrs.find(a => a.name === name);
  const off = a => !a || /^\s*false/i.test(a.args);
  const at = lineAt(now, 0);
  const [was, is] = [get(old, 'DataMember'), get(now, 'DataMember')];
  if (old && was && was.args !== is?.args) out.push(risk(is ? `DataMember name changed: ${was.args || 'method name'} → ${is.args || 'method name'}. Other systems and saved batch jobs use the old one.` : 'No longer a DataMember, so it is no longer sent or saved.', at));
  if (get(now, 'SysODataAction') && !get(old, 'SysODataAction')) out.push(info('Can be called through OData', at));
  if (old && !off(get(old, 'SysEntryPoint')) && off(get(now, 'SysEntryPoint'))) out.push(risk('SysEntryPoint is gone, so the caller’s access is no longer checked', at));
  if (old && get(old, 'SysClientCacheDataMethod') && !get(now, 'SysClientCacheDataMethod')) out.push(info('No longer cached on the form, so it runs on each refresh', at));
  for (const name of ['Hookable', 'Wrappable']) if (get(now, name) && off(get(now, name)) && !(get(old, name) && off(get(old, name)))) out.push(info(`${name}(false): extensions can no longer use it`, at));
  if (get(now, 'SysObsolete') && !get(old, 'SysObsolete')) out.push(info('Marked obsolete', at));
}
