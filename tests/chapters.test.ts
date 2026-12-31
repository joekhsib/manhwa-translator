import assert from "node:assert/strict";
import test from "node:test";
import { chaptersOn, extractChapter } from "../shared/extract.ts";
import { mangadexChapter } from "../shared/mangadex.ts";

const SITE = "https://toons.example";
const IMAGES = `<div class="reading-content"><img src="/u/1.jpg"><img src="/u/2.jpg"></div>`;
const upTo = (count: number) => Array.from({ length: count }, (_, index) => count - index);
const numbers = (chapters: { number: number }[]) => chapters.map((chapter) => chapter.number);

// Page numbers that the site gave out as chapters of many works came in.
const IDS = [156, 155, 153, 142, 131, 111, 103, 86, 60, 57, 55, 36, 33, 22, 16, 13];
const byId = `<ul class="list">${IDS.map((id, index) => `<li><a href="/chapter/${id}"><span>الفصل ${16 - index}</span> <i>قبل ${index + 1} أيام</i></a></li>`).join("")}</ul>`;
const news = `<aside>${[154, 152, 150, 149].map((id) => `<div><a href="/work/w${id}">Other ${id}</a><a href="/chapter/${id}">الفصل ${id - 100}</a></div>`).join("")}</aside>`;

test("addresses that count the site's pages: the text gives the number", () => {
  const work = chaptersOn(`<h1>The Hero</h1>${news}${byId}`, `${SITE}/work/hero`, `${SITE}/chapter/156`, "The Hero الفصل 16");
  assert.deepEqual(numbers(work), upTo(16));
  assert.equal(work[0].url, `${SITE}/chapter/156`);
  assert.equal(work[15].url, `${SITE}/chapter/13`);

  const chapter = extractChapter(`<title>The Hero الفصل 11</title><a href="/work/hero">The Hero</a>${IMAGES}${byId}${news}`, `${SITE}/chapter/111`);
  assert.equal(chapter.series!.key, `${SITE}/work/hero`);
  assert.equal(chapter.series!.title, "The Hero");
  assert.equal(chapter.series!.number, 11);
  assert.equal(chapter.series!.chapters.length, 16);
  assert.equal(chapter.next, `${SITE}/chapter/131`);
  assert.equal(chapter.prev, `${SITE}/chapter/103`);
});

test("a short work beside the site's news, without links to the works", () => {
  const beside = `<div class="side">${upTo(12).map((number) => `<p><a href="/chapter/${900 + number}">الفصل ${number * 7}</a></p>`).join("")}</div>`;
  const own = `<ul>${[3, 2, 1].map((number) => `<li><a href="/chapter/${number * 40}">الفصل ${number}</a></li>`).join("")}</ul>`;
  for (const html of [beside + own, own + beside]) assert.deepEqual(numbers(chaptersOn(html, `${SITE}/work/hero`, `${SITE}/chapter/80`, "The Hero الفصل 2")), [3, 2, 1]);
});

test("the page of all works is not a work's page", () => {
  const page = (name: string, id: number) => extractChapter(`<title>${name} الفصل 5</title><div class="breadcrumb"><a href="/">الرئيسية</a><a href="/manga/">المانجا</a></div><a href="/chapter/">الجديد</a>${IMAGES}`, `${SITE}/chapter/${id}`).series;
  const [one, two] = [page("The Hero", 80), page("The Tower", 81)];
  assert.equal(one!.url, null);
  assert.notEqual(one!.key, two!.key);
});

test("without a list, a page number is no way to a neighbour", () => {
  const chapter = extractChapter(`<title>The Hero الفصل 11</title><a href="/work/hero">The Hero</a>${IMAGES}${news}`, `${SITE}/chapter/111`);
  assert.deepEqual(chapter.series!.chapters, [{ number: 11, url: `${SITE}/chapter/111` }]);
  assert.equal(chapter.next, null);
  assert.equal(chapter.prev, null);
});

test("the work's name after the number keeps other works out", () => {
  const others = [155, 131, 60].map((number) => `<a href="/chapter/${number}/tower-${number}">Chapter ${number}</a>`).join("");
  const list = upTo(40).map((number) => `<a href="/chapter/${number}/the-hero">Chapter ${number}</a>`).join("");
  assert.deepEqual(numbers(chaptersOn(`<div>${others}</div><div>${list}</div>`, `${SITE}/work/the-hero`, `${SITE}/chapter/12/the-hero`, "The Hero Chapter 12")), upTo(40));
});

test("a name that is spelled differently from chapter to chapter", () => {
  const slug = (number: number) => (IDS.includes(number) ? "solo-hunter-returns" : number % 2 ? "solo-hunter-return" : "the-solo-hunter-returns-hd");
  const list = upTo(156).map((number) => `<li><a href="/${slug(number)}-chapter-${number}/">Chapter ${number}</a></li>`).join("");
  const other = [9, 8].map((number) => `<li><a href="/solo-farmer-chapter-${number}/">Chapter ${number}</a></li>`).join("");
  const found = chaptersOn(`<ul>${list}</ul><ul>${other}</ul>`, `${SITE}/manga/solo-hunter-returns/`, `${SITE}/solo-hunter-returns-chapter-156/`, "Solo Hunter Returns Chapter 156");
  assert.deepEqual(numbers(found), upTo(156));
  assert.ok(found.every((chapter) => !chapter.url.includes("farmer")));
});

