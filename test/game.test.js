// 2단계 대결판 자동 테스트 (Gemini 키 불필요, 실제 창고 파일은 건드리지 않음 — 메모리 창고 사용)
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { openDb } from '../src/db/index.js';
import { insertQuestion, reportQuestion, reportedQuestions, clearReports } from '../src/db/questionStore.js';
import { prepareCandidate } from '../src/factory/codeCheck.js';
import { scoreFor, cleanNickname, QUESTIONS_PER_GAME, REPORT_CHECK_AT } from '../src/game/rules.js';
import { pickQuestions } from '../src/game/questionPicker.js';
import { Room } from '../src/game/room.js';
import { RoomManager } from '../src/game/roomManager.js';
import { createGameServer } from '../src/server/gameServer.js';
import { RateLimiter, clientKey } from '../src/server/rateLimit.js';
import { ReportChecker } from '../src/server/reportChecker.js';

// ───── 도우미 ─────
function fakeClock() {
  let t = 0;
  let next = 1;
  const timers = new Map();
  return {
    now: () => t,
    setTimeout: (fn, ms) => (timers.set(next, { at: t + ms, fn }), next++),
    clearTimeout: (id) => timers.delete(id),
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        t = due[1].at;
        due[1].fn();
      }
      t = end;
    },
  };
}

const Q = (i, difficulty = 'easy', answer_index = 0) => ({
  id: i,
  question: `테스트 문제 ${i}번`,
  choices: ['가', '나', '다', '라'],
  answer_index,
  explanation: `해설 ${i}`,
  difficulty,
  category: '과학',
});

const TIMING = { countdownMs: 3000, questionMs: 10000, revealMs: 5000 };

function makeRoom(questions = [Q(1), Q(2)]) {
  const clock = fakeClock();
  const events = [];
  const room = new Room({
    code: '1234',
    getQuestions: () => questions,
    broadcast: (e, d) => events.push([e, d]),
    timing: TIMING,
    clock,
  });
  const last = (name) => events.filter(([e]) => e === name).at(-1)?.[1];
  return { room, clock, events, last };
}

function fillDb(db, perDifficulty = { easy: 4, normal: 5, hard: 4 }, category = '과학') {
  let n = db.prepare('SELECT COUNT(*) AS n FROM questions').get().n;
  for (const [difficulty, count] of Object.entries(perDifficulty)) {
    for (let i = 0; i < count; i++) {
      n++;
      const q = {
        question: `${difficulty} 창고 문제 ${n}번은 무엇일까요?`,
        choices: [`정답${n}`, `오답${n}가`, `오답${n}나`, `오답${n}다`],
        answer_index: 0,
        explanation: `테스트 해설 ${n}`,
        difficulty,
        category,
      };
      insertQuestion(db, prepareCandidate(q), 'test', 'test');
    }
  }
}

// ───── 규칙 ─────
describe('대결 규칙', () => {
  test('점수: 맞히면 500~1000점, 빠를수록 높음, 틀리면 0점', () => {
    assert.equal(scoreFor(true, 0, 10000), 1000);
    assert.equal(scoreFor(true, 5000, 10000), 750);
    assert.equal(scoreFor(true, 10000, 10000), 500);
    assert.equal(scoreFor(true, 99999, 10000), 500);
    assert.equal(scoreFor(false, 0, 10000), 0);
  });

  test('닉네임: 공백 정리, 빈 값·너무 긴 값 거부', () => {
    assert.equal(cleanNickname('  개  붕이 ').nick, '개 붕이');
    assert.ok(cleanNickname('   ').error);
    assert.ok(cleanNickname('가'.repeat(11)).error);
    assert.equal(cleanNickname('가'.repeat(10)).nick.length, 10);
  });
});

describe('닉네임 금지어', () => {
  const blocked = (n) => !!cleanNickname(n).error;
  test('욕설·성적인 말·비하 표현은 거부 (안내 문구 포함)', () => {
    for (const n of ['씨발', '개새끼', '병신123', '섹스왕', '야동러', '한남충', 'fuck', 'BITCH', '김씨발놈']) {
      assert.ok(blocked(n), `${n} 은(는) 막혀야 함`);
    }
    assert.match(cleanNickname('병신').error, /사용할 수 없는 말/);
  });

  test('띄어쓰기·숫자·기호·초성·숫자 바꿔쓰기로 피해 가도 거부', () => {
    for (const n of ['시 발', '시1발', '씨.발', 'ㅅㅂ', 'ㅅ1ㅂ', 'ㅄ', 'f.u.c.k', 'F U C K', 's3x', 'sh1t', 'ㅗㅗ', '凸']) {
      assert.ok(blocked(n), `${n} 은(는) 막혀야 함`);
    }
  });

  test('평범한 닉네임과 금지어를 품은 멀쩡한 말은 통과', () => {
    for (const n of ['개붕이', '철수', '영희', '퀴즈왕', 'Claude', '시바견러버', '젖소', '야스오장인', 'grape', '김치찌개', '개구리', '18번']) {
      assert.equal(blocked(n), false, `${n} 은(는) 통과해야 함`);
    }
  });

  test('방 입장 때도 적용', () => {
    const { room } = makeRoom();
    assert.match(room.addPlayer('a', '씨 발').error, /사용할 수 없는 말/);
    assert.equal(room.players.size, 0);
  });
});

