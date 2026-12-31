// Turns a translated chapter into one file and puts it in the Downloads folder.
import { Zip, ZipPassThrough } from "fflate";

export type Format = "pdf" | "cbz" | "zip";
export interface Page { picture: Blob; width: number; height: number }

const TYPES: Record<Format, string> = { pdf: "application/pdf", cbz: "application/vnd.comicbook+zip", zip: "application/zip" };

export class SaveProblem extends Error {
  constructor(public code: "permission" | "failed") {
    super(code);
  }
}

/** Where the file's bytes go as they are made, so that a long chapter never has to fit in memory twice. */
interface Sink { write(bytes: Uint8Array): void; finish(): void; abandon(): void }

function toPhone(name: string, type: string): Sink {
  const phone = window.Foqaa!.save!;
  const step = (what: string, first = "", second = "") => {
    const answer = window.Foqaa!.save!(what, first, second);
    if (answer) throw new SaveProblem(answer === "permission" ? "permission" : "failed");
  };
  step("start", name, type);
  return {
    write(bytes) {
      const SIZE = 3 * 64 * 1024; // A multiple of three, so every piece is whole base64.
      for (let at = 0; at < bytes.length; at += SIZE) {
        let text = "";
        const piece = bytes.subarray(at, at + SIZE);
        for (let from = 0; from < piece.length; from += 8192) text += String.fromCharCode(...piece.subarray(from, from + 8192));
        step("write", btoa(text));
      }
    },
    finish: () => step("finish"),
    abandon: () => void phone.call(window.Foqaa, "abandon", "", ""),
  };
}

function toBrowser(name: string, type: string): Sink {
  const parts: Blob[] = [];
  return {
    write: (bytes) => void parts.push(new Blob([bytes as Uint8Array<ArrayBuffer>])),
    finish() {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob(parts, { type }));
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    },
    abandon: () => void (parts.length = 0),
  };
}

interface Book { add(page: Page, bytes: Uint8Array, number: number): void; end(): void }

function zipBook(write: (bytes: Uint8Array) => void, count: number): Book {
  const digits = Math.max(3, String(count).length);
  const zip = new Zip((error, bytes) => {
    if (error) throw error;
    write(bytes);
  });
  return {
    add(_, bytes, number) {
      // The pictures are compressed already.
      const entry = new ZipPassThrough(`${String(number).padStart(digits, "0")}.jpg`);
      zip.add(entry);
      entry.push(bytes, true);
    },
    end: () => zip.end(),
  };
}

/** The smallest PDF there is: one picture to a page, each page the picture's own shape. */
export function pdfBook(write: (bytes: Uint8Array) => void, count: number): Book {
  const encoder = new TextEncoder();
  const offsets: number[] = [];
  let length = 0;
  const put = (part: string | Uint8Array) => {
    const bytes = typeof part === "string" ? encoder.encode(part) : part;
    length += bytes.length;
    write(bytes);
  };
  const object = (number: number, body: () => void) => {
    offsets[number] = length;
    put(`${number} 0 obj\n`);
    body();
    put("\nendobj\n");
  };
  put("%PDF-1.4\n");
  object(1, () => put("<< /Type /Catalog /Pages 2 0 R >>"));
  object(2, () => put(`<< /Type /Pages /Count ${count} /Kids [${Array.from({ length: count }, (_, page) => `${3 + page * 3} 0 R`).join(" ")}] >>`));
  return {
    add(page, bytes, number) {
      const first = number * 3;
      // Readers refuse pages longer than 14400 units.
      const scale = Math.min(595 / page.width, 14_000 / page.height);
      const [width, height] = [(page.width * scale).toFixed(2), (page.height * scale).toFixed(2)];
      const drawing = `q ${width} 0 0 ${height} 0 0 cm /P Do Q`;
      object(first, () => put(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents ${first + 1} 0 R /Resources << /XObject << /P ${first + 2} 0 R >> >> >>`));
      object(first + 1, () => put(`<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`));
      object(first + 2, () => {
        put(`<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`);
        put(bytes);
        put("\nendstream");
      });
    },
    end() {
      const start = length;
      const total = 3 + count * 3;
      put(`xref\n0 ${total}\n0000000000 65535 f \n`);
      for (let number = 1; number < total; number++) put(`${String(offsets[number]).padStart(10, "0")} 00000 n \n`);
      put(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
    },
  };
}

export async function saveChapter(
  title: string, format: Format, count: number,
  page: (index: number) => Promise<Page>, progress: (done: number) => void, stopped: () => boolean,
): Promise<boolean> {
  const name = `${title.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 90) || "فصل"}.${format}`;
  const sink = window.Foqaa?.save ? toPhone(name, TYPES[format]) : toBrowser(name, TYPES[format]);
  try {
    const book = format === "pdf" ? pdfBook(sink.write, count) : zipBook(sink.write, count);
    for (let index = 0; index < count; index++) {
      if (stopped()) {
        sink.abandon();
        return false;
      }
      const made = await page(index);
      book.add(made, new Uint8Array(await made.picture.arrayBuffer()), index + 1);
      progress(index + 1);
    }
    book.end();
    sink.finish();
    return true;
  } catch (error) {
    sink.abandon();
    throw error;
  }
}
