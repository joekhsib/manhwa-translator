// The chapter as one continuous strip. Sites cut long pages at arbitrary
// heights, often through a bubble, so nothing downstream works image by image.
import type { Box } from "../ocr/detect.ts";

export interface Page { image: HTMLImageElement | null; top: number; height: number }
export interface Tile { top: number; bottom: number; cleanTop: boolean; cleanBottom: boolean }

export class Strip {
  width = 0;
  height = 0;
  readonly pages: Page[] = [];

  add(image: HTMLImageElement | null): void {
    if (image && !this.width) this.width = Math.min(1600, Math.max(480, image.naturalWidth));
    const height = image ? (image.naturalHeight * this.width) / image.naturalWidth : 0;
    this.pages.push({ image, top: this.height, height });
    this.height += height;
  }

  /** Draws `region` of the strip across the whole of `context`'s canvas. */
  draw(context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, region: Box): void {
    const { width, height } = context.canvas;
    const sx = width / region.w;
    const sy = height / region.h;
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    for (const page of this.pages) {
      if (!page.image || page.top >= region.y + region.h || page.top + page.height <= region.y) continue;
      context.drawImage(page.image, -region.x * sx, (page.top - region.y) * sy, this.width * sx, page.height * sy);
    }
  }

  pixels(region: Box, width = Math.round(region.w), height = Math.round(region.h)): ImageData {
    const context = makeCanvas(width, height).getContext("2d", { willReadFrequently: true })!;
    context.imageSmoothingQuality = "high";
    this.draw(context, region);
    return context.getImageData(0, 0, width, height);
  }
}

export function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

/**
 * The next piece of the strip to read, cut where a row of the art is plain so
 * that no bubble is split. Returns null while more of the strip must load first.
 */
export function nextTile(strip: Strip, top: number, cleanTop: boolean, complete: boolean): Tile | null {
  const least = strip.width * 0.7;
  const most = strip.width * 1.9;
  const left = strip.height - top;
  if (left < 1) return null;
  if (left <= most) return complete ? { top, bottom: strip.height, cleanTop, cleanBottom: true } : null;

  const step = strip.width / 160;
  const rows = Math.floor(most / step);
  const { data, width } = strip.pixels({ x: 0, y: top, w: strip.width, h: rows * step }, 160, rows);
  const spread = Array.from({ length: rows }, (_, row) => {
    let low = 255;
    let high = 0;
    for (let x = 0; x < width; x++) {
      const at = (row * width + x) * 4;
      const light = data[at] * 0.3 + data[at + 1] * 0.59 + data[at + 2] * 0.11;
      if (light < low) low = light;
      if (light > high) high = light;
    }
    return high - low;
  });
  const band = (row: number) => Math.max(...spread.slice(row - 1, row + 3));
  let best = rows - 3;
  let calm = Infinity;
  for (let row = rows - 3; row * step >= least; row--) {
    const value = band(row);
    if (value < 22) return { top, bottom: top + (row + 1) * step, cleanTop, cleanBottom: true };
    if (value < calm) [best, calm] = [row, value];
  }
  return { top, bottom: top + best * step, cleanTop, cleanBottom: false };
}
