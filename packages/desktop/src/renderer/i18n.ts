import { translateUiText, type UiLanguage } from '../shared/i18nText';

export type { UiLanguage };
export const translate = (text: string, language: UiLanguage = currentLanguage): string => translateUiText(text, language);

let currentLanguage: UiLanguage = 'en';
let observer: MutationObserver | null = null;

const ORIGINAL_ATTRS = ['placeholder', 'title', 'aria-label', 'alt'] as const;
const originalText = new WeakMap<Text, string>();
const originalAttrs = new WeakMap<Element, Map<string, string>>();
const trackedText = new Set<Text>();
const trackedEls = new Set<Element>();

function translateTextNode(node: Text): void {
  if (currentLanguage !== 'en') return;
  const value = node.nodeValue ?? '';
  let original = originalText.get(node);
  if (original === undefined || (value !== original && value !== translateUiText(original, 'en'))) {
    // 新节点或 React 主动更新了文本：把当前值作为新的原文
    original = value;
    originalText.set(node, original);
    trackedText.add(node);
  } else if (value === translateUiText(original, 'en')) {
    trackedText.add(node);
    return;
  }
  const translated = translateUiText(original, 'en');
  if (translated !== value) node.nodeValue = translated;
  trackedText.add(node);
}

function translateElementAttrs(el: Element): void {
  if (currentLanguage !== 'en') return;
  let map = originalAttrs.get(el);
  for (const attr of ORIGINAL_ATTRS) {
    if (!el.hasAttribute(attr)) continue;
    const value = el.getAttribute(attr) ?? '';
    if (!map) {
      map = new Map();
      originalAttrs.set(el, map);
    }
    let original = map.get(attr);
    if (original === undefined || (value !== original && value !== translateUiText(original, 'en'))) {
      original = value;
      map.set(attr, original);
      trackedEls.add(el);
    } else if (value === translateUiText(original, 'en')) {
      trackedEls.add(el);
      continue;
    }
    const translated = translateUiText(original, 'en');
    if (translated !== value) el.setAttribute(attr, translated);
    trackedEls.add(el);
  }
}

function translateTree(root: Node): void {
  if (currentLanguage !== 'en') return;
  if (root.nodeType === Node.TEXT_NODE) {
    translateTextNode(root as Text);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const el = root as Element;
  const tag = el.tagName;
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEXTAREA') return;
  translateElementAttrs(el);
  for (const child of Array.from(el.childNodes)) translateTree(child);
}

function startObserver(): void {
  if (observer) return;
  observer = new MutationObserver((mutations) => {
    if (currentLanguage !== 'en') return;
    for (const mutation of mutations) {
      if (mutation.type === 'childList') {
        for (const node of Array.from(mutation.addedNodes)) translateTree(node);
      } else if (mutation.type === 'characterData') {
        translateTextNode(mutation.target as Text);
      } else if (mutation.type === 'attributes' && mutation.target.nodeType === Node.ELEMENT_NODE) {
        translateElementAttrs(mutation.target as Element);
      }
    }
  });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...ORIGINAL_ATTRS],
  });
}

function restoreChinese(): void {
  for (const node of trackedText) {
    const original = originalText.get(node);
    if (original !== undefined && node.isConnected && node.nodeValue !== original) node.nodeValue = original;
  }
  for (const el of trackedEls) {
    const map = originalAttrs.get(el);
    if (!el.isConnected || !map) continue;
    for (const [attr, original] of map) {
      if (el.getAttribute(attr) !== original) el.setAttribute(attr, original);
    }
  }
  trackedText.clear();
  trackedEls.clear();
}

/** 初始化界面语言（默认英文；DOM 就绪前调用） */
export function initI18n(): void {
  currentLanguage = 'en';
  document.documentElement.lang = 'en';
  translateTree(document.body);
  startObserver();
}

/** 切换界面语言；英文模式下用字典翻译 DOM，中文模式恢复中文原文。切换后立即生效。 */
export function setUiLanguage(language: UiLanguage): void {
  const next: UiLanguage = language === 'zh' ? 'zh' : 'en';
  document.documentElement.lang = next === 'zh' ? 'zh-CN' : 'en';
  if (next === currentLanguage) {
    if (next === 'en') {
      translateTree(document.body);
      startObserver();
    }
    return;
  }
  if (next === 'zh') {
    currentLanguage = 'zh';
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    restoreChinese();
    return;
  }
  currentLanguage = 'en';
  translateTree(document.body);
  startObserver();
}

export function getUiLanguage(): UiLanguage {
  return currentLanguage;
}
