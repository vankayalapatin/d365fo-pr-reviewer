// What each kind of change does. The sentences must be true, and must stay away from harmless edits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseXml } from '../extension/shared/xml.js';
import { dataOf, methodsOf, nextIn, signatureOf, tableLinks } from '../extension/shared/code.js';
import { table, klass, item, field, fields, index, privilege, one, risks, says, row, fact } from './helpers.js';

const body = code => `public void run()\n{\n${code}\n}`;
const edit = async (a, b, name = 'run', declaration) => risks(await one(klass({ [name]: body(a) }, declaration), klass({ [name]: body(b) }, declaration)));

test('X++ that needs a check', async () => {
  const cases = [
    [/No longer calls super/, 'super();\na();', 'a();'],
    [/super\(\) moved/, 'super();\na();', 'a();\nsuper();'],
    [/ttsbegin/, 'a();', 'ttsbegin;\na();\nttscommit;'],
    [/^doUpdate\(\) skips VendTable\.update\(\)/, 'VendTable t;\nt.update();', 'VendTable t;\nt.doUpdate();'],
    [/^skipDataMethods\(\): insert\(\)/, 'a();', 't.skipDataMethods(true);'],
    [/SQL directly/, 'a();', 'stmt.executeUpdate(sql);'],
    [/rounded or cut off/, 'x = d * 60;', 'x = real2int(d) * 60;'],
    [/errors disappear/, 'a();', 'try\n{\n a();\n}\ncatch\n{\n}'],
  ];
  for (const [want, a, b] of cases) assert.ok((await edit(a, b)).some(t => want.test(t)), String(want));
});

test('a method that can be called from fewer places', async () => {
  const m = level => klass({ run: `${level} void run()\n{\n}` });
  assert.deepEqual(risks(await one(m('public'), m('protected'))), ['Was public, now protected: X++ outside the class and its subclasses can no longer call it']);
  assert.deepEqual(risks(await one(m('private'), m('public'))), []);
});

test('ordinary X++ gets no warning', async () => {
  for (const [a, b] of [['a();', 'b();'], ['a();', '// ttsbegin; doUpdate();\nb();'], ['a();', 'info("@DP:Used");'], ['super();\na();', 'super();\nb();'], ['a();', 't.skipDataMethods(false);'], ['a();', 'info("t.doUpdate()");']]) assert.deepEqual(await edit(a, b), [], b);
});

test('mandatory, unique, shorter: what happens to existing data', async () => {
  const f = inner => table(field('A', inner));
  assert.match(risks(await one(f(''), f('<Mandatory>Yes</Mandatory>')))[0], /Existing DPTable records can have no value/);
  assert.deepEqual(risks(await one(f('<Mandatory>Yes</Mandatory>'), f(''))), []);
  assert.match(risks(await one(f('<StringSize>20</StringSize>'), f('<StringSize>10</StringSize>')))[0], /Shorter/);
  assert.deepEqual(risks(await one(f('<StringSize>10</StringSize>'), f('<StringSize>20</StringSize>'))), []);
  const idx = dup => index('A').replace('<Name>Idx</Name>', `<Name>Idx</Name>${dup ? '<AllowDuplicates>Yes</AllowDuplicates>' : ''}`);
  assert.match(risks(await one(table(idx(true)), table(idx(false))))[0], /Now unique\. DB sync fails/);
  assert.match(risks(await one(table(''), table(idx(false))))[0], /^Unique\. DB sync fails/);
  assert.deepEqual(risks(await one(table(''), table(idx(true)))), []);
  assert.match(risks(await one(table(fields('A', 'B')), table(fields('A'))))[0], /is lost/);
  assert.deepEqual(risks(await one(null, table(idx(false) + fields('A')))), [], 'a new table has no existing data');
});

test('a changed enum number says what stored records turn into', async () => {
  const e = (values, inner = '') => item('AxEnum', 'DPEnum', `${inner}<EnumValues>${values.map(([n, v]) => `<AxEnumValue><Name>${n}</Name><Value>${v}</Value></AxEnumValue>`).join('')}</EnumValues>`);
  assert.deepEqual(risks(await one(e([['High', 3]]), e([['Critical', 3], ['High', 4]]))), ['Existing records stored as 3 (High) will now read as Critical.']);
  assert.deepEqual(risks(await one(e([['High', 3]]), e([['High', 4]]))), ['Existing records stored as 3 (High) no longer match any value.']);
  assert.deepEqual(risks(await one(e([['High', 3]]), e([]))), ['Existing records stored as 3 (High) no longer match any value.']);
  assert.deepEqual(risks(await one(e([['High', 3]], '<IsExtensible>true</IsExtensible>'), e([['High', 4]], '<IsExtensible>true</IsExtensible>'))), [], 'numbers of an extensible enum are given out per environment');
});

