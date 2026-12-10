// 중복 비교용 문장 정리 도구

// 질문 끝에 붙는 흔한 어미 — 이것만 다른 문제는 같은 문제로 본다.
const QUESTION_ENDINGS =
  /(은|는|이|가|을|를)?(무엇|누구|어디|언제|몇\S*|어느\S*)?(이었을까요|였을까요|이었나요|였나요|일까요|인가요|입니까|인가|일까|이에요|예요|이죠|일까)$/u;

/** 띄어쓰기·문장부호·대소문자 차이를 없앤다. */
export function normalizeText(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** 질문 문장 정리: normalizeText + 끝 어미 제거 */
export function normalizeQuestion(s) {
  const t = normalizeText(s);
  const cut = t.replace(QUESTION_ENDINGS, '');
  return cut.length >= 4 ? cut : t;
}

function bigrams(s) {
  const m = new Map();
  for (let i = 0; i < s.length - 1; i++) {
    const b = s.slice(i, i + 2);
    m.set(b, (m.get(b) ?? 0) + 1);
  }
  return m;
}

/** 두 문장이 얼마나 비슷한지 0~1 (글자 두 개씩 묶어 겹치는 비율, Dice 계수) */
export function similarity(a, b) {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const A = bigrams(a);
  const B = bigrams(b);
  let inter = 0;
  for (const [k, v] of A) if (B.has(k)) inter += Math.min(v, B.get(k));
  return (2 * inter) / (a.length - 1 + (b.length - 1));
}
