// Pre- and post-processing for the PP-OCR text detector.

export interface Box { x: number; y: number; w: number; h: number }
export interface Pixels { data: Uint8ClampedArray; width: number; height: number }

const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

/** RGBA pixels to the planar BGR tensor the detector expects. */
export function detectorInput({ data, width, height }: Pixels): Float32Array {
  const size = width * height;
  const out = new Float32Array(size * 3);
  for (let channel = 0; channel < 3; channel++) {
    const source = 2 - channel;
    const offset = 1 / (255 * STD[channel]);
    const shift = MEAN[channel] / STD[channel];
    for (let i = 0; i < size; i++) out[channel * size + i] = data[i * 4 + source] * offset - shift;
  }
  return out;
}

/** Turns the detector's probability map into boxes around lines of text. */
export function boxesFromMap(map: Float32Array, width: number, height: number): Box[] {
  const THRESHOLD = 0.3;
  const SURE = 0.55;
  const GROW = 1.6;
  const seen = new Uint8Array(width * height);
  const stack: number[] = [];
  const boxes: Box[] = [];
  for (let start = 0; start < map.length; start++) {
    if (seen[start] || map[start] < THRESHOLD) continue;
    let [left, right, top, bottom, count, sum] = [width, 0, height, 0, 0, 0];
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const at = stack.pop()!;
      const x = at % width;
      const y = (at - x) / width;
      count++;
      sum += map[at];
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const next = ny * width + nx;
          if (!seen[next] && map[next] >= THRESHOLD) {
            seen[next] = 1;
            stack.push(next);
          }
        }
      }
    }
    const w = right - left + 1;
    const h = bottom - top + 1;
    if (sum / count < SURE || Math.min(w, h) < 4) continue;
    // The detector marks a shrunken core of each line: grow it back.
    const pad = (w * h * GROW) / (2 * (w + h));
    const x = Math.max(0, left - pad);
    const y = Math.max(0, top - pad);
    boxes.push({ x, y, w: Math.min(width, right + 1 + pad) - x, h: Math.min(height, bottom + 1 + pad) - y });
  }
  return boxes;
}