describe('문제 고르기', () => {
  test('쉬움 3 · 보통 4 · 어려움 3 순서로 10문제, 겹치지 않음, 나온 횟수 기록', () => {
    const db = openDb(':memory:');
    fillDb(db);
    const qs = pickQuestions(db);
    assert.equal(qs.length, QUESTIONS_PER_GAME);
    assert.deepEqual(qs.map((q) => q.difficulty).join(','), 'easy,easy,easy,normal,normal,normal,normal,hard,hard,hard');
    assert.equal(new Set(qs.map((q) => q.id)).size, 10);
    assert.equal(db.prepare('SELECT SUM(used) n FROM questions').get().n, 10);
  });

  test('덜 나온 문제부터 고름 (두 판째엔 첫 판에 안 나온 문제가 먼저)', () => {
    const db = openDb(':memory:');
    fillDb(db);
    const first = new Set(pickQuestions(db).map((q) => q.id));
    const second = pickQuestions(db);
    const fresh = second.filter((q) => !first.has(q.id)).length;
    assert.equal(fresh, 3); // 남은 새 문제 3개(쉬움1·보통1·어려움1)가 모두 들어감
  });

  test('어떤 난이도가 모자라면 다른 난이도로 채움', () => {
    const db = openDb(':memory:');
    fillDb(db, { easy: 12, normal: 0, hard: 1 });
    const qs = pickQuestions(db);
    assert.equal(qs.length, 10);
    assert.equal(qs.filter((q) => q.difficulty === 'hard').length, 1);
  });

  test('분야를 고르면 그 분야에서만, 쉬운 것부터', () => {
    const db = openDb(':memory:');
    fillDb(db, { easy: 4, normal: 5, hard: 4 }, '역사');
    fillDb(db, { easy: 4, normal: 5, hard: 4 }, '과학');
    const qs = pickQuestions(db, undefined, '역사');
    assert.equal(qs.length, 10);
    assert.ok(qs.every((q) => q.category === '역사'));
    assert.deepEqual(qs.map((q) => q.difficulty), ['easy', 'easy', 'easy', 'normal', 'normal', 'normal', 'normal', 'hard', 'hard', 'hard']);
    // 랜덤(null)은 분야 구분 없이
    assert.equal(pickQuestions(db, undefined, null).length, 10);
  });

  test('고른 분야가 모자라면 같은 분야 다른 난이도 → 그래도 모자라면 다른 분야로 채움', () => {
    const db = openDb(':memory:');
    fillDb(db, { easy: 6, normal: 1, hard: 0 }, '스포츠'); // 스포츠 7문제뿐
    fillDb(db, { easy: 5, normal: 5, hard: 5 }, '지리');
    const qs = pickQuestions(db, undefined, '스포츠');
    assert.equal(qs.length, 10);
    assert.equal(new Set(qs.map((q) => q.id)).size, 10);
    assert.equal(qs.filter((q) => q.category === '스포츠').length, 7);
    const order = { easy: 0, normal: 1, hard: 2 };
    assert.ok(qs.every((q, i) => i === 0 || order[qs[i - 1].difficulty] <= order[q.difficulty]), '쉬운 것부터');
  });
});

