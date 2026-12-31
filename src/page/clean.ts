// Erases the original lettering and measures the room left for the Arabic.
import type { Box, Pixels } from "../ocr/detect.ts";

export interface Cleaned {
  /** The repaired pixels: transparent wherever the art was left alone. */
  patch: Uint8ClampedArray<ArrayBuffer>;
  /** Where the translation fits, in the pixels' own coordinates. */
  room: Box;
  /** The text sits on a plain background, such as a bubble. */
  plain: boolean;
  background: [number, number, number];
  ink: [number, number, number] | null;
}

const TOLERANCE = 46;

/** `box` and `lines` are in the coordinates of `pixels`, a window cut around the block. */
export function cleanBlock(pixels: Pixels, box: Box, lines: Box[], lineSize: number): Cleaned {
  const { data, width, height } = pixels;
  const size = width * height;

  const inLine = new Uint8Array(size);
  const reach = lineSize * 0.22;
  for (const line of lines) fillBox(inLine, width, height, grow(line, reach));

  const { colour: background, share } = commonColour(pixels, inLine);
  const near = new Uint8Array(size);
  for (let i = 0; i < size; i++) near[i] = distance(data, i, background) < TOLERANCE ? 1 : 0;

  // Everything reachable from the background between the letters is the bubble's inside.
  const inside = new Uint8Array(size);
  const stack: number[] = [];
  for (let i = 0; i < size; i++) if (inLine[i] && near[i]) (inside[i] = 1), stack.push(i);
  flood(stack, width, height, (i) => near[i] === 1 && inside[i] === 0, (i) => (inside[i] = 1));

  const erase = new Uint8Array(size);
  const letters = new Uint8Array(size);
  let plain = share > 0.42;
  if (plain) {
    // Letters are the islands that lie within the lines. An outline or a drawing
    // that merely passes through them mostly lies outside, and stays.
    const seen = new Uint8Array(size);
    let kept = 0;
    let total = 0;
    for (let start = 0; start < size; start++) {
      if (!inLine[start]) continue;
      total++;
      if (seen[start] || inside[start]) continue;
      const island: number[] = [];
      seen[start] = 1;
      flood([start], width, height, (i) => !seen[i] && !inside[i], (i) => (seen[i] = 1), island);
      let within = 0;
      for (const i of island) within += inLine[i];
      if (within / island.length > 0.7) for (const i of island) letters[i] = 1;
      else kept += within;
    }
    // Too much left behind means that this was a drawing after all.
    plain = kept / total < 0.06;
  }
  if (plain) {
    erase.set(letters);
    dilate(erase, width, height, Math.max(1, Math.round(lineSize * 0.07)));
    // Compression leaves faint traces around letters, so the whole line is repainted.
    for (let i = 0; i < size; i++) if (inLine[i] && inside[i]) erase[i] = 1;
  } else {
    for (const line of lines) fillBox(erase, width, height, grow(line, lineSize * 0.12));
  }

  const ink = plain ? inkColour(data, erase, background) : null;
  // In a bubble only the bubble's own colour may flow in, not its outline.
  const known = new Uint8Array(size);
  for (let i = 0; i < size; i++) known[i] = erase[i] || (plain && !inside[i]) ? 0 : 1;
  const filled = fillHoles(data, known, width, height);
  const patch = new Uint8ClampedArray(size * 4);
  for (let i = 0; i < size; i++) {
    if (!erase[i]) continue;
    for (let channel = 0; channel < 3; channel++) patch[i * 4 + channel] = filled[i * 4 + channel];
    patch[i * 4 + 3] = 255;
  }

  const free = new Uint8Array(size);
  for (let i = 0; i < size; i++) free[i] = inside[i] | erase[i];
  const room = plain ? growRoom(free, width, height, box) : clip(grow(box, lineSize * 0.3), width, height);
  return { patch, room, plain, background, ink };
}

const grow = (box: Box, by: number): Box => ({ x: box.x - by, y: box.y - by, w: box.w + 2 * by, h: box.h + 2 * by });

