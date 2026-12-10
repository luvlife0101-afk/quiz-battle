// 명령어: 창고 현황   npm run stats
import { config } from '../config.js';
import { openDb } from '../db/index.js';
import { getStats, RECHECK_REASON_CODES } from '../db/questionStore.js';
import { CATEGORIES, DIFFICULTIES } from '../quiz/rules.js';
import { STAGE_LABEL } from '../factory/pipeline.js';
import { pad, padLeft } from './format.js';

const db = openDb(config.dbPath);
const s = getStats(db);
db.close();

console.log('📦 창고 현황\n');
console.log(`${pad('난이도', 10)}${padLeft('저장', 6)}${padLeft('미사용', 8)}   분야별`);
let total = 0;
let unused = 0;
for (const d of DIFFICULTIES) {
  const row = s.byDifficulty.find((r) => r.difficulty === d) ?? { total: 0, unused: 0 };
  total += row.total;
  unused += row.unused ?? 0;
  const cats = CATEGORIES.map((c) => {
    const n = s.byCategory.find((r) => r.difficulty === d && r.category === c)?.n ?? 0;
    return `${c} ${n}`;
  }).join(' · ');
  console.log(`${pad(d, 10)}${padLeft(row.total, 6)}${padLeft(row.unused ?? 0, 8)}   ${cats}`);
}
console.log(`${pad('합계', 10)}${padLeft(total, 6)}${padLeft(unused, 8)}`);

if (s.byModel.length) {
  console.log('\n🤖 모델별 (출제 → 채점)');
  for (const r of s.byModel) console.log(`    ${r.model} → ${r.checked_by}: ${r.n}개`);
}

if (s.reported > 0) console.log(`\n🚩 대결 중 신고된 문제 ${s.reported}개 → npm run reported 로 확인`);

console.log(`\n❌ 탈락: 총 ${s.rejectedTotal}개`);
if (s.rejectedTotal > 0) {
  console.log('  단계별: ' + s.rejectedByStage.map((r) => `${STAGE_LABEL[r.stage] ?? r.stage} ${r.n}`).join(' / '));
  console.log('  이유별:');
  for (const r of s.rejectedByReason) {
    console.log(`    ${pad(r.reason_code, 22)}${padLeft(r.n, 4)}개   (${STAGE_LABEL[r.stage] ?? r.stage})`);
  }
  const waiting = s.rejectedByReason
    .filter((r) => RECHECK_REASON_CODES.includes(r.reason_code))
    .reduce((a, r) => a + r.n, 0);
  if (waiting > 0) console.log(`\n⏸️ 채점을 못 받은 문제 ${waiting}개 → npm run recheck 로 다시 채점할 수 있습니다.`);
}