// ───── 방 진행 ─────
describe('대결 방 진행', () => {
  test('입장 규칙: 같은 닉네임 거부, 4명 초과 거부, 첫 사람이 방장', () => {
    const { room } = makeRoom();
    assert.ok(room.addPlayer('a', '철수').ok);
    assert.match(room.addPlayer('b', '철수').error, /같은 닉네임/);
    room.addPlayer('b', '영희');
    room.addPlayer('c', '민수');
    room.addPlayer('d', '지수');
    assert.match(room.addPlayer('e', '오번').error, /꽉 찼/);
    assert.equal(room.hostId, 'a');
  });

  test('시작 규칙: 방장만, 2명 이상일 때만', () => {
    const { room } = makeRoom();
    room.addPlayer('a', '철수');
    assert.match(room.start('a').error, /2명 이상/);
    room.addPlayer('b', '영희');
    assert.match(room.start('b').error, /방장만/);
    assert.ok(room.start('a').ok);
    assert.match(room.addPlayer('c', '늦은사람').error, /진행 중/);
  });

  test('문제를 낼 때는 정답을 보내지 않고, 공개 때 점수 계산', () => {
    const { room, clock, last } = makeRoom([Q(1, 'easy', 2)]);
    room.addPlayer('a', '철수');
    room.addPlayer('b', '영희');
    room.start('a');
    clock.advance(3000);
    const q = last('question');
    assert.equal(q.question, '테스트 문제 1번');
    assert.equal('answer_index' in q, false);
    assert.equal('explanation' in q, false);
    clock.advance(2000);
    assert.ok(room.answer('a', 2).ok); // 2초 만에 정답 → 900점
    assert.match(room.answer('a', 1).error, /이미/);
    assert.equal(last('reveal'), undefined); // 아직 한 명 남음
    clock.advance(3000);
    room.answer('b', 0); // 오답
    const r = last('reveal'); // 둘 다 골라서 바로 공개
    assert.equal(r.answerIndex, 2);
    assert.deepEqual(r.results.map((x) => [x.nick, x.correct, x.gain]), [['철수', true, 900], ['영희', false, 0]]);
    assert.deepEqual(r.results.map((x) => x.ms), [2000, 5000]); // 몇 초 만에 골랐는지 모두에게 공개
  });

  test('시간이 다 되면 안 고른 사람은 0점으로 공개 → 다음 문제 → 끝나면 순위', () => {
    const { room, clock, last, events } = makeRoom([Q(1), Q(2)]);
    room.addPlayer('a', '철수');
    room.addPlayer('b', '영희');
    room.start('a');
    clock.advance(3000);
    room.answer('b', 0); // 영희 0초 정답 1000점, 철수는 안 고름
    clock.advance(10000);
    assert.deepEqual(last('reveal').results.map((x) => x.gain), [0, 1000]);
    assert.deepEqual(last('reveal').results.map((x) => x.ms), [null, 0]); // 안 고른 사람은 시간 없음
    clock.advance(5000);
    assert.equal(last('question').index, 1);
    room.answer('a', 0);
    room.answer('b', 0); // 둘 다 0초 정답
    clock.advance(5000);
    const over = last('game_over');
    assert.deepEqual(over.standings.map((s) => [s.nick, s.score, s.rank]), [['영희', 2000, 1], ['철수', 1000, 2]]);
    assert.equal(room.phase, 'finished');
    assert.equal(events.filter(([e]) => e === 'question').length, 2);
  });

  test('같은 점수는 같은 등수', () => {
    const { room, clock, last } = makeRoom([Q(1)]);
    room.addPlayer('a', '철수');
    room.addPlayer('b', '영희');
    room.start('a');
    clock.advance(3000);
    room.answer('a', 0);
    room.answer('b', 0);
    clock.advance(5000);
    assert.deepEqual(last('game_over').standings.map((s) => s.rank), [1, 1]);
  });

  test('한 판 더: 끝난 뒤 방장이 다시 시작하면 점수 0부터', () => {
    const { room, clock, last } = makeRoom([Q(1)]);
    room.addPlayer('a', '철수');
    room.addPlayer('b', '영희');
    room.start('a');
    clock.advance(3000);
    room.answer('a', 0);
    room.answer('b', 1);
    clock.advance(5000);
    assert.equal(room.phase, 'finished');
    assert.ok(room.start('a').ok);
    assert.ok(last('room').players.every((p) => p.score === 0));
  });

  test('나가기: 방장이 나가면 다음 사람이 방장, 남은 사람이 다 골랐으면 바로 공개, 다 나가면 방 정리', () => {
    const { room, clock, last } = makeRoom([Q(1), Q(2)]);
    room.addPlayer('a', '철수');
    room.addPlayer('b', '영희');
    room.addPlayer('c', '민수');
    room.start('a');
    clock.advance(3000);
    room.answer('b', 0);
    room.answer('c', 0);
    assert.equal(room.removePlayer('a'), false); // 안 고른 철수가 나감 → 바로 공개
    assert.equal(room.hostId, 'b');
    assert.equal(last('reveal').results.length, 2);
    room.removePlayer('b');
    assert.equal(room.removePlayer('c'), true);
    assert.equal(room.phase, 'closed');
    clock.advance(60000); // 남은 타이머가 없어야 함
    assert.equal(last('question').index, 0);
  });

  test('이상한 보기 번호는 거부', () => {
    const { room, clock } = makeRoom();
    room.addPlayer('a', '철수');
    room.addPlayer('b', '영희');
    assert.match(room.answer('a', 0).error, /지금은/);
    room.start('a');
    clock.advance(3000);
    for (const bad of [-1, 4, 1.5, '1', null]) assert.match(room.answer('a', bad).error, /올바르지/);
  });
});

describe('방 번호 관리', () => {
  test('4자리 번호, 겹치지 않음, 없는 번호는 안내, 빈 방은 지움', () => {
    let i = 0;
    const seq = [0.1, 0.1, 0.2]; // 두 번째 방은 첫 번호와 겹쳐서 다시 뽑음
    const m = new RoomManager({
      makeRoomDeps: () => ({ getQuestions: () => [], broadcast: () => {}, timing: TIMING, clock: fakeClock() }),
      random: () => seq[i++ % seq.length],
    });
    const a = m.create('p1', '철수');
    const b = m.create('p2', '영희');
    assert.match(a.code, /^\d{4}$/);
    assert.notEqual(a.code, b.code);
    assert.match(m.join('p3', '0000', '민수').error, /없습니다/);
    assert.ok(m.join('p3', a.code, '민수').ok);
    m.leave('p1');
    m.leave('p3');
    assert.equal(m.rooms.has(a.code), false);
    assert.equal(m.rooms.size, 1);
  });
});

