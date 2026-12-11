// 명령어: 난이도만 안 맞아 탈락한 문제 되살리기 (Gemini 호출 없음)
//   npm run rescue           → 무엇을 어느 난이도로 옮길지 보여주기만
//   npm run rescue -- apply  → 실제로 창고에 옮김
import { config } from '../config.js';
import { openDb } from '../db/index.js';
import { rescueDifficultyRejects } from '../factory/rescue.js';

const apply = process.argv[2] === 'apply';
const db = openDb(config.dbPath);
console.log(`🛟 난이도만 안 맞아 탈락한 문제 ${apply ? '되살리기' : '미리 보기 (아직 옮기지 않음)'}\n`);
const s = rescueDifficultyRejects({ db, apply });
const by = {};
for (const m of s.moved) by[`${m.from}→${m.to}`] = (by[`${m.from}→${m.to}`] ?? 0) + 1;
console.log('\n──────── 결과 ────────');
console.log(`후보 ${s.total}개 중 ${apply ? '옮김' : '옮길 수 있음'}: ${s.moved.length}개 ${Object.entries(by).map(([k, n]) => `(${k} ${n})`).join(' ')}`);
const sk = s.skipped;
if (sk.unclear + sk.codeCheck + sk.duplicate > 0)
  console.log(`그대로 둠: 난이도 판단 애매 ${sk.unclear} · 코드 검사 ${sk.codeCheck} · 창고와 겹침 ${sk.duplicate}`);
if (!apply && s.moved.length) console.log('\n실제로 옮기려면: npm run rescue -- apply');
if (apply && s.moved.length) console.log('\n옮긴 문제는 나중에 npm run review 로 지금 채점 모델이 한 번 더 확인합니다.');
db.close();
