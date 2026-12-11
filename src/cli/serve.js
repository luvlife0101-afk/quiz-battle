// 명령어: 대결 서버 켜기   npm run serve
// 켠 뒤 브라우저에서 http://localhost:3000 을 열면 됩니다. 끌 때는 Ctrl+C.
import fs from 'node:fs';
import path from 'node:path';
import { networkInterfaces } from 'node:os';
import { config, ROOT } from '../config.js';
import { openDb } from '../db/index.js';
import { seedIfEmpty } from '../db/backup.js';
import { countQuestions } from '../game/questionPicker.js';
import { QUESTIONS_PER_GAME } from '../game/rules.js';
import { createGameServer } from '../server/gameServer.js';
import { ReportChecker } from '../server/reportChecker.js';
import { createGeminiClient } from '../factory/geminiClient.js';
import { REPORT_CHECK_AT } from '../game/rules.js';

const port = Number.parseInt(process.env.PORT ?? '3000', 10) || 3000;
const host = process.env.HOST || undefined; // 컨테이너(noltr)에서는 0.0.0.0
const db = openDb(config.dbPath);
// 새 서버라 창고가 비어 있으면 backup/quiz-store.json 으로 채운다
const backupFile = path.join(ROOT, 'backup', 'quiz-store.json');
const seeded = seedIfEmpty(db, () => JSON.parse(fs.readFileSync(backupFile, 'utf8')));
if (seeded) console.log(`💾 빈 창고를 백업 파일로 채웠습니다 (문제 ${seeded}개)`);
const n = countQuestions(db);
if (n === 0) {
  console.log('⛔ 창고에 문제가 없습니다. 먼저 npm run make -- easy 10 처럼 문제를 만드세요.');
  process.exit(1);
}

// 신고 자동 점검: Gemini 키와 채점 모델이 있을 때만 (없으면 신고 쌓인 문제는 대결에서 빠진 채로)
let reportChecker = null;
if (config.apiKey && config.checkModel) {
  reportChecker = new ReportChecker({
    db,
    makeClient: () => createGeminiClient({ apiKey: config.apiKey, model: config.checkModel, intervalMs: config.callIntervalMs }),
  });
}
const server = createGameServer({ db, reportChecker });
server.httpServer.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.log(`⛔ ${port}번 포트를 이미 다른 프로그램이 쓰고 있습니다. 이미 서버가 켜져 있는지 확인하세요.`);
  else console.log(`⛔ 서버 오류: ${e.message}`);
  process.exit(1);
});
await server.listen(port, host);

// 같은 와이파이의 휴대폰에서 접속할 주소
const lan = Object.values(networkInterfaces())
  .flat()
  .filter((i) => i && i.family === 'IPv4' && !i.internal)
  .map((i) => `http://${i.address}:${port}`);

console.log(`🎮 퀴즈 대결 서버가 켜졌습니다 (창고 문제 ${n}개, 한 판 ${QUESTIONS_PER_GAME}문제)`);
console.log(`   이 컴퓨터에서:  http://localhost:${port}`);
if (lan.length) console.log(`   같은 와이파이:  ${lan.join('  ')}`);
console.log(reportChecker
  ? `   🔎 신고 ${REPORT_CHECK_AT}번 쌓인 문제는 ${config.checkModel}로 자동 점검합니다`
  : `   ⏸️ Gemini 키가 없어 신고 자동 점검은 꺼져 있습니다 (신고 ${REPORT_CHECK_AT}번 쌓인 문제는 대결에서 빠짐)`);
console.log('   끄려면 이 창에서 Ctrl+C');
reportChecker?.start();

// Ctrl+C(SIGINT) 또는 컨테이너·서비스 종료(SIGTERM) 때 깔끔하게 끈다
const shutdown = async () => {
  console.log('\n👋 서버를 끕니다.');
  reportChecker?.stop();
  await server.close();
  db.close();
  process.exit(0);
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