describe('서버 보호', () => {
  const deps = () => ({ getQuestions: () => [], broadcast: () => {}, timing: TIMING, clock: fakeClock() });

  test('방이 상한에 닿으면 예외 대신 안내 (서버가 꺼지지 않음), 혼자 있던 방을 바꾸는 건 허용', () => {
    const m = new RoomManager({ makeRoomDeps: deps, maxRooms: 3 });
    for (const s of ['a', 'b', 'c']) assert.ok(m.create(s, '사람').ok);
    assert.match(m.create('d', '사람').error, /너무 많아요/);
    assert.equal(m.rooms.size, 3);
    assert.ok(m.create('a', '사람').ok); // a가 혼자 있던 방은 없어지니 새로 만들 수 있음
    assert.equal(m.rooms.size, 3);
  });

  test('방 번호 9000개가 다 차도 예외 없이 null', () => {
    const m = new RoomManager({ makeRoomDeps: deps, maxRooms: 99999 });
    assert.equal(m.maxRooms, 9000);
    for (let n = 1000; n <= 9999; n++) m.rooms.set(String(n), {});
    assert.equal(m.newCode(), null);
    m.rooms.delete('5555');
    assert.equal(m.newCode(), '5555'); // 무작위로 못 찾아도 차례로 찾음
    assert.ok(m.create('y', '사람').ok); // 마지막 번호로 방이 만들어짐
    assert.match(m.create('z', '사람').error, /너무 많아요/); // 이제 꽉 참
  });

  test('1분에 정해진 수까지만 허락, 시간이 지나면 다시 허락, 곳마다 따로 셈', () => {
    let t = 0;
    const lim = new RateLimiter({ max: 2, windowMs: 60000, now: () => t });
    assert.ok(lim.allow('1.1.1.1'));
    assert.ok(lim.allow('1.1.1.1'));
    assert.equal(lim.allow('1.1.1.1'), false);
    assert.ok(lim.allow('2.2.2.2'));
    t = 60001;
    assert.ok(lim.allow('1.1.1.1'));
  });

  test('접속한 곳: 프록시를 믿을 때만 X-Forwarded-For 맨 뒤 주소', () => {
    const sock = { handshake: { address: '10.0.0.1', headers: { 'x-forwarded-for': '9.9.9.9, 203.0.113.7' } } };
    assert.equal(clientKey(sock, true), '203.0.113.7'); // 맨 앞(9.9.9.9)은 접속자가 꾸밀 수 있어 안 씀
    assert.equal(clientKey(sock, false), '10.0.0.1');
    assert.equal(clientKey({ handshake: { address: '10.0.0.2', headers: {} } }, true), '10.0.0.2');
  });
});

describe('신고 자동 점검기', () => {
  test('요청이 겹치면 한 번 더만 돌고, 클라이언트는 한 번만 만듦', async () => {
    let runs = 0;
    let made = 0;
    let release;
    const gate = new Promise((r) => (release = r));
    const checker = new ReportChecker({
      db: null,
      makeClient: async () => (made++, {}),
      log: () => {},
      sweepMs: 0,
      check: async () => {
        runs++;
        if (runs === 1) await gate;
      },
    });
    const first = checker.request();
    checker.request();
    checker.request(); // 점검 중 여러 번 요청 → 끝난 뒤 한 번만 더
    release();
    await first;
    await checker.running;
    assert.equal(runs, 2);
    assert.equal(made, 1);
  });

  test('Gemini 부품·키 문제로 클라이언트를 못 만들면 꺼지고 더 시도 안 함', async () => {
    const logs = [];
    let tries = 0;
    const checker = new ReportChecker({
      db: null,
      makeClient: async () => {
        tries++;
        throw new Error("Cannot find package '@google/genai'");
      },
      log: (m) => logs.push(m),
      sweepMs: 0,
      check: async () => {},
    });
    await checker.request();
    await checker.request();
    assert.equal(tries, 1);
    assert.ok(checker.disabled);
    assert.match(logs[0], /자동 점검을 켜지 못했습니다/);
  });

  test('서버: 신고가 기준에 닿을 때 점검 요청', async () => {
    const db = openDb(':memory:');
    fillDb(db);
    let requests = 0;
    const server = createGameServer({ db, log: () => {}, reportChecker: { request: () => requests++ } });
    try {
      const target = db.prepare('SELECT id FROM questions LIMIT 1').get().id;
      db.prepare('UPDATE questions SET report_count = ? WHERE id = ?').run(REPORT_CHECK_AT - 2, target);
      const deps = server.manager.makeRoomDeps('1234');
      deps.onReport(target); // 기준 - 1
      assert.equal(requests, 0);
      deps.onReport(target); // 기준 도달
      assert.equal(requests, 1);
    } finally {
      await server.close();
      db.close();
    }
  });
});

describe('분야 고르기', () => {
  test('방장만, 게임 중이 아닐 때만 바꿈. 없는 분야는 랜덤. 시작할 때 분야로 문제를 받음', () => {
    const asked = [];
    const clock = fakeClock();
    const room = new Room({
      code: '1234',
      getQuestions: (category) => (asked.push(category), [Q(1), Q(2)]),
      broadcast: () => {},
      timing: TIMING,
      clock,
    });
    room.addPlayer('a', '철수');
    room.addPlayer('b', '영희');
    assert.equal(room.publicState().category, null);
    assert.match(room.setCategory('b', '역사').error, /방장만/);
    assert.ok(room.setCategory('a', '역사').ok);
    assert.equal(room.publicState().category, '역사');
    assert.ok(room.setCategory('a', '없는분야').ok);
    assert.equal(room.category, null);
    room.setCategory('a', '지리');
    room.start('a');
    assert.deepEqual(asked, ['지리']);
    assert.match(room.setCategory('a', '역사').error, /게임 중/);
  });

  test('방 만들 때 분야 지정', () => {
    const mgr = new RoomManager({ makeRoomDeps: () => ({ getQuestions: () => [], broadcast: () => {}, timing: TIMING, clock: fakeClock() }) });
    const a = mgr.create('s1', '철수', '스포츠');
    assert.equal(mgr.rooms.get(a.code).category, '스포츠');
    const b = mgr.create('s2', '영희', '<script>');
    assert.equal(mgr.rooms.get(b.code).category, null);
    mgr.dispose();
  });
});

