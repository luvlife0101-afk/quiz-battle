// 들여오기: Gemini가 아닌 곳(예: Claude와의 대화)에서 쓴 문제를 받아,
// 공장과 같은 검사(코드 검사 → 중복 검사 → Gemini AI 교차 채점)를 거쳐 통과한 것만 창고에 넣는다.
// 탈락한 문제는 공장과 똑같이 탈락함에 이유와 함께 남는다.
import { MAX_PER_RUN } from '../quiz/rules.js';
import { insertQuestion, insertRejected, loadDuplicateIndex } from '../db/questionStore.js';
import { codeCheck, prepareCandidate } from './codeCheck.js';
import { findDuplicate } from './duplicateCheck.js';
import { crossCheck } from './crossCheck.js';
import { BadResponseError } from './geminiClient.js';
import { STAGE_LABEL } from './pipeline.js';
import { redact } from '../config.js';

const CHECK_BATCH = 10;
const short = (s, n = 40) => {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/**
 * @param questions   문제 배열 (question, choices[4], answer_index, explanation, difficulty, category)
 * @param model       출제자 이름 (창고의 '출제 모델' 칸에 기록, 예: claude-opus-5-5)
 * @param checkClient 채점용 Gemini
 */
export async function importQuestions({ db, questions, model, checkClient, log = console.log, rng = Math.random }) {
  const list = Array.isArray(questions) ? questions : [];
  const summary = {
    total: list.length,
    used: Math.min(list.length, MAX_PER_RUN),
    saved: 0,
    savedIds: [],
    relabeled: 0,
    rejected: { code_check: 0, duplicate: 0, ai_check: 0 },
    stoppedReason: null,
  };
  if (list.length > MAX_PER_RUN) log(`⚠️ 한 번에 ${MAX_PER_RUN}개까지만 넣습니다. 앞의 ${MAX_PER_RUN}개만 검사하고 나머지 ${list.length - MAX_PER_RUN}개는 넘깁니다.`);
  const checkModel = checkClient.model ?? null;

  const reject = (q, stage, reasons) => {
    insertRejected(db, q, stage, reasons, model);
    summary.rejected[stage]++;
    log(`  ❌ 탈락 [${STAGE_LABEL[stage]}: ${reasons.map((r) => r.code).join(', ')}] ${short(q?.question)}`);
  };

  // ── 코드 검사 + 중복 검사 ──
  const existing = loadDuplicateIndex(db);
  const pending = [];
  for (const raw of list.slice(0, MAX_PER_RUN)) {
    const cc = codeCheck(raw, null);
    if (!cc.ok) {
      reject(raw, 'code_check', cc.reasons);
      continue;
    }
    const cand = prepareCandidate(raw, rng);
    const dup = findDuplicate(cand, [...existing, ...pending]);
    if (dup) {
      reject(cand, 'duplicate', [dup]);
      continue;
    }
    pending.push(cand);
  }

  // ── AI 교차 채점 (10개씩) + 저장 ──
  for (let i = 0; i < pending.length; i += CHECK_BATCH) {
    const chunk = pending.slice(i, i + CHECK_BATCH);
    log(`  🔍 ${chunk.length}문제를 AI 교차 채점 중… (${checkModel})`);
    let verdicts;
    try {
      verdicts = await crossCheck(checkClient, chunk, rng);
    } catch (e) {
      const why = e instanceof BadResponseError ? '채점 응답 오류' : '채점 중 Gemini 호출 중단';
      for (const c of chunk) reject(c, 'ai_check', [{ code: '채점못함', detail: `${why}: ${redact(e.message)}` }]);
      if (e instanceof BadResponseError) continue;
      summary.stoppedReason = redact(e?.message ?? String(e));
      for (const c of pending.slice(i + CHECK_BATCH)) reject(c, 'ai_check', [{ code: '채점못함', detail: `채점 중단으로 검사 못 함: ${summary.stoppedReason}` }]);
      break;
    }
    for (const c of chunk) {
      const v = verdicts.get(c);
      if (!v.ok && !v.relabel) {
        reject(c, 'ai_check', v.reasons);
        continue;
      }
      const q = v.ok ? c : { ...c, difficulty: v.relabel };
      try {
        const id = insertQuestion(db, q, model, checkModel);
        if (v.ok) {
          summary.saved++;
          log(`  ✅ 저장 #${id} [${c.difficulty}/${c.category}] ${short(c.question)}`);
        } else {
          summary.relabeled++;
          log(`  ↪️ 난이도 바꿔 저장 #${id} [${c.difficulty}→${v.relabel}/${c.category}] ${short(c.question)}`);
        }
        summary.savedIds.push(id);
      } catch (e) {
        if (/UNIQUE/i.test(e.message)) reject(c, 'duplicate', [{ code: '중복-같은질문', detail: '저장 직전 같은 문제 발견' }]);
        else throw e;
      }
    }
  }
  summary.checkCalls = checkClient.stats?.calls ?? null;
  return summary;
}
