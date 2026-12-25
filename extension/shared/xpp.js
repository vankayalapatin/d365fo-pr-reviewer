// X++ text helpers: decide whether an edit is real code, and produce a line diff.

// Code with comments removed and spacing collapsed. Text inside quotes is left exactly
// as it is, so a change inside a string can never be mistaken for a comment or spacing.
export function normalise(code, keepComments = false) {
  let out = '';
  let i = 0;
  const space = () => { if (out && !out.endsWith(' ')) out += ' '; };
  while (i < code.length) {
    const c = code[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      const verbatim = code[i - 1] === '@';
      while (j < code.length && code[j] !== c && code[j] !== '\n') j += code[j] === '\\' && !verbatim ? 2 : 1;
      out += code.slice(i, j + 1);
      i = j + 1;
    } else if (!keepComments && c === '/' && code[i + 1] === '/') {
      while (i < code.length && code[i] !== '\n') i++;
      space();
    } else if (!keepComments && c === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end < 0 ? code.length : end + 2;
      space();
    } else if (/\s/.test(c)) {
      space();
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out.trim();
}

// 'same' | 'spacing' | 'comment' | 'code'
export function editKind(before, after) {
  if (before === after) return 'same';
  if (normalise(before, true) === normalise(after, true)) return 'spacing';
  if (normalise(before) === normalise(after)) return 'comment';
  return 'code';
}

// [{ text, line }] without the blank lines at either end.
export function toLines(code, firstLine) {
  const lines = code.split('\n').map((text, i) => ({ text: text.trimEnd().replace(/\t/g, '    '), line: firstLine + i }));
  while (lines.length && !lines[0].text) lines.shift();
  while (lines.length && !lines[lines.length - 1].text) lines.pop();
  return lines;
}

const MAX_CELLS = 4_000_000;

// [{ op: ' ' | '+' | '-', text, line }]. Removed lines carry their old line number.
export function lineDiff(before, after) {
  const a = before.map(l => l.text.trim());
  const b = after.map(l => l.text.trim());
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const n = a.length - head - tail;
  const m = b.length - head - tail;

  const out = after.slice(0, head).map(l => ({ op: ' ', ...l }));
  if (n * m > MAX_CELLS) {
    // Too big to line up cheaply: show the old block, then the new one.
    before.slice(head, head + n).forEach(l => out.push({ op: '-', ...l }));
    after.slice(head, head + m).forEach(l => out.push({ op: '+', ...l }));
  } else {
    const best = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        best[i][j] = a[head + i] === b[head + j] ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[head + i] === b[head + j]) {
        out.push({ op: ' ', ...after[head + j] });
        i++;
        j++;
      } else if (i < n && (j >= m || best[i + 1][j] >= best[i][j + 1])) {
        out.push({ op: '-', ...before[head + i++] });
      } else {
        out.push({ op: '+', ...after[head + j++] });
      }
    }
  }
  if (tail) after.slice(-tail).forEach(l => out.push({ op: ' ', ...l }));
  return out;
}

// Keep the changed lines and three around them; { op: '~' } marks a gap.
export function onlyNearChanges(lines, around = 3) {
  const keep = new Array(lines.length).fill(false);
  lines.forEach((l, i) => {
    if (l.op !== ' ') for (let k = Math.max(0, i - around); k <= Math.min(lines.length - 1, i + around); k++) keep[k] = true;
  });
  const out = [];
  let gap = false;
  lines.forEach((l, i) => {
    if (!keep[i]) { gap = true; return; }
    if (gap && out.length) out.push({ op: '~' });
    gap = false;
    out.push(l);
  });
  return out;
}
