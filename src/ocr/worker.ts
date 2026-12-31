// Finds lines of text in an image and reads them, on the device.
import * as ort from "onnxruntime-web/wasm";
import ortWasm from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import { BASE } from "../backend.ts";
import { download, type Progress } from "../download.ts";
import { boxesFromMap, detectorInput, type Box } from "./detect.ts";
import { guessLanguage, scriptOf } from "./language.ts";
import { decode, LINE_HEIGHT, recognizerInput } from "./recognize.ts";

export interface Line extends Box { text: string; score: number; vertical: boolean }
export interface ReadRequest { id: number; bitmap: ImageBitmap; language: string; findOnly: boolean }
export type ReadReply =
  | { id: number; lines: Line[]; language: string | null }
  | { id: number; error: string }
  | { progress: [string, number, number] };

type FoundLine = Box & { vertical: boolean };
interface Reader { session: ort.InferenceSession; characters: string[] }

const progress: Progress = (...args) => postMessage({ progress: args } satisfies ReadReply);
const file = (name: string) => download(name, [`${BASE}engine/${name}`], null, progress);

let engine: Promise<void> | undefined;
function startEngine() {
  return (engine ??= (async () => {
    // Its helper threads must start from the runtime's own script, not from this bundle.
    ort.env.wasm.wasmPaths = { mjs: `${self.location.origin}${BASE}engine/ort-wasm-simd-threaded.mjs` };
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1)) : 1;
    ort.env.wasm.wasmBinary = await download("reader.wasm", [ortWasm], null, progress);
    ort.env.logLevel = "error";
  })());
}
const open = async (name: string) => {
  const model = await file(name);
  await startEngine();
  return ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
};

// A failed load is forgotten, so the next request tries again.
function lazily<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => (pending ??= load().catch((error) => ((pending = undefined), Promise.reject(error))));
}
const detector = lazily(() => open("detect.onnx"));
const reader = (name: string) =>
  lazily(async (): Promise<Reader> => {
    const [session, characters] = await Promise.all([
      open(`${name}.onnx`),
      file(`${name}.json`).then((bytes) => JSON.parse(new TextDecoder().decode(bytes)) as string[]),
    ]);
    return { session, characters };
  });
const generalReader = reader("read-general");
const koreanReader = reader("read-korean");

const canvas = new OffscreenCanvas(1, 1);
const context = canvas.getContext("2d", { willReadFrequently: true })!;
context.imageSmoothingQuality = "high";

function scaled(bitmap: ImageBitmap, box: Box, width: number, height: number): ImageData {
  canvas.width = width;
  canvas.height = height;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, box.x, box.y, box.w, box.h, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
}

async function findLines(bitmap: ImageBitmap): Promise<Box[]> {
  const session = await detector();
  // Comic lettering is large, so a reduced image finds the same lines faster.
  const scale = Math.min(1, 736 / bitmap.width);
  const width = Math.max(32, Math.round((bitmap.width * scale) / 32) * 32);
  const height = Math.max(32, Math.round((bitmap.height * scale) / 32) * 32);
  const pixels = scaled(bitmap, { x: 0, y: 0, w: bitmap.width, h: bitmap.height }, width, height);
  const input = new ort.Tensor("float32", detectorInput(pixels), [1, 3, height, width]);
  const output = (await session.run({ [session.inputNames[0]]: input }))[session.outputNames[0]];
  const sx = bitmap.width / width;
  const sy = bitmap.height / height;
  return boxesFromMap(output.data as Float32Array, width, height).map((box) => ({
    x: box.x * sx, y: box.y * sy, w: box.w * sx, h: box.h * sy,
  }));
}

/** Marks columns of vertical lettering. On a page that has them, shorter boxes count too. */
function markVertical(boxes: Box[]): FoundLine[] {
  const tall = boxes.filter((box) => box.h > box.w * 1.7).length;
  const ratio = tall > boxes.length / 3 ? 1.15 : 1.7;
  return boxes.map((box) => ({ ...box, vertical: box.h > box.w * ratio }));
}

