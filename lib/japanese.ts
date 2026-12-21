const KATAKANA_PATTERN = /[\u30A0-\u30FF\uFF66-\uFF9D]/;

export function containsKatakana(text: string): boolean {
  return KATAKANA_PATTERN.test(text);
}
