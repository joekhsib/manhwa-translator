// Works out which language a page is written in from what was read off it.
import { eld } from "eld/small";

/** Languages the general model reads that share the Latin alphabet. */
export const LATIN = ["en", "fr", "es", "pt", "de", "it", "nl", "id", "ms", "tr", "pl", "cs", "ro", "hu", "sv", "da", "fi"];
const TRADITIONAL = /[們個這說會來對時過還沒為國學點嗎體實從開門問間當讓東車這樣誰應該請謝聽讀寫錢買賣歡愛夢戰師醫]/g;
const SIMPLIFIED = /[们个这说会来对时过还没为国学点吗体实从开门问间当让东车样谁应该请谢听读写钱买卖欢爱梦战师医]/g;

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

export function scriptOf(text: string): "hangul" | "kana" | "han" | "latin" | null {
  const letters = count(text, /\p{L}/gu);
  if (!letters) return null;
  if (count(text, /\p{Script=Hangul}/gu) / letters > 0.3) return "hangul";
  const kana = count(text, /[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
  const han = count(text, /\p{Script=Han}/gu);
  if (kana && (kana + han) / letters > 0.4) return "kana";
  if (han / letters > 0.4) return "han";
  return "latin";
}

let ready = false;
export function guessLanguage(text: string): string | null {
  switch (scriptOf(text)) {
    case "hangul": return "ko";
    case "kana": return "ja";
    case "han": return count(text, TRADITIONAL) > count(text, SIMPLIFIED) ? "zh_hant" : "zh";
    case "latin": {
      if (!ready) {
        eld.setLanguageSubset(LATIN.filter((code) => code !== "id"));
        ready = true;
      }
      const guess = eld.detect(text.toLowerCase());
      if (!guess.isReliable()) return "en";
      // The detector doesn't know Indonesian and calls it Malay, which is far rarer in comics.
      return guess.language === "ms" ? "id" : guess.language;
    }
    default: return null;
  }
}
