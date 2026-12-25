import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseXml, allText } from '../extension/shared/xml.js';
import { editKind, toLines, lineDiff, onlyNearChanges } from '../extension/shared/xpp.js';
import { describe, isQuiet } from '../extension/shared/describe.js';
import { compareLabels, labelFileInfo } from '../extension/shared/labels.js';
import { table, klass, privilege, fields, index, item, one } from './helpers.js';

const review = (before, after) => { const [b, a] = [before, after].map(parseXml); return describe({ type: a.tag, name: 'X', path: `P/M/${a.tag}/X.xml`, status: 'M', before: b, after: a }); };

test('XML: line numbers, entities and CDATA', () => {
  const x = parseXml('\uFEFF<?xml version="1.0"?>\r\n<A>\r\n <B k="1 &lt; 2">x &amp; y</B>\r\n <C><![CDATA[a < b]]></C>\r\n</A>');
  assert.equal(x.children[0].line, 3);
  assert.equal(x.children[0].text, 'x & y');
  assert.equal(x.children[0].attrs.k, '1 < 2');
  assert.equal(x.children[1].text, 'a < b');
  assert.match(allText(x), /a < b/);
});

test('XML: broken files give an error, never a hang', () => {
  for (const bad of ['', '<A>', '<A><B></A>', '<A><![CDATA[x</A>', '<A', '<<<<<<< HEAD\n<A/>', 'text only']) assert.throws(() => parseXml(bad), undefined, bad);
});

test('code edits: comments and spacing are told apart from code', () => {
  assert.equal(editKind('a = 1;', 'a  =\n 1;'), 'spacing');
  assert.equal(editKind('a = 1;', '/// doc\na = 1; // note'), 'comment');
  assert.equal(editKind('a = 1;', 'a = 2;'), 'code');
});

test('code edits: text inside quotes is never treated as a comment or spacing', () => {
  assert.equal(editKind('f("a  b");', 'f("a b");'), 'code');
  assert.equal(editKind('f("http://one");', 'f("http://two");'), 'code');
  assert.equal(editKind("f('/*', a, '*/');", "f('/*', b, '*/');"), 'code');
  assert.equal(editKind('f("x\\"//1");', 'f("x\\"//2");'), 'code');
  assert.equal(editKind('f(@"c:\\", "//1");', 'f(@"c:\\", "//2");'), 'code');
});

test('code edits: commenting code out counts as code', () => {
  assert.equal(editKind('a();\nb();', 'a();\n// b();'), 'code');
});

test('line diff keeps old and new line numbers', () => {
  const d = lineDiff(toLines('\na\nb\nc', 10), toLines('\na\nx\nc', 20));
  assert.deepEqual(d.map(l => l.op + l.text + l.line), [' a21', '-b12', '+x22', ' c23']);
  assert.deepEqual(lineDiff(toLines('a', 1), toLines('a\nb', 1)).map(l => l.op), [' ', '+']);
  assert.equal(onlyNearChanges(lineDiff(toLines('1\n2\n3\n4\n5\n6\n7\n8', 1), toLines('x\n2\n3\n4\n5\n6\n7\ny', 1))).filter(l => l.op === '~').length, 0);
  assert.equal(onlyNearChanges(lineDiff(toLines('1\n2\n3\n4\n5\n6\n7\n8\n9\n10', 1), toLines('x\n2\n3\n4\n5\n6\n7\n8\n9\ny', 1))).filter(l => l.op === '~').length, 1);
});

test('reordering is folded only where position means nothing', () => {
  const moved = review(table(fields('A', 'B')), table(fields('B', 'A')));
  assert.equal(isQuiet(moved), true);
  assert.equal(moved.quiet.moved, 1);
  const idx = review(table(index('A', 'B')), table(index('B', 'A')));
  assert.equal(isQuiet(idx), false);
});

test('a moved and edited field is reported as one edit, not remove and add', () => {
  const o = review(table('<Fields><AxTableField><Name>A</Name></AxTableField><AxTableField><Name>B</Name><Mandatory>No</Mandatory></AxTableField></Fields>'),
    table('<Fields><AxTableField><Name>B</Name><Mandatory>Yes</Mandatory></AxTableField><AxTableField><Name>A</Name></AxTableField></Fields>'));
  assert.equal(o.nodes.length, 0);
  assert.deepEqual(o.props.map(p => [p.on, p.prop, p.before, p.after]), [['B', 'Mandatory', 'No', 'Yes']]);
});

test('access: every kind of grant, and edits inside a grant', () => {
  const read = '<Grant><Read>Allow</Read></Grant>';
  const o = review(privilege({ Menu: read }), privilege({ Menu: '<Grant><Delete>Allow</Delete><Read>Allow</Read></Grant>' }));
  assert.deepEqual(o.access.map(a => [a.name, a.before, a.after]), [['Menu', 'read', 'delete, read']]);
  assert.equal(review(privilege({ M: '<GrantPastData><Read>Allow</Read></GrantPastData>' }), privilege({ M: read })).access[0].before, 'read (past data only)');
  assert.equal(review(privilege({ M: read }), privilege({ M: '<Grant><Read>Deny</Read></Grant>' })).access[0].after, 'denied: read');
  assert.equal(review(privilege({ M: read }), privilege({})).access[0].after, undefined);
});

