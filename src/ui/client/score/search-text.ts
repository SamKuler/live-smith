export function normalizeScoreSearchText(text: string) {
  return text.normalize('NFKC').toLocaleLowerCase();
}
