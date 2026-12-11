// 명령어: 대결 중 신고된 문제 보기·정리
//   npm run reported               → 신고된 문제 목록 (많이 신고된 것부터)
//   npm run reported -- remove 12  → 12번 문제를 창고에서 빼서 탈락함으로 (틀린 문제가 맞을 때)
//   npm run reported -- keep 12    → 12번 신고를 지움 (문제가 멀쩡할 때, 다시 대결에 나옴)
//   npm run reported -- check      → 신고가 기준만큼 쌓인 문제를 Gemini로 자동 점검 (서버가 하는 것과 같음)
import { config } from '../config.js';
import { openDb } from '../db/index.js';
import { reportedQuestions, clearReports, demoteQuestion } from '../db/questionStore.js';
import { REPORT_CHECK_AT } from '../game/rules.js';
import { createGeminiClient } from '../factory/geminiClient.js';
import { checkReported } from '../factory/reportCheck.js';
import { LETTERS } from './format.js';

const [action, idArg] = process.argv.slice(2);
const db = openDb(config.dbPath);

function findReported(id) {
  return reportedQuestions(db).find((q) => q.id === id);
}

if (action === 'check') {
  if (!config.apiKey || !config.checkModel) {
    console.log('⛔ .env 에 GEMINI_API_KEY 와 GEMINI_CHECK_MODEL(또는 GEMINI_MODEL)이 있어야 점검할 수 있습니다.');
    process.exitCode = 1;
  } else {
    const client = await createGeminiClient({ apiKey: config.apiKey, model: config.checkModel, intervalMs: config.callIntervalMs });
    const s = await checkReported({ db, client });
    if (!s.total) console.log(`점검할 문제가 없습니다 (신고 ${REPORT_CHECK_AT}번 이상 쌓인 문제 없음).`);
    else console.log(`\n신고 초기화 ${s.cleared + s.relabeled}개 · 창고에서 뺌 ${s.removed}개${s.stoppedReason ? ' · 점검 못 함(다음에 다시)' : ''}`);
  }
} else if (action === 'remove' || action === 'keep') {
  const id = Number.parseInt(idArg ?? '', 10);
  const q = Number.isInteger(id) ? findReported(id) : null;
  if (!q) {
    console.log(`⛔ 신고된 문제 중에 #${idArg ?? '?'} 가 없습니다. npm run reported 로 번호를 확인하세요.`);
    process.exitCode = 1;
  } else if (action === 'remove') {
    demoteQuestion(db, q, 'human_check', [{ code: '신고', detail: `대결 중 신고 ${q.report_count}번, 사람 확인 후 삭제 (창고 #${q.id}에서 옮김)` }]);
    console.log(`🗑️ #${q.id} 를 창고에서 빼서 탈락함으로 옮겼습니다. (npm run rejected 로 확인)`);
  } else {
    clearReports(db, q.id);
    console.log(`✅ #${q.id} 의 신고를 지웠습니다. 다음 판부터 다시 나올 수 있습니다.`);
  }
} else {
  const list = reportedQuestions(db);
  if (!list.length) console.log('🚩 신고된 문제가 없습니다.');
  else {
    const hidden = list.filter((q) => q.report_count >= REPORT_CHECK_AT).length;
    console.log(`🚩 신고된 문제 ${list.length}개 (신고 ${REPORT_CHECK_AT}번 이상이라 점검을 기다리며 대결에서 빠진 문제 ${hidden}개)`);
    for (const q of list) {
      const tag = q.report_count >= REPORT_CHECK_AT ? '점검 대기 · 대결에서 빠짐' : '아직 출제됨';
      console.log(`\n[#${q.id}] 신고 ${q.report_count}번 · ${tag} · ${q.difficulty} · ${q.category} · 출제 ${q.model ?? '?'} → 채점 ${q.checked_by ?? '?'}`);
      console.log(`Q. ${q.question}`);
      q.choices.forEach((c, i) => console.log(`   ${LETTERS[i]} ${c}${i === q.answer_index ? '   ← 정답' : ''}`));
      console.log(`   💡 ${q.explanation}`);
    }
    console.log('\n틀린 문제면:   npm run reported -- remove <번호>');
    console.log('멀쩡한 문제면: npm run reported -- keep <번호>');
    console.log(`Gemini로 점검:  npm run reported -- check   (신고 ${REPORT_CHECK_AT}번 이상인 것)`);
  }
}
db.close();
