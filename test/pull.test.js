// The extension's reader must see exactly what a clone sees.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { openClone } from '../src/git.js';
import { openPull, parseDiff, undoDiff, hasId } from '../extension/pull.js';
import { unzip } from '../extension/unzip.js';
import { isUseful } from '../extension/shared/files.js';
import { buildReview } from '../extension/shared/review.js';
import { table, klass, fields } from './helpers.js';

const M = 'Metadata/Pack/Model/';
let dir;
let clone;
let base;
let head;
const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', ...args], { stdio: 'pipe', maxBuffer: 2 ** 28 });
const put = (path, text) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); };
const long = n => Array.from({ length: 60 }, (_, i) => `line${i === n ? 'X' : i}();`).join('\n');

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'pr-pull-'));
  git('init', '-q');
  put(M + 'AxTable/DPTable.xml', '\uFEFF' + table(fields('A', 'B')).replace(/\n/g, '\r\n'));
  put(M + 'AxClass/DPLong.xml', klass({ run: long(-1), stay: long(-1) }));
  put(M + 'AxClass/DPEnd.xml', klass({ run: 'a();' }) + '\n');
  put(M + 'AxClass/DPOldName.xml', klass({ run: long(-1) }));
  put(M + 'AxClass/DPGone.xml', klass({ run: '-- not a header;\n++ this neither;' }));
  put(M + 'AxClass/DPCafé.xml', klass({ run: 'a();' }));
  put(M + 'AxClass/DPUntouched.xml', klass({ run: 'a();' }));
  put(M + 'AxLabelFile/LabelResources/en-US/DP.en-US.label.txt', 'One=First\nTwo=Second');
  put(M + 'AxLabelFile/LabelResources/en-US/Other.en-US.label.txt', 'Hello=Hello there');
  put('Projects/P1/P1.rnrproj', '<Content Include="AxTable\\DPTable">\n<Content Include="AxClass\\DPLong">\n');
  put('Projects/P2/P2.rnrproj', '<Content Include="AxClass\\DPEnd">\n<Content Include="AxClass\\DPGone">\n');
  git('add', '.');
  git('commit', '-qm', 'first');
  base = git('rev-parse', 'HEAD').toString().trim();
  put(M + 'AxTable/DPTable.xml', '\uFEFF' + table(`<Label>@Other:Hello</Label>${fields('A', 'C')}`).replace(/\n/g, '\r\n'));
  put(M + 'AxClass/DPLong.xml', klass({ run: long(30), stay: long(-1), added: 'b();' }));
  put(M + 'AxClass/DPEnd.xml', klass({ run: 'a();\nb();' }));
  renameSync(join(dir, M, 'AxClass/DPOldName.xml'), join(dir, M, 'AxClass/DPNewName.xml'));
  rmSync(join(dir, M, 'AxClass/DPGone.xml'));
  put(M + 'AxClass/DPCafé.xml', klass({ run: 'c();' }));
  put(M + 'AxClass/DPEmpty.xml', '');
  put(M + 'AxMenuItemAction/DPNew.xml', '<AxMenuItemAction><Name>DPNew</Name><Object>DPLong</Object></AxMenuItemAction>');
  put(M + 'AxLabelFile/LabelResources/en-US/DP.en-US.label.txt', 'One=First!\nThree=Third');
  put('Projects/P2/P2.rnrproj', '<Content Include="AxClass\\DPEnd">\n');
  put('some file with spaces.txt', 'x');
  put('logo.bin', Buffer.from([0, 1, 2, 255]));
  git('add', '-A');
  git('commit', '-qm', 'second');
  head = git('rev-parse', 'HEAD').toString().trim();
  clone = openClone(dir);
});
after(() => rmSync(dir, { recursive: true, force: true }));

const diff = () => git('diff', base, head).toString('utf8');
const show = path => { try { return new TextDecoder('utf-8', { ignoreBOM: true }).decode(git('show', `${path.split('/')[1]}:${path.split('/').slice(2).map(decodeURIComponent).join('/')}`)); } catch { return null; } };
const web = async path => path.startsWith('raw/') ? show(path)
  : path.startsWith('tree-list/') ? JSON.stringify({ paths: [...clone.listFiles(head).keys()] })
    : `<a href="/a/b/pull/7/commits/${head}">2</a><a href="/a/b/pull/7/commits/${base}">1</a>`;
