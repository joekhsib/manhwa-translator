import "@fontsource/baloo-bhaijaan-2/arabic-600.css";
import "@fontsource/baloo-bhaijaan-2/latin-600.css";
import "@fontsource/baloo-bhaijaan-2/arabic-800.css";
import "@fontsource-variable/readex-pro/wght.css";
import "./style.css";
import { BASE, bookmark, handedChapter, HOST, imageAddresses, isolate, openChapterPage, readPage, type Opened } from "./backend.ts";
import { onDownload } from "./engines.ts";
import { openFiles } from "./files.ts";
import { Reader } from "./reader.ts";

const LANGUAGES: Record<string, string> = {
  auto: "تعرّف تلقائي", ko: "الكورية", en: "الإنجليزية", ja: "اليابانية", zh: "الصينية المبسطة", zh_hant: "الصينية التقليدية",
  fr: "الفرنسية", es: "الإسبانية", pt: "البرتغالية", id: "الإندونيسية", tr: "التركية", ru: "الروسية", th: "التايلاندية",
  vi: "الفيتنامية", de: "الألمانية", it: "الإيطالية", hi: "الهندية", ms: "الملايوية", pl: "البولندية", nl: "الهولندية",
  uk: "الأوكرانية", el: "اليونانية", ro: "الرومانية", cs: "التشيكية", hu: "المجرية", sv: "السويدية", da: "الدنماركية", fi: "الفنلندية",
};
const PROBLEMS: Record<string, string> = {
  bad_url: "هذا ليس رابطاً صحيحاً. يبدأ رابط الفصل عادةً بـ https://",
  blocked_host: "لا يمكن فتح هذا العنوان.",
  site_refused: "الموقع يمنع فتح صفحاته من خارج المتصفح. البديل: زر المتصفح في الأسفل، أو فتح صور الفصل من الجهاز.",
  not_found: "لا توجد صفحة على هذا الرابط.",
  no_images: "لم تظهر صور فصل في هذه الصفحة. الرابط المطلوب هو رابط صفحة القراءة نفسها، لا صفحة العمل.",
  too_large: "الصفحة أكبر من المسموح.",
  unreachable: "تعذّر الوصول إلى الموقع. ربما يكون متوقفاً الآن.",
  relays_down: "خدمات جلب الصفحات لا تستجيب الآن. البديل: زر المتصفح في الأسفل، أو إعادة المحاولة لاحقاً.",
  in_browser: "هذا الموقع يحتاج إلى متصفح: يُفتح الفصل فيه ثم يُضغط زر «ترجمة هذا الفصل».",
  offline: "لا يوجد اتصال بالإنترنت.",
  bad_files: "لا توجد صور في هذه الملفات.",
};

interface Opening { title: string; images: string[][]; next: string | null; prev: string | null }
declare global {
  interface Window {
    /** Present in the phone app only. */
    Foqaa?: { browse(address: string): void; clipboard(): string };
    receivePage?: (url: string, html: string) => void;
  }
}
interface Recent { title: string; url: string; cover?: string }

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const home = $("home");
const readerView = $("reader");
const form = $<HTMLFormElement>("open");
const input = $<HTMLInputElement>("url");
const language = $<HTMLSelectElement>("language");
const go = form.querySelector<HTMLButtonElement>(".go")!;
const status = $("status");
const strip = $("strip");
const original = $<HTMLButtonElement>("original");

let reader: Reader | undefined;
let objectUrls: string[] = [];

const remember = {
  read<T>(key: string, fallback: T): T {
    try {
      return JSON.parse(localStorage.getItem(key) ?? "") as T;
    } catch {
      return fallback;
    }
  },
  write(key: string, value: unknown): void {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Storage is off: nothing is remembered.
    }
  },
};

for (const [code, name] of Object.entries(LANGUAGES)) language.add(new Option(name, code));
language.value = remember.read("language", "auto");
if (!language.value) language.value = "auto";
language.addEventListener("change", () => remember.write("language", language.value));

function showProblem(code: string | null): void {
  const problem = $("problem");
  problem.hidden = !code;
  problem.textContent = code ? PROBLEMS[code] ?? PROBLEMS.unreachable : "";
}

function showHome(): void {
  reader?.stop();
  reader = undefined;
  for (const url of objectUrls.splice(0)) URL.revokeObjectURL(url);
  strip.replaceChildren();
  readerView.hidden = true;
  home.hidden = false;
  document.title = "فقاعة: مترجم المانهوا";
  showRecent();
}

