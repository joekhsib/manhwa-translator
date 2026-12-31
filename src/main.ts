import "@fontsource/baloo-bhaijaan-2/arabic-600.css";
import "@fontsource/baloo-bhaijaan-2/latin-600.css";
import "@fontsource/baloo-bhaijaan-2/arabic-800.css";
import "@fontsource-variable/readex-pro/wght.css";
import "./style.css";
import { BASE, bookmark, handedChapter, HOST, imageAddresses, isolate, openChapterList, openChapterPage, readPage, type Opened } from "./backend.ts";
import { onDownload, warmUp } from "./engines.ts";
import { openFiles } from "./files.ts";
import { Reader, type ReaderEvents } from "./reader.ts";
import type { ChapterLink } from "../shared/extract.ts";
import type { Line } from "./ocr/worker.ts";
import { saveChapter, SaveProblem, type Format } from "./save.ts";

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
    Foqaa?: {
      browse(address: string): void;
      clipboard(): string;
      read?(id: number, picture: string, language: string, findOnly: boolean): void;
      translate?(id: number, request: string): void;
      save?(step: string, first: string, second: string): string;
      share?(): void;
    };
    receivePage?: (url: string, html: string) => void;
    onTranslated?: (id: number, answer: { lines: string[] } | { error: string }) => void;
    onProgress?: (file: string, loaded: number, total: number) => void;
    onRead?: (id: number, answer: { korean: boolean; lines: Line[] } | { error: string }) => void;
  }
}
/** A work on the home screen, with what is known of its chapters. */
interface Work {
  key: string;
  title: string;
  url: string | null;
  cover?: string;
  last: { url: string; number: number | null; title: string };
  chapters: ChapterLink[];
  read: string[];
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const home = $("home");
const readerView = $("reader");
const form = $<HTMLFormElement>("open");
const input = $<HTMLInputElement>("url");
const language = $<HTMLSelectElement>("language");
const go = form.querySelector<HTMLButtonElement>(".go")!;
const status = $("status");
let strip = $("strip");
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
  resetSave();
  hideWork();
  hideLoading();
  awaitingFirst = false;
  forget();
  reader?.stop();
  reader = undefined;
  for (const url of objectUrls.splice(0)) URL.revokeObjectURL(url);
  strip.replaceChildren();
  readerView.hidden = true;
  home.hidden = false;
  document.title = "فقاعة: مترجم المانهوا";
  showRecent();
}

const works = {
  all: () => remember.read<Work[]>("works", []),
  find: (key: string) => works.all().find((work) => work.key === key),
  /** Puts `work` at the front. */
  keep(work: Work): void {
    remember.write("works", [work, ...works.all().filter((other) => other.key !== work.key)].slice(0, 40));
  },
  /** Changes a work where it stands. */
  update(key: string, change: Partial<Work>): void {
    remember.write("works", works.all().map((work) => (work.key === key ? { ...work, ...change } : work)));
  },
  remove(key: string): void {
    remember.write("works", works.all().filter((work) => work.key !== key));
  },
};

function mergeChapters(newer: ChapterLink[], older: ChapterLink[]): ChapterLink[] {
  // What is known now about an address replaces an older number for it.
  const renumbered = new Set(newer.map((chapter) => chapter.url));
  const byNumber = new Map(older.filter((chapter) => !renumbered.has(chapter.url)).map((chapter) => [chapter.number, chapter]));
  for (const chapter of newer) byNumber.set(chapter.number, chapter);
  return [...byNumber.values()].sort((a, b) => b.number - a.number).slice(0, 2000);
}

