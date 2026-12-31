// The page's side of the two workers, plus the fallback reader for alphabets
// that the main text recognition models don't cover.
import type { Worker as TesseractWorker } from "tesseract.js";
import type { Line, ReadReply, ReadRequest } from "./ocr/worker.ts";
import models from "./mt/models.json";
import { finishArabic, prepareSource, repairEnglish } from "./mt/text.ts";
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
const newTranslator = () => caller<TranslateRequest, TranslateReply>(() => new Worker(new URL("./mt/worker.ts", import.meta.url), { type: "module" }));
// Two translators side by side where the device has the memory for it.
const translators = Array.from({ length: ((navigator as { deviceMemory?: number }).deviceMemory ?? 4) >= 4 ? 2 : 1 }, () => ({ call: newTranslator(), busy: 0 }));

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

type Reading = { lines: Line[]; language: string | null };

// The phone app reads with its own processor, many times faster than a page can.
const asked = new Map<number, (answer: { korean: boolean; lines: Line[] } | { error: string }) => void>();
let questions = 0;
let native = typeof window.Foqaa?.read === "function";
window.onRead = (id, answer) => {
  asked.get(id)?.(answer);
  asked.delete(id);
};
async function readNatively(pixels: ImageData, language: string, findOnly: boolean): Promise<Reading> {
  const page = makeCanvas(pixels.width, pixels.height);
  page.getContext("2d")!.putImageData(pixels, 0, 0);
  const picture = page.toDataURL("image/jpeg", 0.92).split(",")[1];
  const answer = await new Promise<{ korean: boolean; lines: Line[] } | { error: string }>((resolve) => {
    const id = ++questions;
    asked.set(id, resolve);
    window.Foqaa!.read!(id, picture, language, findOnly);
  });
  if ("error" in answer) throw new Error(answer.error);
  const { lines, korean } = answer;
  if (korean) return { lines, language: "ko" };
  if (language !== "auto") return { lines, language };
  const { guessLanguage } = await import("./ocr/language.ts");
  return { lines, language: guessLanguage(lines.filter((line) => line.score > 0.8).map((line) => line.text).join(" ")) };
}

async function find(pixels: ImageData, language: string, findOnly: boolean): Promise<Reading> {
  if (native) {
    try {
      return await readNatively(pixels, language, findOnly);
    } catch (error) {
      console.error("native reading is off", error);
      native = false;
    }
  }
  const bitmap = await createImageBitmap(pixels);
  return callReader({ bitmap, language, findOnly }, [bitmap]);
}

export async function read(pixels: ImageData, language: string): Promise<Reading> {
  const fallback = language in TESSERACT;
  const reply = await find(pixels, language, fallback);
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

// The phone app translates with its own processor too, all the models of src/mt/ included.
let nativeTranslation = typeof window.Foqaa?.translate === "function";
const requests = new Map<number, (answer: { lines: string[] } | { error: string }) => void>();
window.onTranslated = (id, answer) => {
  requests.get(id)?.(answer);
  requests.delete(id);
};
window.onProgress = (file, loaded, total) => noteProgress([file, loaded, total]);

async function ask(pair: keyof typeof models, lines: string[]): Promise<string[]> {
  const { sha256, model, lexicalShortlist, ...rest } = models[pair] as unknown as { sha256: string } & Record<string, { path: string; size: number }>;
  const vocabularies = rest.vocab ? [rest.vocab] : [rest.srcVocab, rest.trgVocab];
  const answer = await new Promise<{ lines: string[] } | { error: string }>((resolve) => {
    const id = ++questions;
    requests.set(id, resolve);
    window.Foqaa!.translate!(id, JSON.stringify({ pair, sha256, files: [model, lexicalShortlist, ...vocabularies], lines }));
  });
  if ("error" in answer) throw new Error(answer.error);
  return answer.lines;
}

async function translateNatively(lines: string[], from: string): Promise<string[]> {
  const source = lines.map(prepareSource);
  const english = from === "en" ? source : await ask(`${from}-en` as keyof typeof models, source);
  return (await ask("en-ar", english.map(repairEnglish))).map((line, index) => finishArabic(line, lines[index]));
}

/** Opens the translators ahead of the first chapter. */
export function warmUp(from: string): void {
  if (nativeTranslation) return void translateNatively(["OK"], from).catch(() => {});
  for (const translator of translators) translator.call({ lines: ["OK"], from }).catch(() => {});
}

export async function translate(lines: string[], from: string): Promise<string[]> {
  if (!lines.length) return [];
  if (nativeTranslation) {
    try {
      return await translateNatively(lines, from);
    } catch (error) {
      console.error("native translation is off", error);
      // Without a connection the other way would fail as well: say so instead of downloading twice.
      if (!navigator.onLine) throw error;
      nativeTranslation = false;
    }
  }
  // The second one starts only once there is work for it.
  const translator = translators.reduce((least, one) => (one.busy < least.busy ? one : least));
  translator.busy++;
  try {
    return (await translator.call({ lines, from })).arabic;
  } finally {
    translator.busy--;
  }
}
