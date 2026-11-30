const fs = require("node:fs/promises");
const path = require("node:path");
const sharp = require("sharp");

async function main() {
  const directory = __dirname;
  const assets = path.join(directory, "..", "assets");
  const source = path.join(assets, "source", "霓虹玻璃「閃」字图标.png");
  const { data, info } = await sharp(source).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.width !== 1254 || info.height !== 1254) throw new Error("Logo原图尺寸与已确认轮廓不符");

  // Extract only the existing bright glyph. The outer neon frame and glow are excluded.
  const glyph = Buffer.alloc(info.width * info.height * 4);
  for (let y = 205; y < 1055; y++) {
    for (let x = 190; x < 1110; x++) {
      const sourceOffset = (y * info.width + x) * 3;
      const light = Math.min(data[sourceOffset], data[sourceOffset + 1], data[sourceOffset + 2]);
      if (light < 55 || (x > 1030 && y < 275) || (x > 1080 && y > 1000)) continue;
      const offset = (y * info.width + x) * 4;
      glyph[offset] = glyph[offset + 1] = glyph[offset + 2] = 248;
      glyph[offset + 3] = 255;
    }
  }
  const background = Buffer.from(`<svg width="1254" height="1254" xmlns="http://www.w3.org/2000/svg"><rect x="99" y="91" width="1056" height="1056" rx="210" fill="#080808"/></svg>`);
  const glyphPng = await sharp(glyph, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
  const monochrome = await sharp(background).composite([{ input: glyphPng }]).png().toBuffer();
  await fs.writeFile(path.join(assets, "source", "tuxia-logo-monochrome.png"), monochrome);
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const images = await Promise.all(sizes.map((size) => sharp(monochrome)
    .resize(size, size, { fit: "contain" }).png().toBuffer()));
  await fs.writeFile(path.join(assets, "tuxia-mark.png"), images.at(-1));

  // Multi-size PNG-backed ICO; Windows chooses the closest image without stretching.
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  for (let index = 0; index < sizes.length; index++) {
    const entry = 6 + 16 * index;
    header.writeUInt8(sizes[index] === 256 ? 0 : sizes[index], entry);
    header.writeUInt8(sizes[index] === 256 ? 0 : sizes[index], entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(images[index].length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += images[index].length;
  }
  await fs.writeFile(path.join(directory, "icon.ico"), Buffer.concat([header, ...images]));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
