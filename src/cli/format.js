// 화면 출력 도우미 (한글은 폭이 2칸이라 줄 맞춤을 따로 계산)

export function width(s) {
  let w = 0;
  for (const ch of String(s)) w += /[ᄀ-ᇿ　-鿿가-힣＀-￯]/u.test(ch) ? 2 : 1;
  return w;
}

export function pad(s, n) {
  const str = String(s);
  return str + ' '.repeat(Math.max(0, n - width(str)));
}

export function padLeft(s, n) {
  const str = String(s);
  return ' '.repeat(Math.max(0, n - width(str))) + str;
}

export const LETTERS = ['①', '②', '③', '④'];
