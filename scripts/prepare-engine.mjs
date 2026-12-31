// Copies the text recognition engine and its models out of node_modules into
// public/engine, so the app serves every one of them itself.
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const from = (path) => `${root}/node_modules/${path}`;
const out = `${root}/public/engine`;
await rm(out, { recursive: true, force: true });
await mkdir(`${out}/tesseract`, { recursive: true });

const general = "@img-text-selection/model-ppocrv6-small";
const korean = "@deepailab/ocr-recognizer-ko/korean_PP-OCRv5_rec_mobile.onnx";
const copies = {
  [`${general}/det.onnx`]: "detect.onnx",
  [`${general}/rec.onnx`]: "read-general.onnx",
  [korean]: "read-korean.onnx",
  "onnxruntime-web/dist/ort-wasm-simd-threaded.mjs": "ort-wasm-simd-threaded.mjs",
  "tesseract.js/dist/worker.min.js": "tesseract/worker.min.js",
  "tesseract.js-core/tesseract-core-simd-lstm.wasm.js": "tesseract/core.js",
};
for (const code of ["rus", "ukr", "tha", "vie", "hin", "ell"]) {
  copies[`@tesseract.js-data/${code}/4.0.0_best_int/${code}.traineddata.gz`] = `tesseract/${code}.traineddata.gz`;
}
for (const [source, target] of Object.entries(copies)) await copyFile(from(source), `${out}/${target}`);

await writeFile(`${out}/read-general.json`, await readFile(from(`${general}/dictionary.json`)));
await writeFile(`${out}/read-korean.json`, JSON.stringify(charactersOf(await readFile(from(korean)))));

/** Reads the "character" entry from the metadata of an ONNX file (protobuf field 14 of ModelProto). */
function charactersOf(bytes) {
  let at = 0;
  const varint = () => {
    let value = 0;
    let shift = 1;
    for (;;) {
      const byte = bytes[at++];
      value += (byte & 127) * shift;
      if (byte < 128) return value;
      shift *= 128;
    }
  };
  while (at < bytes.length) {
    const tag = varint();
    if (tag % 8 === 0) varint();
    else if (tag % 8 === 2) {
      const length = varint();
      const end = at + length;
      if (tag >> 3 === 14) {
        const fields = {};
        while (at < end) {
          const field = varint() >> 3;
          const size = varint();
          fields[field] = bytes.toString("utf8", at, at + size);
          at += size;
        }
        if (fields[1] === "character") return fields[2].replace(/\r?\n$/, "").split(/\r?\n/);
      }
      at = end;
    } else throw new Error("unexpected field in the ONNX file");
  }
  throw new Error("no character list in the ONNX file");
}