describe('문제 신고', () => {
  test('정답이 공개된 문제만, 한 사람당 한 번 신고 → 창고에는 한 판에 문제당 1번만 알림', () => {
    const reported = [];
    const clock = fakeClock();
    const room = new Room({
      code: '1234',
      getQuestions: () => [Q(11), Q(12)],
      broadcast: () => {},
      onReport: (id) => reported.push(id),
      timing: TIMING,
      clock,
    });
    room.addPlayer('a', '철수');
    room.addPlayer('b', '영희');
    room.start('a');
    clock.advance(3000); // 1번 문제 진행 중
    assert.match(room.report('a', 0).error, /공개된 뒤/);
    clock.advance(10000); // 1번 정답 공개
    assert.ok(room.report('a', 0).ok);
    assert.match(room.report('a', 0).error, /이미/);
    assert.ok(room.report('b', 0).ok);
    assert.match(room.report('a', 1).error, /공개된 뒤/);
    for (const bad of [-1, 2, '0', null]) assert.ok(room.report('a', bad).error);
    assert.match(room.report('x', 0).error, /방에 없는/);
    clock.advance(5000 + 10000); // 2번 공개
    assert.ok(room.report('a', 1).ok);
    assert.deepEqual(reported, [11, 12]); // 문제의 창고 번호로 알림. 같은 판에서 b가 또 신고한 11은 안 셈
    // 같은 방에서 다시 한 판: 새 판이니 다시 1번 셀 수 있음
    clock.advance(5000 + 10000);
    assert.ok(room.start('a').ok);
    clock.advance(3000 + 10000);
    assert.ok(room.report('b', 0).ok);
    assert.deepEqual(reported, [11, 12, 11]);
  });

  test('창고: 신고 횟수 기록·목록·지우기, 기준만큼 쌓인 문제는 점검 전까지 대결에 안 나옴', () => {
    const db = openDb(':memory:');
    fillDb(db, { easy: 4, normal: 4, hard: 3 });
    const target = db.prepare("SELECT id FROM questions WHERE difficulty = 'easy' ORDER BY id LIMIT 1").get().id;
    reportQuestion(db, target);
    assert.deepEqual(reportedQuestions(db).map((q) => [q.id, q.report_count]), [[target, 1]]);
    for (let n = 2; n < REPORT_CHECK_AT; n++) assert.equal(reportQuestion(db, target), n); // 새 신고 횟수를 돌려줌
    assert.equal(reportQuestion(db, target), REPORT_CHECK_AT);
    for (let i = 0; i < 5; i++) assert.ok(!pickQuestions(db).some((q) => q.id === target), '기준만큼 신고되면 빠져야 함');
    assert.ok(clearReports(db, target));
    assert.equal(reportedQuestions(db).length, 0);
  });
});

