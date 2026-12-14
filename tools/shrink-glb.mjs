// tools/shrink-glb.mjs: a copy of a .glb with every embedded texture scaled down (half size by default), for phones and
// tablets: the Meridian Dome's 51 textures take about 470 MB of graphics memory at full size, more than iOS Safari
// gives a tab. Geometry, materials and everything else stay byte for byte.
//   node tools/shrink-glb.mjs in.glb out.glb [scale]
import { readFileSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';

export async function shrinkGlb(inFile, outFile, scale = 0.5) {
  const b = readFileSync(inFile);
  if (b.readUInt32LE(0) !== 0x46546c67) throw new Error(inFile + ' is not a glb');
  const jsonLen = b.readUInt32LE(12), json = JSON.parse(b.subarray(20, 20 + jsonLen).toString('utf8'));
  const binStart = 20 + jsonLen + 8, binLen = b.readUInt32LE(20 + jsonLen), bin = b.subarray(binStart, binStart + binLen);
  if ((json.buffers || []).length !== 1) throw new Error('expected one buffer');
  const views = json.bufferViews, imageViews = new Map();
  for (const im of json.images || []) if (im.bufferView != null) imageViews.set(im.bufferView, im);
  const parts = [], before = { bytes: 0, px: 0 }, after = { bytes: 0, px: 0 };
  let offset = 0;
  for (const [i, v] of views.entries()) {
    let data = bin.subarray(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength);
    const im = imageViews.get(i);
    if (im) {
      const meta = await sharp(data).metadata(), w = Math.max(16, Math.round(meta.width * scale)), h = Math.max(16, Math.round(meta.height * scale));
      const png = im.mimeType === 'image/png';
      const img = sharp(data).resize(w, h, { fit: 'fill' });
      const out = await (png ? img.png({ compressionLevel: 9 }) : img.jpeg({ quality: 85, mozjpeg: true })).toBuffer();
      before.bytes += data.length; before.px += meta.width * meta.height; after.bytes += out.length; after.px += w * h;
      data = out;
    }
    const pad = (4 - (offset % 4)) % 4; if (pad) { parts.push(Buffer.alloc(pad)); offset += pad; }
    v.byteOffset = offset; v.byteLength = data.length; parts.push(data); offset += data.length;
  }
  const newBin = Buffer.concat(parts), binPad = (4 - (newBin.length % 4)) % 4;
  json.buffers[0].byteLength = newBin.length;
  let jsonBuf = Buffer.from(JSON.stringify(json), 'utf8'); jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc((4 - (jsonBuf.length % 4)) % 4, 0x20)]);
  const total = 12 + 8 + jsonBuf.length + 8 + newBin.length + binPad, head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(total, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(jsonBuf.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(newBin.length + binPad, 0); bh.writeUInt32LE(0x004e4942, 4);
  writeFileSync(outFile, Buffer.concat([head, jh, jsonBuf, bh, newBin, Buffer.alloc(binPad)]));
  return { images: imageViews.size, texturesMB: [before.px * 4 * 4 / 3 / 1e6, after.px * 4 * 4 / 3 / 1e6], fileMB: [b.length / 1e6, total / 1e6] };
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const [inFile, outFile, scale] = process.argv.slice(2);
  console.log(await shrinkGlb(inFile, outFile, scale ? +scale : 0.5));
}