test('data entities and security', async () => {
  const entity = inner => item('AxDataEntityView', 'DPEntity', `<Fields><AxDataEntityViewField><Name>A</Name>${inner}</AxDataEntityViewField></Fields>`);
  assert.deepEqual(risks(await one(entity('<AllowEdit>No</AllowEdit>'), entity('<AllowEdit>Yes</AllowEdit>'))), ['Imports and OData can now write this field.']);
  const read = '<Grant><Read>Allow</Read></Grant>';
  const role = { 'AxSecurityRole/DPClerk': item('AxSecurityRole', 'DPClerk', '<Privileges><AxSecurityPrivilegeReference><Name>DPPriv</Name></AxSecurityPrivilegeReference></Privileges>') };
  const o = await one(privilege({ Menu: read }), privilege({ Menu: '<Grant><Delete>Allow</Delete><Read>Allow</Read></Grant>' }), role);
  assert.deepEqual([o.rows[0].text[0], risks(o)[0]], ['read → delete, read', 'Access changes for role DPClerk']);
  const duties = (...d) => item('AxSecurityRole', 'DPRole', `<Duties>${d.map(x => `<AxSecurityDutyReference><Name>${x}</Name></AxSecurityDutyReference>`).join('')}</Duties>`);
  assert.deepEqual(risks(await one(duties('A'), duties('A', 'B'))), ['Everyone with the role DPRole gets this access.']);
});

test('table methods without super()', async () => {
  const t = method => table(`<SourceCode><Methods>${method}</Methods></SourceCode>`);
  const m = code => `<Method><Name>delete</Name><Source><![CDATA[\npublic void delete()\n{\n${code}\n}\n]]></Source></Method>`;
  assert.deepEqual(risks(await one(t(''), t(m('throw error("@DP:Used");')))), ['Never calls super(), so the record is not deleted']);
  assert.deepEqual(risks(await one(t(''), t(m('super();')))), []);
  assert.deepEqual(risks(await one(t(m('super();')), t(m('a();')))), ['No longer calls super(), so the record is not deleted']);
  assert.deepEqual(says(await one(t(m('super();')), t(''))), ['Was an override, so the standard behaviour applies again.']);
});

const VEND = '[ExtensionOf(tableStr(VendTable))]\nfinal class DPClass\n{\n}';
const skipped = t => /standard code (can be skipped|does not run)/.test(t);
test('chain of command: next must always run', async () => {
  const now = async (code, name = 'insert', declaration = VEND) => risks(await one(null, klass({ [name]: body(code) }, declaration))).filter(skipped).length;
  assert.equal((await edit('next insert();', 'if (x)\n{\n next insert();\n}', 'insert', VEND)).filter(skipped).length, 1);
  assert.equal(await now('if (x) next insert();'), 1);
  assert.equal(await now('// next insert();\na();'), 1);
  assert.equal(await now('a();', 'mine', '[ExtensionOf(formControlStr(VendTable, Btn))]\nfinal class DPClass\n{\n}'), 1);
  assert.equal(await now('try\n{\n next insert();\n}\ncatch\n{\n}'), 0);
  assert.equal(await now('if (x)\n{\n a();\n}\nnext insert();'), 0);
  assert.equal(await now('a();', 'riskScore'), 0);
  assert.equal(nextIn({ body: 'void a()\n{\n int x = 1;\n b();\n next a();\n}' }).when, 'before');
  assert.deepEqual(await edit('next insert();\na();', 'a();\nnext insert();', 'insert', VEND), ['Our code now runs before the standard code, before it ran after the standard code']);
  const o = await one(klass({ insert: body('next insert();') }, VEND), klass({ insert: body('next insert();') }, VEND.replace('VendTable', 'CustTable')));
  assert.ok(risks(o).includes('ExtensionOf changed: VendTable → CustTable'));
});