function clip(box: Box, width: number, height: number): Box {
  const x = Math.max(0, Math.round(box.x));
  const y = Math.max(0, Math.round(box.y));
  return { x, y, w: Math.min(width, Math.round(box.x + box.w)) - x, h: Math.min(height, Math.round(box.y + box.h)) - y };
}

function fillBox(mask: Uint8Array, width: number, height: number, box: Box): void {
  const { x, y, w, h } = clip(box, width, height);
  for (let row = y; row < y + h; row++) mask.fill(1, row * width + x, row * width + x + Math.max(0, w));
}

function distance(data: Uint8ClampedArray, index: number, colour: readonly number[]): number {
  const at = index * 4;
  return Math.hypot(data[at] - colour[0], data[at + 1] - colour[1], data[at + 2] - colour[2]);
}

function commonColour({ data }: Pixels, mask: Uint8Array): { colour: [number, number, number]; share: number } {
  const bins = new Map<number, [number, number, number, number]>();
  let total = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    total++;
    const [r, g, b] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    const bin = bins.get(key) ?? [0, 0, 0, 0];
    bin[0] += r; bin[1] += g; bin[2] += b; bin[3]++;
    bins.set(key, bin);
  }
  const top = [...bins.values()].sort((a, b) => b[3] - a[3])[0] ?? [255, 255, 255, 1];
  const colour = [top[0] / top[3], top[1] / top[3], top[2] / top[3]] as [number, number, number];
  let close = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] && distance(data, i, colour) < TOLERANCE) close++;
  return { colour, share: close / Math.max(1, total) };
}

function flood(
  stack: number[], width: number, height: number,
  open: (index: number) => boolean, mark: (index: number) => void, found?: number[],
): void {
  while (stack.length) {
    const at = stack.pop()!;
    found?.push(at);
    const x = at % width;
    const visit = (next: number) => {
      if (open(next)) {
        mark(next);
        stack.push(next);
      }
    };
    if (x > 0) visit(at - 1);
    if (x < width - 1) visit(at + 1);
    if (at >= width) visit(at - width);
    if (at < width * (height - 1)) visit(at + width);
  }
}

function dilate(mask: Uint8Array, width: number, height: number, times: number): void {
  for (let round = 0; round < times; round++) {
    const before = mask.slice();
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (before[i]) continue;
        if ((x && before[i - 1]) || (x < width - 1 && before[i + 1]) || (y && before[i - width]) || (y < height - 1 && before[i + width])) mask[i] = 1;
      }
    }
  }
}

/** The colour of the lettering: the average of the erased pixels that differ most from the background. */
function inkColour(data: Uint8ClampedArray, erased: Uint8Array, background: readonly number[]): [number, number, number] | null {
  let far = 0;
  for (let i = 0; i < erased.length; i++) if (erased[i]) far = Math.max(far, distance(data, i, background));
  const sum = [0, 0, 0];
  let count = 0;
  for (let i = 0; i < erased.length; i++) {
    if (!erased[i] || distance(data, i, background) < far * 0.75) continue;
    for (let channel = 0; channel < 3; channel++) sum[channel] += data[i * 4 + channel];
    count++;
  }
  return count ? [sum[0] / count, sum[1] / count, sum[2] / count] : null;
}

