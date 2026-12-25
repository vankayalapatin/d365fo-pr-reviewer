// Small D365 files, and a review of an edit to a small repo.
import { buildReview } from '../extension/shared/review.js';

const wrap = (type, name, inner) => `<?xml version="1.0" encoding="utf-8"?>\n<${type} xmlns:i="http://www.w3.org/2001/XMLSchema-instance">\n\t<Name>${name}</Name>\n${inner}\n</${type}>`;
export const item = wrap;
export const table = (inner, name = 'DPTable') => wrap('AxTable', name, inner);
export const klass = (methods, declaration = 'class DPClass\n{\n}', name = 'DPClass') => wrap('AxClass', name,
  `<SourceCode>\n<Declaration><![CDATA[\n${declaration}\n]]></Declaration>\n<Methods>${Object.entries(methods).map(([n, code]) => `<Method>\n<Name>${n}</Name>\n<Source><![CDATA[\n${code}\n]]></Source>\n</Method>`).join('')}</Methods>\n</SourceCode>`);
export const privilege = grants => wrap('AxSecurityPrivilege', 'DPPriv',
  `<EntryPoints>${Object.entries(grants).map(([n, g]) => `<AxSecurityEntryPointReference><Name>${n}</Name>${g}<ObjectName>${n}</ObjectName></AxSecurityEntryPointReference>`).join('')}</EntryPoints>`);
export const fields = (...names) => `<Fields>${names.map(n => `<AxTableField i:type="AxTableFieldString"><Name>${n}</Name></AxTableField>`).join('')}</Fields>`;
export const field = (name, inner = '', type = 'String') => `<Fields><AxTableField i:type="AxTableField${type}"><Name>${name}</Name>${inner}</AxTableField></Fields>`;
export const index = (...names) => `<Indexes><AxTableIndex><Name>Idx</Name><Fields>${names.map(n => `<AxTableIndexField><DataField>${n}</DataField></AxTableIndexField>`).join('')}</Fields></AxTableIndex></Indexes>`;

// before and after: { 'AxTable/DPTable': xml }. Files only in before are deleted. Labels: 'Id=Text' lines.
export function reviewOf(before, after, { labels = 'Used=Used text', whole } = {}) {
  const at = key => `Metadata/P/M/${key}.xml`;
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const text = new Map([['labels', labels], ...keys.flatMap(k => [[`a:${k}`, after[k]], [`b:${k}`, before[k]]])].filter(([, t]) => t !== undefined));
  return buildReview({
    whole,
    changedFiles: () => keys.filter(k => before[k] !== after[k]).map(k => ({ path: at(k), status: before[k] === undefined ? 'A' : after[k] === undefined ? 'D' : 'M', before: before[k] === undefined ? null : `b:${k}`, after: after[k] === undefined ? null : `a:${k}` })),
    listFiles: which => new Map([['Metadata/P/M/AxLabelFile/LabelResources/en-US/DP.en-US.label.txt', 'labels'], ...keys.filter(k => (which === 'head' ? after : before)[k] !== undefined).map(k => [at(k), `${which === 'head' ? 'a' : 'b'}:${k}`])]),
    readFiles: () => text, commits: () => [{ id: '1', subject: 'Fix #12 for @someone', files: new Set(keys.map(at)) }], lineCounts: () => ({ added: 0, removed: 0 }), contains: () => false,
  }, 'base', 'head');
}
// One object, with other files of the repo around it. Returns that object's part of the review.
export async function one(before, after, rest = {}, options) {
  const key = `${/<(Ax\w+)/.exec(before ?? after)[1]}/${/<Name>([^<]+)/.exec(before ?? after)[1]}`;
  const r = await reviewOf({ ...rest, ...(before && { [key]: before }) }, { ...rest, ...(after && { [key]: after }) }, options);
  return r.objects[0];
}
export const risks = o => [...o.effects, ...o.rows.flatMap(r => r.effects)].filter(e => e.risk).map(e => e.text);
export const says = o => [...o.effects, ...o.rows.flatMap(r => r.effects)].map(e => e.text);
export const row = (o, name) => o.rows.find(r => r.name === name);
export const fact = (x, k) => x.facts.find(f => f.k === k)?.refs.map(r => r.name);