/** The line as a strip 48 pixels high. Vertical text is turned on its side, which the models are trained to read. */
function lineImage(bitmap: ImageBitmap, box: FoundLine): ImageData {
  const [along, across] = box.vertical ? [box.h, box.w] : [box.w, box.h];
  const width = Math.min(3200, Math.max(24, Math.round((along / across) * LINE_HEIGHT)));
  if (!box.vertical) return scaled(bitmap, box, width, LINE_HEIGHT);
  canvas.width = width;
  canvas.height = LINE_HEIGHT;
  context.translate(0, LINE_HEIGHT);
  context.rotate(-Math.PI / 2);
  context.drawImage(bitmap, box.x, box.y, box.w, box.h, 0, 0, LINE_HEIGHT, width);
  context.resetTransform();
  return context.getImageData(0, 0, width, LINE_HEIGHT);
}

async function readLine({ session, characters }: Reader, bitmap: ImageBitmap, box: FoundLine): Promise<Line> {
  const pixels = lineImage(bitmap, box);
  const input = new ort.Tensor("float32", recognizerInput(pixels), [1, 3, pixels.height, pixels.width]);
  const output = (await session.run({ [session.inputNames[0]]: input }))[session.outputNames[0]];
  const [, steps, classes] = output.dims;
  return { ...box, ...decode(output.data as Float32Array, steps, classes, characters) };
}

async function readLines(load: () => Promise<Reader>, bitmap: ImageBitmap, boxes: FoundLine[], known: Line[] = [], sample: FoundLine[] = []): Promise<Line[]> {
  const lines: Line[] = [];
  const loaded = await load();
  for (const box of boxes) lines.push(known[sample.indexOf(box)] ?? (await readLine(loaded, bitmap, box)));
  return lines;
}

const average = (lines: Line[]) => lines.reduce((sum, line) => sum + line.score, 0) / Math.max(1, lines.length);

async function read(bitmap: ImageBitmap, language: string, findOnly: boolean): Promise<{ lines: Line[]; language: string | null }> {
  const boxes = markVertical(await findLines(bitmap));
  if (findOnly || !boxes.length) {
    return { lines: boxes.map((box) => ({ ...box, text: "", score: 1 })), language: null };
  }
  if (language === "ko") return { lines: await readLines(koreanReader, bitmap, boxes), language };
  if (language !== "auto") return { lines: await readLines(generalReader, bitmap, boxes), language };

  // The general model knows no Hangul and turns it into look-alikes, so when it
  // is unsure, the Korean model reads the same lines and the surer one wins.
  const sample = [...boxes].sort((a, b) => b.w * b.h - a.w * a.h).slice(0, 5);
  const general = await readLines(generalReader, bitmap, sample);
  const text = general.map((line) => line.text).join(" ");
  if (average(general) < 0.93 || scriptOf(text) === "han") {
    const korean = await readLines(koreanReader, bitmap, sample);
    if (scriptOf(korean.map((line) => line.text).join(" ")) === "hangul" && average(korean) > average(general) - 0.05) {
      return { lines: await readLines(koreanReader, bitmap, boxes, korean, sample), language: "ko" };
    }
  }
  const lines = await readLines(generalReader, bitmap, boxes, general, sample);
  const sure = lines.filter((line) => line.score > 0.8).map((line) => line.text).join(" ");
  return { lines, language: guessLanguage(sure) };
}

// One image at a time: a session can't run twice at once.
let queue = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<ReadRequest>) => {
  queue = queue.then(async () => {
    try {
      postMessage({ id: data.id, ...(await read(data.bitmap, data.language, data.findOnly)) } satisfies ReadReply);
    } catch (error) {
      console.error(error);
      postMessage({ id: data.id, error: String(error) } satisfies ReadReply);
    } finally {
      data.bitmap.close();
    }
  });
};
