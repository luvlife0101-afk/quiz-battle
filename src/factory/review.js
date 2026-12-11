// 재검수: 이미 창고에 저장된 문제 중, 지정한 채점 모델(보통 Flash)의 채점을 안 받은 것을 다시 채점한다.
//   통과 → 채점 모델 기록만 바꿈 / 탈락 → 창고에서 빼서 탈락함으로 옮김 (이유와 함께)
// 한도 초과로 멈추면 남은 문제는 그대로 두므로, 다음 날 다시 실행하면 이어서 검사한다.
import { questionsToReview, markChecked, demoteQuestion, relabelQuestion } from '../db/questionStore.js';
import { crossCheck } from './crossCheck.js';
import { BadResponseError } from './geminiClient.js';
import { redact } from '../config.js';

const CHECK_BATCH = 10;
export const REVIEW_MAX = 100;

const short = (s, n = 40) => {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

export async function reviewStored({ db, client, limit = 30, log = console.log, summary = {}, rng = Math.random }) {
  const checkModel = client.model;
  const rows = questionsToReview(db, checkModel, Math.min(Math.max(1, limit), REVIEW_MAX));
  Object.assign(summary, { total: rows.length, passed: 0, relabeled: 0, removed: 0, removedIds: [], left: rows.length, stoppedReason: null });

  for (let i = 0; i < rows.length; i += CHECK_BATCH) {
    const chunk = rows.slice(i, i + CHECK_BATCH);
    log(`\n🔍 ${chunk.length}문제 재검수 중… (#${chunk[0].id}~#${chunk[chunk.length - 1].id})`);
    let verdicts;
    try {
      verdicts = await crossCheck(client, chunk, rng);
    } catch (e) {
      if (e instanceof BadResponseError) {
        log(`  ⚠️ ${e.message} — 이 묶음은 그대로 두고 다음에 다시 검사합니다.`);
        continue;
      }
      summary.stoppedReason = redact(e?.message ?? String(e));
      break;
    }
    for (const q of chunk) {
      const v = verdicts.get(q);
      summary.left--;
      if (v.ok) {
        markChecked(db, q.id, checkModel);
        summary.passed++;
        continue;
      }
      if (v.relabel) {
        relabelQuestion(db, q.id, v.relabel, checkModel);
        summary.relabeled++;
        log(`  ↪️ 난이도만 바꿈 #${q.id} [${q.difficulty}→${v.relabel}] ${short(q.question)}`);
        continue;
      }
      const reasons = v.reasons.map((r) => ({ ...r, detail: `[재검수 ${checkModel}] ${r.detail} (창고 #${q.id}에서 옮김)` }));
      demoteQuestion(db, q, 'ai_check', reasons);
      summary.removed++;
      summary.removedIds.push(q.id);
      log(`  ❌ 탈락함으로 이동 #${q.id} [${v.reasons.map((r) => r.code).join(', ')}] ${short(q.question)}`);
    }
  }
  summary.calls = client.stats?.calls ?? null;
  return summary;
}