test("the chapters behind a 'show more' button follow from the rest", () => {
  const link = (number: number) => `<li><a href="/manga/hero/chapter-${number}/">Chapter ${number}</a></li>`;
  const page = (list: number[]) => numbers(chaptersOn(`<ul>${list.map(link).join("")}</ul>`, `${SITE}/manga/hero/`, `${SITE}/manga/hero/chapter-156/`, "Hero Chapter 156"));
  assert.deepEqual(page([156, 155, 154, 153, 152, 1]), upTo(156));
  // Scattered ones are the site's own gaps.
  assert.deepEqual(page(IDS), IDS);
});

test("lists that arrive as data, with zeros in front", () => {
  const data = upTo(30).map((number) => `{\\"slug\\":\\"\\/series\\/hero\\/chapter-${String(number).padStart(2, "0")}\\"}`).join(",");
  const found = chaptersOn(`<script>push("[${data}]")</script>`, `${SITE}/series/hero`, `${SITE}/series/hero/chapter-07`, "Hero Chapter 7");
  assert.deepEqual(numbers(found), upTo(30));
  assert.equal(found.at(-1)!.url, `${SITE}/series/hero/chapter-01`);
});

test("webtoons.com: the number in the address, whatever the season", () => {
  const list = upTo(20).map((number) => `<li><a href="/en/fantasy/tower/season-${number > 10 ? 2 : 1}-ep-${number}/viewer?title_no=95&episode_no=${number}">[Season ${number > 10 ? 2 : 1}] Ep. ${number > 10 ? number - 10 : number}</a></li>`).join("");
  assert.deepEqual(numbers(chaptersOn(`<ul>${list}</ul>`, `${SITE}/en/fantasy/tower/list?title_no=95`, `${SITE}/en/fantasy/tower/season-2-ep-20/viewer?title_no=95&episode_no=20`, "[Season 2] Ep. 10 | Tower")), upTo(20));
});

test("addresses without any number", () => {
  const id = (number: number) => `0b8f${String(number).padStart(4, "0")}-aaaa-4bbb-8ccc-dddddddddddd`;
  const list = upTo(12).map((number) => `<li><a href="/read/${id(number)}">الفصل ${number}</a></li>`).join("");
  const chapter = extractChapter(`<title>البطل الفصل 5</title><a href="/work/hero">البطل</a>${IMAGES}<ul>${list}</ul>`, `${SITE}/read/${id(5)}`);
  assert.equal(chapter.series!.number, 5);
  assert.deepEqual(numbers(chapter.series!.chapters), upTo(12));
  assert.ok(chapter.next!.endsWith(id(6)));
});

test("the latest chapters of many works are not a list", () => {
  const latest = IDS.map((number) => `<li><a href="/chapter/${number}">الفصل ${number}</a><a href="/work/w${number}">Work ${number}</a></li>`).join("");
  const chapter = extractChapter(`<title>The Hero الفصل 156</title>${IMAGES}<ul>${latest}</ul>`, `${SITE}/chapter/156`);
  assert.deepEqual(chapter.series!.chapters, [{ number: 156, url: `${SITE}/chapter/156` }]);
});

test("MangaDex: other groups fill in what one group did not translate", async () => {
  const id = (number: number, group: string) => `${group.repeat(8)}-0000-4000-8000-${String(number).padStart(12, "0")}`;
  const volumes = (list: number[], group: (number: number) => string) => ({ volumes: { none: { chapters: Object.fromEntries(list.map((number) => [number, { chapter: String(number), id: id(number, group(number)) }])) } } });
  const chapter = await mangadexChapter(`https://mangadex.org/chapter/${id(153, "a")}`, async (address) => {
    if (address.includes("/at-home/")) return { baseUrl: "https://x.example", chapter: { hash: "h", data: ["1.png"] } };
    if (address.includes("/aggregate")) return address.includes("groups[]") ? volumes(IDS, () => "a") : volumes(upTo(156), () => "b");
    return { data: { attributes: { chapter: "153", translatedLanguage: "en" }, relationships: [{ type: "manga", id: "m", attributes: { title: { en: "Hero" } } }, { type: "scanlation_group", id: "g" }] } };
  });
  assert.deepEqual(numbers(chapter!.series!.chapters), upTo(156));
  assert.equal(chapter!.next, `https://mangadex.org/chapter/${id(154, "b")}`);
  assert.equal(chapter!.series!.chapters[1].url, `https://mangadex.org/chapter/${id(155, "a")}`);
});
