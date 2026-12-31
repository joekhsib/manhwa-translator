// Page images from the person's own files: pictures, or a CBZ/ZIP of them.
import { unzip } from "fflate";

const TYPES: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", avif: "image/avif", gif: "image/gif" };
const extension = (name: string) => name.split(".").pop()!.toLowerCase();
const inOrder = new Intl.Collator("en", { numeric: true }).compare;

export async function openFiles(files: File[]): Promise<Blob[]> {
  const pages: Blob[] = [];
  for (const file of [...files].sort((a, b) => inOrder(a.name, b.name))) {
    if (file.type.startsWith("image/")) {
      pages.push(file);
    } else if (/^(cbz|zip)$/.test(extension(file.name))) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const entries = await new Promise<Record<string, Uint8Array>>((resolve, reject) =>
        unzip(bytes, { filter: ({ name }) => extension(name) in TYPES && !name.startsWith("__MACOSX") }, (error, data) =>
          error ? reject(error) : resolve(data)),
      );
      for (const name of Object.keys(entries).sort(inOrder)) {
        pages.push(new Blob([entries[name] as Uint8Array<ArrayBuffer>], { type: TYPES[extension(name)] }));
      }
    }
  }
  return pages;
}