/** Fills what isn't known smoothly from what is, through ever coarser copies of the picture. */
function fillHoles(data: Uint8ClampedArray, known: Uint8Array, width: number, height: number): Float32Array {
  const levels: { width: number; height: number; colour: Float32Array; weight: Float32Array }[] = [];
  let level = { width, height, colour: new Float32Array(width * height * 4), weight: new Float32Array(width * height) };
  for (let i = 0; i < known.length; i++) {
    level.weight[i] = known[i];
    if (known[i]) for (let channel = 0; channel < 3; channel++) level.colour[i * 4 + channel] = data[i * 4 + channel];
  }
  levels.push(level);
  while (level.width > 1 || level.height > 1) {
    const w = Math.ceil(level.width / 2);
    const h = Math.ceil(level.height / 2);
    const next = { width: w, height: h, colour: new Float32Array(w * h * 4), weight: new Float32Array(w * h) };
    for (let y = 0; y < level.height; y++) {
      for (let x = 0; x < level.width; x++) {
        const from = y * level.width + x;
        const to = (y >> 1) * w + (x >> 1);
        next.weight[to] += level.weight[from];
        for (let channel = 0; channel < 3; channel++) next.colour[to * 4 + channel] += level.colour[from * 4 + channel] * level.weight[from];
      }
    }
    for (let i = 0; i < w * h; i++) {
      if (!next.weight[i]) continue;
      for (let channel = 0; channel < 3; channel++) next.colour[i * 4 + channel] /= next.weight[i];
      next.weight[i] = Math.min(1, next.weight[i]);
    }
    levels.push((level = next));
  }
  for (let index = levels.length - 2; index >= 0; index--) {
    const fine = levels[index];
    const coarse = levels[index + 1];
    for (let y = 0; y < fine.height; y++) {
      for (let x = 0; x < fine.width; x++) {
        const i = y * fine.width + x;
        const own = fine.weight[i];
        if (own >= 1) continue;
        // Bilinear, so that the coarse squares don't show.
        const cx = Math.max(0, Math.min(coarse.width - 1, (x - 0.5) / 2));
        const cy = Math.max(0, Math.min(coarse.height - 1, (y - 0.5) / 2));
        const [x0, y0] = [Math.floor(cx), Math.floor(cy)];
        const [x1, y1] = [Math.min(coarse.width - 1, x0 + 1), Math.min(coarse.height - 1, y0 + 1)];
        const [fx, fy] = [cx - x0, cy - y0];
        for (let channel = 0; channel < 3; channel++) {
          const pick = (px: number, py: number) => coarse.colour[(py * coarse.width + px) * 4 + channel];
          const value = (pick(x0, y0) * (1 - fx) + pick(x1, y0) * fx) * (1 - fy) + (pick(x0, y1) * (1 - fx) + pick(x1, y1) * fx) * fy;
          fine.colour[i * 4 + channel] = fine.colour[i * 4 + channel] * own + value * (1 - own);
        }
        fine.weight[i] = 1;
      }
    }
  }
  return levels[0].colour;
}

/** Widens the text's own box while the new edge still lies inside the bubble. */
function growRoom(free: Uint8Array, width: number, height: number, start: Box): Box {
  const box = clip(start, width, height);
  let [left, top, right, bottom] = [box.x, box.y, box.x + box.w - 1, box.y + box.h - 1];
  const most = { x: Math.max(box.w * 0.5, box.h * 0.5), y: box.h * 0.35 };
  const column = (x: number) => {
    let open = 0;
    for (let y = top; y <= bottom; y++) open += free[y * width + x];
    return open / (bottom - top + 1) > 0.985;
  };
  const row = (y: number) => {
    let open = 0;
    for (let x = left; x <= right; x++) open += free[y * width + x];
    return open / (right - left + 1) > 0.985;
  };
  for (let moved = true; moved; ) {
    moved = false;
    if (left > 0 && box.x - left < most.x && column(left - 1)) (left--, (moved = true));
    if (right < width - 1 && right - (box.x + box.w - 1) < most.x && column(right + 1)) (right++, (moved = true));
    if (top > 0 && box.y - top < most.y && row(top - 1)) (top--, (moved = true));
    if (bottom < height - 1 && bottom - (box.y + box.h - 1) < most.y && row(bottom + 1)) (bottom++, (moved = true));
  }
  // Keep clear of the outline.
  const margin = { x: Math.min((right - left) * 0.03, 8), y: Math.min((bottom - top) * 0.03, 6) };
  return { x: left + margin.x, y: top + margin.y, w: right - left + 1 - 2 * margin.x, h: bottom - top + 1 - 2 * margin.y };
}
