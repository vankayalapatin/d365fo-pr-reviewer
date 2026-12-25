// Runs the real command against a throwaway git repo.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { groupObjects, projectNames } from '../extension/shared/group.js';
import { table, klass, fields } from './helpers.js';

const TOOL = join(dirname(fileURLToPath(import.meta.url)), '..', 'analyze.js');
let dir;
const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { stdio: 'pipe' }).toString().trim();
const put = (path, text) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); };
const run = (...args) => spawnSync(process.execPath, [TOOL, '--clone', dir, '--out', join(dir, '.git', 'r.html'), ...args], { encoding: 'utf8' });
const project = (...names) => names.map(n => `<Content Include="${n}">`).join('\n');
const M = 'Metadata/Pack/Model/';

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'pr-review-'));
  git('init', '-q');
  put(M + 'AxTable/DPTable.xml', table(fields('A', 'B')));
  put(M + 'AxClass/DPOld.xml', klass({}));
  put(M + 'AxClass/DPMerge.xml', klass({}));
  put(M + 'AxLabelFile/LabelResources/en-US/DP.en-US.label.txt', 'Used=Used text\nGone=Old');
  put('Projects/One/One.rnrproj', project('AxTable\\DPTable', 'AxClass\\DPOld'));
  put('Projects/Two/Two.rnrproj', project('AxClass\\DPNew'));
  git('add', '.');
  git('commit', '-qm', 'first');
  git('tag', 'base');
  put(M + 'AxTable/DPTable.xml', table(`<Label>@DP:Used</Label><HelpText>@DP:Gone</HelpText>${fields('A')}`));
  rmSync(join(dir, M + 'AxClass/DPOld.xml'));
  put(M + 'AxClass/DPNew.xml', klass({ run: 'void run() { print "</script><b>"; }' }));
  put(M + 'AxClass/DPMerge.xml', '<<<<<<< HEAD\n' + klass({}));
  put(M + 'AxClass/DPBroken.xml', '<AxClass><Name>DPBroken</Name>\n<<<<<<< HEAD');
  put(M + 'AxLabelFile/LabelResources/en-US/DP.en-US.label.txt', 'Used=Used text 2');
  put('Projects/One/One.rnrproj', project('AxTable\\DPTable'));
  put('logo.bin', Buffer.from([0, 1, 2]));
  git('add', '-A');
  git('commit', '-qm', 'second change');
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('the command writes one page that accounts for every file', () => {
  const r = run('--base', 'base');
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(join(dir, '.git', 'r.html'), 'utf8');
  const data = JSON.parse(/const DATA = (.*);\r?\n/.exec(html)[1]);
  assert.equal(data.objects.length + data.otherFiles.length, data.files);
  assert.equal(data.files, 8);
  const of = name => data.objects.find(o => o.name === name);
  assert.equal(of('DPTable').change, 'One');
  assert.equal(of('DPOld').change, 'One', 'a deleted object is placed by the old project file');
  assert.equal(of('DPNew').change, 'Two');
  for (const name of ['DPMerge', 'DPBroken']) assert.match(of(name).error, /could not be read/, 'a file with conflict markers does not stop the review');
  assert.deepEqual(of('DPTable').rows.find(r => r.name === 'Label').text, ['not set → "Used text 2"']);
  assert.deepEqual(of('DPTable').missing, [{ what: 'Label', name: '@DP:Gone' }]);
  assert.equal(data.labels.find(l => l.id === '@DP:Gone').stillUsed, true);
  assert.equal(html.split('</script>').length, 2, 'code in the review cannot break out of the page');
  assert.deepEqual(data.changes.find(c => c.name === 'One').commits.map(c => c.subject), ['second change']);
});

test('bad input gives a short message, not a stack trace', () => {
  for (const args of [['--base', 'nope'], ['--base', '-x'], ['abc'], ['12'], ['--base', 'base', '--head', 'base'], ['https://github.com/a/b/pull/1']]) {
    const r = run(...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, /^Error: .+/);
    assert.doesNotMatch(r.stderr, /\n\s+at /);
  }
});

test('project names', () => {
  assert.deepEqual([...projectNames(['Proj001', 'Proj002']).values()], ['Proj001', 'Proj002']);
  assert.deepEqual([...projectNames(['Tool', 'Tool_BatchAlerts', 'ToolTests']).values()], ['Tool', 'Batch Alerts', 'Tests']);
});

test('one project for everything is split by references', () => {
  const objects = [];
  for (const set of ['Red', 'Blue']) {
    objects.push({ type: 'AxTable', name: `${set}Table`, model: 'M', text: '', words: new Set() });
    for (let i = 0; i < 9; i++) objects.push({ type: 'AxClass', name: `${set}C${i}`, model: 'M', text: '', words: new Set([`${set}Table`]) });
  }
  const all = new Map(objects.map(o => [`${o.type}/${o.name}`.toLowerCase(), new Set(['Everything'])]));
  for (const projects of [all, new Map()]) {
    const groups = groupObjects(objects, projects, new Set()).map(g => g.name);
    assert.deepEqual([...new Set(groups)], ['Around RedTable', 'Around BlueTable']);
    assert.ok(objects.every((o, i) => groups[i].includes(o.name.startsWith('Red') ? 'Red' : 'Blue')));
  }
});

test('a brand new large model is one change', () => {
  const objects = Array.from({ length: 200 }, (_, i) => ({ type: 'AxClass', name: `C${i}`, model: 'Isv', text: '', words: new Set() }));
  assert.deepEqual([...new Set(groupObjects(objects, new Map(), new Set(['Isv'])).map(g => g.name))], ['New model: Isv']);
});

test('a menu item follows its class into the change the class belongs to', () => {
  const object = (type, name, ...words) => ({ type, name, model: 'M', text: '', words: new Set(words) });
  const objects = [object('AxTable', 'T'), object('AxClass', 'Run', 'Run', 'T'), object('AxMenuItemAction', 'Run', 'Run')];
  assert.deepEqual(groupObjects(objects, new Map([['axtable/t', new Set(['P'])]]), new Set()).map(g => g.name), ['P', 'P', 'P']);
});
