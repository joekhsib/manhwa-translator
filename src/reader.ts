// Loads a chapter page by page and translates it, starting with what is on screen.
import { read, translate } from "./engines.ts";
import { groupLines, type Block } from "./page/group.ts";
import { FONT, WEIGHT } from "./page/layout.ts";
import { letterBlock, type Lettered } from "./page/letter.ts";
import { makeCanvas, nextTile, Strip, type Tile } from "./page/strip.ts";
import type { Page } from "./save.ts";

export interface ReaderEvents {
  progress(state: { done: number; total: number; complete: boolean; found: number }): void;
  language(code: string): void;
  tapped(original: string, arabic: string): void;
  firstImage(image: HTMLImageElement): void;
  failed(error: unknown): void;
}

type Job = Tile & { state: "waiting" | "working" | "done"; mark: HTMLElement };

export class Reader {
  private strip = new Strip();
  private jobs: Job[] = [];
  private complete = false;
  private stopped = false;
  private paused = false;
  private found = 0;
  private language: string;
  private placed: { box: Block; tile: Job }[] = [];
  private letters = document.createElement("div");
  private wake: (() => void)[] = [];
  private lettered: Lettered[] = [];
  private finish!: () => void;
  /** Settles once every page is translated. */
  readonly finished = new Promise<void>((resolve) => (this.finish = resolve));

  constructor(private root: HTMLElement, private sources: string[][], language: string, private events: ReaderEvents) {
    this.language = language;
    this.letters.className = "letters";
    root.replaceChildren(this.letters);
  }

  start(): void {
    void this.load();
    // Several at a time: one page is read while those before it are translated.
    for (let worker = 0; worker < 4; worker++) void this.work();
  }

  stop(): void {
    this.stopped = true;
    this.signal();
  }

  /** Carries on after a failure, such as a lost connection during the first download. */
  resume(): void {
    this.paused = false;
    this.signal();
  }

  get pageCount(): number {
    return this.strip.pages.filter((page) => page.image).length;
  }

