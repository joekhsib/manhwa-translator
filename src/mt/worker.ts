// Translates lines into Arabic on the device with Mozilla's open models. Only
// English has a direct model, so every other language goes through English.
import createEngine, { type BergamotWasmTranslationModel as TranslationModel, type BergamotBlockingService } from "@anylang/bergamot-wasm";
import wasmUrl from "@anylang/bergamot-wasm/wasm?url";
import { download, type Progress } from "../download.ts";
import models from "./models.json";
import { finishArabic, prepareSource, repairEnglish } from "./text.ts";

export interface TranslateRequest { id: number; lines: string[]; from: string }
export type TranslateReply = { id: number; arabic: string[] } | { id: number; error: string } | { progress: [string, number, number] };

type Pair = keyof typeof models;
type ModelFile = { path: string; size: number };
type Engine = Awaited<ReturnType<typeof createEngine>>;

const PART_SIZE = 8_000_000; // The same as in netlify/functions/model.mts
const progress: Progress = (...args) => postMessage({ progress: args } satisfies TranslateReply);

const CONFIG = `beam-size: 1
normalize: 1.0
word-penalty: 0
max-length-break: 128
mini-batch-words: 1024
workspace: 96
max-length-factor: 2.0
skip-cost: true
cpu-threads: 0
quiet: true
quiet-translation: true
gemm-precision: int8shiftAlphaAll
alignment: soft
`;

let engine: Promise<Engine> | undefined;
const startEngine = () =>
  (engine ??= download("translator.wasm", [wasmUrl], null, progress)
    .then((wasmBinary) => createEngine({ wasmBinary }))
    .catch((error) => ((engine = undefined), Promise.reject(error))));

async function fetchFile(file: ModelFile): Promise<Uint8Array<ArrayBuffer>> {
  const parts = Array.from(
    { length: Math.ceil(file.size / PART_SIZE) },
    (_, part) => `/api/model?path=${encodeURIComponent(file.path)}&part=${part}`,
  );
  const packed = await download(file.path, parts, file.size, progress);
  const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const loaded = new Map<Pair, Promise<TranslationModel>>();
function openModel(pair: Pair): Promise<TranslationModel> {
  const existing = loaded.get(pair);
  if (existing) return existing;
  // Keep one source language in memory besides English to Arabic: phones are small.
  for (const [other, model] of loaded) {
    if (other === "en-ar" || pair === "en-ar") continue;
    loaded.delete(other);
    void model.then((instance) => instance.delete(), () => {});
  }
  const opening = (async () => {
    const files = models[pair] as unknown as { sha256: string } & Record<string, ModelFile>;
    const vocabularies = files.vocab ? [files.vocab] : [files.srcVocab, files.trgVocab];
    const [module, model, shortlist, ...vocabs] = await Promise.all([
      startEngine(), fetchFile(files.model), fetchFile(files.lexicalShortlist), ...vocabularies.map(fetchFile),
    ]);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", model));
    if (Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("") !== files.sha256) throw new Error("model hash mismatch");
    const align = (bytes: Uint8Array, alignment: number) => {
      const memory = new module.AlignedMemory(bytes.byteLength, alignment);
      memory.getByteArrayView().set(bytes);
      return memory;
    };
    const list = new module.AlignedMemoryList();
    for (const vocab of vocabs) list.push_back(align(vocab, 64));
    return new module.TranslationModel(CONFIG, align(model, 256), align(shortlist, 64), list, null);
  })();
  opening.catch(() => loaded.delete(pair));
  loaded.set(pair, opening);
  return opening;
}

let service: BergamotBlockingService | undefined;
async function run(pair: Pair, lines: string[]): Promise<string[]> {
  const [module, model] = await Promise.all([startEngine(), openModel(pair)]);
  service ??= new module.BlockingService({ cacheSize: 0 });
  const input = new module.VectorString();
  const options = new module.VectorResponseOptions();
  for (const line of lines) {
    input.push_back(line);
    options.push_back({ alignment: false, html: false, qualityScores: false });
  }
  const response = service.translate(model, input, options);
  const output = lines.map((_, index) => response.get(index).getTranslatedText());
  for (const object of [input, options, response]) object.delete();
  return output;
}

async function translate(lines: string[], from: string): Promise<string[]> {
  const source = lines.map(prepareSource);
  const english = from === "en" ? source : await run(`${from}-en` as Pair, source);
  const arabic = await run("en-ar", english.map(repairEnglish));
  return arabic.map((line, index) => finishArabic(line, lines[index]));
}

let queue = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<TranslateRequest>) => {
  queue = queue.then(async () => {
    try {
      postMessage({ id: data.id, arabic: data.lines.length ? await translate(data.lines, data.from) : [] } satisfies TranslateReply);
    } catch (error) {
      console.error(error);
      postMessage({ id: data.id, error: String(error) } satisfies TranslateReply);
    }
  });
};