// The repo as GitHub's zip: everything inside one folder.
const repo = async (attributes = '') => {
  writeFileSync(join(dir, '.git', 'info', 'attributes'), attributes);
  const files = new Map();
  for await (const [path, text] of unzip(new Uint8Array(git('archive', '--format=zip', '--prefix=repo-1/', head)), isUseful)) files.set(path.slice(7), text);
  return files;
};
// GitHub counts a renamed file as unchanged lines, so the line totals may differ.
const comparable = r => JSON.parse(JSON.stringify({ ...r, added: 0, removed: 0, changes: r.changes.map(c => ({ ...c, commits: 0 })), objects: r.objects.map(o => ({ ...o, version: 0 })) }));

test('the extension and the command build the same review', async () => {
  const asked = [];
  const pull = await openPull({ number: 7, getDiff: async () => diff(), getText: p => { asked.push(p); return web(p); }, getRepo: () => repo() });
  assert.deepEqual(pull.notes, []);
  assert.ok(asked.length <= 3, `one download replaces a request per file, but it asked for ${asked.join(', ')}`);
  assert.equal(pull.head, head, 'finds the right commit even when an older one is listed last');
  const mine = await buildReview(pull, 'base', 'head');
  const real = await buildReview(clone, base, head);
  assert.deepEqual(comparable(mine), comparable(real));
  assert.equal(mine.files, 13);
  assert.ok(mine.objects.some(o => o.name === 'DPCafé'));
});

test('line ends changed by the download are noticed', async () => {
  const pull = await openPull({ number: 7, getDiff: async () => diff(), getText: web, getRepo: () => repo('*.xml text eol=crlf\n') });
  assert.deepEqual(pull.notes, []);
  assert.deepEqual(comparable(await buildReview(pull, 'base', 'head')), comparable(await buildReview(clone, base, head)));
});

test('without the repo download the pull request is still reviewed, and says what is missing', async () => {
  // Only what the rest of the repo would add may differ: links, and what was not found.
  const bare = r => { const { whole, ...rest } = comparable(r); return { ...rest, objects: rest.objects.map(o => ({ ...o, facts: 0, missing: 0, effects: 0, rows: o.rows.map(x => ({ ...x, facts: 0 })) })) }; };
  const pull = await openPull({ number: 7, getDiff: async () => diff(), getText: web, getRepo: async () => { throw new Error('it is larger than 60 MB'); } });
  assert.match(pull.notes[0], /larger than 60 MB/);
  const mine = await buildReview(pull, 'base', 'head');
  assert.equal(mine.whole, false);
  assert.deepEqual(bare(mine), bare(await buildReview(clone, base, head)));
});

test('a damaged download is refused', async () => {
  const read = async bytes => { for await (const _ of unzip(bytes, () => true)); };
  await assert.rejects(read(new TextEncoder().encode('<html>Sign in to GitHub to continue</html>')), /did not send a zip/);
  const zip = new Uint8Array(git('archive', '--format=zip', head));
  await assert.rejects(async () => { for await (const _ of unzip(zip, () => true, 100)); }, /too much text/);
});

test('a wrong version of a file is never used', async () => {
  const wrong = async path => path.startsWith('raw/') ? `${show(path)} ` : web(path);
  await assert.rejects(openPull({ number: 7, getDiff: async () => diff(), getText: wrong }), /could not be found/);
  const oneWrong = async path => path.endsWith('DPEnd.xml') ? 'something else' : web(path);
  const pull = await openPull({ number: 7, getDiff: async () => diff(), getText: oneWrong });
  assert.match(pull.notes[0], /1 edited file could not be read/);
  const review = await buildReview(pull, 'base', 'head');
  assert.deepEqual(!!review.objects.find(o => o.name === 'DPEnd').error, true);
});

test('without the file list it still works, and says so', async () => {
  const pull = await openPull({ number: 7, getDiff: async () => diff(), getText: async p => p.startsWith('tree-list/') ? null : web(p) });
  assert.match(pull.notes[0], /list of files/);
  assert.equal((await buildReview(pull, 'base', 'head')).objects.length, 9);
});

test('odd or broken diffs', async () => {
  assert.throws(() => parseDiff('<html>Sign in</html>'), /did not send a diff/);
  assert.throws(() => parseDiff(diff().slice(0, diff().indexOf('@@ -') + 60)), /cut off/);
  assert.deepEqual(parseDiff(''), []);
  assert.throws(() => undoDiff('x\n', parseDiff(diff())[0].hunks), /does not fit/);
  assert.equal(await hasId('hello\n', 'ce01362'), true);
  assert.equal(await hasId('hello', 'ce01362'), false);
});
