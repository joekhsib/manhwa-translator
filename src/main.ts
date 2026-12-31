import "@fontsource/baloo-bhaijaan-2/arabic-600.css";
import "@fontsource/baloo-bhaijaan-2/latin-600.css";
import "@fontsource/baloo-bhaijaan-2/arabic-800.css";
import "@fontsource-variable/readex-pro/wght.css";
import "./style.css";
import { BASE, bookmark, handedChapter, imageAddresses, isolate, ON_PAGES, openChapterPage } from "./backend.ts";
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
  offline: "لا يوجد اتصال بالإنترنت.",
  bad_files: "لا توجد صور في هذه الملفات.",
};

interface Opening { title: string; images: string[][]; next: string | null; prev: string | null }
interface Recent { title: string; url: string }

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
    ...recent.map(({ title, url }) => {
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = addressOf(url);
      link.dir = "auto";
      link.textContent = title || url;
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
  go.textContent = "جارٍ فتح الفصل…";
  try {
    const chapter = await openChapterPage(url);
    if (current !== request) return;
    if ("error" in chapter) return showProblem(chapter.error);
    if (push) history.pushState(null, "", addressOf(url));
    const recent = remember.read<Recent[]>("recent", []).filter((entry) => entry.url !== url);
    remember.write("recent", [{ title: chapter.title, url }, ...recent].slice(0, 8));
    openChapter({ ...chapter, images: chapter.images.map((image) => imageAddresses(image, chapter.source)) });
  } catch {
    if (current === request) showProblem(navigator.onLine ? "unreachable" : "offline");
  } finally {
    if (current === request) {
      go.disabled = false;
      go.textContent = "ترجمة الفصل";
    }
  }
}

function openChapter(chapter: Opening): void {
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
  $("chapters").hidden = !chapter.next && !chapter.prev;

  let downloaded = 0;
  let started = false;
  let name = language.value === "auto" ? "" : LANGUAGES[language.value];
  const say = (state: { done: number; total: number; complete: boolean; found: number }) => {
    started ||= state.done > 0;
    const finished = state.complete && state.done === state.total;
    $<HTMLProgressElement>("done").value = state.complete ? state.done / Math.max(1, state.total) : (state.done / Math.max(1, state.total)) * 0.5;
    readerView.classList.toggle("finished", finished);
    if (finished) status.textContent = state.found ? `اكتملت الترجمة${name && ` من ${name}`}` : "لم يظهر نص للترجمة في هذا الفصل";
    else if (started) status.textContent = `تُرجم ${state.done} من ${state.total}${state.complete ? "" : "+"} مقطعاً`;
    else if (!downloaded) status.textContent = "جارٍ تجهيز المحرك…";
  };
  onDownload((bytes) => {
    downloaded = bytes;
    if (!started) status.textContent = `تنزيل المحرك لأول مرة: ${(bytes / 1e6).toFixed(0)} م.ب`;
  });

  reader = new Reader(strip, chapter.images, language.value, {
    progress: say,
    language: (code) => (name = LANGUAGES[code] ?? ""),
    tapped: openLine,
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

function setOriginal(show: boolean): void {
  original.setAttribute("aria-pressed", String(show));
  original.textContent = show ? "العربية" : "الأصل";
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
$("paste").hidden = !navigator.clipboard?.readText;
$("paste").addEventListener("click", async () => {
  try {
    input.value = linkIn(await navigator.clipboard.readText());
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

original.addEventListener("click", () => setOriginal(original.getAttribute("aria-pressed") !== "true"));
$("back").addEventListener("click", () => {
  history.pushState(null, "", BASE);
  showHome();
});
$("retry").addEventListener("click", () => {
  $("trouble").hidden = true;
  reader?.resume();
});
$("line").querySelector("button")!.addEventListener("click", closeLine);
document.addEventListener("keydown", (event) => event.key === "Escape" && closeLine());

document.addEventListener("click", (event) => {
  const link = (event.target as Element).closest<HTMLAnchorElement>("#recent a, #chapters a");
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
$("relays").hidden = !ON_PAGES;
void isolate().then(route);
