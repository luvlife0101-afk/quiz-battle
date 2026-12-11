// 명령어: 문제 창고 복원   npm run restore            → backup/quiz-store.json 을 창고로
//                         npm run restore -- 파일경로
// 창고가 비어 있을 때만 넣는다 (지금 창고를 덮어쓰는 사고를 막기 위해).
// 이미 창고 파일이 있으면, 그 파일을 다른 곳으로 옮겨 두고(지우지 말고) 다시 실행하세요.
import fs from 'node:fs';
import path from 'node:path';
import { config, ROOT } from '../config.js';
import { openDb } from '../db/index.js';
import { importStore } from '../db/backup.js';

const file = path.resolve(ROOT, process.argv[2] ?? path.join('backup', 'quiz-store.json'));
if (!fs.existsSync(file)) {
  console.log(`⛔ 백업 파일이 없습니다: ${file}`);
  process.exit(1);
}
let data;
try {
  data = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch {
  console.log('⛔ 백업 파일을 읽을 수 없습니다 (JSON 형식이 아님).');
  process.exit(1);
}
const db = openDb(config.dbPath);
const res = importStore(db, data);
db.close();
if (res.error) {
  console.log(`⛔ ${res.error}`);
  process.exitCode = 1;
} else {
  console.log(`✅ 복원 완료: 문제 ${res.questions}개 · 탈락 ${res.rejected}개 → ${config.dbPath}`);
}
