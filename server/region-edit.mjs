// Region fixes: request validation and the pixel work around a masked image regeneration.
// Pixels outside the marked region are copied from the source, never from the model output.

export const maxVideoFixSeconds = 5;

/** Validate a region-fix request against its source asset (mime) before any work starts. */
export function nativeEditRequest(input, source) {
  if (!input || typeof input !== "object") throw Error("Mark the part to fix");
  if (
    typeof input.prompt !== "string" ||
    !input.prompt.trim() ||
    input.prompt.length > 1000
  )
    throw Error("Describe the fix");
  if (
    typeof input.mask !== "string" ||
    !input.mask ||
    input.mask.length > 16 * 1024 ** 2 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(input.mask)
  )
    throw Error("Mark the part to fix");
  const kind = source.mime.startsWith("image/")
    ? "image"
    : ["video/mp4", "video/webm"].includes(source.mime)
      ? "video"
      : null;
  if (!kind) throw Error("Choose an image or video to fix");
  const seed = input.seed === undefined ? undefined : input.seed;
  if (
    seed !== undefined &&
    (!Number.isInteger(seed) || seed < 0 || seed > 2147483647)
  )
    throw Error("Invalid seed");
  const request = { kind, prompt: input.prompt.trim(), seed };
  if (kind === "video") {
    const { startSeconds: start, endSeconds: end } = input;
    if (
      ![start, end].every((v) => typeof v === "number" && Number.isFinite(v)) ||
      start < 0 ||
      end <= start
    )
      throw Error("Choose when the fix starts and ends");
    if (end - start > maxVideoFixSeconds + 1e-6)
      throw Error(`Choose up to ${maxVideoFixSeconds} seconds to fix`);
    if (end > 3600) throw Error("Choose when the fix starts and ends");
    request.startSeconds = Math.round(start * 1000) / 1000;
    request.endSeconds = Math.round(end * 1000) / 1000;
  } else if (input.startSeconds !== undefined || input.endSeconds !== undefined)
    throw Error("Images have no time range");
  return request;
}

