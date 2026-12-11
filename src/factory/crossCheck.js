// 검수 3단계: AI 교차 채점.
// 출제와 별도의 Gemini 호출로, 정답을 숨기고 보기 순서를 섞어서 직접 풀게 한다.
// 판정 항목: 정답 일치 / 정답이 하나인지 / 시간 민감 / 난이도 / 사실 오류(질문·보기의 전제가 틀렸는지)
// 해설은 정답을 알려주게 되므로 채점 AI에게 보여주지 않는다.
import { buildCheckPrompt, CHECK_SCHEMA, CHECK_SYSTEM } from './prompts.js';
import { BadResponseError } from './geminiClient.js';
import { DIFFICULTIES } from '../quiz/rules.js';

function shuffledOrder(rng) {
  const order = [0, 1, 2, 3];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/**
 * @param candidates prepareCandidate() 결과 배열
 * @returns Map<candidate, {ok, reasons, relabel}>
 *   relabel: 난이도 하나만 안 맞고 나머지는 모두 괜찮을 때, AI가 맞다고 본 난이도 (그 난이도로 저장하면 됨). 아니면 null
 */
export async function crossCheck(client, candidates, rng = Math.random) {
  // 채점용 사본: 정답·해설 없이, 보기 순서를 다시 섞는다.
  const items = candidates.map((c, idx) => {
    const order = shuffledOrder(rng); // order[보여줄 위치] = 원래 보기 번호
    return {
      id: `q${idx + 1}`,
      cand: c,
      order,
      question: c.question,
      category: c.category,
      difficulty: c.difficulty,
      choices: order.map((i) => c.choices[i]),
    };
  });

  const data = await client.generateJson({
    systemInstruction: CHECK_SYSTEM,
    prompt: buildCheckPrompt(items),
    schema: CHECK_SCHEMA,
    temperature: 0,
  });
  if (!data || !Array.isArray(data.results)) throw new BadResponseError('채점 응답에 results 목록이 없습니다');

  const byId = new Map(data.results.map((r) => [String(r.id).replace(/[[\]\s]/g, ''), r]));
  const verdicts = new Map();
  for (const it of items) {
    verdicts.set(it.cand, judge(it, byId.get(it.id)));
  }
  return verdicts;
}

function judge(it, r) {
  const c = it.cand;
  if (!r) return { ok: false, reasons: [{ code: 'AI응답누락', detail: '채점 결과에 이 문제가 빠져 있음' }] };
  const reasons = [];
  const note = typeof r.note === 'string' && r.note.trim() ? ` (AI 의견: ${r.note.trim()})` : '';

  const shown = Number(r.chosen_number) - 1;
  const aiOriginal = Number.isInteger(shown) && shown >= 0 && shown <= 3 ? it.order[shown] : -1;
  if (aiOriginal !== c.answer_index) {
    const aiText = aiOriginal >= 0 ? c.choices[aiOriginal] : `잘못된 번호 ${r.chosen_number}`;
    reasons.push({ code: '정답불일치', detail: `AI는 "${aiText}", 출제 정답은 "${c.choices[c.answer_index]}"${note}` });
  }
  if (r.single_answer !== true) reasons.push({ code: '정답애매', detail: `정답이 하나가 아니거나 애매함${note}` });
  if (r.time_sensitive !== false) reasons.push({ code: '시간민감', detail: `시간이 지나면 답이 바뀔 수 있음${note}` });
  const suggested = DIFFICULTIES.includes(r.suggested_difficulty) ? r.suggested_difficulty : null;
  if (r.difficulty_fits !== true) {
    const hint = suggested && suggested !== c.difficulty ? `, AI 판단 ${suggested}` : '';
    reasons.push({ code: '난이도불일치', detail: `${c.difficulty} 기준에 맞지 않음${hint}${note}` });
  }
  if (r.fact_error !== false) reasons.push({ code: '사실오류', detail: `질문·보기에 사실과 다른 내용이 있음${note}` });

  const onlyDifficulty = reasons.length === 1 && reasons[0].code === '난이도불일치';
  const relabel = onlyDifficulty && suggested && suggested !== c.difficulty ? suggested : null;
  return { ok: reasons.length === 0, reasons, relabel };
}
