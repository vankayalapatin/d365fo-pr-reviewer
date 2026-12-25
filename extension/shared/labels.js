// Label files: "Id=Text" lines, each followed by an optional " ;comment" line.
export function parseLabels(source) {
  const labels = new Map();
  source.replace(/^\uFEFF/, '').split(/\r?\n/).forEach((text, i) => {
    if (/^\s*;/.test(text)) return;
    const eq = text.indexOf('=');
    if (eq > 0) labels.set(text.slice(0, eq).trim(), { text: text.slice(eq + 1), line: i + 1 });
  });
  return labels;
}

// ".../Contoso.en-US.label.txt" -> { file: 'Contoso', lang: 'en-US' }
export function labelFileInfo(path) {
  const m = /([^/]+)\.([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*)\.label\.txt$/.exec(path);
  return m && { file: m[1], lang: m[2] };
}

export function compareLabels(before, after) {
  const old = parseLabels(before);
  const now = parseLabels(after);
  const out = [];
  for (const [id, l] of now) {
    if (!old.has(id)) out.push({ op: 'add', id, after: l.text, line: l.line });
    else if (old.get(id).text !== l.text) out.push({ op: 'mod', id, before: old.get(id).text, after: l.text, line: l.line });
  }
  for (const [id, l] of old) if (!now.has(id)) out.push({ op: 'del', id, before: l.text });
  return out;
}
