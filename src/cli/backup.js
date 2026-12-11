// 명령어: 문제 창고 백업   npm run backup
// 창고를 backup/quiz-store.json 글자 파일로 꺼낸다. 이 파일을 커밋해서 GitHub(비공개)에 올려 두면 안전하다.
import fs from 'node:fs';
import path from 'node:path';
import { config, ROOT } from '../config.js';
import { openDb } from '../db/index.js';
import { exportStore } from '../db/backup.js';

const out = path.join(ROOT, 'backup', 'quiz-store.json');
const db = openDb(config.dbPath);
const data = exportStore(db);
db.close();
fs.mkdirSync(path.dirname(out), { recursive: true });
const text = `${JSON.stringify(data, null, 2)}\n`;
const before = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null;
fs.writeFileSync(out, text);
console.log(`💾 창고 백업: 문제 ${data.counts.questions}개 · 탈락 ${data.counts.rejected}개 → backup/quiz-store.json`);
console.log(before === text ? '   (지난 백업과 똑같습니다)' : '   GitHub에도 남기려면 이 파일을 커밋해서 올리세요.');