// Chapters that an earlier version remembered one by one.
for (const old of remember.read<{ title: string; url: string; cover?: string }[]>("recent", []).reverse()) {
  const number = /(?:chapter|chap|episode|ep|ch)[-_/=. ]*(\d+(?:\.\d+)?)/i.exec(decodeURIComponent(old.url))?.[1];
  const key = number ? old.url.split("#")[0].replace(/\/+$/, "").replace(/\d+(?:[.-]\d{1,2})?$/, "").toLowerCase() : old.url;
  const known = works.find(key);
  works.keep({
    key, title: number ? old.title.replace(/[\s\-–—:|,]*\b(?:chapter|episode|ep|ch)\b.*$/i, "") || old.title : old.title, url: null, cover: known?.cover ?? old.cover,
    last: { url: old.url, number: number ? parseFloat(number) : null, title: old.title },
    chapters: number ? mergeChapters([{ number: parseFloat(number), url: old.url }], known?.chapters ?? []) : [],
    read: [...new Set([...(known?.read ?? []), old.url])],
  });
}
remember.write("recent", []);

// Up to version 1.5 a list could hold chapters of other works or lack its own. The
// chapters that were read stay, and the site gives the rest again.
if (remember.read("lists", 1) < 2) {
  remember.write("works", works.all().map((work) => ({ ...work, chapters: work.chapters.filter((chapter) => chapter.url === work.last.url || work.read.includes(chapter.url)) })));
  remember.write("lists", 2);
}

const chapterName = (number: number | null, title = "") => (number === null ? title || "فصل" : `الفصل ${number}`);

function coverFor(work: Work): HTMLImageElement {
  const image = new Image();
  image.alt = "";
  image.src = work.cover ?? `${BASE}logo.svg`;
  if (!work.cover) image.className = "blank";
  return image;
}

function showRecent(): void {
  const all = works.all();
  const section = $("recent");
  section.hidden = !all.length;
  section.querySelector("ul")!.replaceChildren(
    ...all.map((work) => {
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = `${BASE}?work=${encodeURIComponent(work.key)}`;
      const picture = document.createElement("div");
      picture.className = "cover";
      picture.append(coverFor(work));
      const name = document.createElement("span");
      name.dir = "auto";
      name.textContent = work.title;
      const last = document.createElement("small");
      last.textContent = work.last.number === null ? "" : chapterName(work.last.number);
      link.append(picture, name, last);
      link.addEventListener("click", (event) => {
        event.preventDefault();
        history.pushState({ work: work.key }, "", BASE);
        showWork(work.key);
      });
      item.append(link);
      return item;
    }),
  );
}

// ---- A work's page: its chapters ----
const workView = $("work");
let shown = "";
let refreshed = 0;

function drawWork(work: Work): void {
  const cover = $<HTMLImageElement>("work-cover");
  const picture = coverFor(work);
  cover.src = picture.src;
  cover.className = picture.className;
  $("work-title").textContent = work.title;
  $("resume").textContent = `متابعة: ${chapterName(work.last.number, work.last.title)}`;
  const read = new Set(work.read);
  const chapters = work.chapters.length ? work.chapters : [{ number: NaN, url: work.last.url }];
  $("work-list").replaceChildren(
    ...chapters.map((chapter) => {
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = addressOf(chapter.url);
      const isLast = chapter.url === work.last.url;
      link.className = isLast ? "read last" : read.has(chapter.url) ? "read" : "";
      const name = document.createElement("span");
      name.textContent = Number.isNaN(chapter.number) ? work.last.title : chapterName(chapter.number);
      const mark = document.createElement("small");
      mark.textContent = isLast ? "آخر ما قرأته" : read.has(chapter.url) ? "مقروء" : "";
      link.append(name, mark);
      item.append(link);
      return item;
    }),
  );
}

function countChapters(work: Work): string {
  const count = work.chapters.length;
  return count > 2 && count < 11 ? `${count} فصول` : count === 2 ? "فصلان" : count === 1 ? "فصل واحد" : `${count} فصلاً`;
}

function showWork(key: string): void {
  const work = works.find(key);
  if (!work) return;
  shown = key;
  workView.hidden = false;
  workView.scrollTop = 0;
  drawWork(work);
  void refreshWork(work);
}

