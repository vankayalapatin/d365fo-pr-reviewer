// Finds GitHub's file diffs on the page. GitHub has more than one layout and changes them, so this looks
// for several signs of a file and never for one exact structure.
const FILE = /^diff-([0-9a-f]{64})$/;
const IN_TREE = '[role=tree],nav,file-tree,#diff_file_tree';

// The files' own elements: an ID, a marked table, or a heading that links to the file.
function marks() {
  const found = [...document.querySelectorAll('[id^="diff-"],[data-diff-anchor^="diff-"]')].filter(e => FILE.test(e.id) || FILE.test(e.dataset.diffAnchor ?? ''));
  for (const a of document.querySelectorAll(':is(h2,h3,h4) a[href*="#diff-"]')) if (FILE.test(a.hash.slice(1))) found.push(a);
  return found.filter(e => !e.closest(IN_TREE));
}

const empty = e => !e.textContent.trim() && !e.querySelector('input,textarea,button');

// The elements to hide while the readable view is shown, in page order. own is our element, which may sit among them.
export function diffParts(own) {
  const old = document.getElementById('files');
  if (old?.querySelector('[id^="diff-"]')) return [old];
  const files = marks();
  if (!files.length) return [];
  let list = files[0].parentElement;
  while (!files.every(f => list !== f && list.contains(f))) list = list.parentElement;
  const children = [...list.children].filter(e => e !== own);
  const holds = children.map(e => files.some(f => e.contains(f)));
  const first = holds.indexOf(true);
  let last = holds.lastIndexOf(true);
  // Placeholders for files that are still loading follow the last file.
  while (children[last + 1] && (empty(children[last + 1]) || (children[last].className && children[last + 1].className === children[last].className))) last++;
  return children.slice(first, last + 1);
}

// One file, or one line of it, in GitHub's diff. hash is "#diff-<file>R12".
export function findLine(hash) {
  const id = CSS.escape(hash.slice(1));
  return document.getElementById(hash.slice(1)) ?? document.querySelector(`[data-line-anchor="${id}"]`);
}
export function findFile(hash) {
  const id = /diff-[0-9a-f]{64}/.exec(hash)?.[0];
  return marks().find(e => e.id === id || e.dataset.diffAnchor === id || e.hash === `#${id}`) ?? null;
}

// How much of the top of the window GitHub's fixed bars cover, measured where our view is.
export function barHeight(own) {
  const box = own.getBoundingClientRect();
  if (!box.width) return null;
  let height = 0;
  for (let y = 4; y < 260; y += 12) {
    const hit = document.elementFromPoint(box.left + box.width / 2, y);
    if (!hit || own.contains(hit)) break;
    let bar = null;
    for (let e = hit; e && e !== document.body; e = e.parentElement) if (/sticky|fixed/.test(getComputedStyle(e).position) && !e.contains(own)) bar = e;
    // A bar that has not reached the top yet is still part of the page.
    if (!bar || bar.getBoundingClientRect().top > height + 2) break;
    height = Math.max(height, bar.getBoundingClientRect().bottom);
    if (height > 260) return null;
  }
  return Math.round(height);
}

// Scrolls until an element stands at this height in the window, whatever part of the page scrolls.
export function moveTo(element, top) {
  let e = element;
  for (;;) {
    e = e.parentElement ?? e.getRootNode().host;
    if (!e) break;
    if (e !== document.body && e !== document.documentElement && /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight) break;
  }
  (e ?? document.scrollingElement).scrollTop += element.getBoundingClientRect().top - top;
}
