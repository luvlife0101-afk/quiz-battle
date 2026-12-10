// 명령어: 대결 서버 켜기   npm run serve
// 켠 뒤 브라우저에서 http://localhost:3000 을 열면 됩니다. 끌 때는 Ctrl+C.
import { networkInterfaces } from 'node:os';
import { config } from '../config.js';
import { openDb } from '../db/index.js';
import { countQuestions } from '../game/questionPicker.js';
import { QUESTIONS_PER_GAME } from '../game/rules.js';
import { createGameServer } from '../server/gameServer.js';

const port = Number.parseInt(process.env.PORT ?? '3000', 10) || 3000;
const db = openDb(config.dbPath);
const n = countQuestions(db);
if (n === 0) {
  console.log('⛔ 창고에 문제가 없습니다. 먼저 npm run make -- easy 10 처럼 문제를 만드세요.');
  process.exit(1);
}

const server = createGameServer({ db });
server.httpServer.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.log(`⛔ ${port}번 포트를 이미 다른 프로그램이 쓰고 있습니다. 이미 서버가 켜져 있는지 확인하세요.`);
  else console.log(`⛔ 서버 오류: ${e.message}`);
  process.exit(1);
});
await server.listen(port);

// 같은 와이파이의 휴대폰에서 접속할 주소
const lan = Object.values(networkInterfaces())
  .flat()
  .filter((i) => i && i.family === 'IPv4' && !i.internal)
  .map((i) => `http://${i.address}:${port}`);

console.log(`🎮 퀴즈 대결 서버가 켜졌습니다 (창고 문제 ${n}개, 한 판 ${QUESTIONS_PER_GAME}문제)`);
console.log(`   이 컴퓨터에서:  http://localhost:${port}`);
if (lan.length) console.log(`   같은 와이파이:  ${lan.join('  ')}`);
console.log('   끄려면 이 창에서 Ctrl+C');

process.once('SIGINT', async () => {
  console.log('\n👋 서버를 끕니다.');
  await server.close();
  db.close();
  process.exit(0);
});