/** Asks the site for the list, which may be longer or newer than what the last chapter's page showed. */
async function askForList(work: Work): Promise<Work | undefined> {
  let found: ChapterLink[] = [];
  if (work.url) found = await openChapterList(work.url, work.last.url, work.last.title).catch(() => []);
  if (found.length < 2) {
    const chapter = await openChapterPage(work.last.url).catch((): Opened => ({ error: "unreachable" }));
    if (!("error" in chapter) && chapter.series) found = mergeChapters(chapter.series.chapters, found);
  }
  const latest = works.find(work.key);
  if (!latest) return undefined;
  // The list may know better which chapter the last one was.
  const number = found.find((chapter) => chapter.url === latest.last.url)?.number ?? latest.last.number;
  const change = { chapters: mergeChapters(found, latest.chapters), last: { ...latest.last, number } };
  works.update(work.key, change);
  return { ...latest, ...change };
}

async function refreshWork(work: Work): Promise<void> {
  const current = ++refreshed;
  const status = $("work-count");
  status.textContent = "جاري تحميل قائمة الفصول…";
  const latest = await askForList(work);
  if (!latest || current !== refreshed || shown !== work.key) return;
  const place = workView.scrollTop;
  drawWork(latest);
  workView.scrollTop = place;
  status.textContent = countChapters(latest);
}

function hideWork(): void {
  workView.hidden = true;
  shown = "";
}
$("unwork").addEventListener("click", () => history.back());
$("resume").addEventListener("click", () => {
  const work = works.find(shown);
  if (work) void openLink(work.last.url, true);
});
$("remove").addEventListener("click", () => {
  works.remove(shown);
  history.back();
});

const addressOf = (url: string) => `${BASE}?url=${encodeURIComponent(url)}`;

/** Links shared from other apps can come wrapped in text. */
const linkIn = (text: string) => /https?:\/\/\S+/i.exec(text)?.[0] ?? text.trim();

// ---- The loading screen: from the link until the first screen is translated ----
const loading = $("loading");
let skipTimer = 0;
function showLoading(step: string, part: number): void {
  if (loading.hidden) {
    loading.hidden = false;
    $("skip").hidden = true;
    loading.querySelector("progress")!.value = 0;
  }
  loading.querySelector(".step")!.textContent = step;
  const bar = loading.querySelector("progress")!;
  bar.value = Math.max(bar.value, part);
}
const showLoadingIfOpen = (step: string, part: number) => {
  if (!loading.hidden) showLoading(step, part);
};
function hideLoading(): void {
  clearTimeout(skipTimer);
  loading.hidden = true;
}
$("skip").addEventListener("click", hideLoading);
$("cancel").addEventListener("click", () => {
  request++;
  // The chapter that was open stays; one that is only half loaded is left.
  if (!readerView.hidden && !awaitingFirst) return hideLoading();
  if (!readerView.hidden) history.pushState(null, "", BASE);
  showHome();
});
let awaitingFirst = false;

let request = 0;
/** With `stay`, the open chapter remains on screen until the next one is found. */
async function openLink(text: string, push: boolean, stay = false): Promise<void> {
  const url = linkIn(text);
  const current = ++request;
  if (stay) return openNeighbour(url, current);
  showHome();
  input.value = url;
  showProblem(null);
  go.disabled = true;
  showLoading("فتح الفصل", 0.08);
  go.firstElementChild!.textContent = "جارٍ فتح الفصل…";
  try {
    const chapter = await openChapterPage(url);
    if (current !== request) return;
    // On the phone, a site that wants a real browser gets one.
    if (HOST === "android" && "error" in chapter && /site_refused|no_images/.test(chapter.error)) {
      hideLoading();
      showProblem("in_browser");
      return window.Foqaa?.browse(url);
    }
    showOpened(chapter, url, push);
  } catch {
    if (current === request) {
      hideLoading();
      showProblem(navigator.onLine ? "unreachable" : "offline");
    }
  } finally {
    if (current === request) {
      go.disabled = false;
      go.firstElementChild!.textContent = "ترجمة الفصل";
    }
  }
}