/** Marked pixels: opaque and bright. Returns a 0/1 mask and its bounds. */
export function maskFromRgba({ width, height, data }) {
  const mask = new Uint8Array(width * height);
  let count = 0,
    x0 = width,
    y0 = height,
    x1 = -1,
    y1 = -1;
  for (let i = 0; i < mask.length; i++) {
    const p = i * 4;
    if (data[p + 3] > 127 && data[p] + data[p + 1] + data[p + 2] > 381) {
      mask[i] = 1;
      count++;
      const x = i % width,
        y = (i - x) / width;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (!count) throw Error("Mark the part to fix");
  return {
    width,
    height,
    mask,
    count,
    bounds: { x0, y0, x1: x1 + 1, y1: y1 + 1 },
  };
}

const round64 = (v) => Math.max(64, Math.round(v / 64) * 64);

/** Context crop around the marked bounds and the model's working size for it. */
export function regionCrop(
  bounds,
  width,
  height,
  { maxSide = 1024, minSide = 384, maxScale = 2 } = {},
) {
  const bw = bounds.x1 - bounds.x0,
    bh = bounds.y1 - bounds.y0;
  const margin = Math.max(96, Math.round(Math.max(bw, bh) * 0.75));
  let x = bounds.x0 - margin,
    y = bounds.y0 - margin,
    w = bw + 2 * margin,
    h = bh + 2 * margin;
  const grow = (start, size, limit, min) => {
    if (size < min) {
      start -= Math.floor((min - size) / 2);
      size = min;
    }
    size = Math.min(size, limit);
    start = Math.max(0, Math.min(start, limit - size));
    return [start, size];
  };
  [x, w] = grow(x, w, width, Math.min(width, minSide));
  [y, h] = grow(y, h, height, Math.min(height, minSide));
  if (w * h > width * height * 0.6) [x, y, w, h] = [0, 0, width, height];
  const scale = Math.min(maxScale, maxSide / Math.max(w, h));
  let workWidth = round64(w * scale),
    workHeight = round64(h * scale);
  while (Math.max(workWidth, workHeight) > maxSide) {
    if (workWidth >= workHeight) workWidth -= 64;
    else workHeight -= 64;
  }
  return { x, y, width: w, height: h, workWidth, workHeight };
}

export function cropPixels(pixels, width, channels, crop) {
  const out = new Uint8Array(crop.width * crop.height * channels);
  for (let y = 0; y < crop.height; y++) {
    const from = ((crop.y + y) * width + crop.x) * channels;
    out.set(
      pixels.subarray(from, from + crop.width * channels),
      y * crop.width * channels,
    );
  }
  return out;
}

/** Bilinear resize of interleaved 8-bit pixels. */
export function resizePixels(
  pixels,
  width,
  height,
  channels,
  toWidth,
  toHeight,
) {
  if (width === toWidth && height === toHeight) return pixels.slice();
  const out = new Uint8Array(toWidth * toHeight * channels);
  const sx = width / toWidth,
    sy = height / toHeight;
  for (let y = 0; y < toHeight; y++) {
    const fy = Math.min(height - 1, Math.max(0, (y + 0.5) * sy - 0.5)),
      y0 = Math.floor(fy),
      y1 = Math.min(height - 1, y0 + 1),
      wy = fy - y0;
    for (let x = 0; x < toWidth; x++) {
      const fx = Math.min(width - 1, Math.max(0, (x + 0.5) * sx - 0.5)),
        x0 = Math.floor(fx),
        x1 = Math.min(width - 1, x0 + 1),
        wx = fx - x0;
      for (let c = 0; c < channels; c++) {
        const a = pixels[(y0 * width + x0) * channels + c],
          b = pixels[(y0 * width + x1) * channels + c];
        const d = pixels[(y1 * width + x0) * channels + c],
          e = pixels[(y1 * width + x1) * channels + c];
        out[(y * toWidth + x) * channels + c] = Math.round(
          (a * (1 - wx) + b * wx) * (1 - wy) + (d * (1 - wx) + e * wx) * wy,
        );
      }
    }
  }
  return out;
}

function boxBlur(values, width, height, radius) {
  if (radius <= 0) return values;
  const pass = (input, horizontal) => {
    const out = new Float32Array(input.length),
      size = 2 * radius + 1;
    const lines = horizontal ? height : width,
      length = horizontal ? width : height;
    const at = (line, i) => (horizontal ? line * width + i : i * width + line);
    for (let line = 0; line < lines; line++) {
      let sum = 0;
      for (let i = -radius; i <= radius; i++)
        sum += input[at(line, Math.min(length - 1, Math.max(0, i)))];
      for (let i = 0; i < length; i++) {
        out[at(line, i)] = sum / size;
        sum +=
          input[at(line, Math.min(length - 1, i + radius + 1))] -
          input[at(line, Math.max(0, i - radius))];
      }
    }
    return out;
  };
  return pass(pass(values, true), false);
}

/** Grow a 0/1 mask by ``radius`` pixels. */
export function growMask(mask, width, height, radius) {
  const spread = boxBlur(Float32Array.from(mask), width, height, radius);
  return Uint8Array.from(spread, (v) => (v > 1e-6 ? 1 : 0));
}

/** Alpha that is 1 on the marked pixels and fades to 0 over ``radius`` pixels outside them. */
export function featherMask(mask, width, height, radius) {
  const soft = boxBlur(
    Float32Array.from(growMask(mask, width, height, radius)),
    width,
    height,
    radius,
  );
  return soft.map((v, i) => (mask[i] ? 1 : Math.min(1, v)));
}

/** Blend generated pixels into the original only where ``alpha`` is non-zero. */
export function compositePixels(original, generated, alpha, channels = 3) {
  const out = Uint8Array.from(original);
  for (let i = 0; i < alpha.length; i++) {
    const a = alpha[i];
    if (!a) continue;
    for (let c = 0; c < channels; c++) {
      const p = i * channels + c;
      out[p] = Math.round(original[p] * (1 - a) + generated[p] * a);
    }
  }
  return out;
}

export function rgbaToRgb(data) {
  const out = new Uint8Array((data.length / 4) * 3);
  for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
    out[j] = data[i];
    out[j + 1] = data[i + 1];
    out[j + 2] = data[i + 2];
  }
  return out;
}
