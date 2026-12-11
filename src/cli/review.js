// 명령어: 재검수   npm run review          (기본 30개)
//                  npm run review -- 90    (최대 100개)
// 창고에 저장된 문제 중 GEMINI_CHECK_MODEL 의 채점을 아직 안 받은 것을 그 모델로 다시 채점한다.
import { config, redact } from '../config.js';
import { openDb } from '../db/index.js';
import { countToReview } from '../db/questionStore.js';
import { createGeminiClient } from '../factory/geminiClient.js';
import { reviewStored, REVIEW_MAX } from '../factory/review.js';

function printSummary(s) {
  if (!s || s.total == null) return;
  console.log('\n──────── 재검수 결과 ────────');
  console.log(`✅ 통과 (창고에 그대로): ${s.passed}개`);
  if (s.relabeled) console.log(`↪️ 난이도만 바꿈 (창고에 그대로): ${s.relabeled}개`);
  console.log(`❌ 탈락함으로 이동: ${s.removed}개${s.removed ? ' → npm run rejected 로 이유 확인' : ''}`);
  if (s.calls != null) console.log(`📡 Gemini 호출: ${s.calls}번`);
  if (s.stoppedReason) console.log(`⛔ 중간에 멈춤: ${s.stoppedReason}`);
  if (s.left > 0) console.log(`⏸️ 이번에 검사 못 한 ${s.left}개는 그대로 남아 있습니다 → 다음에 npm run review 를 다시 실행하세요.`);
}

async function main() {
  if (!config.apiKey) {
    console.log('⛔ .env 파일의 GEMINI_API_KEY 가 비어 있습니다.');
    process.exitCode = 1;
    return;
  }
  if (!config.checkModelSet) {
    console.log('⛔ 재검수는 채점을 맡길 모델이 정해져 있어야 합니다.');
    console.log('   .env 에 GEMINI_CHECK_MODEL=gemini-3.8-flash 처럼 한 줄 추가하세요.');
    process.exitCode = 1;
    return;
  }
  const limit = Math.min(Math.max(Number.parseInt(process.argv[2] ?? '30', 10) || 30, 1), REVIEW_MAX);
  const db = openDb(config.dbPath);
  const pending = countToReview(db, config.checkModel);
  if (pending === 0) {
    console.log(`재검수할 문제가 없습니다. (모든 문제가 ${config.checkModel}의 채점을 받았습니다)`);
    db.close();
    return;
  }
  console.log(`🔎 재검수 시작 — ${config.checkModel} 채점을 안 받은 문제 ${pending}개 중 ${Math.min(limit, pending)}개 검사`);
  console.log('   (10문제당 Gemini 1번. 탈락한 문제는 창고에서 빠지고 탈락함에 이유와 함께 보관됩니다)');
  const client = await createGeminiClient({ apiKey: config.apiKey, model: config.checkModel, intervalMs: config.callIntervalMs });

  const summary = {};
  process.once('SIGINT', () => {
    console.log('\n🛑 사용자가 중단했습니다.');
    printSummary(summary);
    db.close();
    process.exit(130);
  });

  await reviewStored({ db, client, limit, summary });
  printSummary(summary);
  db.close();
}

main().catch((e) => {
  console.log(`⛔ 예상하지 못한 오류: ${redact(e?.message ?? e)}`);
  process.exitCode = 1;
});
