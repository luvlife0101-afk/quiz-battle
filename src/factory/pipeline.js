// 문제 공장 본체: 출제 → 코드 검사 → 중복 검사 → AI 교차 채점 → 저장
import { MAX_PER_RUN } from '../quiz/rules.js';
import {
  categoryCounts,
  insertQuestion,
  insertRejected,
  loadDuplicateIndex,
  recentQuestionsForPrompt,
} from '../db/questionStore.js';
import { codeCheck, prepareCandidate } from './codeCheck.js';
import { findDuplicate } from './duplicateCheck.js';
import { distributeCategories, generateQuestions } from './generator.js';
import { crossCheck } from './crossCheck.js';
import { BadResponseError } from './geminiClient.js';
import { redact } from '../config.js';

/** 한 번에 Gemini에게 요청하는 최대 문제 수 */
const GEN_BATCH_MAX = 10;
/** 목표의 몇 배까지 후보를 만들어 볼지 (탈락이 많아도 무한히 돌지 않게) */
const CANDIDATE_BUDGET_MULTIPLIER = 3;
/** 응답 오류가 연속 몇 번이면 멈출지 */
const MAX_BAD_STREAK = 3;

export const STAGE_LABEL = { code_check: '코드 검사', duplicate: '중복 검사', ai_check: 'AI 교차 채점', human_check: '사람 검수' };

const short = (s, n = 40) => {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/**
 * @param client      출제용 Gemini
 * @param checkClient 채점용 Gemini (없으면 출제용으로 채점). 다른 모델이면 한도도 따로 쓴다.
 * @param summary 진행 상황을 담을 객체 (Ctrl+C 로 멈춰도 바깥에서 읽을 수 있게 받아서 채운다)
 */
export async function runFactory({ db, client, checkClient = client, difficulty, count, log = console.log, summary = {}, rng = Math.random }) {
  const target = Math.min(Math.max(1, count), MAX_PER_RUN);
  Object.assign(summary, {
    target,
    saved: 0,
    savedIds: [],
    relabeled: 0, // 난이도만 달라서 다른 난이도로 저장한 문제 (목표 개수에는 안 셈)
    relabeledByDifficulty: {},
    generated: 0,
    rejected: { code_check: 0, duplicate: 0, ai_check: 0 },
    stoppedReason: null,
  });
  const maxCandidates = target * CANDIDATE_BUDGET_MULTIPLIER;
  const model = client.model ?? null;
  const checkModel = checkClient.model ?? null;
  let round = 0;
  let badStreak = 0;

  const reject = (q, stage, reasons) => {
    insertRejected(db, q, stage, reasons, model);
    summary.rejected[stage]++;
    log(`  ❌ 탈락 [${STAGE_LABEL[stage]}: ${reasons.map((r) => r.code).join(', ')}] ${short(q?.question)}`);
  };

  try {
    const full = () => summary.saved + summary.relabeled >= MAX_PER_RUN; // 한 번 실행에 저장은 모두 합쳐 30개까지
    while (summary.saved < target && !full()) {
      if (summary.generated >= maxCandidates) {
        summary.stoppedReason = `후보를 ${summary.generated}개 만들었지만 목표를 못 채워 멈춤 (탈락이 많음)`;
        break;
      }
      round++;
      const need = Math.min(target - summary.saved, GEN_BATCH_MAX, maxCandidates - summary.generated);
      const quotas = distributeCategories(need, categoryCounts(db, difficulty), rng);
      log(`\n[${round}회차] Gemini에게 ${difficulty} ${need}문제 출제 요청…`);

      // ── 출제 ──
      let raws;
      try {
        raws = await generateQuestions(client, { difficulty, quotas, avoid: recentQuestionsForPrompt(db, 50) });
      } catch (e) {
        if (!(e instanceof BadResponseError)) throw e;
        badStreak++;
        log(`  ⚠️ ${e.message}`);
        if (badStreak >= MAX_BAD_STREAK) {
          summary.stoppedReason = '응답 오류가 계속되어 멈춤';
          break;
        }
        continue;
      }
      raws = raws.slice(0, need); // 요청보다 많이 와도 버린다 (한 번 실행 30개 제한)
      summary.generated += raws.length;
      if (raws.length === 0) {
        badStreak++;
        log('  ⚠️ 문제가 0개 왔습니다.');
        if (badStreak >= MAX_BAD_STREAK) {
          summary.stoppedReason = '응답 오류가 계속되어 멈춤';
          break;
        }
        continue;
      }
      badStreak = 0;
      log(`  → ${raws.length}문제 도착. 검수 시작`);

      // ── 코드 검사 + 중복 검사 ──
      const existing = loadDuplicateIndex(db);
      const pending = [];
      for (const raw of raws) {
        const cc = codeCheck(raw, difficulty);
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
      if (pending.length === 0) continue;

      // ── AI 교차 채점 ──
      log(`  🔍 ${pending.length}문제를 AI 교차 채점 중…`);
      let verdicts;
      try {
        verdicts = await crossCheck(checkClient, pending, rng);
      } catch (e) {
        const why = e instanceof BadResponseError ? '채점 응답 오류' : '채점 중 Gemini 호출 중단';
        for (const c of pending) reject(c, 'ai_check', [{ code: '채점못함', detail: `${why}: ${redact(e.message)}` }]);
        if (e instanceof BadResponseError) continue;
        throw e;
      }

      // ── 저장 ──
      for (const c of pending) {
        const v = verdicts.get(c);
        // 난이도만 틀렸으면 버리지 않고 AI가 맞다고 본 난이도로 저장 (자리가 없으면 탈락함에 남겨 rescue 로 살릴 수 있게)
        if (!v.ok && !(v.relabel && !full())) {
          reject(c, 'ai_check', v.reasons);
          continue;
        }
        if (v.ok && (summary.saved >= target || full())) continue; // 목표를 채웠으면 남은 통과 문제는 저장하지 않음 (예전과 같음)
        const q = v.ok ? c : { ...c, difficulty: v.relabel };
        try {
          const id = insertQuestion(db, q, model, checkModel);
          if (v.ok) {
            summary.saved++;
            summary.savedIds.push(id);
            log(`  ✅ 저장 #${id} [${c.category}] ${short(c.question)}`);
          } else {
            summary.relabeled++;
            summary.relabeledByDifficulty[v.relabel] = (summary.relabeledByDifficulty[v.relabel] ?? 0) + 1;
            log(`  ↪️ 난이도 바꿔 저장 #${id} [${c.difficulty}→${v.relabel}/${c.category}] ${short(c.question)}`);
          }
        } catch (e) {
          if (/UNIQUE/i.test(e.message)) reject(c, 'duplicate', [{ code: '중복-같은질문', detail: '저장 직전 같은 문제 발견' }]);
          else throw e;
        }
      }
    }
  } catch (e) {
    // 한도 초과·키 오류 등: 여기서 멈추고 지금까지 결과를 돌려준다 (프로그램은 죽지 않음)
    summary.stoppedReason = redact(e?.message ?? String(e));
  }

  summary.calls = client.stats?.calls ?? null;
  if (checkClient !== client && summary.calls != null) {
    summary.genCalls = client.stats.calls;
    summary.checkCalls = checkClient.stats?.calls ?? 0;
    summary.calls += summary.checkCalls;
  }
  return summary;
}
