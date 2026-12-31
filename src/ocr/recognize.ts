// Pre- and post-processing for the PP-OCR text recognisers.
import type { Pixels } from "./detect.ts";

export const LINE_HEIGHT = 48;

export function recognizerInput({ data, width, height }: Pixels): Float32Array {
  const size = width * height;
  const out = new Float32Array(size * 3);
  for (let channel = 0; channel < 3; channel++) {
    for (let i = 0; i < size; i++) out[channel * size + i] = data[i * 4 + 2 - channel] / 127.5 - 1;
  }
  return out;
}

/** Greedy CTC decoding. Class 0 is the blank; the last class is a space. */
export function decode(scores: Float32Array, steps: number, classes: number, characters: string[]): { text: string; score: number } {
  let text = "";
  let previous = 0;
  let sum = 0;
  let kept = 0;
  for (let step = 0; step < steps; step++) {
    let best = 0;
    let value = -Infinity;
    for (let index = 0, at = step * classes; index < classes; index++, at++) {
      if (scores[at] > value) {
        value = scores[at];
        best = index;
      }
    }
    if (best && best !== previous) {
      text += best === classes - 1 ? " " : characters[best - 1] ?? "";
      sum += value;
      kept++;
    }
    previous = best;
  }
  return { text: text.replace(/\s+/g, " ").trim(), score: kept ? sum / kept : 0 };
}
