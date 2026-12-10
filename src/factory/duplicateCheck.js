// 검수 2단계(뒷부분): 창고에 비슷한 문제가 이미 있는지 검사
import { similarity } from '../quiz/normalize.js';

/** 이 비율 이상 비슷하면 "비슷한 문제"로 보고 탈락 */
// (0.7로 하면 "가장 큰 행성" / "가장 작은 행성"처럼 다른 문제까지 걸려서 0.8로 둠)
export const SIMILARITY_THRESHOLD = 0.8;

function label(e) {
  const where = e.id ? `창고 #${e.id}` : '이번 회차의 다른 문제';
  return `${where} 「${e.question}」`;
}

/**
 * @param cand prepareCandidate() 결과
 * @param existing [{id?, question, question_norm, answer_norm, category}]
 * @returns {{code, detail} | null} 중복이면 이유, 아니면 null
 */
export function findDuplicate(cand, existing, threshold = SIMILARITY_THRESHOLD) {
  // 1) 정리한 질문 문장이 똑같음
  const same = existing.find((e) => e.question_norm === cand.question_norm);
  if (same) return { code: '중복-같은질문', detail: label(same) };

  // 2) 질문 문장이 매우 비슷함
  let best = null;
  for (const e of existing) {
    const s = similarity(cand.question_norm, e.question_norm);
    if (s >= threshold && (!best || s > best.s)) best = { e, s };
  }
  if (best) return { code: '중복-비슷한질문', detail: `유사도 ${Math.round(best.s * 100)}% — ${label(best.e)}` };

  // 3) 같은 정답 + 같은 분야
  const sameAnswer = existing.find((e) => e.answer_norm === cand.answer_norm && e.category === cand.category);
  if (sameAnswer) return { code: '중복-같은정답·분야', detail: `정답·분야가 같은 문제: ${label(sameAnswer)}` };

  return null;
}