// While one chapter is read, the opening of the next is translated out of sight.
interface Prepared { url: string; chapter: Opened & { title: string }; reader: Reader; root: HTMLElement }
let prepared: Prepared | null = null;
let preparing = "";
function forget(): void {
  prepared?.reader.stop();
  prepared = null;
  preparing = "";
}
async function prepare(url: string): Promise<void> {
  if (preparing === url) return;
  forget();
  preparing = url;
  const current = request;
  const chapter = await openChapterPage(url).catch((): Opened => ({ error: "unreachable" }));
  if (current !== request || "error" in chapter) return;
  const root = document.createElement("div");
  const quiet = () => {};
  const events: ReaderEvents = { progress: quiet, language: quiet, tapped: quiet, firstImage: quiet, ready: quiet, failed: quiet };
  const next = new Reader(root, chapter.images.map((image) => imageAddresses(image, chapter.source)), language.value, events, 8);
  prepared = { url, chapter, reader: next, root };
  next.start();
}

async function openNeighbour(url: string, current: number): Promise<void> {
  if (prepared?.url === url) {
    const { chapter } = prepared;
    return showOpened(chapter, url, true);
  }
  showLoading("فتح الفصل", 0.08);
  const chapter = await openChapterPage(url).catch((): Opened => ({ error: "unreachable" }));
  if (current !== request) return;
  if (!("error" in chapter)) return showOpened(chapter, url, true);
  hideLoading();
  if (HOST === "android" && chapter.error === "site_refused") {
    toast("هذا الموقع يفتح في المتصفح الداخلي");
    return window.Foqaa?.browse(url);
  }
  toast(/not_found|no_images/.test(chapter.error) ? "لا يوجد فصل هنا بعد" : PROBLEMS[chapter.error] ?? PROBLEMS.unreachable);
}

function showOpened(chapter: Opened, url: string, push: boolean): void {
  if ("error" in chapter) {
    hideLoading();
    return showProblem(chapter.error);
  }
  if (push) history.pushState(null, "", addressOf(url));
  const series = chapter.series ?? { key: url, title: chapter.title, url: null, number: null, chapters: [] };
  // A work whose key was only the site's address goes on under its own.
  const known = works.find(series.key) ?? works.all().find((work) => work.last.url === url || work.chapters.some((other) => other.url === url) || (!!series.url && work.url === series.url && work.title === series.title));
  if (known && known.key !== series.key) works.remove(known.key);
  works.keep({
    key: series.key,
    title: known?.title ?? series.title,
    url: series.url ?? known?.url ?? null,
    cover: known?.cover,
    last: { url, number: series.number, title: chapter.title },
    chapters: mergeChapters(series.chapters, known?.chapters ?? []),
    read: [...new Set([...(known?.read ?? []), url])],
  });
  const ready = prepared?.url === url ? prepared : null;
  if (ready) prepared = null;
  const opening: Opening = { ...chapter, images: chapter.images.map((image) => imageAddresses(image, chapter.source)) };
  const work = works.find(series.key);
  if (work) addNeighbours(opening, work);
  openChapter(opening, (cover) => {
    // The cover of the first chapter that was opened stays.
    if (!known?.cover) works.update(series.key, { cover });
  }, ready);

  // Not every site links one chapter to the next. The work's own page then tells.
  if (!work?.url || (opening.next && opening.prev)) return;
  const current = request;
  void askForList(work).then((latest) => {
    if (!latest || current !== request || readerView.hidden || !addNeighbours(opening, latest)) return;
    drawNeighbours(opening);
    if (readerView.classList.contains("finished") && opening.next && ROOMY) void prepare(opening.next);
  });
}

/** Fills in the chapters on both sides from the work's list, where the chapter's own page has no links to them. */
function addNeighbours(chapter: Opening, work: Work): boolean {
  const at = work.chapters.findIndex((other) => other.url === work.last.url);
  if (at < 0) return false;
  const [next, prev] = [chapter.next ?? work.chapters[at - 1]?.url ?? null, chapter.prev ?? work.chapters[at + 1]?.url ?? null];
  const changed = next !== chapter.next || prev !== chapter.prev;
  Object.assign(chapter, { next, prev });
  return changed;
}

