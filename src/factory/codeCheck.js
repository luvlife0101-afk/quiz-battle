// 검수 2단계(앞부분): 코드로 하는 형식 검사. Gemini 호출 없이 동작한다.
import { CATEGORIES, DIFFICULTIES, LIMITS, TIME_WORDS } from '../quiz/rules.js';
import { normalizeText, normalizeQuestion } from '../quiz/normalize.js';

const AMBIGUOUS_CHOICE =
  /(모두\s*(정답|맞|옳|틀)|정답\s*(이\s*)?없|해당\s*(사항\s*)?없|위의?\s*(것\s*)?(모두|전부)|보기\s*(모두|전부)|알\s*수\s*없)/u;

const isStr = (v) => typeof v === 'string' && v.trim().length > 0;

/**
 * 문제 하나를 검사한다.
 * @returns {{ok: boolean, reasons: {code: string, detail: string}[]}}
 */
export function codeCheck(q, expectedDifficulty) {
  const reasons = [];
  const add = (code, detail) => reasons.push({ code, detail });

  if (!q || typeof q !== 'object') return { ok: false, reasons: [{ code: '형식오류', detail: '문제 데이터가 비어 있음' }] };

  // 질문
  if (!isStr(q.question)) add('형식오류', '질문이 없음');
  else {
    const len = q.question.trim().length;
    if (len > LIMITS.questionMax) add('길이초과', `질문 ${len}자 (최대 ${LIMITS.questionMax}자)`);
    if (len < LIMITS.questionMin) add('형식오류', `질문이 너무 짧음 (${len}자)`);
  }

  // 보기
  const choices = q.choices;
  if (!Array.isArray(choices)) add('보기개수', '보기가 배열이 아님');
  else if (choices.length !== 4) add('보기개수', `보기 ${choices.length}개 (정확히 4개여야 함)`);
  else if (!choices.every(isStr)) add('형식오류', '빈 보기가 있음');
  else {
    const norms = choices.map(normalizeText);
    if (new Set(norms).size !== 4) add('보기중복', `겹치는 보기: ${choices.join(' | ')}`);
    const long = choices.filter((c) => c.trim().length > LIMITS.choiceMax);
    if (long.length) add('길이초과', `보기가 ${LIMITS.choiceMax}자 초과: ${long[0].slice(0, 40)}…`);
    const amb = choices.find((c) => AMBIGUOUS_CHOICE.test(c));
    if (amb) add('애매한보기', `"${amb}" 같은 보기는 금지`);
  }

  // 정답 번호
  if (!Number.isInteger(q.answer_index) || q.answer_index < 0 || q.answer_index > 3) {
    add('정답번호', `정답 번호 ${JSON.stringify(q.answer_index)} (0~3이어야 함)`);
  }

  // 해설
  if (!isStr(q.explanation)) add('형식오류', '해설이 없음');
  else {
    const len = q.explanation.trim().length;
    if (len > LIMITS.explanationMax) add('길이초과', `해설 ${len}자 (최대 ${LIMITS.explanationMax}자)`);
    if (len < LIMITS.explanationMin) add('형식오류', '해설이 너무 짧음');
  }

  // 분야·난이도
  if (!CATEGORIES.includes(q.category)) add('분야오류', `허용되지 않은 분야: ${q.category}`);
  if (!DIFFICULTIES.includes(q.difficulty)) add('난이도오류', `허용되지 않은 난이도: ${q.difficulty}`);
  else if (expectedDifficulty && q.difficulty !== expectedDifficulty) {
    add('난이도오류', `요청 난이도 ${expectedDifficulty}인데 ${q.difficulty}`);
  }

  // 시간 표현 (질문과 보기에서 찾는다)
  const textForTime = [q.question, ...(Array.isArray(choices) ? choices : [])].filter(isStr).join(' ');
  const found = TIME_WORDS.filter((w) => textForTime.includes(w));
  if (found.length) add('시간표현', `"${found.join('", "')}" 포함 — 시간이 지나면 답이 바뀔 위험`);

  return { ok: reasons.length === 0, reasons };
}

/** 검사를 통과한 문제를 다듬는다: 공백 정리 + 보기 순서 섞기(정답 위치 치우침 방지) + 중복 비교용 값 */
export function prepareCandidate(q, rng = Math.random) {
  const choices = q.choices.map((c) => c.trim());
  const answerText = choices[q.answer_index];
  const order = [0, 1, 2, 3];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const shuffled = order.map((i) => choices[i]);
  return {
    question: q.question.trim().replace(/\s+/g, ' '),
    choices: shuffled,
    answer_index: shuffled.indexOf(answerText),
    explanation: q.explanation.trim().replace(/\s+/g, ' '),
    difficulty: q.difficulty,
    category: q.category,
    question_norm: normalizeQuestion(q.question),
    answer_norm: normalizeText(answerText),
  };
}
