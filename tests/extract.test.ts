import assert from "node:assert/strict";
import { test } from "node:test";
import { extractChapter } from "../shared/extract.ts";

const PAGE = "https://comics.example/series/hero/chapter-12/";
const names = (urls: string[]) => urls.map((url) => new URL(url).pathname.split("/").pop());

test("Madara theme: lazy images, junk around them, neighbours", () => {
  const chapter = extractChapter(
    `<html><head><meta property="og:title" content=" Hero   - Chapter 12 "><title>x</title></head><body>
     <a href="/"><img src="/wp-content/uploads/logo.png"></a>
     <div class="reading-content">
       <img src="data:image/gif;base64,R0" data-src="
          https://cdn.example/hero/12/01.jpg ">
       <img src="/wp-content/loading.gif" data-lazy-src="//cdn.example/hero/12/02.webp">
     </div>
     <a class="btn prev_page" href="/series/hero/chapter-11/">Prev</a>
     <a class="btn next_page" href="/series/hero/chapter-13/">Next</a></body></html>`, PAGE);
  assert.equal(chapter.title, "Hero - Chapter 12");
  assert.deepEqual(chapter.images, ["https://cdn.example/hero/12/01.jpg", "https://cdn.example/hero/12/02.webp"]);
  assert.equal(chapter.next, "https://comics.example/series/hero/chapter-13/");
  assert.equal(chapter.prev, "https://comics.example/series/hero/chapter-11/");
});

test("MangaThemesia theme: images listed in its script", () => {
  const chapter = extractChapter(
    `<h1>Hero 12</h1><div id="readerarea"><noscript><img src="https://cdn.example/x.jpg"></noscript></div>
     <script>ts_reader.run({"post_id":1,"prevUrl":"","nextUrl":"https:\\/\\/comics.example\\/hero-13\\/","sources":[{"source":"Server 1","images":["https:\\/\\/cdn.example\\/h\\/1.jpg","https:\\/\\/cdn.example\\/h\\/2.jpg"]}]});</script>`, PAGE);
  assert.deepEqual(chapter.images, ["https://cdn.example/h/1.jpg", "https://cdn.example/h/2.jpg"]);
  assert.equal(chapter.next, "https://comics.example/hero-13/");
});

test("webtoons.com: real address in data-url, thumbnails ignored", () => {
  const chapter = extractChapter(
    `<div id="_imageList"><img src="https://webtoons-static.example/bg_transparency.png" data-url="https://webtoon-phinf.example/a/1.jpg?type=q90"><img src="https://webtoons-static.example/bg_transparency.png" data-url="https://webtoon-phinf.example/b/2.jpg?type=q90"></div>
     <ul><li><a href="/ep/1"><img src="https://webtoon-phinf.example/t/thumb1.jpg"></a></li></ul>
     <a class="_nextEpisode" href="https://comics.example/ep/13">Next Episode</a>`, PAGE);
  assert.deepEqual(names(chapter.images), ["1.jpg", "2.jpg"]);
  assert.equal(chapter.next, "https://comics.example/ep/13");
});

test("unknown site: pages win over a longer list of linked covers", () => {
  const covers = Array.from({ length: 12 }, (_, i) => `<a href="/s/${i}"><img src="/img/series-${i}.jpg"></a>`).join("");
  const pages = Array.from({ length: 8 }, (_, i) => `<div><img src="https://img.example/chapter/${i + 1}.webp"></div>`).join("");
  const chapter = extractChapter(`<div class="side">${covers}</div><section class="x9">${pages}</section>`, PAGE);
  assert.deepEqual(names(chapter.images), ["1.webp", "2.webp", "3.webp", "4.webp", "5.webp", "6.webp", "7.webp", "8.webp"]);
});

test("script-rendered site: escaped links inside embedded data", () => {
  const same = [1, 2, 3].map((n) => `{\\"url\\":\\"https:\\\\/\\\\/gg.example\\\\/chapters\\\\/9\\\\/${n}.webp\\"}`).join(",");
  const chapter = extractChapter(`<div id="app"></div><script>self.__next_f.push([1,"${same}"])</script>`, PAGE);
  assert.deepEqual(names(chapter.images), ["1.webp", "2.webp", "3.webp"]);
});

test("script-rendered site whose pages each sit in their own folder", () => {
  const list = [1, 2, 3, 4].map((n) => `{\\"order\\":${n},\\"url\\":\\"https://gg.example/storage/media/4${n}/0${n}-optimized.webp\\"}`).join(",");
  const chapter = extractChapter(`<div id="app"></div><script>self.__next_f.push([1,"${list}"])</script>`, PAGE);
  assert.deepEqual(names(chapter.images), ["01-optimized.webp", "02-optimized.webp", "03-optimized.webp", "04-optimized.webp"]);
});

test("a page without a chapter gives no images", () => {
  assert.deepEqual(extractChapter(`<h1>About</h1><a href="/"><img src="/logo.png"></a><p>Hi</p>`, PAGE).images, []);
});

test("neighbours come from the page's list of chapters when there is no button", () => {
  const options = [10, 11, 12, 13, 14].map((n) => `<option data-redirect="https://comics.example/series/hero/chapter-${n}/">${n}</option>`).join("");
  const chapter = extractChapter(`<select>${options}</select><a href="https://comics.example/series/other/chapter-13/">Other</a>`, PAGE);
  assert.equal(chapter.next, "https://comics.example/series/hero/chapter-13/");
  assert.equal(chapter.prev, "https://comics.example/series/hero/chapter-11/");
});

test("half chapters are not skipped", () => {
  const chapter = extractChapter(`<a href="/series/hero/chapter-12-5/">12.5</a><a href="/series/hero/chapter-13/">13</a><a href="/series/hero/chapter-11/">11</a>`, PAGE);
  assert.equal(chapter.next, "https://comics.example/series/hero/chapter-12-5/");
});

test("with nothing on the page, the address itself gives the neighbours", () => {
  const near = (url: string) => { const { next, prev } = extractChapter("<p>x</p>", url); return [next, prev]; };
  assert.deepEqual(near(PAGE), ["https://comics.example/series/hero/chapter-13/", "https://comics.example/series/hero/chapter-11/"]);
  assert.deepEqual(near("https://www.webtoons.com/en/fantasy/tower/ep-12/viewer?title_no=95&episode_no=12"), ["https://www.webtoons.com/en/fantasy/tower/ep-12/viewer?title_no=95&episode_no=13", "https://www.webtoons.com/en/fantasy/tower/ep-12/viewer?title_no=95&episode_no=11"]);
  assert.deepEqual(near("https://ar.example/manga/hero/7"), ["https://ar.example/manga/hero/8", "https://ar.example/manga/hero/6"]);
  assert.deepEqual(near("https://ar.example/about"), [null, null]);
});

test("buttons in other languages are understood", () => {
  const chapter = extractChapter(`<a href="/n">الفصل التالي »</a><a href="/p">« Previous Chapter</a>`, PAGE);
  assert.deepEqual([chapter.next, chapter.prev], ["https://comics.example/n", "https://comics.example/p"]);
});
