// The page's side of the two workers, plus the fallback reader for alphabets
// that the main text recognition models don't cover.
import type { Worker as TesseractWorker } from "tesseract.js";
import type { Line, ReadReply, ReadRequest } from "./ocr/worker.ts";
import type { TranslateReply, TranslateRequest } from "./mt/worker.ts";
import { BASE } from "./backend.ts";
import { makeCanvas } from "./page/strip.ts";

const TESSERACT: Record<string, string> = { ru: "rus", uk: "ukr", th: "tha", vi: "vie", hi: "hin", el: "ell" };

type ProgressListener = (loaded: number, total: number) => void;
const received = new Map<string, [number, number]>();
let listener: ProgressListener = () => {};
export function onDownload(callback: ProgressListener): void {
  listener = callback;
}
function noteProgress([key, loaded, total]: [string, number, number]): void {
  received.set(key, [loaded, total]);
  const files = [...received.values()];
  listener(files.reduce((sum, file) => sum + file[0], 0), files.reduce((sum, file) => sum + file[1], 0));
}

function caller<Request extends { id: number }, Reply extends object>(create: () => Worker) {
  let worker: Worker | undefined;
  let count = 0;
  const waiting = new Map<number, { resolve: (reply: any) => void; reject: (error: Error) => void }>();
  const fail = (error: Error) => {
    for (const { reject } of waiting.values()) reject(error);
    waiting.clear();
  };
  return (request: Omit<Request, "id">, transfer: Transferable[] = []): Promise<Exclude<Reply, { error: string } | { progress: unknown }>> => {
    if (!worker) {
      worker = create();
      worker.onmessage = ({ data }) => {
        if ("progress" in data) return noteProgress(data.progress);
        const entry = waiting.get(data.id);
        waiting.delete(data.id);
        "error" in data ? entry?.reject(new Error(data.error)) : entry?.resolve(data);
      };
      worker.onerror = (event) => {
        fail(new Error(event.message || "worker failed"));
        worker?.terminate();
        worker = undefined;
      };
    }
    const id = ++count;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      worker!.postMessage({ ...request, id }, transfer);
    });
  };
}

const callReader = caller<ReadRequest, ReadReply>(() => new Worker(new URL("./ocr/worker.ts", import.meta.url), { type: "module" }));
const callTranslator = caller<TranslateRequest, TranslateReply>(() => new Worker(new URL("./mt/worker.ts", import.meta.url), { type: "module" }));

let tesseract: { language: string; worker: Promise<TesseractWorker> } | undefined;
async function openTesseract(language: string): Promise<TesseractWorker> {
  if (tesseract?.language !== language) {
    void tesseract?.worker.then((worker) => worker.terminate());
    const { createWorker, OEM, PSM } = await import("tesseract.js");
    const base = `${location.origin}${BASE}engine/tesseract`;
    const worker = createWorker(TESSERACT[language], OEM.LSTM_ONLY, {
      workerPath: `${base}/worker.min.js`, corePath: `${base}/core.js`, langPath: base, workerBlobURL: false,
    }).then(async (ready) => {
      await ready.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE });
      return ready;
    });
    worker.catch(() => (tesseract = undefined));
    tesseract = { language, worker };
  }
  return tesseract.worker;
}

/** Tesseract expects dark letters on white: greys the crop, inverts it if needed and paints its margin. */
function darkOnLight(context: CanvasRenderingContext2D, margin: number): void {
  const { width, height } = context.canvas;
  const image = context.getImageData(margin, margin, Math.max(1, width - 2 * margin), Math.max(1, height - 2 * margin));
  const { data } = image;
  let sum = 0;
  for (let at = 0; at < data.length; at += 4) sum += data[at] = data[at] * 0.3 + data[at + 1] * 0.59 + data[at + 2] * 0.11;
  const invert = sum / (data.length / 4) < 128;
  for (let at = 0; at < data.length; at += 4) data[at] = data[at + 1] = data[at + 2] = invert ? 255 - data[at] : data[at];
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.putImageData(image, margin, margin);
}

export async function read(pixels: ImageData, language: string): Promise<{ lines: Line[]; language: string | null }> {
  const fallback = language in TESSERACT;
  const bitmap = await createImageBitmap(pixels);
  const reply = await callReader({ bitmap, language, findOnly: fallback }, [bitmap]);
  if (!fallback || !reply.lines.length) return reply;

  const page = makeCanvas(pixels.width, pixels.height);
  page.getContext("2d")!.putImageData(pixels, 0, 0);
  const worker = await openTesseract(language);
  const lines: Line[] = [];
  for (const line of reply.lines) {
    const scale = 56 / line.h;
    const crop = makeCanvas(line.w * scale + 24, line.h * scale + 24);
    const context = crop.getContext("2d")!;
    context.imageSmoothingQuality = "high";
    context.drawImage(page, line.x, line.y, line.w, line.h, 12, 12, line.w * scale, line.h * scale);
    darkOnLight(context, 12);
    const { data } = await worker.recognize(crop);
    // This reader grades itself more harshly than the main ones: 45 is usually right.
    lines.push({ ...line, vertical: false, text: data.text.replace(/\s+/g, " ").trim(), score: data.confidence > 45 ? 1 : 0 });
  }
  return { lines, language };
}

export async function translate(lines: string[], from: string): Promise<string[]> {
  return lines.length ? (await callTranslator({ lines, from })).arabic : [];
}
