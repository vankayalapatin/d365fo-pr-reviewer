// Writes the review as one GitHub comment, in the same order and words as the page.
export const MARKER = '<!-- d365-pr-review -->';
const LIMIT = 65_000; // GitHub refuses comments over 65,536 characters.
const FEW = 10; // Up to this many objects, sections start open.

// Zero-width spaces stop "@Name" from notifying people and "#12" from linking to other issues.
const quiet = s => s.replace(/@(?=\w)/g, '@\u200b').replace(/#(?=\d)/g, '#\u200b');
const esc = s => quiet(String(s ?? '').replace(/\s+/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/[\\`*_[\]|~]/g, '\\$&'));
// Markdown is not read inside <summary>, so only HTML needs escaping there.
const html = s => quiet(String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'));
const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
const fold = (title, body, open) => `<details${open ? ' open' : ''}><summary>${title}</summary>\n\n${body}\n\n</details>`;
const STATUS = { A: 'new', M: 'changed', D: 'deleted' };
const OP = { add: 'new', del: 'removed', mod: '' };

export function toComment(review) {
  const link = (text, anchor, line, side = 'R') => `[${text}](https://${review.host}/${review.repo}/pull/${review.number}/files#diff-${anchor}${line ? side + line : ''})`;
  const at = (o, line, side) => line ? ` (${link(`line ${line}`, o.anchor, line, side)})` : '';
  const effects = (o, list) => list.map(e => `${e.risk ? '**!** ' : ''}${esc(e.text)}${at(o, e.line)}`);
  const facts = list => list.map(f => `${esc(f.k)}: ${f.refs.map(r => esc(r.name)).join(', ')}${f.more ? ` and ${f.more} more` : ''}`);

  function objectText(o, open) {
    const whole = o.status !== 'M' && !/Extension$/.test(o.type);
    const parts = [link('Open in Files changed', o.anchor)];
    if (o.error) parts.push(`**!** ${esc(o.error)}`);
    parts.push([...o.about.filter(Boolean).map(esc), ...effects(o, o.effects), ...facts(o.facts)].map(t => `- ${t}`).join('\n'));
    for (const r of o.rows) {
      const text = [whole ? '' : OP[r.op], r.text.map(esc).join('; ')].filter(Boolean).join(', ');
      const more = [r.settings && esc(r.settings), r.groups && `Added to field group ${esc(r.groups.join(', '))}`, r.place?.length && `In ${esc(r.place.join(' › '))}`, ...effects(o, r.effects), ...facts(r.facts)].filter(Boolean);
      parts.push([`**${esc(r.kind && r.kind !== 'method' ? `${r.kind} ` : '')}${esc(r.name)}** ${text}${at(o, r.code ? r.code.line : r.line, r.op === 'del' ? 'L' : 'R')}`, ...more.map(t => `- ${t}`)].join('\n'));
      if (r.code?.lines.length) {
        const code = r.code.lines.map(l => l.op === '~' ? '@@ … @@' : `${l.op}${l.text}`).join('\n');
        const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map(m => m[0].length + 1)));
        parts.push(`${fence}diff\n${code}\n${fence}`);
      }
    }
    if (o.quietText) parts.push(`Not shown: ${esc(o.quietText)}.`);
    const risks = o.effects.concat(o.rows.flatMap(r => r.effects)).some(e => e.risk) || o.error;
    return fold(`${html(o.typeName)} <b>${html(o.name)}</b> ${STATUS[o.status]}${risks ? ' <b>!</b>' : ''}`, parts.filter(Boolean).join('\n\n'), open);
  }

  const foot = `<sub>Made by a script from the files at ${review.head.slice(0, 7)}, no AI. A **!** marks something to check, not a mistake.</sub>`;
  // Fill the comment until it is full; what does not fit is still named, or at least counted.
  const out = [MARKER];
  let room = LIMIT - MARKER.length - foot.length - 600;
  const add = text => { if (text.length + 2 > room) return false; out.push(text); room -= text.length + 2; return true; };
  const few = review.objects.length <= FEW;
  const left = [];
  for (const change of review.changes) {
    const own = review.objects.filter(o => o.change === change.name).sort((a, b) => a.quiet - b.quiet || a.order - b.order || a.name.localeCompare(b.name));
    if (!add(`### ${esc(change.name)}\n${count(own.length, 'object')}`)) { left.push(...own); continue; }
    for (const o of own.filter(o => !o.quiet)) if (!add(objectText(o, few))) left.push(o);
    const folded = own.filter(o => o.quiet);
    if (folded.length && !add(`Only comments, spacing or harmless moves: ${folded.map(o => link(esc(o.name), o.anchor)).join(', ')}`)) left.push(...folded);
    const missing = new Map();
    for (const m of own.flatMap(o => o.missing)) missing.set(m.what, (missing.get(m.what) ?? new Set()).add(m.name));
    if (missing.size) add(`**Not found**\n${[...missing].map(([what, names]) => `- ${esc(what)} ${[...names].slice(0, 12).map(esc).join(', ')}${names.size > 12 ? ` and ${names.size - 12} more` : ''}`).join('\n')}`);
  }
  if (review.labels.length) {
    const rows = review.labels.map(l => `| ${l.stillUsed ? '**!** removed, still used in the code' : OP[l.op] || 'changed'} | ${l.op === 'mod' ? `~~${esc(l.before)}~~ ` : ''}${esc(l.after ?? l.before)} | ${esc(l.id)} |`);
    add(fold(`Labels (${rows.length})`, `| | Text | Label |\n|---|---|---|\n${rows.join('\n')}`)) || add(`Labels: ${count(rows.length, 'change')}, too many to list here.`);
  }
  if (review.otherFiles.length) {
    add(fold(`Other files (${review.otherFiles.length})`, review.otherFiles.map(f => `- ${link(esc(f.path), f.anchor)}`).join('\n'))) || add(`Other files: ${review.otherFiles.length}, too many to list here.`);
  }
  if (left.length) {
    const names = left.map(o => link(esc(o.name), o.anchor));
    const note = `**${count(left.length, 'object')} did not fit in a GitHub comment.** Run the command without \`--post\` to read them all.`;
    while (names.length && names.join(', ').length > room - note.length - 60) names.pop();
    out.push(`${note} ${names.length < left.length ? `The first ${names.length}: ` : ''}${names.join(', ')}`);
  }
  return [...out, foot].join('\n\n');
}