function showRecent(): void {
  const recent = remember.read<Recent[]>("recent", []);
  const section = $("recent");
  section.hidden = !recent.length;
  section.querySelector("ul")!.replaceChildren(
    ...recent.map(({ title, url, cover }) => {
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = addressOf(url);
      const picture = document.createElement("div");
      picture.className = "cover";
      const image = new Image();
      image.alt = "";
      image.src = cover ?? `${BASE}logo.svg`;
      if (!cover) image.className = "blank";
      picture.append(image);
      const name = document.createElement("span");
      name.dir = "auto";
      name.textContent = title || url;
      link.append(picture, name);
      item.append(link);
      return item;
    }),
  );
}

const addressOf = (url: string) => `${BASE}?url=${encodeURIComponent(url)}`;

/** Links shared from other apps can come wrapped in text. */
const linkIn = (text: string) => /https?:\/\/\S+/i.exec(text)?.[0] ?? text.trim();

let request = 0;
async function openLink(text: string, push: boolean): Promise<void> {
  const url = linkIn(text);
  const current = ++request;
  showHome();
  input.value = url;
  showProblem(null);
  go.disabled = true;
  go.firstElementChild!.textContent = "جارٍ فتح الفصل…";
  try {
    const chapter = await openChapterPage(url);
    if (current !== request) return;
    // On the phone, a site that wants a real browser gets one.
    if (HOST === "android" && "error" in chapter && /site_refused|no_images/.test(chapter.error)) {
      showProblem("in_browser");
      return window.Foqaa?.browse(url);
    }
    showOpened(chapter, url, push);
  } catch {
    if (current === request) showProblem(navigator.onLine ? "unreachable" : "offline");
  } finally {
    if (current === request) {
      go.disabled = false;
      go.firstElementChild!.textContent = "ترجمة الفصل";
    }
  }
}

function showOpened(chapter: Opened, url: string, push: boolean): void {
  if ("error" in chapter) return showProblem(chapter.error);
  if (push) history.pushState(null, "", addressOf(url));
  const recent = remember.read<Recent[]>("recent", []).filter((entry) => entry.url !== url);
  const latest: Recent = { title: chapter.title, url };
  const save = () => remember.write("recent", [latest, ...recent].slice(0, 10));
  save();
  openChapter({ ...chapter, images: chapter.images.map((image) => imageAddresses(image, chapter.source)) }, (cover) => {
    latest.cover = cover;
    save();
  });
}

function openChapter(chapter: Opening, onCover: (cover: string) => void = () => {}): void {
  home.hidden = true;
  readerView.hidden = false;
  readerView.classList.remove("hide-bar");
  window.scrollTo(0, 0);
  const title = chapter.title || "فصل بلا عنوان";
  $("title").textContent = title;
  $("title").dir = "auto";
  document.title = title;
  setOriginal(false);
  closeLine();
  $("trouble").hidden = true;

  for (const [id, url] of [["next", chapter.next], ["previous", chapter.prev]] as const) {
    const link = $<HTMLAnchorElement>(id);
    link.hidden = !url;
    link.href = url ? addressOf(url) : "";
  }
  let started = false;
  let name = language.value === "auto" ? "" : LANGUAGES[language.value];
  const say = (state: { done: number; total: number; complete: boolean; found: number }) => {
    started ||= state.done > 0;
    const finished = state.complete && state.done === state.total;
    $<HTMLProgressElement>("done").value = state.complete ? state.done / Math.max(1, state.total) : (state.done / Math.max(1, state.total)) * 0.5;
    readerView.classList.toggle("finished", finished);
    if (finished) status.textContent = state.found ? `اكتملت الترجمة${name && ` من ${name}`}` : "لم يظهر نص للترجمة في هذا الفصل";
    else if (started) status.textContent = `تُرجم ${state.done} من ${state.total}${state.complete ? "" : "+"} مقطعاً`;
    else status.textContent = "جارٍ التجهيز…";
    if (started) setup.hidden = true;
  };
  const setup = $("setup");
  setup.hidden = true;
  onDownload((loaded, total) => {
    setup.hidden = started || loaded === total;
    setup.querySelector("progress")!.value = loaded / total;
    setup.querySelector(".amount")!.textContent = `${(loaded / 1e6).toFixed(0)} من ${(total / 1e6).toFixed(0)} م.ب، ثم يبقى محفوظاً`;
  });

  reader = new Reader(strip, chapter.images, language.value, {
    progress: say,
    language: (code) => (name = LANGUAGES[code] ?? ""),
    tapped: openLine,
    firstImage: (image) => onCover(coverOf(image)),
    failed: (error) => {
      console.error(error);
      const trouble = $("trouble");
      trouble.hidden = false;
      trouble.querySelector("span")!.textContent = navigator.onLine
        ? "توقفت الترجمة بسبب خطأ في المحرك."
        : "انقطع الاتصال قبل اكتمال تنزيل المحرك.";
    },
  });
  reader.start();
}