function drawNeighbours(chapter: Opening): void {
  for (const [name, url] of [[".to-next", chapter.next], [".to-previous", chapter.prev]] as const) {
    for (const link of readerView.querySelectorAll<HTMLAnchorElement>(name)) {
      link.classList.toggle("off", !url);
      if (link.closest(".end")) link.hidden = !url;
      url ? (link.href = addressOf(url)) : link.removeAttribute("href");
    }
  }
}

function openChapter(chapter: Opening, onCover: (cover: string) => void = () => {}, ready: Prepared | null = null): void {
  if (!ready) forget();
  home.hidden = true;
  hideWork();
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

  drawNeighbours(chapter);
  resetSave();
  $("save-title").textContent = title;
  $<HTMLImageElement>("save-cover").removeAttribute("src");
  let started = false;
  awaitingFirst = true;
  showLoading("تنزيل صور الفصل", 0.2);
  clearTimeout(skipTimer);
  skipTimer = window.setTimeout(() => ($("skip").hidden = false), 6000);
  let name = language.value === "auto" ? "" : LANGUAGES[language.value];
  const say = (state: { done: number; total: number; complete: boolean; found: number }) => {
    translated = state;
    showSaveState();
    if (state.done) showLoadingIfOpen("كتابة العربي في الفقاعات", 0.75 + 0.07 * Math.min(3, state.done));
    started ||= state.done > 0;
    const finished = state.complete && state.done === state.total;
    if (finished && chapter.next && ROOMY) void prepare(chapter.next);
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
    setup.hidden = started || loaded === total || !loading.hidden;
    if (!loading.hidden && loaded === total && name) showLoading("كتابة العربي في الفقاعات", 0.75);
    if (!loading.hidden && loaded < total) {
      showLoading(`تنزيل مترجم اللغة لأول مرة: ${(loaded / 1e6).toFixed(0)} من ${(total / 1e6).toFixed(0)} م.ب`, 0.35 + (0.35 * loaded) / total);
    }
    setup.querySelector("progress")!.value = loaded / total;
    setup.querySelector(".amount")!.textContent = `${(loaded / 1e6).toFixed(0)} من ${(total / 1e6).toFixed(0)} م.ب، ثم يبقى محفوظاً`;
  });

  reader?.stop();
  const stage = ready?.root ?? document.createElement("div");
  stage.id = "strip";
  stage.className = "strip";
  strip.replaceWith(stage);
  strip = stage;
  const events: ReaderEvents = {
    progress: say,
    ready: () => {
      awaitingFirst = false;
      hideLoading();
    },
    language: (code) => {
      showLoadingIfOpen("كتابة العربي في الفقاعات", 0.75);
      name = LANGUAGES[code] ?? "";
      remember.write("last-language", code);
    },
    tapped: openLine,
    firstImage: (image) => {
      showLoadingIfOpen("قراءة الفقاعات", 0.4);
      const cover = coverOf(image);
      $<HTMLImageElement>("save-cover").src = cover;
      onCover(cover);
    },
    failed: (error) => {
      hideLoading();
      console.error(error);
      const trouble = $("trouble");
      trouble.hidden = false;
      trouble.querySelector("span")!.textContent = navigator.onLine
        ? "توقفت الترجمة بسبب خطأ في المحرك."
        : "انقطع الاتصال قبل اكتمال تنزيل المحرك.";
    },
  };
  if (ready) {
    reader = ready.reader;
    reader.activate(events);
  } else {
    reader = new Reader(strip, chapter.images, language.value, events);
    reader.start();
  }
}

/** Two chapters at once need some memory. */
const ROOMY = ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) >= 3;

let toastTimer = 0;
function toast(text: string | null, keep = false): void {
  const note = $("toast");
  clearTimeout(toastTimer);
  note.hidden = !text;
  note.textContent = text ?? "";
  if (text && !keep) toastTimer = window.setTimeout(() => (note.hidden = true), 3500);
}

// ---- The download page ----
const saveView = $("save");
const saveForm = $<HTMLFormElement>("save-form");
let translated = { done: 0, total: 0, complete: false };
let saving: { page: number; count: number } | null = null;
let saveRun = 0;

