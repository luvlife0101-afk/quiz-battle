// 명령어: 재채점   npm run recheck
// 한도 초과 등으로 "채점못함"이 된 탈락 문제를 다시 채점해서, 통과하면 창고로 옮긴다.
//   npm run recheck -- --check=gemini-3.6-flash   (이번만 채점 모델 바꾸기: 평소 채점 모델 한도를 다 썼을 때)
const checkFlag = process.argv.slice(2).find((a) => a.startsWith('--check='))?.split('=')[1]?.trim();
import { config, redact } from '../config.js';
import { openDb } from '../db/index.js';
import { countPendingRechecks } from '../db/questionStore.js';
import { createGeminiClient } from '../factory/geminiClient.js';
import { recheckPending } from '../factory/recheck.js';

function printSummary(s) {
  if (!s || s.total == null) return;
  console.log('\n──────── 재채점 결과 ────────');
  console.log(`✅ 창고로 이동: ${s.saved}개`);
  console.log(`❌ 다시 탈락: ${s.rejected}개`);
  if (s.calls != null) console.log(`📡 Gemini 호출: ${s.calls}번`);
  if (s.stoppedReason) console.log(`⛔ 중간에 멈춤: ${s.stoppedReason}`);
  if (s.left > 0) console.log(`⏸️ 아직 채점 못 한 문제 ${s.left}개는 그대로 남아 있습니다 → 나중에 npm run recheck 를 다시 실행하세요.`);
}

async function main() {
  if (!config.apiKey || !config.checkModel) {
    console.log('⛔ .env 파일의 GEMINI_API_KEY 또는 GEMINI_MODEL 이 비어 있습니다.');
    process.exitCode = 1;
    return;
  }
  const db = openDb(config.dbPath);
  const pending = countPendingRechecks(db);
  if (pending === 0) {
    console.log('재채점할 문제가 없습니다. (채점못함 탈락 0개)');
    db.close();
    return;
  }
  const checkModel = checkFlag || config.checkModel;
  console.log(`🔁 재채점 시작 — 대상 ${pending}개 (한 번에 최대 30개), 채점 모델 ${checkModel}`);
  const client = await createGeminiClient({ apiKey: config.apiKey, model: checkModel, intervalMs: config.callIntervalMs });

  const summary = {};
  process.once('SIGINT', () => {
    console.log('\n🛑 사용자가 중단했습니다.');
    printSummary(summary);
    db.close();
    process.exit(130);
  });

  await recheckPending({ db, client, summary });
  printSummary(summary);
  db.close();
}

main().catch((e) => {
  console.log(`⛔ 예상하지 못한 오류: ${redact(e?.message ?? e)}`);
  process.exitCode = 1;
});
