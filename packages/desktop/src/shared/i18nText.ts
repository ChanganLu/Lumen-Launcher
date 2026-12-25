import dictionary from './i18n-en.json';

export type UiLanguage = 'en' | 'zh';

const DICT = dictionary as Record<string, string>;
const keysByFirst = new Map<string, string[]>();
for (const key of Object.keys(DICT)) {
  if (!key) continue;
  const first = key[0]!;
  const list = keysByFirst.get(first) ?? [];
  list.push(key);
  keysByFirst.set(first, list);
}
for (const list of keysByFirst.values()) list.sort((a, b) => b.length - a.length);

const CJK = /[\u4e00-\u9fff]/;
const FULLWIDTH = /[，。：；、（）「」！？…]/;

function normalizePunctuation(text: string): string {
  return text
    .replace(/（/g, ' (')
    .replace(/）/g, ') ')
    .replace(/「/g, '"')
    .replace(/」/g, '"')
    .replace(/，/g, ', ')
    .replace(/。/g, '. ')
    .replace(/：/g, ': ')
    .replace(/；/g, '; ')
    .replace(/、/g, ', ')
    .replace(/！/g, '! ')
    .replace(/？/g, '? ')
    .replace(/…/g, '...')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ ([,.;:!?\)])/g, '$1')
    .replace(/\( /g, '(')
    .trim();
}

/** 把界面中文源文本翻译为英文（基于词条与片段最长匹配；中文模式直接返回原文） */
export function translateUiText(text: string, language: UiLanguage = 'en'): string {
  if (language !== 'en') return text;
  if (!CJK.test(text) && !FULLWIDTH.test(text)) return text;
  const trimmed = text.trim();
  if (!trimmed) return text;
  const lead = text.match(/^\s*/)?.[0] ?? '';
  const trail = text.match(/\s*$/)?.[0] ?? '';
  const exact = DICT[trimmed];
  if (exact !== undefined) return `${lead}${exact}${trail}`;
  let out = '';
  let index = 0;
  while (index < trimmed.length) {
    const ch = trimmed[index]!;
    const candidates = keysByFirst.get(ch);
    let matched: string | null = null;
    if (candidates) {
      for (const key of candidates) {
        if (trimmed.startsWith(key, index)) {
          matched = key;
          break;
        }
      }
    }
    if (matched) {
      out += DICT[matched];
      index += matched.length;
    } else {
      out += ch;
      index += 1;
    }
  }
  return `${lead}${normalizePunctuation(out)}${trail}`;
}
