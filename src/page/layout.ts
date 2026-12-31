// Chooses the lettering size and line breaks for a translation.

export const FONT = '"Baloo Bhaijaan 2"';
export const WEIGHT = 600;
export const LEADING = 1.32;

const context = document.createElement("canvas").getContext("2d")!;
const PROBE = 100;

export interface Lettering { lines: string[]; size: number }

function wrap(words: number[], space: number, limit: number): number[][] {
  const lines: number[][] = [[]];
  let used = 0;
  words.forEach((width, index) => {
    const line = lines[lines.length - 1];
    if (line.length && used + space + width > limit) {
      lines.push([index]);
      used = width;
    } else {
      line.push(index);
      used += (line.length > 1 ? space : 0) + width;
    }
  });
  return lines;
}

/** The largest size, within limits, at which `text` fits a room of `width` by `height`. */
export function fitText(text: string, width: number, height: number, limits: { least: number; most: number }): Lettering {
  context.font = `${WEIGHT} ${PROBE}px ${FONT}`;
  const words = text.split(" ");
  const widths = words.map((word) => context.measureText(word).width / PROBE);
  const space = context.measureText(" ").width / PROBE;
  const longest = Math.max(...widths);

  const attempt = (size: number) => wrap(widths, space, Math.max(width, longest * size) / size);
  const fits = (size: number) => longest * size <= width && attempt(size).length * size * LEADING <= height;
  let [low, high] = [limits.least, Math.max(limits.least, limits.most)];
  if (fits(high)) low = high;
  else for (let round = 0; round < 12; round++) fits((low + high) / 2) ? (low = (low + high) / 2) : (high = (low + high) / 2);

  // Even out the lines: the narrowest measure that needs no more of them.
  const count = attempt(low).length;
  let [narrow, wide] = [longest, Math.max(width / low, longest)];
  for (let round = 0; round < 12; round++) {
    const middle = (narrow + wide) / 2;
    wrap(widths, space, middle).length <= count ? (wide = middle) : (narrow = middle);
  }
  return { size: low, lines: wrap(widths, space, wide + 1e-6).map((line) => line.map((index) => words[index]).join(" ")) };
}