describe('끊겼다 다시 들어오기', () => {
  function makeManager() {
    const clock = fakeClock();
    let n = 0;
    const m = new RoomManager({
      makeRoomDeps: () => ({ getQuestions: () => [Q(1), Q(2)], broadcast: () => {}, timing: TIMING, clock }),
      clock,
      graceMs: 60000,
      newToken: () => `token${++n}`,
      newId: () => `id${n}`,
    });
    return { m, clock };
  }

  test('방 규칙: 끊긴 사람은 답을 기다리지 않고, 다시 들어오면 지금 문제·남은 시간·고른 답을 받음', () => {
    const { room, clock, last } = makeRoom([Q(1), Q(2)]);
    room.addPlayer('a', '철수');
    room.addPlayer('b', '영희');
    room.addPlayer('c', '민수');
    room.start('a');
    clock.advance(3000);
    clock.advance(4000);
    room.answer('a', 0);
    const snap = room.snapshotFor('a');
    assert.equal(snap[0][0], 'question');
    assert.equal(snap[0][1].remainingMs, 6000);
    assert.equal(snap[0][1].myChoice, 0);
    assert.equal('answer_index' in snap[0][1], false);
    room.setConnected('c', false);
    assert.equal(last('room').players.find((p) => p.nick === '민수').connected, false);
    room.answer('b', 1); // 연결된 사람(철수·영희)이 다 골랐으므로 바로 공개
    assert.equal(room.phase, 'reveal');
    assert.equal(last('reveal').results.find((r) => r.nick === '민수').gain, 0);
    assert.deepEqual(room.snapshotFor('c').map(([e]) => e), ['question', 'reveal']);
  });

  test('1분 안에 다시 들어오면 같은 자리(점수·방장) 그대로', () => {
    const { m, clock } = makeManager();
    const a = m.create('s1', '철수');
    m.join('s2', a.code, '영희');
    const room = m.rooms.get(a.code);
    room.players.get(a.playerId).score = 1234;
    m.disconnect('s1'); // 방장이 끊김
    assert.equal(room.players.get(a.playerId).connected, false);
    clock.advance(30000);
    const back = m.resume('s9', a.token, a.code); // 새 연결로 돌아옴
    assert.ok(back.ok);
    assert.equal(back.playerId, a.playerId);
    assert.equal(room.players.get(a.playerId).connected, true);
    assert.equal(room.players.get(a.playerId).score, 1234);
    assert.equal(room.hostId, a.playerId);
    clock.advance(120000); // 맡아 두기 타이머가 취소되어 지워지지 않아야 함
    assert.equal(room.players.size, 2);
    assert.equal(m.sessionOf('s9').playerId, a.playerId);
  });

  test('1분 넘게 안 돌아오면 자리를 지우고 방장은 다음 사람에게', () => {
    const { m, clock } = makeManager();
    const a = m.create('s1', '철수');
    const b = m.join('s2', a.code, '영희');
    m.disconnect('s1');
    clock.advance(60000);
    const room = m.rooms.get(a.code);
    assert.equal(room.players.size, 1);
    assert.equal(room.hostId, b.playerId);
    assert.match(m.resume('s9', a.token, a.code).error, /자리가 없습니다/);
    m.disconnect('s2');
    clock.advance(60000);
    assert.equal(m.rooms.size, 0); // 모두 떠난 방은 정리
  });

  test('"방 나가기"는 바로 지움, 엉뚱한 입장권·방 번호로는 못 들어옴', () => {
    const { m } = makeManager();
    const a = m.create('s1', '철수');
    const b = m.join('s2', a.code, '영희');
    assert.match(m.resume('s3', 'wrong-token', a.code).error, /자리가 없습니다/);
    assert.match(m.resume('s3', b.token, '0000').error, /자리가 없습니다/);
    m.leave('s2');
    assert.equal(m.rooms.get(a.code).players.size, 1);
    assert.match(m.resume('s3', b.token, a.code).error, /자리가 없습니다/);
  });

  test('새로고침 때 예전 연결이 늦게 끊겨도 새 연결의 자리는 그대로', () => {
    const { m } = makeManager();
    const a = m.create('s1', '철수');
    m.join('s2', a.code, '영희');
    const back = m.resume('s1b', a.token, a.code); // 새 창이 먼저 들어오고
    assert.equal(back.replacedSocketId, 's1');
    m.disconnect('s1'); // 예전 연결이 나중에 끊김
    assert.equal(m.rooms.get(a.code).players.get(a.playerId).connected, true);
    assert.equal(m.sessionOf('s1b').playerId, a.playerId);
  });
});

// ───── 진짜 서버 + 가짜 플레이어 2명 ─────
describe('공개 방', () => {
  test('목록: 공개 + 대기 중 + 자리 남은 방만, 사람 많은 방 먼저. 공개 켜기/끄기는 방장만', () => {
    const clock = fakeClock();
    let n = 0;
    const m = new RoomManager({
      makeRoomDeps: () => ({ getQuestions: () => [Q(1), Q(2)], broadcast: () => {}, timing: TIMING, clock }),
      clock,
      newId: () => `id${++n}`,
    });
    const pub = m.create('s1', '철수', '과학', true);
    const priv = m.create('s2', '영희');
    assert.deepEqual(m.publicRooms(), [{ code: pub.code, host: '철수', category: '과학', players: 1, maxPlayers: 4 }]);
    assert.equal(m.rooms.get(priv.code).isPublic, false);

    // 사람이 더 많은 공개 방이 먼저
    const pub2 = m.create('s3', '민수', null, true);
    m.join('s4', pub2.code, '지수');
    assert.deepEqual(m.publicRooms().map((r) => r.code), [pub2.code, pub.code]);

    // 방장만 공개를 바꿈. 비공개로 바꾸면 목록에서 빠지지만 방 번호로는 들어올 수 있음
    const room2 = m.rooms.get(pub2.code);
    assert.match(room2.setPublic('id5', false).error, /방장만/);
    assert.ok(room2.setPublic(room2.hostId, false).ok);
    assert.deepEqual(m.publicRooms().map((r) => r.code), [pub.code]);
    assert.ok(m.join('s5', pub2.code, '하나').ok);
    room2.setPublic(room2.hostId, true);

    // 꽉 찬 방은 빠짐
    m.join('s6', pub2.code, '둘');
    assert.deepEqual(m.publicRooms().map((r) => r.code), [pub.code]);

    // 게임 중인 방은 빠지고, 끝나면 다시 보임
    const room1 = m.rooms.get(pub.code);
    m.join('s7', pub.code, '셋');
    assert.ok(room1.start(room1.hostId).ok);
    assert.deepEqual(m.publicRooms(), []);
    room1.phase = 'finished';
    assert.deepEqual(m.publicRooms().map((r) => r.code), [pub.code]);

    // 모두 연결이 끊긴 방은 빠짐
    m.disconnect('s1');
    m.disconnect('s7');
    assert.deepEqual(m.publicRooms(), []);

    // 목록 개수 제한
    assert.equal(m.publicRooms(0).length, 0);
  });

  test('실제 서버: 첫 화면에서 목록을 받고, 공개 방이 생기면·차면·시작하면 목록이 바뀜', async () => {
    const db = openDb(':memory:');
    fillDb(db);
    const server = createGameServer({ db, timing: { countdownMs: 5000, questionMs: 5000, revealMs: 50 }, log: () => {}, listDelayMs: 20 });
    const port = await server.listen(0, '127.0.0.1');
    const url = `http://127.0.0.1:${port}`;
    const opts = { transports: ['websocket'], forceNew: true };
    const [A, B, W] = [connect(url, opts), connect(url, opts), connect(url, opts)];
    const call = (s, ev, data) => new Promise((res) => s.emit(ev, data, res));
    const lists = [];
    W.on('public_rooms', (l) => lists.push(l));
    const nextList = (pred) =>
      new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('목록이 오지 않음')), 2000);
        const check = (l) => {
          if (!pred(l)) return;
          clearTimeout(t);
          W.off('public_rooms', check);
          res(l);
        };
        W.on('public_rooms', check);
      });
    try {
      assert.deepEqual((await call(W, 'watch_rooms')).rooms, []);

      // 비공개 방은 목록에 안 나옴 → 공개 방을 만들면 나옴
      await call(B, 'create_room', { nick: '영희' });
      const made = await call(A, 'create_room', { nick: '철수', category: '역사', isPublic: true });
      const l1 = await nextList((l) => l.length === 1);
      assert.deepEqual(l1, [{ code: made.code, host: '철수', category: '역사', players: 1, maxPlayers: 4 }]);
      assert.equal(lists.flat().some((r) => r.host === '영희'), false);

      // 목록에서 보고 들어가면: 들어간 사람은 목록을 더 받지 않고, 다른 사람 목록엔 인원이 늘어남
      const C = connect(url, opts);
      await call(C, 'watch_rooms');
      const cGot = [];
      C.on('public_rooms', (l) => cGot.push(l));
      assert.ok((await call(C, 'join_room', { code: made.code, nick: '민수' })).ok);
      await nextList((l) => l[0]?.players === 2);
      const cBefore = cGot.length;

      // 방장이 시작하면 목록에서 빠짐
      assert.ok((await call(A, 'start_game')).ok);
      await nextList((l) => l.length === 0);
      assert.equal(cGot.length, cBefore, '방에 들어간 사람에게는 목록을 보내지 않음');
      C.close();

      // 대기실에서 방장이 공개로 바꾸면 나옴 (방장 아닌 사람은 못 바꿈)
      const B2 = connect(url, opts);
      assert.ok((await call(B2, 'join_room', { code: [...server.manager.rooms.values()].find((r) => !r.isPublic).code, nick: '지수' })).ok);
      assert.match((await call(B2, 'set_public', { isPublic: true })).error, /방장만/);
      assert.ok((await call(B, 'set_public', { isPublic: true })).ok);
      const l2 = await nextList((l) => l.length === 1);
      assert.equal(l2[0].host, '영희');
      B2.close();
    } finally {
      for (const s of [A, B, W]) s.close();
      await server.close();
      db.close();
    }
  });
});

