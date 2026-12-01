// Minimal 8/16-bit non-interlaced PNG codec for region masks and pixel compositing.
import zlib from "node:zlib";

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const channelsFor = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export function pngSize(bytes) {
  if (
    bytes.length < 24 ||
    !bytes.subarray(0, 8).equals(signature) ||
    bytes.toString("ascii", 12, 16) !== "IHDR"
  )
    return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}
/** Decode to RGBA8. Throws on formats this codec does not handle. */
export function decodePng(bytes, maxPixels = 4096 * 4096) {
  if (!Buffer.isBuffer(bytes) || !bytes.subarray(0, 8).equals(signature))
    throw Error("Invalid PNG image");
  let offset = 8,
    header,
    palette,
    transparency;
  const data = [];
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset),
      type = bytes.toString("ascii", offset + 4, offset + 8);
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (body.length !== length) throw Error("Truncated PNG image");
    if (type === "IHDR")
      header = {
        width: body.readUInt32BE(0),
        height: body.readUInt32BE(4),
        depth: body[8],
        color: body[9],
        interlace: body[12],
      };
    else if (type === "PLTE") palette = body;
    else if (type === "tRNS") transparency = body;
    else if (type === "IDAT") data.push(body);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  if (!header || !data.length) throw Error("Invalid PNG image");
  const { width, height, depth, color, interlace } = header,
    channels = channelsFor[color];
  if (!width || !height || width * height > maxPixels)
    throw Error("PNG image is too large");
  if (
    !channels ||
    interlace ||
    !(depth === 8 || (depth === 16 && color !== 3)) ||
    (color === 3 && !palette)
  )
    throw Error("Unsupported PNG format");
  const bytesPerPixel = channels * (depth / 8),
    stride = width * bytesPerPixel;
  const raw = zlib.inflateSync(Buffer.concat(data), {
    maxOutputLength: (stride + 1) * height + 1,
  });
  if (raw.length < (stride + 1) * height) throw Error("Truncated PNG image");
  const rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)],
      line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = rows.subarray(y * stride, (y + 1) * stride),
      previous = y ? rows.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= bytesPerPixel ? out[x - bytesPerPixel] : 0,
        b = previous ? previous[x] : 0,
        c = previous && x >= bytesPerPixel ? previous[x - bytesPerPixel] : 0;
      let value = line[x];
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c,
          pa = Math.abs(p - a),
          pb = Math.abs(p - b),
          pc = Math.abs(p - c);
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw Error("Invalid PNG filter");
      out[x] = value & 255;
    }
  }
  const rgba = new Uint8Array(width * height * 4),
    step = depth / 8;
  for (let i = 0; i < width * height; i++) {
    const sample = (k) => rows[(i * channels + k) * step];
    let r,
      g,
      b,
      alpha = 255;
    if (color === 3) {
      const index = sample(0);
      r = palette[index * 3];
      g = palette[index * 3 + 1];
      b = palette[index * 3 + 2];
      if (transparency && index < transparency.length)
        alpha = transparency[index];
    } else if (color === 0 || color === 4) {
      r = g = b = sample(0);
      if (color === 4) alpha = sample(1);
    } else {
      r = sample(0);
      g = sample(1);
      b = sample(2);
      if (color === 6) alpha = sample(3);
    }
    rgba.set([r, g, b, alpha], i * 4);
  }
  return { width, height, data: rgba };
}
function chunk(type, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])));
  return Buffer.concat([head, body, crc]);
}
/** Encode RGB8 (3 channels) or grey (1 channel) pixels. */
export function encodePng(width, height, pixels, channels = 3) {
  if (![1, 3].includes(channels) || pixels.length !== width * height * channels)
    throw Error("Invalid image buffer");
  const stride = width * channels,
    raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++)
    raw.set(
      pixels.subarray(y * stride, (y + 1) * stride),
      y * (stride + 1) + 1,
    );
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = channels === 3 ? 2 : 0;
  return Buffer.concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(raw, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