  /** One of the chapter's pictures with its translation drawn in. */
  async renderPage(index: number): Promise<Page> {
    const page = this.strip.pages.filter((entry) => entry.image)[index];
    const image = page.image!;
    const canvas = makeCanvas(image.naturalWidth, image.naturalHeight);
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0);
    const scale = image.naturalWidth / this.strip.width;
    context.scale(scale, scale);
    context.translate(0, -page.top);
    for (const block of this.lettered) if (block.bottom > page.top && block.top < page.top + page.height) block.paint(context);
    const picture = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
    if (!picture) throw new Error(`page ${index + 1} is too large to draw`);
    return { picture, width: canvas.width, height: canvas.height };
  }

  private signal(): void {
    for (const wake of this.wake.splice(0)) wake();
  }

  private report(): void {
    const done = this.jobs.filter((job) => job.state === "done").length;
    this.events.progress({ done, total: this.jobs.length, complete: this.complete, found: this.found });
    if (this.complete && done === this.jobs.length) this.finish();
  }

  private async load(): Promise<void> {
    const AHEAD = 6;
    const loading: Promise<HTMLImageElement | null>[] = [];
    for (let index = 0; index < this.sources.length; index++) {
      while (loading.length < Math.min(this.sources.length, index + AHEAD)) loading.push(loadImage(this.sources[loading.length]));
      const image = await loading[index];
      if (this.stopped) return;
      if (image) {
        image.alt = "";
        // Rounding can leave a hairline between two images: each reaches a pixel under the next.
        image.style.transform = `scaleY(${1 + (0.0025 * image.naturalWidth) / image.naturalHeight})`;
        this.root.insertBefore(image, this.letters);
        if (!this.strip.width) this.events.firstImage(image);
      } else {
        const note = document.createElement("p");
        note.className = "missing";
        note.style.top = `${(this.strip.height / (this.strip.width || 1)) * 100}cqw`;
        note.textContent = `الصورة ${index + 1} لم تصل من الموقع`;
        this.letters.append(note);
      }
      this.strip.add(image);
      this.complete = index === this.sources.length - 1;
      this.cut();
    }
  }

  private cut(): void {
    for (;;) {
      const last = this.jobs.at(-1);
      // Without a plain row to cut at, neighbours share a band so a split bubble is whole in one of them.
      const top = last ? (last.cleanBottom ? last.bottom : last.bottom - this.strip.width * 0.3) : 0;
      if (last?.cleanBottom && last.bottom >= this.strip.height) break;
      const tile = this.strip.width ? nextTile(this.strip, top, last?.cleanBottom ?? true, this.complete) : null;
      if (!tile) break;
      const mark = document.createElement("div");
      mark.className = "pending";
      mark.style.top = `${(tile.top / this.strip.width) * 100}cqw`;
      mark.style.height = `${((tile.bottom - tile.top) / this.strip.width) * 100}cqw`;
      this.letters.append(mark);
      this.jobs.push({ ...tile, state: "waiting", mark });
    }
    this.report();
    this.signal();
  }

  private next(): Job | undefined {
    const waiting = this.jobs.filter((job) => job.state === "waiting");
    const bounds = this.root.getBoundingClientRect();
    const seen = (-bounds.top * this.strip.width) / Math.max(1, bounds.width);
    return waiting.find((job) => job.bottom > seen) ?? waiting.at(-1);
  }

  private async work(): Promise<void> {
    await document.fonts.load(`${WEIGHT} 40px ${FONT}`, "أبجد");
    while (!this.stopped) {
      const job = this.paused ? undefined : this.next();
      if (!job) {
        await new Promise<void>((resolve) => this.wake.push(resolve));
        continue;
      }
      job.state = "working";
      job.mark.classList.add("working");
      try {
        await this.translateTile(job);
        job.state = "done";
        job.mark.remove();
      } catch (error) {
        job.state = "waiting";
        job.mark.classList.remove("working");
        if (this.stopped) return;
        if (!this.paused) this.events.failed(error);
        this.paused = true;
      }
      if (!this.stopped) this.report();
    }
  }

  private async translateTile(job: Job): Promise<void> {
    const { strip } = this;
    const height = job.bottom - job.top;
    const scale = Math.min(1.5, Math.max(1, 800 / strip.width), 1100 / strip.width);
    const pixels = strip.pixels({ x: 0, y: job.top, w: strip.width, h: height }, Math.round(strip.width * scale), Math.round(height * scale));
    const asked = this.language;
    const { lines, language } = await read(pixels, asked);
    if (this.stopped || !language) return;

    const text = lines.map((line) => line.text).join("");
    if (asked === "auto" && this.language === "auto" && text.length >= (language === "ko" || language === "ja" ? 8 : 24)) {
      this.language = language;
      this.events.language(language);
    }

    const toStrip = <T extends { x: number; y: number; w: number; h: number }>(box: T): T => ({
      ...box, x: box.x / scale, y: box.y / scale + job.top, w: box.w / scale, h: box.h / scale,
    });
    const blocks = groupLines(lines.map(toStrip), language).filter((block) => {
      const edge = strip.width * 0.008;
      if (!job.cleanTop && block.y < job.top + edge) return false;
      if (!job.cleanBottom && block.y + block.h > job.bottom - edge) return false;
      return !this.placed.some(({ box, tile }) => tile !== job && overlaps(box, block));
    });
    for (const box of blocks) this.placed.push({ box, tile: job });

    let arabic: string[];
    try {
      arabic = await translate(blocks.map((block) => block.text), language);
    } catch (error) {
      this.placed = this.placed.filter(({ tile }) => tile !== job);
      throw error;
    }
    if (this.stopped) return;
    blocks.forEach((block, index) => {
      if (!arabic[index]) return;
      const lettered = letterBlock(strip, block, arabic[index], () => this.events.tapped(block.text, arabic[index]));
      this.lettered.push(lettered);
      this.letters.append(lettered.elements);
      this.found++;
    });
  }
}

function overlaps(a: Block, b: Block): boolean {
  const width = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return width > 0 && height > 0 && width * height > 0.3 * Math.min(a.w * a.h, b.w * b.h);
}

// Sites whose images can't be read directly: their other pages go straight to the next address.
const unreadable = new Set<string>();

async function loadImage(addresses: string[]): Promise<HTMLImageElement | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const [index, address] of addresses.entries()) {
      const { origin } = new URL(address, location.href);
      if (index < addresses.length - 1 && unreadable.has(origin)) continue;
      const image = new Image();
      if (origin !== location.origin && address.startsWith("http")) image.crossOrigin = "anonymous";
      image.src = attempt && address.startsWith("/") ? `${address}&retry=${attempt}` : address;
      try {
        await image.decode();
        return image;
      } catch {
        if (index < addresses.length - 1) unreadable.add(origin);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
  }
  return null;
}
