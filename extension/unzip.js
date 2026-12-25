// Reads the text files we need out of a zip, without any library.
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const decode = bytes => bytes[0] === 0xff && bytes[1] === 0xfe ? new TextDecoder('utf-16le', { ignoreBOM: true }).decode(bytes) : decoder.decode(bytes);

async function inflate(bytes) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
}

// Yields [path, text] for each file wanted(path) says yes to.
export async function* unzip(bytes, wanted, maxText = Infinity) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('GitHub did not send a zip file');
  let total = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  // Over 65,535 files the real numbers sit in a second, larger record.
  if (total === 0xffff || at === 0xffffffff) {
    const big = Number(view.getBigUint64(end - 20 + 8, true));
    total = Number(view.getBigUint64(big + 32, true));
    at = Number(view.getBigUint64(big + 48, true));
  }
  let read = 0;
  for (let i = 0; i < total; i++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('The zip file from GitHub is damaged');
    const method = view.getUint16(at + 10, true);
    const packed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const start = view.getUint32(at + 42, true);
    const path = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (path.endsWith('/') || !wanted(path)) continue;
    read += size;
    if (read > maxText) throw new Error('The repo holds too much text');
    const from = start + 30 + view.getUint16(start + 26, true) + view.getUint16(start + 28, true);
    const data = bytes.subarray(from, from + packed);
    if (method !== 0 && method !== 8) throw new Error('The zip file uses a packing this tool does not know');
    yield [path, decode(method ? await inflate(data) : data)];
  }
}
