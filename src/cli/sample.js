// 명령어: 샘플 보기 (품질 검사용)
//   npm run sample            → 난이도별 3개씩
//   npm run sample -- 5       → 난이도별 5개씩
//   npm run sample -- hard 10 → hard만 10개
import { config } from '../config.js';
import { openDb } from '../db/index.js';
import { countByDifficulty, sampleQuestions } from '../db/questionStore.js';
import { DIFFICULTIES } from '../quiz/rules.js';
import { LETTERS } from './format.js';

const args = process.argv.slice(2);
let only = null;
if (args[0] && DIFFICULTIES.includes(args[0].toLowerCase())) only = args.shift().toLowerCase();
const per = Math.min(Math.max(Number.parseInt(args[0] ?? '3', 10) || 3, 1), 50);

const db = openDb(config.dbPath);
for (const d of only ? [only] : DIFFICULTIES) {
  const total = countByDifficulty(db, d);
  const list = sampleQuestions(db, d, per);
  console.log(`\n━━━━━━━━ ${d} (저장 ${total}개 중 무작위 ${list.length}개) ━━━━━━━━`);
  if (list.length === 0) console.log('  (아직 저장된 문제가 없습니다)');
  for (const q of list) {
    console.log(`\n[#${q.id}] ${q.category} · ${q.created_at} · 출제 ${q.model ?? '?'} → 채점 ${q.checked_by ?? '?'}${q.used ? ' · 사용됨' : ''}`);
    console.log(`Q. ${q.question}`);
    q.choices.forEach((c, i) => console.log(`   ${LETTERS[i]} ${c}${i === q.answer_index ? '   ← 정답' : ''}`));
    console.log(`   💡 ${q.explanation}`);
  }
}
db.close();