describe('실제 서버로 대결 한 판', () => {
  test('방 만들기 → 입장 → 시작 → 10문제 → 결과 (빨리 맞힌 사람이 1등)', async () => {
    const db = openDb(':memory:');
    fillDb(db);
    const server = createGameServer({ db, timing: { countdownMs: 30, questionMs: 400, revealMs: 30 }, log: () => {} });
    const port = await server.listen(0, '127.0.0.1');
    const url = `http://127.0.0.1:${port}`;
    const A = connect(url, { transports: ['websocket'], forceNew: true });
    const rulesArrived = new Promise((res) => A.once('rules', res));
    const B = connect(url, { transports: ['websocket'], forceNew: true });
    const call = (s, ev, data) => new Promise((res) => s.emit(ev, data, res));
    const answerOf = (text) => db.prepare('SELECT choices, answer_index FROM questions WHERE question = ?').get(text);
    try {
      // 화면 파일도 잘 나오는지
      const page = await fetch(url).then((r) => r.text());
      assert.match(page, /퀴즈 배틀/);
      assert.equal((await fetch(`${url}/../package.json`)).status, 404);

      // 접속하자마자 첫 화면 '게임 방법'용 규칙이 옴 (실제 설정 숫자 그대로)
      const rules = await rulesArrived;
      assert.deepEqual([rules.minPlayers, rules.maxPlayers, rules.total, rules.scoreBase, rules.scoreMax], [2, 4, 10, 500, 1000]);
      assert.equal(rules.questionSec, 0); // 이 테스트는 문제당 0.4초로 돌리므로 0초로 반올림
      assert.deepEqual(rules.plan.map((p) => p.count), [3, 4, 3]);
      assert.deepEqual(rules.categories, ['역사', '과학', '지리', '문화·예술', '스포츠', '생활상식']);

      const made = await call(A, 'create_room', { nick: '철수' });
      assert.ok(made.ok);
      assert.match((await call(B, 'join_room', { code: '9999', nick: '영희' })).error ?? '', /없습니다/);
      assert.ok((await call(B, 'join_room', { code: made.code, nick: '영희' })).ok);
      assert.match((await call(B, 'start_game')).error, /방장만/);

      const leaked = [];
      const reveals = [];
      // 철수: 문제 오자마자 정답 / 영희: 조금 있다 오답
      A.on('question', (q) => {
        if ('answer_index' in q) leaked.push(q);
        const row = answerOf(q.question);
        A.emit('answer', { choice: row.answer_index }, () => {});
      });
      B.on('question', (q) => {
        const row = answerOf(q.question);
        setTimeout(() => B.emit('answer', { choice: (row.answer_index + 1) % 4 }, () => {}), 50);
      });
      B.on('reveal', (r) => reveals.push(r));
      const over = new Promise((res) => B.once('game_over', res));
      assert.ok((await call(A, 'start_game')).ok);
      const { standings } = await over;

      assert.equal(leaked.length, 0, '문제를 낼 때 정답이 새면 안 됨');
      assert.equal(reveals.length, 10);
      assert.deepEqual(standings.map((s) => [s.nick, s.rank]), [['철수', 1], ['영희', 2]]);
      assert.ok(standings[0].score > 5000 && standings[0].score <= 10000);
      assert.equal(standings[1].score, 0);

      // 끝난 뒤 '이 문제 이상해요' 신고 → 창고에 기록
      assert.ok((await call(A, 'report', { index: 0 })).ok);
      assert.match((await call(A, 'report', { index: 0 })).error, /이미/);
      assert.ok((await call(B, 'report', { index: 0 })).ok); // 같은 판의 두 번째 신고: 받아는 주지만
      assert.equal(reportedQuestions(db)[0].report_count, 1); // 창고에는 1번만 (창 두 개로 지우기 방지)

      // 한 명이 끊기면 자리는 남고 '연결 끊김'으로 표시됨
      const update = new Promise((res) => A.once('room', res));
      B.disconnect();
      const state = await update;
      assert.deepEqual(state.players.map((p) => [p.nick, p.connected]), [['철수', true], ['영희', false]]);
    } finally {
      A.disconnect();
      B.disconnect();
      await server.close();
      db.close();
    }
  });

  test('한 곳에서 방을 너무 자주 만들면 거절, 서버는 계속 동작', async () => {
    const db = openDb(':memory:');
    fillDb(db);
    const server = createGameServer({ db, log: () => {}, roomCreateLimit: { max: 2, windowMs: 60000 } });
    const port = await server.listen(0, '127.0.0.1');
    const url = `http://127.0.0.1:${port}`;
    const opts = { transports: ['websocket'], forceNew: true };
    const socks = [connect(url, opts), connect(url, opts), connect(url, opts)];
    const call = (s, ev, data) => new Promise((res) => s.emit(ev, data, res));
    try {
      assert.ok((await call(socks[0], 'create_room', { nick: '하나' })).ok);
      assert.ok((await call(socks[1], 'create_room', { nick: '둘' })).ok);
      // 같은 곳(127.0.0.1)에서 연결을 새로 열어도 세 번째는 거절
      assert.match((await call(socks[2], 'create_room', { nick: '셋' })).error, /너무 자주/);
      // 입장은 그대로 됨
      const code = [...server.manager.rooms.keys()][0];
      assert.ok((await call(socks[2], 'join_room', { code, nick: '셋' })).ok);
    } finally {
      for (const s of socks) s.close();
      await server.close();
      db.close();
    }
  });

  test('게임 도중 끊겼다가 입장권으로 다시 들어와 끝까지 함께', async () => {
    const db = openDb(':memory:');
    fillDb(db);
    const server = createGameServer({ db, timing: { countdownMs: 30, questionMs: 600, revealMs: 60 }, log: () => {} });
    const port = await server.listen(0, '127.0.0.1');
    const url = `http://127.0.0.1:${port}`;
    const opts = { transports: ['websocket'], forceNew: true };
    const A = connect(url, opts);
    const B = connect(url, opts);
    let B2;
    const call = (s, ev, data) => new Promise((res) => s.emit(ev, data, res));
    const answerOf = (text) => db.prepare('SELECT answer_index FROM questions WHERE question = ?').get(text).answer_index;
    try {
      const made = await call(A, 'create_room', { nick: '철수' });
      const joined = await call(B, 'join_room', { code: made.code, nick: '영희' });
      assert.ok(joined.token && joined.you);
      A.on('question', (q) => A.emit('answer', { choice: answerOf(q.question) }, () => {}));
      const firstQ = new Promise((res) => B.once('question', res));
      const over = new Promise((res) => A.once('game_over', res));
      await call(A, 'start_game');
      await firstQ;
      B.disconnect(); // 영희가 문제 도중 끊김

      // 새 연결로 돌아오기 (새로고침과 같음)
      B2 = connect(url, opts);
      const gotQuestion = new Promise((res) => B2.once('question', res));
      const gotRoom = new Promise((res) => B2.once('room', res));
      await new Promise((res) => B2.once('connect', res));
      const back = await call(B2, 'resume', { code: made.code, token: joined.token });
      assert.ok(back.ok, back.error);
      assert.equal(back.you, joined.you); // 같은 자리
      const state = await gotRoom;
      assert.ok(state.players.every((p) => p.connected));
      const q = await gotQuestion; // 지금 진행 중인 문제를 바로 받음
      assert.ok(q.remainingMs >= 0 && q.remainingMs <= 600);
      assert.equal('answer_index' in q, false);
      B2.on('question', (nq) => B2.emit('answer', { choice: answerOf(nq.question) }, () => {}));

      const { standings } = await over;
      assert.deepEqual(standings.map((s) => s.nick).sort(), ['영희', '철수']);
      assert.ok(standings.find((s) => s.nick === '영희').score > 0); // 돌아온 뒤 맞힌 점수가 쌓임
    } finally {
      A.disconnect();
      B.disconnect();
      B2?.disconnect();
      await server.close();
      db.close();
    }
  });
});