const toXml = n => `<${n.tag}${Object.entries(n.attrs).map(([k, v]) => ` ${k}="${v}"`).join('')}>${n.children.length ? n.children.map(toXml).join('') : `<![CDATA[${n.text}]]>`}</${n.tag}>`;
test('no single edit is ever hidden', async () => {
  const samples = [
    ['AxTable', table(`<Label>@DP:X</Label>${fields('A', 'B')}${index('A', 'B')}<FieldGroups><AxTableFieldGroup><Name>G</Name><Fields><AxTableFieldGroupField><DataField>A</DataField></AxTableFieldGroupField></Fields></AxTableFieldGroup></FieldGroups>`)],
    ['AxClass', klass({ run: 'void run()\n{\n  super();\n}' })],
    ['AxSecurityPrivilege', privilege({ Menu: '<Grant><Read>Allow</Read></Grant>', Other: '<GrantCurrentData><Read>Allow</Read></GrantCurrentData>' })],
  ];
  const pairs = [];
  let edits = 0;
  for (const [type, source] of samples) {
    const base = parseXml(source);
    const places = [];
    (function walk(n, at) { n.children.forEach((c, i) => { places.push([...at, i]); walk(c, [...at, i]); }); })(base, []);
    for (const at of places) for (const mode of ['change', 'remove']) {
      const copy = structuredClone(base);
      const parent = at.slice(0, -1).reduce((n, i) => n.children[i], copy);
      const node = parent.children[at.at(-1)];
      if (mode === 'remove') parent.children.splice(at.at(-1), 1);
      else if (node.children.length) continue;
      else node.text = /Source|Declaration/.test(node.tag) ? node.text + '\nint x;' : node.text.trim() + 'Z';
      edits++;
      assert.equal(isQuiet(describe({ type, name: 'X', path: `P/M/${type}/X.xml`, status: 'M', before: base, after: copy })), false, `${mode} ${type} ${node.tag}`);
      pairs.push([source, toXml(copy), `${mode} ${type} ${node.tag}`]);
    }
  }
  assert.ok(edits > 50);
  for (const [before, after, what] of pairs) { const o = await one(before, after); assert.ok(o && !o.error && !o.quiet && o.rows.length + o.effects.length > 0, `not in the review: ${what}`); }
});

test('labels', () => {
  assert.deepEqual(labelFileInfo('a/en-US/Contoso.en-US.label.txt'), { file: 'Contoso', lang: 'en-US' });
  assert.deepEqual(compareLabels('A=One\r\n ;note\r\nB=Two', '\uFEFFB=2=Two\nC=New').map(r => [r.op, r.id, r.after]), [['mod', 'B', '2=Two'], ['add', 'C', 'New'], ['del', 'A', undefined]]);
});

test('field group edits keep the name of their group, and a setting is not listed twice', () => {
  const group = (...names) => table(`<FieldGroups><AxTableFieldGroup><Name>Overview</Name><Fields>${names.map(n => `<AxTableFieldGroupField><DataField>${n}</DataField></AxTableFieldGroupField>`).join('')}</Fields></AxTableFieldGroup></FieldGroups>`);
  assert.deepEqual(review(group('A'), group('A', 'B')).fieldGroups, [{ name: 'Overview', add: ['B'], del: [] }]);
  const form = inner => `<AxFormExtension xmlns:i="x"><Name>F</Name><Controls>${inner}</Controls></AxFormExtension>`;
  const control = '<AxFormExtensionControl><Name>C</Name><FormControl i:type="AxFormDateControl"><Name>D</Name><Type>Date</Type></FormControl></AxFormExtensionControl>';
  assert.equal(review(form(''), form(control)).nodes[0].details.filter(([k]) => k === 'Type').length, 1);
});

test('a form control moved to another group is a move, with what else changed in it', async () => {
  const control = (name, inner = '', kids = '') => `<AxFormControl i:type="AxFormGroupControl"><Name>${name}</Name>${inner}<Controls>${kids}</Controls></AxFormControl>`;
  const form = kids => item('AxForm', 'DPForm', `<Design><Controls>${control('Main', '', kids)}</Controls></Design>`);
  const o = await one(form(control('Vendor')), form(control('New', '', control('Vendor', '<Visible>No</Visible>') + control('Extra'))));
  assert.deepEqual(o.rows.map(r => [r.name, r.op, r.text.join('; ')]), [['New', 'add', 'under Main'], ['Vendor', 'mod', 'moved from Main to New; Visible not set → No']]);
  assert.match(o.rows[0].settings, /Vendor, Extra/);
});
