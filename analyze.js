#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openClone } from './src/git.js';
import { buildReview } from './extension/shared/review.js';
import { toComment, MARKER } from './src/comment.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const HELP = `Turns a D365 F&O pull request into one readable review page.

  node analyze.js <number or link> [options]     review a pull request
  node analyze.js --base <ref> [--head <ref>]    compare two branches or commits, offline

  --post             also write the review into the pull request, as one comment
                     (run it again to update that comment; needs the gh command line)
  --clone <folder>   your local clone of the repo (default: current folder)
  --base <ref>       what to compare against (default: the pull request's own base)
  --head <ref>       only without a pull request (default: HEAD)
  --lang <code>      label language to show (default: en-US)
  --out <file>       where to save the page (default: out/ in this tool's folder)
  --open             open the page when done
`;

try {
  await main();
} catch (e) {
  console.error(`Error: ${e.stderr?.toString().trim() || e.message}`);
  process.exitCode = 1;
}

async function main() {
  const { values: opt, positionals } = parseArgs({
    allowPositionals: true,
    options: { clone: { type: 'string', default: '.' }, base: { type: 'string' }, head: { type: 'string' }, lang: { type: 'string' }, out: { type: 'string' }, open: { type: 'boolean' }, post: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (opt.help || (!positionals.length && !opt.base)) return console.log(HELP);
  if (positionals.length > 1) throw new Error('Give one pull request at a time');
  if (positionals.length && opt.head) throw new Error('--head is only for comparing without a pull request');

  if (opt.post && !positionals.length) throw new Error('--post needs a pull request number or link');

  const started = Date.now();
  const clone = openClone(resolve(opt.clone));
  if (!clone.attempt(['rev-parse', '--git-dir'])) throw new Error(`${resolve(opt.clone)} is not a git clone. Use --clone <folder>`);
  const repo = repoOf(clone);
  const source = positionals.length ? pullRequest(clone, repo, positionals[0], opt.base) : { head: clone.commit(opt.head ?? 'HEAD'), base: clone.commit(opt.base), title: `${opt.base} → ${opt.head ?? 'HEAD'}` };
  const base = clone.attempt(['merge-base', source.base, source.head]);
  if (!base) throw new Error('The two versions share no history');
  const fetched = Date.now();

  const review = { ...await buildReview(clone, base, source.head, { lang: opt.lang }), repo: repo?.name, host: repo?.host, number: source.number, title: source.title, head: source.head };
  if (!review.files) throw new Error('No differences found. For a merged pull request, pass --base <commit it was merged onto>');

  const out = opt.out ? resolve(opt.out) : join(HERE, 'out', `${(repo?.name ?? 'local').replace(/\W+/g, '-')}-${source.number ? `pr-${source.number}` : `${base.slice(0, 7)}-${source.head.slice(0, 7)}`}.html`);
  mkdirSync(dirname(out), { recursive: true });
  const data = JSON.stringify(review).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');
  const read = (...path) => readFileSync(join(HERE, ...path), 'utf8');
  writeFileSync(out, read('src', 'page.html')
    .replace('/*CSS*/', () => read('extension', 'shared', 'view.css'))
    .replace('/*VIEW*/', () => read('extension', 'shared', 'view.js').replace(/^export /gm, ''))
    .replace('/*DATA*/null', () => data));

  console.log(`${review.files} files, ${review.objects.length} objects`);
  for (const c of review.changes) console.log(`  ${String(c.size).padStart(4)}  ${c.name}`);
  if (source.expected !== undefined && source.expected !== review.files) console.log(`Warning: GitHub lists ${source.expected} files, this review has ${review.files}. The base may differ.`);
  console.log(`Fetched in ${fetched - started} ms, analyzed in ${Date.now() - fetched} ms\n${out} (${Math.round(statSync(out).size / 1024)} KB)`);
  if (opt.post) console.log(postComment(repo, source.number, toComment(review)));
  if (opt.open) openFile(out);
}

function repoOf(clone) {
  const url = clone.attempt(['remote', 'get-url', 'origin']);
  const m = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)([^/:]+)(?::\d+)?[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url ?? '');
  return m && { host: m[1], name: m[2] };
}

function pullRequest(clone, repo, given, baseOption) {
  const m = /^#?(\d+)$|^https:\/\/([^/]+)\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(given);
  if (!m) throw new Error(`"${given}" is not a pull request number or link`);
  if (!repo) throw new Error('This clone has no GitHub "origin" remote');
  const number = Number(m[1] ?? m[4]);
  if (m[3] && m[3].toLowerCase() !== repo.name.toLowerCase()) throw new Error(`That link is for ${m[3]}, but this clone is ${repo.name}`);

  const ref = `refs/d365-pr-review/${number}`;
  clone.text(['fetch', '--quiet', '--no-tags', 'origin', `+refs/pull/${number}/head:${ref}`]);
  const head = clone.commit(ref);
  const info = askGitHub(repo, number);
  const title = info?.title ?? `Pull request ${number}`;
  if (baseOption) return { number, title, head, base: clone.commit(baseOption) };
  if (info) {
    if (!clone.attempt(['cat-file', '-e', `${info.base}^{commit}`]) && clone.attempt(['cat-file', '-t', info.base]) !== 'commit') clone.text(['fetch', '--quiet', '--no-tags', 'origin', info.base]);
    return { number, title, head, base: clone.commit(info.base), expected: info.files };
  }
  // Without the GitHub command line, compare with the default branch.
  clone.text(['fetch', '--quiet', '--no-tags', 'origin', '+HEAD:refs/d365-pr-review/default']);
  const main = clone.commit('refs/d365-pr-review/default');
  if (clone.attempt(['merge-base', main, head]) !== head) return { number, title, head, base: main };
  const merge = clone.text(['log', '--merges', '--format=%P', main]).split('\n').map(l => l.split(' ')).find(p => p[1] === head);
  if (!merge) throw new Error('This pull request is already merged. Pass --base <commit it was merged onto>');
  return { number, title, head, base: merge[0] };
}

function askGitHub(repo, number) {
  try {
    const raw = execFileSync('gh', ['api', '--hostname', repo.host, `repos/${repo.name}/pulls/${number}`], { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 2 ** 26 });
    const pr = JSON.parse(raw);
    return { title: pr.title, base: pr.base.sha, files: pr.changed_files };
  } catch {
    return null;
  }
}

// Updates the comment this account posted earlier, or adds a new one.
function postComment(repo, number, body) {
  const api = (path, args = [], input) => {
    try {
      return execFileSync('gh', ['api', '--hostname', repo.host, path, ...args], { input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 2 ** 26 }).toString().trim();
    } catch (e) {
      throw new Error(e.code === 'ENOENT' ? '--post needs the GitHub command line (gh), signed in' : `GitHub did not accept the comment: ${e.stderr?.toString().trim() || e.message}`);
    }
  };
  const me = api('user', ['--jq', '.login']);
  const mine = api(`repos/${repo.name}/issues/${number}/comments?per_page=100`, ['--paginate', '--jq', `.[] | select(.user.login == "${me}" and (.body | startswith("${MARKER}"))) | .id`]).split('\n')[0];
  const [path, method] = mine ? [`repos/${repo.name}/issues/comments/${mine}`, 'PATCH'] : [`repos/${repo.name}/issues/${number}/comments`, 'POST'];
  return `${mine ? 'Updated' : 'Posted'}: ${api(path, ['--method', method, '--input', '-', '--jq', '.html_url'], JSON.stringify({ body }))}`;
}

function openFile(file) {
  const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [file]] : process.platform === 'darwin' ? ['open', [file]] : ['xdg-open', [file]];
  try { execFileSync(cmd, args, { stdio: 'ignore' }); } catch { /* explorer returns 1 even when it works */ }
}