function openSave(): void {
  if (!saveView.hidden) return;
  history.pushState({ save: true }, "");
  saveView.hidden = false;
  $("save-count").textContent = translated.complete ? `${reader?.pageCount ?? 0} صفحة` : "";
}
/** Another chapter: whatever was being saved is dropped. */
function resetSave(): void {
  saveView.hidden = true;
  saveRun++;
  saving = null;
  $("saving").hidden = $("share").hidden = true;
  saveForm.querySelector<HTMLButtonElement>(".go")!.disabled = false;
}
function showSaveState(): void {
  if (translated.complete) $("save-count").textContent = `${reader?.pageCount ?? 0} صفحة`;
  if (!saving) return;
  const { done, total, complete } = translated;
  const waiting = !saving.count;
  // Translating is the longer part.
  $("saving").querySelector("progress")!.value = waiting ? (0.7 * done) / Math.max(1, total) : 0.7 + (0.3 * saving.page) / saving.count;
  $("saving").querySelector("p")!.textContent = waiting
    ? `تُترجم بقية الصفحات أولاً: ${done} من ${total}${complete ? "" : "+"}`
    : `تجهيز الصفحة ${Math.min(saving.page + 1, saving.count)} من ${saving.count}`;
}
saveForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!reader || saving) return;
  const book = reader;
  const run = ++saveRun;
  const format = new FormData(saveForm).get("format") as Format;
  const button = saveForm.querySelector<HTMLButtonElement>(".go")!;
  const say = (text: string) => ($("saving").querySelector("p")!.textContent = text);
  button.disabled = true;
  $("saving").hidden = false;
  $("share").hidden = true;
  saving = { page: 0, count: 0 };
  showSaveState();
  await book.finished;
  if (run !== saveRun) return;
  saving.count = book.pageCount;
  try {
    const done = await saveChapter($("save-title").textContent!, format, book.pageCount, (page) => book.renderPage(page), (page) => {
      if (saving) saving.page = page;
      showSaveState();
    }, () => run !== saveRun);
    if (!done) return;
    say(HOST === "android" ? "اكتمل التحميل. الملف في مجلد التنزيلات، داخل Foqaa" : "اكتمل التحميل. الملف في مجلد التنزيلات");
    $("saving").querySelector("progress")!.value = 1;
    $("share").hidden = !window.Foqaa?.share;
    if (saveView.hidden) toast("اكتمل تحميل الفصل في مجلد التنزيلات");
  } catch (error) {
    console.error(error);
    if (run !== saveRun) return;
    say(error instanceof SaveProblem && error.code === "permission" ? "يحتاج الهاتف إلى السماح بالحفظ، ثم الضغط على «تحميل» مرة أخرى" : "لم يكتمل التحميل. ربما لا توجد مساحة كافية في الهاتف");
  } finally {
    if (run === saveRun) {
      saving = null;
      button.disabled = false;
    }
  }
});
for (const link of document.querySelectorAll(".to-save")) link.addEventListener("click", openSave);
$("unsave").addEventListener("click", () => history.back());
$("share").addEventListener("click", () => window.Foqaa?.share?.());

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
  const link = (event.target as Element).closest<HTMLAnchorElement>("#work-list a, #reader a");
  if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault();
  if (!link.href) return;
  void openLink(new URL(link.href).searchParams.get("url")!, true, !!link.closest("#reader"));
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
  if (shared) return void openLink(shared, false);
  showHome();
  if (history.state?.work) showWork(history.state.work);
}
window.addEventListener("popstate", () => {
  // Leaving the download page only uncovers the reader: the download goes on.
  if (!saveView.hidden) return void (saveView.hidden = true);
  if (!workView.hidden && !history.state?.work) {
    hideWork();
    return showRecent();
  }
  route();
});
$("relays").hidden = HOST !== "pages";
$("size").textContent = HOST === "android" ? "الإنجليزية جاهزة، وغيرها نحو 25 م.ب" : "من 80 إلى 130 م.ب";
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
// The phone app gets the translators of the last chapter's language ready before a link is pasted.
if (HOST === "android") setTimeout(() => warmUp(remember.read("last-language", "en")), 600);
