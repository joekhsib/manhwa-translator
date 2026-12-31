// Small repairs that suit comic lettering to a general translation engine.

const LATIN_LETTER = /\p{Script=Latin}/gu;

/** Comics are often lettered in capitals, which the engine reads as shouting or acronyms. */
function sentenceCase(text: string): string {
  const letters = text.match(LATIN_LETTER) ?? [];
  const capitals = letters.filter((letter) => letter !== letter.toLowerCase()).length;
  if (letters.length < 2 || capitals / letters.length < 0.7) return text;
  return text
    .toLowerCase()
    .replace(/(^|[.!?…]\s+|["“(]\s*)(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase())
    .replace(/\bi\b(?=$|[\s'’.,!?…])/g, "I");
}

export function prepareSource(text: string): string {
  return sentenceCase(
    text
      .replace(/[♥♡♪♬★☆※◆◇■□●○]+/g, " ")
      .replace(/[~〜～]+/g, " ")
      .replace(/[.．・･]{2,}|…+/g, "...")
      .replace(/([!?！？])(?:\s*[!?！？])+/g, (run) => (/[?？]/.test(run) ? "?" : "!"))
      .replace(/(\p{L})\1{2,}/gu, "$1")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

// Phrases the engine gets wrong. The first two belong to games, a staple of the genre.
const ENGLISH_FIXES: [RegExp, string][] = [
  [/(^|[.!?]\s+)(?:[^.!?]*\blevels?\b[^.!?]*\b(?:up|risen|rose|raised|increased)\b|[^.!?]*\blevell?ed up\b)/gi, "$1Your level has increased"],
  [/\bquest\b/gi, "mission"],
  // Read word by word, these come out as "mothers of God" and the like.
  [/\b(?:fairy )?godmother(s?)\b/gi, "aunt$1"],
  [/\bgodson(s?)\b/gi, "adopted son$1"],
  [/\bgoddaughter(s?)\b/gi, "adopted daughter$1"],
  [/\bgod(?:child|children)\b/gi, "adopted child"],
  [/\bgodparents\b/gi, "guardians"],
];

export function repairEnglish(text: string): string {
  let fixed = text;
  for (const [pattern, replacement] of ENGLISH_FIXES) fixed = fixed.replace(pattern, replacement);
  return fixed.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
}

export function finishArabic(arabic: string, source: string): string {
  let text = arabic
    // Words that the engine gave back untranslated.
    .replace(/[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々]+/gu, " ")
    .replace(/\?/g, "؟")
    .replace(/[,‚]/g, "،")
    .replace(/;/g, "؛")
    .replace(/\s+([؟،؛!.…])/g, "$1")
    .replace(/([.؟!])،/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[،؛]$/, "");
  if (!/\p{Script=Arabic}/u.test(text)) return "";
  // The engine tends to drop the lettering's trailing marks.
  if (/(\.{2,}|…)\s*$/.test(source) && !/(\.{2,}|…)$/.test(text)) text = text.replace(/[.،]$/, "") + "...";
  else if (/[!！]\s*$/.test(source) && !/[!؟]$/.test(text)) text = text.replace(/[.،]$/, "") + "!";
  else if (/[?？]\s*[!！]?\s*$/.test(source) && !/[!؟]$/.test(text)) text = text.replace(/[.،]$/, "") + "؟";
  else if (!/[.。]\s*$/.test(source)) text = text.replace(/([^.])\.$/, "$1");
  return text;
}
