import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toComment, MARKER } from '../src/comment.js';
import { table, klass, fields, reviewOf } from './helpers.js';

const comment = async (before, after) => toComment({ ...await reviewOf(before, after), host: 'github.com', repo: 'a/b', number: 7, head: 'abcdef1234' });

test('the comment shows changes, effects and code, with links into the diff', async () => {
  const text = await comment({ 'AxTable/DPTable': table(fields('A', 'B')), 'AxClass/DPClass': klass({ run: 'a();' }) }, { 'AxTable/DPTable': table(fields('A')), 'AxClass/DPClass': klass({ run: 'ttsbegin;\na();' }) });
  assert.ok(text.startsWith(MARKER));
  assert.match(text, /\*\*!\*\* What is stored in this field is lost/);
  assert.match(text, /```diff\n[\s\S]*\+ttsbegin;/);
  assert.match(text, /\/pull\/7\/files#diff-[0-9a-f]{64}R\d+/);
});

test('names and code cannot notify people, link other issues or break the layout', async () => {
  const text = await comment({ 'AxClass/DPClass': klass({ run: 'a();' }) }, { 'AxTable/A': table('<Label>@Team:x | y</Label><HelpText>see #12 &lt;b&gt;</HelpText>', 'A|B').replace('A|B', 'A'), 'AxClass/DPClass': klass({ run: 's = "```";' }) });
  const outsideCode = text.replace(/(`{3,})diff[\s\S]*?\n\1/g, '');
  assert.doesNotMatch(outsideCode, /@\w|#\d/);
  assert.match(outsideCode, /x \\\| y/);
  assert.match(text, /````diff/);
});

test('a huge review stays under the GitHub limit and says what is missing', async () => {
  const run = Array.from({ length: 200 }, (_, i) => `call${i}();`).join('\n');
  const text = await comment({}, Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`AxClass/DPObject${i}`, klass({ run }, 'class X\n{\n}', `DPObject${i}`)])));
  assert.ok(text.length < 65_536, String(text.length));
  assert.match(text, /objects did not fit in a GitHub comment/);
});
