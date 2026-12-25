// Reads everything from a local clone, so no file is downloaded one by one.
import { execFileSync } from 'node:child_process';

const NO_FILE = /^0+$/;

export function openClone(folder) {
  const git = (args, input) => execFileSync('git', ['-C', folder, '-c', 'core.quotepath=off', '-c', 'core.longpaths=true', ...args], { input, maxBuffer: 2 ** 30, stdio: ['pipe', 'pipe', 'pipe'] });
  const text = args => git(args).toString('utf8').trim();
  const attempt = args => { try { return text(args); } catch { return null; } };

  return {
    text,
    attempt,
    commit(ref) {
      if (String(ref).startsWith('-')) throw new Error(`"${ref}" is not a valid branch or commit`);
      const id = attempt(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
      if (!id) throw new Error(`Cannot find "${ref}" in this clone`);
      return id;
    },
    // [{ path, status: 'A'|'M'|'D', before: blobId|null, after: blobId|null }]
    changedFiles(base, head) {
      const parts = git(['diff-tree', '-r', '-z', '--no-renames', base, head]).toString('utf8').split('\0');
      const files = [];
      for (let i = 0; i + 1 < parts.length; i += 2) {
        const [, , before, after, status] = parts[i].split(' ');
        files.push({ path: parts[i + 1], status: status === 'T' ? 'M' : status, before: NO_FILE.test(before) ? null : before, after: NO_FILE.test(after) ? null : after });
      }
      return files;
    },
    // Map(path -> blobId)
    listFiles(commit) {
      const files = new Map();
      for (const row of git(['ls-tree', '-r', '-z', commit]).toString('utf8').split('\0')) {
        const tab = row.indexOf('\t');
        if (tab > 0 && row.startsWith('100')) files.set(row.slice(tab + 1), row.slice(0, tab).split(' ')[2]);
      }
      return files;
    },
    // Map(blobId -> text), all in one git process.
    readFiles(ids) {
      const list = [...new Set(ids)].filter(Boolean);
      const out = new Map();
      if (!list.length) return out;
      const buffer = git(['cat-file', '--batch'], list.join('\n') + '\n');
      let at = 0;
      for (const id of list) {
        const eol = buffer.indexOf(10, at);
        const [, type, size] = buffer.toString('latin1', at, eol).split(' ');
        if (type === 'missing' || size === undefined) { at = eol + 1; continue; }
        const start = eol + 1;
        out.set(id, decode(buffer.subarray(start, start + Number(size))));
        at = start + Number(size) + 1;
      }
      return out;
    },
    commits(base, head) {
      const raw = git(['log', '--no-merges', '--reverse', '--format=%x01%h%x02%s', '--name-only', '-z', `${base}..${head}`]).toString('utf8');
      return raw.split('\x01').slice(1).map(block => {
        const [id, rest] = block.split('\x02');
        const [subject, ...files] = rest.split('\0').map(s => s.replace(/^\n+/, ''));
        return { id, subject: subject.trim(), files: new Set(files.filter(Boolean)) };
      });
    },
    lineCounts(base, head) {
      const s = text(['diff', '--shortstat', '--no-renames', base, head]);
      return { added: Number(/(\d+) insertion/.exec(s)?.[1] ?? 0), removed: Number(/(\d+) deletion/.exec(s)?.[1] ?? 0) };
    },
    // Is this exact text anywhere in the metadata at this commit?
    contains(commit, what) {
      return attempt(['grep', '-l', '-w', '-F', '-e', what, commit, '--', '*.xml', '*.xpp']) !== null;
    },
  };
}

function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString('utf16le');
  return bytes.toString('utf8');
}
