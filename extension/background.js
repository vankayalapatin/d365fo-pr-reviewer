// Downloads two things from GitHub: the plain diff of a pull request, and the repo as one zip.
// GitHub redirects both to other hosts of its own, which only the extension itself
// (not a script inside the page) may read.
import { unzip } from './unzip.js';
import { isUseful } from './shared/files.js';

const MAX_DIFF = 60_000_000; // the browser refuses messages over 64 MB
const MAX_ZIP = 60_000_000;
const MAX_TEXT = 250_000_000;
const MAX_WAIT = 30_000;
const PART = 8_000_000;
const okRepo = repo => /^[\w.-]+\/[\w.-]+$/.test(repo);

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== 'diff' || !okRepo(message.repo) || !Number.isInteger(message.number)) return false;
  getDiff(message).then(text => reply({ text }), e => reply({ error: e.message }));
  return true; // the reply comes later
});

async function getDiff({ repo, number }) {
  const response = await fetch(`https://github.com/${repo}/pull/${number}.diff`, { credentials: 'include' });
  if (response.status === 404) throw new Error('GitHub did not find this pull request for your account');
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for the diff`);
  if (!/^text\/plain/.test(response.headers.get('content-type') ?? '')) throw new Error('GitHub sent a page instead of the diff. Check that you are signed in');
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > MAX_DIFF) throw new Error('The diff is larger than 60 MB. Use the analyze command for this one');
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
}

// The repo goes back in parts, because it can be larger than one message may be.
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'repo') return;
  const stop = new AbortController();
  port.onDisconnect.addListener(() => stop.abort());
  port.onMessage.addListener(async ({ repo, commit }) => {
    try {
      if (!okRepo(repo) || !/^[0-9a-f]{40}$/.test(commit)) throw new Error('Not a valid repo or commit');
      let files = [];
      let size = 0;
      const send = () => { port.postMessage({ files }); files = []; size = 0; };
      for await (const [path, text] of unzip(await getZip(repo, commit, stop, n => port.postMessage({ bytes: n })), isUseful, MAX_TEXT)) {
        files.push([path.slice(path.indexOf('/') + 1), text]); // GitHub puts everything in one top folder
        if ((size += text.length) > PART) send();
      }
      send();
      port.postMessage({ done: true });
    } catch (e) {
      if (!stop.signal.aborted || stop.signal.reason instanceof Error) try { port.postMessage({ error: e.message }); } catch { /* the page is gone */ }
    }
  });
});

async function getZip(repo, commit, stop, progress) {
  const timer = setTimeout(() => stop.abort(new Error('it took longer than 30 seconds')), MAX_WAIT);
  try {
    const response = await fetch(`https://github.com/${repo}/archive/${commit}.zip`, { credentials: 'include', signal: stop.signal });
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    if (!/zip|octet-stream/.test(response.headers.get('content-type') ?? '')) throw new Error('GitHub sent a page instead');
    const parts = [];
    let size = 0;
    let told = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      size += value.length;
      if (size > MAX_ZIP) { stop.abort(); throw new Error('it is larger than 60 MB'); }
      if (size - told > 2_000_000) progress(told = size);
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const p of parts) { all.set(p, at); at += p.length; }
    return all;
  } finally {
    clearTimeout(timer);
  }
}