test('event handlers and attributes', async () => {
  const q = before => klass({ q: `${before}public void q()\n{\na();\n}` });
  const change = async (a, b) => says(await one(q(a), q(b)));
  const handler = e => `[DataEventHandler(tableStr(VendTable), DataEventType::${e})]\n`;
  assert.match((await change(handler('Inserted'), handler('Inserting')))[0], /It ran after a record is inserted in VendTable; now before a record is inserted in VendTable/);
  assert.match((await change(handler('Inserted'), ''))[0], /now no event calls it/);
  assert.match((await change('[SysEntryPoint(true)]\n', '[SysEntryPoint(false)]\n'))[0], /access is no longer checked/);
  assert.match((await change("[DataMember('Vendor')]\n", "[DataMember('VendorId')]\n"))[0], /DataMember name changed/);
  assert.deepEqual(await change("[DataMemberAttribute('A')]\n", "[DataMember('A')]\n"), []);
  assert.match((await change('', '[SysODataAction("Run", true)]\n'))[0], /OData/);
  assert.match((await change('', '[Hookable(false)]\n'))[0], /extensions can no longer use it/);
  assert.match((await change('[SysClientCacheDataMethodAttribute(true)]\n', ''))[0], /No longer cached on the form/);
});

test('relations and delete rules', async () => {
  const rel = o => table(`<Relations><AxTableRelation><Name>H</Name>${o}<RelatedTable>Header</RelatedTable></AxTableRelation></Relations>`);
  assert.deepEqual(risks(await one(rel(''), rel('<OnDelete>Cascade</OnDelete>'))), ['Deleting a Header record also deletes its DPTable records.']);
  const act = a => table(`<DeleteActions>${a && `<AxTableDeleteAction><Name>X</Name><DeleteAction>${a}</DeleteAction><Table>X</Table></AxTableDeleteAction>`}</DeleteActions>`);
  assert.match(risks(await one(act('Restricted'), act('')))[0], /The delete rule is gone/);
  assert.deepEqual(risks(await one(act('Restricted'), act('Cascade'))), ['Deleting a DPTable record also deletes its X records.']);
  assert.equal(tableLinks(parseXml(rel('')), 'DPTable').length, 1);
});

// ---------- links to the rest of the repo ----------

const REPO = {
  'AxEnum/DPRating': item('AxEnum', 'DPRating', '<EnumValues><AxEnumValue><Name>NotRated</Name></AxEnumValue><AxEnumValue><Name>High</Name><Value>1</Value></AxEnumValue></EnumValues>'),
  'AxEdt/DPRatingId': item('AxEdt', 'DPRatingId', '<EnumType>DPRating</EnumType>'),
  'AxTableExtension/VendTable.DP': item('AxTableExtension', 'VendTable.DP', field('DPRate', '<ExtendedDataType>DPRatingId</ExtendedDataType>', 'Enum')),
  'AxFormExtension/VendTable.DP': item('AxFormExtension', 'VendTable.DP', '<Controls><AxFormExtensionControl><Name>c</Name><FormControl i:type="AxFormComboBoxControl"><Name>Rate</Name><DataField>DPRate</DataField><DataSource>VendTable</DataSource></FormControl><Parent>General</Parent></AxFormExtensionControl></Controls>'),
  'AxClass/DPJob': klass({ main: 'public static void main(Args _args)\n{\n    new DPJob().run();\n}', run: 'public void run()\n{\n    VendTable vendTable;\n    // CustTable custTable;\n    while select forupdate vendTable\n        where vendTable.DPRate == DPRating::NotRated\n    {\n        vendTable.DPRate = DPRating::High;\n        vendTable.update();\n    }\n}' }, 'class DPJob\n{\n}', 'DPJob'),
  'AxMenuItemAction/DPJob': item('AxMenuItemAction', 'DPJob', '<Object>DPJob</Object><ObjectType>Class</ObjectType>'),
  'AxClass/DPOther': klass({ run: 'public void run()\n{\n    // DPRating DPRate VendTable\n    info("DPRating::High");\n}' }, 'class DPOther\n{\n}', 'DPOther'),
};
const without = key => { const { [key]: xml, ...rest } = REPO; return [xml, rest]; };

