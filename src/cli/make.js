// 명령어: 문제 만들기   예) npm run make -- easy 10
//   모델을 이번만 바꾸려면:  npm run make -- hard 10 --gen=gemini-3.6-flash --check=gemini-3.5-flash
//   (어려움은 .env 의 GEMINI_HARD_MODEL 이 있으면 그 모델로 출제)
import { config, redact } from '../config.js';
import { openDb } from '../db/index.js';
import { DIFFICULTIES, MAX_PER_RUN } from '../quiz/rules.js';
import { createGeminiClient } from '../factory/geminiClient.js';
import { runFactory, STAGE_LABEL } from '../factory/pipeline.js';

function printSummary(s) {
  if (!s || s.target == null) return;
  const rej = s.rejected ?? {};
  const rejTotal = Object.values(rej).reduce((a, b) => a + b, 0);
  console.log('\n──────── 결과 ────────');
  console.log(`✅ 저장: ${s.saved}개 / 목표 ${s.target}개`);
  if (s.relabeled > 0) {
    const by = Object.entries(s.relabeledByDifficulty).map(([d, n]) => `${d} ${n}`).join(', ');
    console.log(`↪️ 난이도만 달라서 다른 난이도로 저장: ${s.relabeled}개 (${by})`);
  }
  console.log(`❌ 탈락: ${rejTotal}개 (${Object.entries(rej).map(([k, v]) => `${STAGE_LABEL[k]} ${v}`).join(', ')})`);
  if (s.checkCalls != null) console.log(`📡 Gemini 호출: 출제 ${s.genCalls}번 + 채점 ${s.checkCalls}번`);
  else if (s.calls != null) console.log(`📡 Gemini 호출: ${s.calls}번`);
  if (s.stoppedReason) console.log(`⛔ 중간에 멈춤: ${s.stoppedReason}\n   → 지금까지 ${s.saved}개는 창고에 안전하게 저장되었습니다.`);
  console.log('탈락 문제는 npm run rejected 로 확인할 수 있습니다.');
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3).trim() || null;
  const [diffArg, countArg] = args.filter((a) => !a.startsWith('--'));
  const difficulty = String(diffArg ?? '').toLowerCase();
  if (!DIFFICULTIES.includes(difficulty)) {
    console.log('사용법: npm run make -- <난이도> <개수>');
    console.log(`  난이도: ${DIFFICULTIES.join(' / ')}   개수: 1~${MAX_PER_RUN}`);
    console.log('  예) npm run make -- easy 10');
    process.exitCode = 1;
    return;
  }
  let count = Number.parseInt(countArg ?? '5', 10);
  if (!Number.isFinite(count) || count < 1) {
    console.log(`개수는 1~${MAX_PER_RUN} 사이 숫자로 적어주세요. 예) npm run make -- easy 10`);
    process.exitCode = 1;
    return;
  }
  if (count > MAX_PER_RUN) {
    console.log(`⚠️ 한 번에 최대 ${MAX_PER_RUN}개까지만 만듭니다. ${count}개 → ${MAX_PER_RUN}개로 줄였습니다.`);
    count = MAX_PER_RUN;
  }
  if (!config.apiKey) {
    console.log('⛔ .env 파일의 GEMINI_API_KEY 가 비어 있습니다. 키를 붙여넣고 다시 실행하세요.');
    process.exitCode = 1;
    return;
  }
  if (!config.model) {
    console.log('⛔ .env 파일의 GEMINI_MODEL 이 비어 있습니다. 예) GEMINI_MODEL=gemini-3.8-flash');
    process.exitCode = 1;
    return;
  }

  const genModel = flag('gen') || (difficulty === 'hard' ? config.hardModel : config.model);
  const checkModel = flag('check') || config.checkModel;

  const db = openDb(config.dbPath);
  const opts = { apiKey: config.apiKey, intervalMs: config.callIntervalMs };
  const client = await createGeminiClient({ ...opts, model: genModel });
  // 채점 모델이 다르면 따로 만든다 (한도가 모델별로 따로라서 호출 간격도 따로 관리)
  const checkClient = checkModel === genModel ? client : await createGeminiClient({ ...opts, model: checkModel });

  console.log(`🏭 문제 공장 시작 — 난이도 ${difficulty}, 목표 ${count}개`);
  console.log(`   출제 모델 ${genModel} / 채점 모델 ${checkModel}`);
  if (genModel === checkModel) console.log('   ⚠️ 출제와 채점이 같은 모델입니다. 자기가 낸 문제를 자기가 채점하면 실수를 덜 잡습니다.');
  console.log(`   (무료 한도 보호를 위해 Gemini 호출 사이에 ${Math.round(config.callIntervalMs / 1000)}초씩 쉽니다)`);

  const summary = {};
  process.once('SIGINT', () => {
    console.log('\n🛑 사용자가 중단했습니다.');
    printSummary(summary);
    db.close();
    process.exit(130);
  });

  await runFactory({ db, client, checkClient, difficulty, count, summary });
  printSummary(summary);
  db.close();
}

main().catch((e) => {
  // 예상 못 한 오류도 프로그램이 지저분하게 죽지 않도록 정리해서 보여준다
  console.log(`⛔ 예상하지 못한 오류: ${redact(e?.message ?? e)}`);
  process.exitCode = 1;
});
