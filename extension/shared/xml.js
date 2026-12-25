// Small XML reader for D365 metadata files. Keeps line numbers, which a browser's
// own parser does not, so every change can link to its line in GitHub.
//
// Node shape: { tag, attrs, children, text, line, textLine }

const NAMED = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decode(text) {
  return text.replace(/&(#x?[0-9a-f]+|\w+);/gi, (whole, name) => {
    if (name[0] === '#') {
      const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[name] ?? whole;
  });
}

export function parseXml(source) {
  const src = source.replace(/^\uFEFF/, '');
  const root = { tag: '#root', attrs: {}, children: [], text: '', line: 1 };
  const stack = [root];
  let pos = 0;
  let line = 1;

  const moveTo = end => {
    for (; pos < end; pos++) if (src.charCodeAt(pos) === 10) line++;
  };
  const find = (what, from) => {
    const at = src.indexOf(what, from);
    if (at < 0) throw new Error(`Line ${line}: expected ${what}`);
    return at;
  };

  while (pos < src.length) {
    const top = stack[stack.length - 1];
    if (src.startsWith('<![CDATA[', pos)) {
      const end = find(']]>', pos);
      top.textLine ??= line;
      top.text += src.slice(pos + 9, end);
      moveTo(end + 3);
    } else if (src.startsWith('<!--', pos)) {
      moveTo(find('-->', pos) + 3);
    } else if (src.startsWith('<?', pos)) {
      moveTo(find('?>', pos) + 2);
    } else if (src.startsWith('<!', pos)) {
      moveTo(find('>', pos) + 1);
    } else if (src.startsWith('</', pos)) {
      const end = find('>', pos);
      const tag = src.slice(pos + 2, end).trim();
      if (tag !== top.tag) throw new Error(`Line ${line}: </${tag}> closes <${top.tag}>`);
      if (top.children.length) top.text = '';
      stack.pop();
      moveTo(end + 1);
    } else if (src[pos] === '<') {
      const end = find('>', pos);
      let body = src.slice(pos + 1, end);
      const selfClosing = body.endsWith('/');
      if (selfClosing) body = body.slice(0, -1);
      const node = { tag: body.match(/^\S+/)?.[0] ?? '', attrs: {}, children: [], text: '', line };
      if (!/^[A-Za-z_][\w:.-]*$/.test(node.tag)) throw new Error(`Line ${line}: <${node.tag.slice(0, 20)}> is not a valid tag`);
      for (const [, key, value] of body.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) {
        if (!key.startsWith('xmlns')) node.attrs[key] = decode(value);
      }
      top.children.push(node);
      if (!selfClosing) stack.push(node);
      moveTo(end + 1);
    } else {
      let end = src.indexOf('<', pos);
      if (end < 0) end = src.length;
      top.textLine ??= line;
      top.text += decode(src.slice(pos, end));
      moveTo(end);
    }
  }
  if (stack.length > 1) throw new Error(`<${stack[stack.length - 1].tag}> is never closed`);
  if (!root.children.length) throw new Error('No XML in this file');
  return root.children[0];
}

export const child = (node, tag) => node?.children.find(c => c.tag === tag);
export const value = (node, tag) => child(node, tag)?.text.trim();
export const isLeaf = node => !node.children.length;
export const isEmpty = node => isLeaf(node) && !node.text.trim();

// The name D365 tells list items apart by.
export function keyOf(node) {
  for (const tag of ['Name', 'DataField', 'Field']) {
    const found = value(node, tag);
    if (found) return found;
  }
  const wrapped = child(node, 'FormControl') ?? child(node, 'MenuElement') ?? child(node, 'FormPartReference');
  return wrapped ? value(wrapped, 'Name') : undefined;
}

// Every piece of text in an object, for finding names it refers to.
export function allText(node) {
  const out = [];
  (function walk(n) {
    out.push(n.text, ...Object.values(n.attrs));
    n.children.forEach(walk);
  })(node);
  return out.join(' ');
}