test('stored in, used in, written by and shown on come from real links', async () => {
  const [e, rest] = without('AxEnum/DPRating');
  const o = await one(e, e.replace('<Value>1<', '<Value>2<'), rest);
  assert.deepEqual([fact(o, 'Stored in'), fact(o, 'Used in')], [['VendTable.DPRate'], ['DPJob.run']], 'found through the EDT; comments and strings do not count');
  const [t, others] = without('AxTableExtension/VendTable.DP');
  const f = row(await one(null, t, others), 'DPRate');
  assert.deepEqual([fact(f, 'Written by'), fact(f, 'Shown on')], [['DPJob.run'], ['VendTable form']]);
  assert.deepEqual(f.effects.map(x => x.text), ['Existing VendTable records: NotRated (value 0)']);
  assert.equal(f.settings, 'Mandatory not set · AllowEdit not set');
});

test('a class says who starts it and what it writes', async () => {
  const [c, rest] = without('AxClass/DPJob');
  const o = await one(null, c, rest);
  assert.deepEqual(fact(o, 'Started by'), ['action menu item DPJob']);
  assert.deepEqual(row(o, 'run').text, ['updates VendTable where DPRate == NotRated']);
  assert.deepEqual(row(o, 'main').text, ['calls run']);
});

test('not found: privilege, menu, label, and never when the repo could not be read', async () => {
  const [m, rest] = without('AxMenuItemAction/DPJob');
  const bad = m.replace('<Object>', '<HelpText>@DP:Nope</HelpText><Object>');
  assert.deepEqual((await one(null, bad, rest)).missing.map(x => `${x.what} ${x.name}`), ['Privilege for action menu item DPJob', 'Menu or form that contains menu item DPJob', 'Label @DP:Nope']);
  assert.deepEqual((await one(null, bad, rest, { whole: false })).missing.map(x => x.what), ['Label']);
  const granted = { 'AxSecurityPrivilege/DPPriv': privilege({ DPJob: '' }), 'AxMenuExtension/Tax.DP': item('AxMenuExtension', 'Tax.DP', '<Elements><AxMenuExtensionElement><Name>x</Name><MenuElement><Name>x</Name><MenuItemName>DPJob</MenuItemName></MenuElement></AxMenuExtensionElement></Elements>') };
  const o = await one(null, m, { ...rest, ...granted });
  assert.deepEqual([o.missing, fact(o, 'On'), fact(o, 'Privileges')], [[], ['menu Tax'], ['DPPriv']]);
});

test('a removed method or object that is still used', async () => {
  const [c, rest] = without('AxClass/DPOther');
  const caller = { 'AxClass/DPCaller': klass({ go: 'public void go()\n{\n    DPOther::find();\n}' }, 'class DPCaller\n{\n}', 'DPCaller') };
  const more = c.replace('</Methods>', '<Method><Name>find</Name><Source><![CDATA[\npublic static void find()\n{\n}\n]]></Source></Method></Methods>');
  assert.deepEqual(risks(await one(more, c, { ...rest, ...caller })), ['Still called in DPCaller.go']);
  assert.deepEqual(risks(await one(more, c, rest)), []);
  assert.deepEqual(risks(await one(more, null, { ...rest, ...caller })), ['Still named in DPCaller']);
});

test('reading X++: signatures and data', () => {
  const m = code => methodsOf(parseXml(klass({ run: code })))[0];
  assert.equal(signatureOf(m('[Attr(1)]\npublic static VendTable find(AccountNum _a, boolean _forUpdate = false)\n{\n}')), '(AccountNum, boolean) → VendTable');
  assert.equal(signatureOf(m('void run()\n{\n}')), '()');
  const data = code => dataOf(m(`void run(VendTable _vend)\n{\n${code}\n}`), 'class C { CustTable cust; }', 'DPTable').map(d => [d.verb, d.table, d.where].filter(Boolean).join(' '));
  assert.deepEqual(data('delete_from cust where cust.Blocked == NoYes::Yes;'), ['deletes CustTable Blocked == Yes']);
  assert.deepEqual(data('update_recordset _vend setting Name = "x" where _vend.Name == "";'), ['updates VendTable Name == ""']);
  assert.deepEqual(data('this.doInsert();'), ['inserts DPTable']);
  assert.deepEqual(data('select firstonly RecId from cust exists join _vend where _vend.Name == cust.Name;'), ['reads CustTable', 'reads VendTable']);
  assert.deepEqual(data('list.insert(1);\nform.update();'), [], 'not a record');
});