/** A small picture of the chapter's opening for the home screen. */
function coverOf(image: HTMLImageElement): string {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [216, 304];
  const scale = Math.max(216 / image.naturalWidth, 304 / image.naturalHeight);
  canvas.getContext("2d")!.drawImage(image, (216 - image.naturalWidth * scale) / 2, 0, image.naturalWidth * scale, image.naturalHeight * scale);
  return canvas.toDataURL("image/jpeg", 0.6);
}

function setOriginal(show: boolean): void {
  original.setAttribute("aria-checked", String(show));
  strip.classList.toggle("show-original", show);
}
function openLine(source: string, target: string): void {
  const line = $("line");
  line.querySelector(".source")!.textContent = source;
  line.querySelector(".target")!.textContent = target;
  line.hidden = false;
}
function closeLine(): void {
  $("line").hidden = true;
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void openLink(input.value, true);
});
input.addEventListener("input", () => showProblem(null));
$("paste").hidden = !window.Foqaa && !navigator.clipboard?.readText;
$("paste").addEventListener("click", async () => {
  try {
    input.value = linkIn(window.Foqaa ? window.Foqaa.clipboard() : await navigator.clipboard.readText());
  } catch {
    // The person said no to clipboard access.
  }
  input.focus();
});
$<HTMLInputElement>("files").addEventListener("change", async ({ currentTarget }) => {
  const picker = currentTarget as HTMLInputElement;
  const files = [...(picker.files ?? [])];
  picker.value = "";
  if (!files.length) return;
  request++;
  showHome();
  showProblem(null);
  const images = await openFiles(files).catch(() => []);
  if (!images.length) return showProblem("bad_files");
  objectUrls = images.map((image) => URL.createObjectURL(image));
  history.pushState(null, "", `${BASE}?files`);
  openChapter({ title: files.length === 1 ? files[0].name.replace(/\.\w+$/, "") : "صور من الجهاز", images: objectUrls.map((url) => [url]), next: null, prev: null });
});

original.addEventListener("click", () => setOriginal(original.getAttribute("aria-checked") !== "true"));
for (const id of ["back", "again"]) {
  $(id).addEventListener("click", () => {
    history.pushState(null, "", BASE);
    showHome();
    window.scrollTo(0, 0);
  });
}
$("retry").addEventListener("click", () => {
  $("trouble").hidden = true;
  reader?.resume();
});
$("line").querySelector("button")!.addEventListener("click", closeLine);
document.addEventListener("keydown", (event) => event.key === "Escape" && closeLine());

document.addEventListener("click", (event) => {
  const link = (event.target as Element).closest<HTMLAnchorElement>("#recent a, #end a");
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault();
  void openLink(new URL(link.href).searchParams.get("url")!, true);
});

let lastScroll = 0;
window.addEventListener("scroll", () => {
  const top = window.scrollY;
  if (Math.abs(top - lastScroll) < 12) return;
  readerView.classList.toggle("hide-bar", top > lastScroll && top > 120);
  lastScroll = top;
}, { passive: true });

// Container units, :has() and module workers all arrived by Chromium 105 and Safari 16.
$("outdated").hidden = CSS.supports("width", "1cqw") && CSS.supports("selector(:has(a))");
const button = $<HTMLAnchorElement>("bookmark");
button.href = bookmark();
button.addEventListener("click", (event) => event.preventDefault());
$("copy").addEventListener("click", async ({ currentTarget }) => {
  await navigator.clipboard.writeText(button.href);
  (currentTarget as HTMLElement).textContent = "نُسخ الكود";
});

function route(): void {
  const handed = handedChapter(location.hash);
  if (handed) {
    showHome();
    return openChapter({ ...handed, images: handed.images.map((image) => imageAddresses(image, handed.source)), next: null, prev: null });
  }
  const query = new URLSearchParams(location.search);
  const shared = query.get("url") || query.get("text");
  if (shared) void openLink(shared, false);
  else showHome();
}
window.addEventListener("popstate", route);
$("relays").hidden = HOST !== "pages";
$("size").textContent = HOST === "android" ? "من 25 إلى 65 م.ب" : "من 80 إلى 130 م.ب";
$("elsewhere").hidden = HOST === "android";
$("browse").hidden = HOST !== "android";
$("browse").addEventListener("click", () => window.Foqaa?.browse(linkIn(input.value) || "https://www.google.com/"));
// The phone's site browser hands over the page that is open in it.
window.receivePage = async (url, html) => {
  request++;
  showHome();
  input.value = url;
  showProblem(null);
  showOpened(await readPage(html, url), url, true);
};
void isolate().then(route);
