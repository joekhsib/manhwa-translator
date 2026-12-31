// Puts one translated bubble on the page.
import type { Box } from "../ocr/detect.ts";
import { cleanBlock } from "./clean.ts";
import type { Block } from "./group.ts";
import { fitText, FONT, LEADING, WEIGHT } from "./layout.ts";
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

export interface Lettered {
  elements: DocumentFragment;
  top: number;
  bottom: number;
  /** Draws the same bubble on a canvas that is set to the strip's units. */
  paint(context: CanvasRenderingContext2D): void;
}

/** Lengths are given in the strip's own units and scale with the page's width. */
export function letterBlock(strip: Strip, block: Block, arabic: string, onTap: () => void): Lettered {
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
  const paper = dark ? [255, 255, 255] : [13, 13, 13];
  const ink = cleaned.ink && contrast(cleaned.ink, cleaned.background) >= 4.5 ? cleaned.ink : paper;
  const words = document.createElement("button");
  words.type = "button";
  words.className = cleaned.plain ? "words" : "words on-art";
  words.style.color = css(ink);
  words.style.setProperty("--edge", dark ? "#0d0d0d" : "#fff");
  words.style.fontSize = unit(size);
  words.style.lineHeight = String(LEADING);
  place(words, { ...room, x: room.x + view.x, y: room.y + view.y });
  for (const line of lines) {
    const row = document.createElement("span");
    row.textContent = line;
    words.append(row);
  }
  words.addEventListener("click", onTap);

  const paint = (context: CanvasRenderingContext2D) => {
    context.drawImage(patch, view.x, view.y, view.w, view.h);
    context.font = `${WEIGHT} ${size}px ${FONT}`;
    context.textAlign = "center";
    context.textBaseline = "alphabetic";
    context.direction = "rtl";
    context.lineJoin = "round";
    context.lineWidth = size * 0.16;
    context.strokeStyle = dark ? "#0d0d0d" : "#fff";
    context.fillStyle = css(ink);
    const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = context.measureText("أ");
    const step = size * LEADING;
    const middle = room.x + view.x + room.w / 2;
    let line = room.y + view.y + (room.h - step * lines.length) / 2 + (step - ascent - descent) / 2 + ascent;
    for (const text of lines) {
      if (!cleaned.plain) context.strokeText(text, middle, line);
      context.fillText(text, middle, line);
      line += step;
    }
  };

  const elements = document.createDocumentFragment();
  elements.append(patch, words);
  return { elements, top: view.y, bottom: view.y + view.h, paint };
}
