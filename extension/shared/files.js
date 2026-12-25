// Which files in a repo this tool reads.
import { labelFileInfo } from './labels.js';

const NOT_REVIEWED = new Set(['AxLabelFile', 'AxRuleSet', 'AxIgnoreDiagnosticList', 'AxReference', 'AxResource']);

// ".../Package/Model/AxClass/Name.xml"
export function objectAt(path) {
  const m = /(?:^|\/)([^/]+)\/([^/]+)\/(Ax\w+)\/([^/]+)\.xml$/.exec(path);
  return m && !NOT_REVIEWED.has(m[3]) ? { model: m[2], type: m[3], name: m[4] } : null;
}

export const isProject = path => path.endsWith('.rnrproj');
export const isUseful = path => !!objectAt(path) || isProject(path) || labelFileInfo(path)?.lang.toLowerCase() === 'en-us';
