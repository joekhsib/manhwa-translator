// Puts one translated bubble on the page.
import type { Box } from "../ocr/detect.ts";
import { cleanBlock } from "./clean.ts";
import type { Block } from "./group.ts";
import { fitText, LEADING } from "./layout.ts";
import { makeCanvas, type Strip } from "./strip.ts";

const css = (colour: readonly number[]) => `rgb(${colour.map(Math.round).join(" ")})`;
function luminance(colour: readonly number[]): number {
  const [r, g, b] = colour.map((value) => {
    const part = value / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: readonly number[], b: readonly number[]): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

/** Lengths are given in the strip's own units and scale with the page's width. */
export function letterBlock(strip: Strip, block: Block, arabic: string, onTap: () => void): DocumentFragment {
  const unit = (length: number) => `${((length / strip.width) * 100).toFixed(4)}cqw`;
  const place = (element: HTMLElement, box: Box) =>
    Object.assign(element.style, { left: unit(box.x), top: unit(box.y), width: unit(box.w), height: unit(box.h) });

  // A window around the text with room to find the bubble's edges.
  const marginX = Math.max(block.lineSize * 2, block.w * 0.35, block.h * 0.6);
  const marginY = Math.max(block.lineSize * 1.6, block.h * 0.45);
  const left = Math.max(0, Math.floor(block.x - marginX));
  const top = Math.max(0, Math.floor(block.y - marginY));
  const view: Box = {
    x: left, y: top,
    w: Math.min(strip.width, Math.ceil(block.x + block.w + marginX)) - left,
    h: Math.min(Math.floor(strip.height), Math.ceil(block.y + block.h + marginY)) - top,
  };
  const pixels = strip.pixels(view);
  const local = (box: Box): Box => ({ ...box, x: box.x - view.x, y: box.y - view.y });
  const cleaned = cleanBlock(pixels, local(block), block.lines.map(local), block.lineSize);

  const patch = makeCanvas(pixels.width, pixels.height);
  patch.className = "patch";
  patch.getContext("2d")!.putImageData(new ImageData(cleaned.patch, pixels.width, pixels.height), 0, 0);
  place(patch, view);

  const { room } = cleaned;
  const { lines, size } = fitText(arabic, room.w, room.h, {
    least: strip.width * 0.021,
    most: Math.min(strip.width * 0.075, Math.max(block.lineSize * 1.05, strip.width * 0.034)),
  });

  const dark = luminance(cleaned.background) < 0.3;
  const paper = dark ? [255, 255, 255] : [20, 16, 26];
  const ink = cleaned.ink && contrast(cleaned.ink, cleaned.background) >= 4.5 ? cleaned.ink : paper;
  const words = document.createElement("button");
  words.type = "button";
  words.className = cleaned.plain ? "words" : "words on-art";
  words.style.color = css(ink);
  words.style.setProperty("--edge", dark ? "#14101a" : "#fff");
  words.style.fontSize = unit(size);
  words.style.lineHeight = String(LEADING);
  place(words, { ...room, x: room.x + view.x, y: room.y + view.y });
  for (const line of lines) {
    const row = document.createElement("span");
    row.textContent = line;
    words.append(row);
  }
  words.addEventListener("click", onTap);

  const fragment = document.createDocumentFragment();
  fragment.append(patch, words);
  return fragment;
}
