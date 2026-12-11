// 신고 자동 점검: 대결 중 신고가 REPORT_CHECK_AT 번 쌓인 문제를 Gemini 채점 모델로 다시 채점한다.
//   문제없음 → 신고를 0으로 되돌림 (다시 대결에 나옴)
//   난이도만 안 맞음 → 난이도를 고치고 신고를 0으로
//   틀림(정답불일치·사실오류 등) → 창고에서 빼서 탈락함으로 옮김
//   채점 못 함(한도 초과·응답 이상) → 그대로 두고 다음에 다시 (그동안은 대결에서 빠져 있음)
import { reportedToCheck, clearReports, markChecked, relabelQuestion, demoteQuestion } from '../db/questionStore.js';
import { crossCheck } from './crossCheck.js';
import { redact } from '../config.js';

const CHECK_BATCH = 10;
const short = (s, n = 40) => {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

export async function checkReported({ db, client, log = console.log, rng = Math.random }) {
  const rows = reportedToCheck(db, CHECK_BATCH);
  const summary = { total: rows.length, cleared: 0, relabeled: 0, removed: 0, removedIds: [], stoppedReason: null };
  if (!rows.length) return summary;
  const model = client.model;
  log(`🔎 신고 쌓인 문제 ${rows.length}개 자동 점검 중… (${model})`);
  let verdicts;
  try {
    verdicts = await crossCheck(client, rows, rng);
  } catch (e) {
    summary.stoppedReason = redact(e?.message ?? String(e));
    log(`  ⚠️ 점검하지 못했습니다 — 다음에 다시 합니다: ${summary.stoppedReason}`);
    return summary;
  }
  for (const q of rows) {
    const v = verdicts.get(q);
    if (v.ok) {
      clearReports(db, q.id);
      markChecked(db, q.id, model);
      summary.cleared++;
      log(`  ✅ 문제없음 → 신고 초기화 #${q.id} (신고 ${q.report_count}번) ${short(q.question)}`);
    } else if (v.relabel) {
      relabelQuestion(db, q.id, v.relabel, model);
      clearReports(db, q.id);
      summary.relabeled++;
      log(`  ↪️ 난이도만 고치고 신고 초기화 #${q.id} [${q.difficulty}→${v.relabel}] ${short(q.question)}`);
    } else {
      const reasons = v.reasons.map((r) => ({ ...r, detail: `[신고 ${q.report_count}번 → 자동 점검 ${model}] ${r.detail} (창고 #${q.id}에서 옮김)` }));
      demoteQuestion(db, q, 'ai_check', reasons);
      summary.removed++;
      summary.removedIds.push(q.id);
      log(`  ❌ 틀린 문제 → 창고에서 뺌 #${q.id} [${v.reasons.map((r) => r.code).join(', ')}] ${short(q.question)}`);
    }
  }
  return summary;
}
