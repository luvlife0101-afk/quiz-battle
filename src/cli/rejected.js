// 명령어: 탈락 문제 보기   npm run rejected  (기본 10개)   npm run rejected -- 20
import { config } from '../config.js';
import { openDb } from '../db/index.js';
import { recentRejected } from '../db/questionStore.js';
import { STAGE_LABEL } from '../factory/pipeline.js';
import { LETTERS } from './format.js';

const n = Math.min(Math.max(Number.parseInt(process.argv[2] ?? '10', 10) || 10, 1), 100);
const db = openDb(config.dbPath);
const list = recentRejected(db, n);
db.close();

console.log(`🗑️ 최근 탈락 문제 ${list.length}개 (최신순)`);
if (list.length === 0) console.log('  (탈락한 문제가 없습니다)');
for (const r of list) {
  console.log(`\n[탈락 #${r.id}] ${r.created_at} · ${r.difficulty ?? '?'} · ${r.category ?? '?'}`);
  console.log(`  단계: ${STAGE_LABEL[r.stage] ?? r.stage}   대표 이유: ${r.reason_code}`);
  console.log(`  자세히: ${r.reason_detail}`);
  console.log(`  Q. ${r.question ?? '(질문 없음)'}`);
  const q = r.raw;
  if (q && Array.isArray(q.choices)) {
    q.choices.forEach((c, i) => console.log(`     ${LETTERS[i] ?? `${i + 1})`} ${c}${i === q.answer_index ? '   ← 출제 정답' : ''}`));
  }
  if (q?.explanation) console.log(`     💡 ${q.explanation}`);
}
