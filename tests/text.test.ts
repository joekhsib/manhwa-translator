import assert from "node:assert/strict";
import { test } from "node:test";
import { guessLanguage } from "../src/ocr/language.ts";
import type { Line } from "../src/ocr/worker.ts";
import { finishArabic, prepareSource, repairEnglish } from "../src/mt/text.ts";
import { groupLines } from "../src/page/group.ts";

const line = (text: string, x: number, y: number, w: number, h: number, vertical = false): Line => ({ text, x, y, w, h, vertical, score: 0.98 });

test("capital lettering becomes ordinary sentences", () => {
  assert.equal(prepareSource("WAIT! I THINK I'M LOST..."), "Wait! I think I'm lost...");
  assert.equal(prepareSource("NOOOOO!!!"), "No!");
  assert.equal(prepareSource("Call the FBI now"), "Call the FBI now");
  assert.equal(prepareSource("뭐?!  진짜~♥"), "뭐? 진짜");
});

test("game phrases are put into words the engine knows", () => {
  assert.equal(repairEnglish("levels have gone up."), "Your level has increased.");
  assert.equal(repairEnglish("You have leveled up!"), "Your level has increased!");
  assert.equal(repairEnglish("Stand up on this level ground."), "Stand up on this level ground.");
});

test("Arabic punctuation follows the original's", () => {
  assert.equal(finishArabic("إلى أين تذهب?", "어디 가?"), "إلى أين تذهب؟");
  assert.equal(finishArabic("انتظر", "기다려!"), "انتظر!");
  assert.equal(finishArabic("لا أعرف.", "모르겠어..."), "لا أعرف...");
  assert.equal(finishArabic("حسناً.", "OK"), "حسناً");
});

test("languages are told apart", () => {
  assert.equal(guessLanguage("너 지금 어디 가는 거야"), "ko");
  assert.equal(guessLanguage("もう昔の俺じゃない"), "ja");
  assert.equal(guessLanguage("你这个混蛋 为什么不说"), "zh");
  assert.equal(guessLanguage("你這個混蛋 為什麼不說"), "zh_hant");
  assert.equal(guessLanguage("where do you think you are going"), "en");
  assert.equal(guessLanguage("¿a dónde crees que vas?"), "es");
  assert.equal(guessLanguage("aku tidak bisa meninggalkanmu sendirian"), "id");
  assert.equal(guessLanguage("?!..."), null);
});

test("lines of one bubble join, separate bubbles don't", () => {
  const blocks = groupLines([
    line("going?", 120, 142, 110, 30), line("Where are you", 90, 105, 180, 30),
    line("Home.", 500, 120, 90, 30), line("Much later", 100, 400, 170, 30),
  ], "en");
  assert.deepEqual(blocks.map((block) => block.text).sort(), ["Home.", "Much later", "Where are you going?"]);
});

test("bubbles that stand side by side stay apart", () => {
  const blocks = groupLines([line("not to forget our", 0, 0, 200, 30), line("Our third local girl", 222, 2, 210, 30)], "en");
  assert.equal(blocks.length, 2);
  const stacks = groupLines([
    line("not to forget our", 392, 20, 202, 30), line("Our third", 598, 22, 180, 30),
    line("local girl", 388, 50, 206, 30), line("participant comes", 600, 52, 230, 30),
  ], "en");
  assert.deepEqual(stacks.map((block) => block.text).sort(), ["Our third participant comes", "not to forget our local girl"]);
});

test("words split across lines are rejoined", () => {
  assert.equal(groupLines([line("It's danger-", 0, 0, 200, 30), line("ous here", 10, 36, 150, 30)], "en")[0].text, "It's dangerous here");
});

test("vertical columns read right to left", () => {
  assert.equal(groupLines([line("帰ってくる。", 10, 0, 40, 260, true), line("必ず", 62, 0, 40, 70, true)], "ja")[0].text, "必ず帰ってくる。");
});

test("furigana is erased with its line but not translated", () => {
  const [block, ...rest] = groupLines([line("先生にも", 100, 0, 40, 180, true), line("せんせい", 142, 4, 18, 80, true)], "ja");
  assert.equal(block.text, "先生にも");
  assert.equal(block.lines.length, 2);
  assert.equal(rest.length, 0);
});

test("words the engine gave back untranslated are not shown", () => {
  assert.equal(finishArabic("ぎゃっ", "ぎゃっ"), "");
  assert.equal(finishArabic("واحد 个节 خطير", "x"), "واحد خطير");
});

test("godparents are not read literally", () => {
  assert.equal(repairEnglish("But, godmothers..."), "But, aunts...");
  assert.equal(repairEnglish("You are my godson."), "You are my adopted son.");
  assert.equal(repairEnglish("Oh my god!"), "Oh my god!");
});

test("credits, addresses, numbers and Arabic are left alone", () => {
  const texts = ["READ AT EXAMPLESCANS.COM", "Join our Discord", "123", "?!", "مرحبا بكم"];
  assert.deepEqual(groupLines(texts.map((text, index) => line(text, 0, index * 200, 200, 30)), "en"), []);
});
