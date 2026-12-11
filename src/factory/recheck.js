// 재채점: 한도 초과 등으로 "채점못함" 탈락한 문제를 다시 채점해서, 통과하면 창고로 옮긴다.
// 새로 출제하지 않으므로 Gemini 호출을 아낀다 (10문제당 채점 1번).
import { MAX_PER_RUN } from '../quiz/rules.js';
import { loadDuplicateIndex, pendingRechecks, promoteRejected, updateRejectedReason } from '../db/questionStore.js';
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

export async function recheckPending({ db, client, log = console.log, limit = MAX_PER_RUN, summary = {}, rng = Math.random }) {
  const rows = pendingRechecks(db, Math.min(limit, MAX_PER_RUN));
  Object.assign(summary, { total: rows.length, saved: 0, savedIds: [], rejected: 0, left: rows.length, stoppedReason: null });

  const fail = (row, stage, reasons) => {
    updateRejectedReason(db, row.id, stage, reasons);
    summary.rejected++;
    summary.left--;
    log(`  ❌ 다시 탈락 [${STAGE_LABEL[stage]}: ${reasons.map((r) => r.code).join(', ')}] ${short(row.raw?.question)}`);
  };

  for (let i = 0; i < rows.length; i += CHECK_BATCH) {
    const chunk = rows.slice(i, i + CHECK_BATCH);
    // 창고가 그사이 바뀌었을 수 있으니 코드 검사·중복 검사부터 다시
    const existing = loadDuplicateIndex(db);
    const items = [];
    for (const row of chunk) {
      const cc = codeCheck(row.raw, row.raw?.difficulty);
      if (!cc.ok) {
        fail(row, 'code_check', cc.reasons);
        continue;
      }
      const cand = prepareCandidate(row.raw, rng);
      const dup = findDuplicate(cand, [...existing, ...items.map((x) => x.cand)]);
      if (dup) {
        fail(row, 'duplicate', [dup]);
        continue;
      }
      items.push({ row, cand });
    }
    if (items.length === 0) continue;

    log(`\n🔍 ${items.length}문제 재채점 중…`);
    let verdicts;
    try {
      verdicts = await crossCheck(client, items.map((x) => x.cand), rng);
    } catch (e) {
      if (e instanceof BadResponseError) {
        log(`  ⚠️ ${e.message} — 이 묶음은 그대로 두고 다음에 다시 시도합니다.`);
        continue;
      }
      // 한도 초과 등: 남은 문제는 "채점못함" 그대로 둔다 (다음에 다시 recheck 가능)
      summary.stoppedReason = redact(e?.message ?? String(e));
      break;
    }

    for (const { row, cand } of items) {
      const v = verdicts.get(cand);
      if (!v.ok && !v.relabel) {
        fail(row, 'ai_check', v.reasons);
        continue;
      }
      if (v.relabel) cand.difficulty = v.relabel; // 난이도만 틀렸으면 맞는 난이도로 저장
      try {
        const id = promoteRejected(db, row.id, cand, row.model, client.model ?? null);
        summary.saved++;
        summary.savedIds.push(id);
        summary.left--;
        log(`  ✅ 창고로 이동 #${id} [${cand.difficulty}/${cand.category}] ${short(cand.question)}`);
      } catch (e) {
        if (/UNIQUE/i.test(e.message)) fail(row, 'duplicate', [{ code: '중복-같은질문', detail: '저장 직전 같은 문제 발견' }]);
        else throw e;
      }
    }
  }
  summary.calls = client.stats?.calls ?? null;
  return summary;
}
