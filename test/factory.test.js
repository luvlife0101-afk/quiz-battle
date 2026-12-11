// 키 없이 돌아가는 부분 테스트: 코드 검사, 중복 검사, DB 저장, 공장 흐름(가짜 Gemini), 429 처리.
// 테스트용 가짜 문제는 메모리 DB(:memory:)에만 들어가고, 테스트가 끝나면 자동으로 사라진다.
// 진짜 창고(data/quiz.db)는 건드리지 않는다.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { openDb, migrate } from '../src/db/index.js';
import { getStats, insertQuestion, insertRejected, loadDuplicateIndex, recentRejected } from '../src/db/questionStore.js';
import { codeCheck, prepareCandidate } from '../src/factory/codeCheck.js';
import { findDuplicate } from '../src/factory/duplicateCheck.js';
import { createGeminiClient, classifyError, retryDelayFrom } from '../src/factory/geminiClient.js';
import { runFactory } from '../src/factory/pipeline.js';
import { recheckPending } from '../src/factory/recheck.js';
import { reviewStored } from '../src/factory/review.js';
import { distributeCategories } from '../src/factory/generator.js';
import { decideDifficulty, rescueDifficultyRejects } from '../src/factory/rescue.js';
import { redact } from '../src/config.js';
import { buildGeneratePrompt, HARD_GUIDE } from '../src/factory/prompts.js';
import { exportStore, importStore, seedIfEmpty } from '../src/db/backup.js';
import { checkReported } from '../src/factory/reportCheck.js';
import { importQuestions } from '../src/factory/importer.js';
import { REPORT_CHECK_AT } from '../src/game/rules.js';

// ───────── 가짜 문제 데이터 ─────────
const Q = (category, question, choices, answer_index, explanation = '테스트용 가짜 해설입니다.', difficulty = 'easy') => ({
  category, question, choices, answer_index, explanation, difficulty,
});
const GOOD = Q('과학', '1기압에서 물이 끓는 온도는 섭씨 몇 도일까요?', ['50도', '100도', '150도', '200도'], 1, '1기압에서 물은 섭씨 100도에서 끓는다.');
const codes = (r) => r.reasons.map((x) => x.code);
const seededRng = (seed = 42) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

describe('검수 2단계 ① 코드 검사', () => {
  test('정상 문제는 통과', () => {
    const r = codeCheck(GOOD, 'easy');
    assert.equal(r.ok, true, JSON.stringify(r.reasons));
  });
  test('보기가 3개면 탈락 (보기개수)', () => {
    assert.deepEqual(codes(codeCheck({ ...GOOD, choices: ['50도', '100도', '150도'] }, 'easy')), ['보기개수']);
  });
  test('보기가 5개면 탈락 (보기개수)', () => {
    assert.ok(codes(codeCheck({ ...GOOD, choices: ['1', '2', '3', '4', '5'] }, 'easy')).includes('보기개수'));
  });
  test('띄어쓰기만 다른 보기도 겹침으로 탈락 (보기중복)', () => {
    assert.ok(codes(codeCheck({ ...GOOD, choices: ['서울', '부산', ' 서 울 ', '대구'] }, 'easy')).includes('보기중복'));
  });
  for (const bad of [4, -1, 1.5, '1', null]) {
    test(`정답 번호 ${JSON.stringify(bad)} 은 탈락 (정답번호)`, () => {
      assert.ok(codes(codeCheck({ ...GOOD, answer_index: bad }, 'easy')).includes('정답번호'));
    });
  }
  test('질문이 너무 길면 탈락 (길이초과)', () => {
    assert.ok(codes(codeCheck({ ...GOOD, question: '가'.repeat(101) + '?' }, 'easy')).includes('길이초과'));
  });
  test('보기가 너무 길면 탈락 (길이초과)', () => {
    assert.ok(codes(codeCheck({ ...GOOD, choices: ['나'.repeat(31), '100도', '150도', '200도'] }, 'easy')).includes('길이초과'));
  });
  for (const [where, q] of [
    ['질문에 "현재"', { ...GOOD, question: '현재 대한민국 국가대표 축구팀 감독은 누구인가요?' }],
    ['질문에 "최근"', { ...GOOD, question: '최근 발견된 태양계 행성의 이름은 무엇인가요?' }],
    ['질문에 "올해"', { ...GOOD, question: '올해 열리는 올림픽의 개최 도시는 어디인가요?' }],
    ['질문에 "가장 최근"', { ...GOOD, question: '가장 최근에 독립한 나라는 어디인가요?' }],
    ['보기에 "최신"', { ...GOOD, choices: ['최신 기록', '100도', '150도', '200도'] }],
  ]) {
    test(`${where} → 탈락 (시간표현)`, () => {
      assert.ok(codes(codeCheck(q, 'easy')).includes('시간표현'));
    });
  }
  test('"모두 정답" 보기는 탈락 (애매한보기)', () => {
    assert.ok(codes(codeCheck({ ...GOOD, choices: ['50도', '100도', '150도', '모두 정답'] }, 'easy')).includes('애매한보기'));
  });
  test('허용 안 된 분야(정치)는 탈락 (분야오류)', () => {
    assert.ok(codes(codeCheck({ ...GOOD, category: '정치' }, 'easy')).includes('분야오류'));
  });
  test('요청 난이도와 다르면 탈락 (난이도오류)', () => {
    assert.ok(codes(codeCheck({ ...GOOD, difficulty: 'hard' }, 'easy')).includes('난이도오류'));
  });
  test('보기 섞기 후에도 정답 글자는 그대로', () => {
    for (let s = 1; s < 20; s++) {
      const c = prepareCandidate(GOOD, seededRng(s));
      assert.equal(c.choices[c.answer_index], '100도');
      assert.equal(new Set(c.choices).size, 4);
    }
  });
});

describe('검수 2단계 ② 중복 검사', () => {
  const db = openDb(':memory:');
  insertQuestion(db, prepareCandidate(GOOD));
  insertQuestion(db, prepareCandidate(Q('지리', '프랑스의 수도는 어디일까요?', ['파리', '런던', '베를린', '로마'], 0)));
  const existing = loadDuplicateIndex(db);
  const check = (q) => findDuplicate(prepareCandidate(q), existing);

  test('띄어쓰기·물음표·어미만 다른 같은 질문 → 탈락', () => {
    const r = check(Q('지리', '프랑스의  수도는 어디인가요', ['파리', '마드리드', '빈', '프라하'], 0));
    assert.equal(r?.code, '중복-같은질문');
  });
  test('어순만 바꾼 비슷한 질문 → 탈락', () => {
    const r = check(Q('과학', '물이 끓는 온도는 1기압에서 섭씨 몇 도인가요?', ['0도', '100도', '37도', '273도'], 1));
    assert.equal(r?.code, '중복-비슷한질문', JSON.stringify(r));
  });
  test('질문은 달라도 같은 정답 + 같은 분야 → 탈락', () => {
    const r = check(Q('지리', '에펠탑이 있는 도시는 어디일까요?', ['파리', '리옹', '마르세유', '니스'], 0));
    assert.equal(r?.code, '중복-같은정답·분야');
  });
  test('같은 정답이라도 분야가 다르면 통과', () => {
    const r = check(Q('문화·예술', '모네가 주로 활동한 미술의 중심 도시는?', ['파리', '뉴욕', '도쿄', '빈'], 0));
    assert.equal(r, null);
  });
  test('"가장 큰 행성" vs "가장 작은 행성"처럼 뜻이 다른 문제는 통과', () => {
    const db2 = openDb(':memory:');
    insertQuestion(db2, prepareCandidate(Q('과학', '태양계에서 가장 큰 행성은 무엇인가요?', ['목성', '토성', '지구', '화성'], 0)));
    const r = findDuplicate(
      prepareCandidate(Q('과학', '태양계에서 가장 작은 행성은 무엇인가요?', ['수성', '금성', '지구', '화성'], 0)),
      loadDuplicateIndex(db2)
    );
    assert.equal(r, null);
  });
  test('전혀 다른 문제는 통과', () => {
    assert.equal(check(Q('역사', '훈민정음을 반포한 조선의 왕은 누구일까요?', ['세종', '태조', '정조', '영조'], 0)), null);
  });
});

describe('창고(DB) 저장', () => {
  test('문제 저장: used=0, report_count=0, 생성 시각 자동 기록', () => {
    const db = openDb(':memory:');
    const id = insertQuestion(db, prepareCandidate(GOOD), 'fake-model');
    const row = db.prepare('SELECT * FROM questions WHERE id = ?').get(id);
    assert.equal(row.used, 0);
    assert.equal(row.report_count, 0);
    assert.match(row.created_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
    assert.equal(JSON.parse(row.choices).length, 4);
  });
  test('같은 질문은 DB 단계에서도 두 번 저장 안 됨 (안전장치)', () => {
    const db = openDb(':memory:');
    insertQuestion(db, prepareCandidate(GOOD));
    assert.throws(() => insertQuestion(db, prepareCandidate(GOOD)), /UNIQUE/);
  });
  test('탈락 문제는 원본 + 단계 + 이유와 함께 rejected 표에 저장, 현황 집계', () => {
    const db = openDb(':memory:');
    insertRejected(db, { ...GOOD, question: '현재 ...' }, 'code_check', [{ code: '시간표현', detail: '"현재" 포함' }]);
    insertRejected(db, GOOD, 'ai_check', [{ code: '정답불일치', detail: 'x' }, { code: '정답애매', detail: 'y' }]);
    const list = recentRejected(db, 10);
    assert.equal(list.length, 2);
    assert.equal(list[0].reason_detail, '정답불일치: x / 정답애매: y');
    assert.deepEqual(list[1].raw.choices, GOOD.choices);
    const s = getStats(db);
    assert.equal(s.rejectedTotal, 2);
    assert.deepEqual(s.rejectedByReason.map((r) => r.reason_code).sort(), ['시간표현', '정답불일치']);
  });
});

// ───────── 가짜 Gemini ─────────
// 출제 요청이면 준비된 문제 묶음을 돌려주고, 채점 요청이면 프롬프트를 읽어서 정답 사전대로 푼다.
function fakeGenai({ batches = [], answers = {}, wrongOn = [], factErrorOn = [], difficultyOn = {}, failPlan = () => null }) {
  const calls = [];
  return {
    calls,
    models: {
      async generateContent({ contents, config }) {
        calls.push({ contents, config });
        const err = failPlan(calls.length);
        if (err) throw err;
        if (config.systemInstruction.includes('검수자')) {
          const results = contents.split(/\n\n(?=\[q\d+\])/).filter((b) => b.startsWith('[q')).map((b) => {
            const id = b.match(/^\[(q\d+)\]/)[1];
            const question = b.match(/질문: (.*)/)[1];
            const opts = [...b.matchAll(/^(\d)\) (.*)$/gm)].map((m) => m[2]);
            let pick = opts.indexOf(answers[question]);
            if (wrongOn.includes(question)) pick = (pick + 1) % 4;
            const factError = factErrorOn.includes(question);
            const given = b.match(/지정 난이도: (\w+)/)[1];
            const suggested = difficultyOn[question] ?? given; // difficultyOn: 이 문제는 이 난이도가 맞다고 판정
            return {
              id, chosen_number: pick + 1, single_answer: true, time_sensitive: false, difficulty_fits: suggested === given,
              suggested_difficulty: suggested, fact_error: factError, note: factError ? '전제가 틀림(가짜)' : '',
            };
          });
          return { text: JSON.stringify({ results }) };
        }
        return { text: JSON.stringify({ questions: batches.shift() ?? [] }) };
      },
    },
  };
}
const quiet = () => {};
const makeClient = async (genai, extra = {}) => {
  const sleeps = [];
  const logs = [];
  const client = await createGeminiClient({
    apiKey: 'test', model: 'fake-model', intervalMs: 0, genai,
    sleep: async (ms) => { sleeps.push(ms); },
    log: (m) => logs.push(m),
    ...extra,
  });
  return { client, sleeps, logs };
};
const answerMap = (...qs) => Object.fromEntries(qs.map((q) => [q.question, q.choices[q.answer_index]]));

const H1 = Q('역사', '훈민정음을 반포한 조선의 왕은 누구일까요?', ['세종', '태조', '정조', '영조'], 0);
const G1 = Q('지리', '프랑스의 수도는 어디일까요?', ['파리', '런던', '베를린', '로마'], 0);
const S1 = Q('스포츠', '축구 경기에서 한 팀의 경기장 위 선수는 몇 명인가요?', ['9명', '10명', '11명', '12명'], 2);
const L1 = Q('생활상식', '한국에서 화재 신고 전화번호는 무엇인가요?', ['112', '119', '114', '120'], 1);
const A1 = Q('문화·예술', '모나리자를 그린 화가는 누구인가요?', ['레오나르도 다빈치', '미켈란젤로', '라파엘로', '피카소'], 0);
const TIME_BAD = Q('스포츠', '현재 국가대표 축구팀 감독은 누구인가요?', ['가', '나', '다', '라'], 0);
const DUP_OF_GOOD = Q('과학', '물이 끓는 온도는 1기압에서 섭씨 몇 도인가요?', ['0도', '100도', '37도', '273도'], 1);
const AI_WRONG = Q('과학', '빛의 삼원색에 속하지 않는 색은 무엇인가요?', ['빨강', '초록', '파랑', '노랑'], 3);

describe('문제 공장 전체 흐름 (가짜 Gemini)', () => {
  test('출제 → 코드검사 → 중복검사 → AI채점 → 통과한 것만 저장, 탈락은 rejected에', async () => {
    const db = openDb(':memory:');
    const genai = fakeGenai({
      batches: [[GOOD, TIME_BAD, DUP_OF_GOOD, AI_WRONG, H1], [G1, S1, L1]],
      answers: answerMap(GOOD, DUP_OF_GOOD, AI_WRONG, H1, G1, S1, L1),
      wrongOn: [AI_WRONG.question],
    });
    const { client } = await makeClient(genai);
    const s = await runFactory({ db, client, difficulty: 'easy', count: 5, log: quiet, rng: seededRng() });

    assert.equal(s.saved, 5);
    assert.equal(s.stoppedReason, null);
    assert.deepEqual(s.rejected, { code_check: 1, duplicate: 1, ai_check: 1 });
    const saved = db.prepare('SELECT question FROM questions').all().map((r) => r.question);
    assert.ok(!saved.includes(TIME_BAD.question) && !saved.includes(AI_WRONG.question) && !saved.includes(DUP_OF_GOOD.question));
    const rej = recentRejected(db, 10).map((r) => `${r.stage}:${r.reason_code}`).sort();
    assert.deepEqual(rej, ['ai_check:정답불일치', 'code_check:시간표현', 'duplicate:중복-비슷한질문']);
    // 출제 2번 + 채점 2번 = 4번 호출. 채점 요청에는 정답·해설이 들어가지 않는다.
    assert.equal(genai.calls.length, 4);
    const checkPrompt = genai.calls[1].contents;
    assert.ok(!checkPrompt.includes(GOOD.explanation) && !checkPrompt.includes('answer_index'));
  });

  test('정답은 맞혀도 질문 전제가 틀리면(사실오류) 탈락', async () => {
    const db = openDb(':memory:');
    const WRONG_PREMISE = Q('역사', '민족대표 33인이 독립선언서를 낭독한 서울의 공원은 어디일까요?', ['탑골공원', '효창공원', '사직공원', '보라매공원'], 0);
    const genai = fakeGenai({
      batches: [[WRONG_PREMISE, G1]],
      answers: answerMap(WRONG_PREMISE, G1),
      factErrorOn: [WRONG_PREMISE.question],
    });
    const { client } = await makeClient(genai);
    const s = await runFactory({ db, client, difficulty: 'easy', count: 2, log: quiet });
    assert.equal(s.saved, 1);
    const [r] = recentRejected(db, 10);
    assert.equal(r.reason_code, '사실오류');
    assert.equal(r.question, WRONG_PREMISE.question);
    assert.match(genai.calls[1].contents, /민족대표/); // 채점 요청에 문제가 들어감
    assert.match(genai.calls[1].config.systemInstruction, /fact_error/);
  });

  test('채점 결과에 사실오류 판정이 빠져 있으면 안전하게 탈락', async () => {
    const db = openDb(':memory:');
    const genai = {
      calls: 0,
      models: {
        async generateContent({ config }) {
          if (config.systemInstruction.includes('검수자')) {
            // fact_error 항목이 없는 응답
            return { text: JSON.stringify({ results: [{ id: 'q1', chosen_number: 1, single_answer: true, time_sensitive: false, difficulty_fits: true, note: '' }] }) };
          }
          return { text: JSON.stringify({ questions: [G1] }) };
        },
      },
    };
    const { client } = await makeClient(genai);
    await runFactory({ db, client, difficulty: 'easy', count: 1, log: quiet, rng: () => 0.99 });
    const reasons = recentRejected(db, 10).map((r) => r.reason_detail).join(' ');
    assert.match(reasons, /사실오류/);
  });

  test('한도 초과(429) 2번 후 성공 → 기다렸다 재시도해서 정상 진행', async () => {
    const db = openDb(':memory:');
    const e429 = Object.assign(new Error('{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[{"retryDelay":"3s"}]}}'), { status: 429 });
    const genai = fakeGenai({
      batches: [[G1, H1]],
      answers: answerMap(G1, H1),
      failPlan: (n) => (n <= 2 ? e429 : null),
    });
    const { client, sleeps, logs } = await makeClient(genai);
    const s = await runFactory({ db, client, difficulty: 'easy', count: 2, log: quiet });
    assert.equal(s.saved, 2);
    assert.equal(s.stoppedReason, null);
    assert.deepEqual(sleeps, [4000, 4000]); // 에러가 알려준 3초 + 여유 1초
    assert.equal(logs.filter((l) => l.includes('한도 초과(429)')).length, 2);
  });

  test('429가 계속되면 멈추고 "지금까지 저장한 개수"를 돌려줌 (프로그램은 안 죽음)', async () => {
    const db = openDb(':memory:');
    const e429 = Object.assign(new Error('Resource has been exhausted'), { status: 429 });
    const genai = fakeGenai({
      batches: [[G1, H1]],
      answers: answerMap(G1, H1),
      failPlan: (n) => (n >= 3 ? e429 : null), // 출제·채점 1번씩 성공 후 계속 429
    });
    const { client, sleeps } = await makeClient(genai);
    const s = await runFactory({ db, client, difficulty: 'easy', count: 5, log: quiet });
    assert.equal(s.saved, 2);
    assert.match(s.stoppedReason, /한도 초과\(429\)/);
    assert.deepEqual(sleeps, [15000, 30000, 60000]); // 3번 재시도 후 포기
    assert.equal(db.prepare('SELECT COUNT(*) n FROM questions').get().n, 2);
  });

  test('하루 한도 소진(PerDay)이면 재시도 없이 바로 멈춤', async () => {
    const db = openDb(':memory:');
    const daily = Object.assign(new Error('Quota exceeded for metric: generate_content_free_tier_requests, quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier'), { status: 429 });
    const { client, sleeps } = await makeClient(fakeGenai({ failPlan: () => daily }));
    const s = await runFactory({ db, client, difficulty: 'easy', count: 3, log: quiet });
    assert.equal(s.saved, 0);
    assert.match(s.stoppedReason, /하루 요청 수/);
    assert.deepEqual(sleeps, []);
  });

  test('채점 중 한도 소진 → 채점 못 한 문제는 저장 안 하고 rejected(채점못함)에 보관', async () => {
    const db = openDb(':memory:');
    const daily = Object.assign(new Error('quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier'), { status: 429 });
    const { client } = await makeClient(fakeGenai({ batches: [[G1, H1]], failPlan: (n) => (n === 2 ? daily : null) }));
    const s = await runFactory({ db, client, difficulty: 'easy', count: 2, log: quiet });
    assert.equal(s.saved, 0);
    assert.equal(recentRejected(db, 10).filter((r) => r.reason_code === '채점못함').length, 2);
  });

  test('50개를 요청해도 30개로 제한, 한 번에 10개 넘게 요청하지 않음', async () => {
    const db = openDb(':memory:');
    const genai = fakeGenai({ batches: [] }); // 문제를 0개 돌려주는 가짜 → 3번 뒤 멈춤
    const { client } = await makeClient(genai);
    const s = await runFactory({ db, client, difficulty: 'easy', count: 50, log: quiet });
    assert.equal(s.target, 30);
    for (const c of genai.calls) assert.match(c.contents, /정확히 10개/);
    assert.equal(s.saved, 0);
  });

  test('요청보다 많이 와도 필요한 만큼만 사용', async () => {
    const db = openDb(':memory:');
    const genai = fakeGenai({ batches: [[G1, H1, S1, L1, A1]], answers: answerMap(G1, H1, S1, L1, A1) });
    const { client } = await makeClient(genai);
    const s = await runFactory({ db, client, difficulty: 'easy', count: 2, log: quiet });
    assert.equal(s.saved, 2);
    assert.equal(s.generated, 2);
  });
});

describe('출제 모델과 채점 모델 분리', () => {
  test('출제는 출제용 모델로, 채점은 채점용 모델로 — 저장 시 두 모델 모두 기록', async () => {
    const db = openDb(':memory:');
    const gen = fakeGenai({ batches: [[G1, H1]] });
    const chk = fakeGenai({ answers: answerMap(G1, H1) });
    const { client } = await makeClient(gen, { model: 'gen-lite' });
    const { client: checkClient } = await makeClient(chk, { model: 'check-flash' });
    const s = await runFactory({ db, client, checkClient, difficulty: 'easy', count: 2, log: quiet });
    assert.equal(s.saved, 2);
    assert.equal(gen.calls.length, 1);
    assert.equal(chk.calls.length, 1);
    assert.ok(gen.calls.every((c) => !c.config.systemInstruction.includes('검수자')));
    assert.ok(chk.calls.every((c) => c.config.systemInstruction.includes('검수자')));
    assert.equal(s.genCalls, 1);
    assert.equal(s.checkCalls, 1);
    const rows = db.prepare('SELECT model, checked_by FROM questions').all();
    assert.deepEqual(rows.map((r) => `${r.model}→${r.checked_by}`), ['gen-lite→check-flash', 'gen-lite→check-flash']);
  });

  test('채점 모델만 하루 한도 소진 → 출제된 문제는 채점못함으로 보관 (내일 recheck)', async () => {
    const db = openDb(':memory:');
    const daily = Object.assign(new Error('quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier'), { status: 429 });
    const { client } = await makeClient(fakeGenai({ batches: [[G1]] }), { model: 'gen-lite' });
    const { client: checkClient } = await makeClient(fakeGenai({ failPlan: () => daily }), { model: 'check-flash' });
    const s = await runFactory({ db, client, checkClient, difficulty: 'easy', count: 1, log: quiet });
    assert.equal(s.saved, 0);
    assert.match(s.stoppedReason, /하루 요청 수/);
    assert.equal(recentRejected(db, 5)[0].reason_code, '채점못함');
  });

  test('예전 창고 파일에 채점 모델 칸이 없으면 자동으로 추가 (기존 데이터 유지)', () => {
    const old = new DatabaseSync(':memory:');
    old.exec(`CREATE TABLE questions (id INTEGER PRIMARY KEY, question TEXT, choices TEXT, answer_index INTEGER,
      explanation TEXT, difficulty TEXT, category TEXT, question_norm TEXT, answer_norm TEXT, model TEXT,
      created_at TEXT, used INTEGER DEFAULT 0, report_count INTEGER DEFAULT 0)`);
    old.exec(`INSERT INTO questions (question, model) VALUES ('옛 문제', 'm')`);
    migrate(old);
    migrate(old); // 두 번 해도 문제없음
    const row = old.prepare('SELECT question, checked_by FROM questions').get();
    assert.equal(row.question, '옛 문제');
    assert.equal(row.checked_by, null);
  });
});

describe('재검수 (저장된 문제를 더 정확한 모델로 다시 채점)', () => {
  const setup = () => {
    const db = openDb(':memory:');
    insertQuestion(db, prepareCandidate(G1), 'lite', 'lite');
    insertQuestion(db, prepareCandidate(AI_WRONG), 'lite', 'lite');
    insertQuestion(db, prepareCandidate(H1), 'flash', 'flash'); // 이미 flash 채점 → 대상 아님
    insertQuestion(db, prepareCandidate(S1), 'lite', null); // 채점 기록 없음 → 대상
    return db;
  };

  test('통과는 채점 기록만 바뀌고, 탈락은 창고에서 빠져 탈락함으로 이동', async () => {
    const db = setup();
    const genai = fakeGenai({ answers: answerMap(G1, AI_WRONG, S1), wrongOn: [AI_WRONG.question] });
    const { client } = await makeClient(genai, { model: 'flash' });
    const s = await reviewStored({ db, client, log: quiet });
    assert.equal(s.total, 3);
    assert.equal(s.passed, 2);
    assert.equal(s.removed, 1);
    assert.equal(genai.calls.length, 1);
    assert.ok(!genai.calls[0].contents.includes(H1.question)); // 이미 flash 채점받은 문제는 안 보냄
    const rows = db.prepare('SELECT question, checked_by FROM questions ORDER BY id').all();
    assert.deepEqual(rows.map((r) => r.checked_by), ['flash', 'flash', 'flash']);
    assert.ok(!rows.some((r) => r.question === AI_WRONG.question));
    const [rej] = recentRejected(db, 5);
    assert.equal(rej.reason_code, '정답불일치');
    assert.match(rej.reason_detail, /재검수 flash/);
    assert.equal(rej.model, 'lite'); // 출제 모델은 그대로 기록
    assert.deepEqual(rej.raw.choices.length, 4);
  });

  test('한도 초과면 아무것도 안 바뀌고 다음에 이어서 검사', async () => {
    const db = setup();
    const daily = Object.assign(new Error('quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier'), { status: 429 });
    const { client } = await makeClient(fakeGenai({ failPlan: () => daily }), { model: 'flash' });
    const s = await reviewStored({ db, client, log: quiet });
    assert.equal(s.passed + s.removed, 0);
    assert.equal(s.left, 3);
    assert.match(s.stoppedReason, /하루 요청 수/);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM questions WHERE checked_by = 'flash'").get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM questions').get().n, 4);
  });

  test('개수 제한: 2개만 검사하면 나머지는 다음 차례', async () => {
    const db = setup();
    const genai = fakeGenai({ answers: answerMap(G1, AI_WRONG, S1) });
    const { client } = await makeClient(genai, { model: 'flash' });
    const s = await reviewStored({ db, client, limit: 2, log: quiet });
    assert.equal(s.total, 2);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM questions WHERE checked_by IS NOT 'flash'").get().n, 1);
  });
});

describe('재채점 (채점못함 문제 살리기)', () => {
  const setup = () => {
    const db = openDb(':memory:');
    const ungraded = [{ code: '채점못함', detail: '채점 중 한도 초과' }];
    insertRejected(db, prepareCandidate(G1), 'ai_check', ungraded, 'gen-model');
    insertRejected(db, prepareCandidate(AI_WRONG), 'ai_check', ungraded, 'gen-model');
    insertRejected(db, prepareCandidate(H1), 'ai_check', ungraded, 'gen-model');
    insertRejected(db, TIME_BAD, 'code_check', [{ code: '시간표현', detail: 'x' }]); // 대상 아님
    return db;
  };

  test('통과하면 창고로 옮기고 탈락 기록 삭제, 다시 틀리면 이유만 바뀜', async () => {
    const db = setup();
    insertQuestion(db, prepareCandidate(Q('역사', '조선을 세운 왕은 누구일까요?', ['세종', '태조', '정조', '영조'], 0))); // H1과 같은 정답·분야 → 중복
    const genai = fakeGenai({ answers: answerMap(G1, AI_WRONG, H1), wrongOn: [AI_WRONG.question] });
    const { client } = await makeClient(genai);
    const s = await recheckPending({ db, client, log: quiet });

    assert.equal(s.total, 3);
    assert.equal(s.saved, 1); // G1
    assert.equal(s.rejected, 2); // AI_WRONG(정답불일치), H1(중복)
    assert.equal(genai.calls.length, 1); // 채점 1번만 (새로 출제 안 함)
    const moved = db.prepare('SELECT * FROM questions WHERE question = ?').get(G1.question);
    assert.equal(moved.model, 'gen-model');
    const left = recentRejected(db, 10).map((r) => r.reason_code).sort();
    assert.deepEqual(left, ['시간표현', '정답불일치', '중복-같은정답·분야']);
    assert.match(recentRejected(db, 10).find((r) => r.reason_code === '정답불일치').reason_detail, /^\[재채점\]/);
  });

  test('재채점 중 한도 초과 → 아무것도 안 바뀌고 다음에 다시 시도 가능', async () => {
    const db = setup();
    const daily = Object.assign(new Error('quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier'), { status: 429 });
    const { client } = await makeClient(fakeGenai({ failPlan: () => daily }));
    const s = await recheckPending({ db, client, log: quiet });
    assert.equal(s.saved, 0);
    assert.equal(s.left, 3);
    assert.match(s.stoppedReason, /하루 요청 수/);
    assert.equal(recentRejected(db, 10).filter((r) => r.reason_code === '채점못함').length, 3);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM questions').get().n, 0);
  });
});

describe('난이도만 틀린 문제는 맞는 난이도로 저장', () => {
  test('출제: 난이도만 틀리면 AI가 본 난이도로 저장 (목표 개수에는 안 셈), 다른 문제도 있으면 탈락', async () => {
    const db = openDb(':memory:');
    const genai = fakeGenai({
      batches: [[H1], [A1], [G1]], // 한 번에 필요한 만큼(1개)만 쓰므로 한 묶음에 하나씩
      answers: answerMap(H1, A1, G1),
      difficultyOn: { [H1.question]: 'normal', [A1.question]: 'normal' },
      factErrorOn: [A1.question],
    });
    const { client } = await makeClient(genai);
    const s = await runFactory({ db, client, difficulty: 'easy', count: 1, log: quiet, rng: seededRng() });
    assert.equal(s.saved, 1);
    assert.equal(s.relabeled, 1);
    assert.deepEqual(s.relabeledByDifficulty, { normal: 1 });
    const rows = Object.fromEntries(db.prepare('SELECT question, difficulty FROM questions').all().map((r) => [r.question, r.difficulty]));
    assert.deepEqual(rows, { [H1.question]: 'normal', [G1.question]: 'easy' });
    const [rej] = recentRejected(db, 5);
    assert.equal(rej.question, A1.question); // 난이도 + 사실오류 → 탈락
    assert.match(genai.calls[1].config.systemInstruction, /suggested_difficulty/);
  });

  test('재검수: 난이도만 틀린 저장 문제는 빼지 않고 난이도만 바꿈', async () => {
    const db = openDb(':memory:');
    insertQuestion(db, prepareCandidate({ ...H1, difficulty: 'hard' }), 'lite', 'lite');
    const genai = fakeGenai({ answers: answerMap(H1), difficultyOn: { [H1.question]: 'easy' } });
    const { client } = await makeClient(genai, { model: 'flash' });
    const s = await reviewStored({ db, client, log: quiet });
    assert.deepEqual([s.passed, s.relabeled, s.removed], [0, 1, 0]);
    assert.deepEqual({ ...db.prepare('SELECT difficulty, checked_by FROM questions').get() }, { difficulty: 'easy', checked_by: 'flash' });
  });

  test('되살리기: 난이도 판단', () => {
    assert.equal(decideDifficulty('hard', '난이도불일치: hard 기준에 맞지 않음 (AI 의견: 대중적인 상식이라 너무 쉽습니다.)'), 'normal');
    assert.equal(decideDifficulty('normal', '난이도불일치: normal 기준에 맞지 않음, AI 판단 easy'), 'easy');
    assert.equal(decideDifficulty('easy', '(AI 의견: 전문적인 내용이라 어렵습니다.)'), 'normal');
    assert.equal(decideDifficulty('easy', '(AI 의견: 너무 쉽습니다.)'), null); // 더 내려갈 곳 없음
    assert.equal(decideDifficulty('hard', '난이도불일치: hard 기준에 맞지 않음'), null); // 의견 없음 → 애매
  });

  test('되살리기: 미리 보기는 아무것도 안 바꾸고, apply 때 옮김 (겹침·애매·다른 이유 섞인 것은 그대로)', () => {
    const db = openDb(':memory:');
    insertQuestion(db, prepareCandidate(G1), 'm', 'm');
    const hard = (q) => ({ ...q, difficulty: 'hard' });
    const tooEasy = [{ code: '난이도불일치', detail: 'hard 기준에 맞지 않음 (AI 의견: 초등학생도 아는 쉬운 문제입니다.)' }];
    insertRejected(db, prepareCandidate(hard(H1)), 'ai_check', tooEasy, 'gen');
    insertRejected(db, prepareCandidate(hard(S1)), 'ai_check', [{ code: '난이도불일치', detail: 'hard 기준에 맞지 않음, AI 판단 easy' }], 'gen');
    insertRejected(db, prepareCandidate(hard(L1)), 'ai_check', [{ code: '난이도불일치', detail: 'hard 기준에 맞지 않음' }], 'gen'); // 애매
    insertRejected(db, prepareCandidate(hard(A1)), 'ai_check', [...tooEasy, { code: '사실오류', detail: '틀림' }], 'gen'); // 다른 이유도 있음
    insertRejected(db, prepareCandidate(hard(G1)), 'ai_check', tooEasy, 'gen'); // 창고와 겹침

    const preview = rescueDifficultyRejects({ db, log: quiet });
    assert.equal(preview.moved.length, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM questions').get().n, 1);

    const s = rescueDifficultyRejects({ db, apply: true, log: quiet });
    assert.deepEqual(s.moved.map((m) => `${m.from}→${m.to}`), ['hard→normal', 'hard→easy']);
    assert.deepEqual(s.skipped, { unclear: 1, codeCheck: 0, duplicate: 1 });
    const rows = db.prepare('SELECT question, difficulty, model, checked_by FROM questions ORDER BY id').all();
    assert.deepEqual(rows.slice(1).map((r) => [r.question, r.difficulty, r.model, r.checked_by]), [
      [H1.question, 'normal', 'gen', null],
      [S1.question, 'easy', 'gen', null],
    ]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rejected').get().n, 3);
  });
});

describe('어려움 문제 출제 지시', () => {
  test('어려움 요청에만 "어려움 만드는 법"(너무 쉬웠던 예 포함)을 붙임', () => {
    const quotas = { 역사: 2, 과학: 1 };
    const hard = buildGeneratePrompt({ difficulty: 'hard', quotas, avoid: [] });
    const normal = buildGeneratePrompt({ difficulty: 'normal', quotas, avoid: [] });
    assert.ok(hard.includes(HARD_GUIDE) && /모나리자/.test(hard));
    assert.ok(!normal.includes(HARD_GUIDE));
    assert.match(hard, /정확히 3개/);
  });
});

describe('문제 들여오기 (Claude 등이 쓴 문제)', () => {
  test('형식·중복·Gemini 채점을 거쳐 통과만 저장, 출제자 이름 기록, 탈락은 이유와 함께', async () => {
    const db = openDb(':memory:');
    insertQuestion(db, prepareCandidate(H1), 'lite', 'flash'); // 이미 창고에 있는 문제
    const badFormat = { ...G1, choices: ['파리', '런던', '베를린'] };
    const genai = fakeGenai({ answers: answerMap(G1, S1, AI_WRONG), wrongOn: [AI_WRONG.question], difficultyOn: { [S1.question]: 'normal' } });
    const { client } = await makeClient(genai, { model: 'flash' });
    const s = await importQuestions({ db, questions: [G1, H1, badFormat, S1, AI_WRONG], model: 'claude-test', checkClient: client, log: quiet });
    assert.equal(s.saved, 1); // G1
    assert.equal(s.relabeled, 1); // S1: 난이도만 달라 normal 로 저장
    assert.deepEqual(s.rejected, { code_check: 1, duplicate: 1, ai_check: 1 });
    assert.equal(genai.calls.length, 1);
    const g = db.prepare('SELECT model, checked_by FROM questions WHERE question = ?').get(G1.question);
    assert.deepEqual({ ...g }, { model: 'claude-test', checked_by: 'flash' });
    assert.equal(db.prepare('SELECT difficulty FROM questions WHERE question = ?').get(S1.question).difficulty, 'normal');
    const rej = recentRejected(db, 10);
    assert.ok(rej.every((r) => r.model === 'claude-test'));
  });

  test('한 번에 30개까지만 검사, 채점 한도 초과면 저장 없이 채점못함으로 남김', async () => {
    const db = openDb(':memory:');
    // 서로 전혀 다른 글자로 만든 문제 32개 (중복 검사에 안 걸리게)
    const word = (i, k) => Array.from({ length: 8 }, (_, j) => String.fromCharCode(0xac00 + ((i * 7919 + k * 104729 + j * 31337) % 11172))).join('');
    const many = Array.from({ length: 32 }, (_, i) => ({ ...G1, question: `${word(i, 0)} ${word(i, 1)}?`, choices: [0, 1, 2, 3].map((k) => word(i, k + 2)) }));
    const daily = Object.assign(new Error('quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier'), { status: 429 });
    const { client } = await makeClient(fakeGenai({ failPlan: () => daily }), { model: 'flash' });
    const s = await importQuestions({ db, questions: many, model: 'claude-test', checkClient: client, log: quiet });
    assert.equal(s.used, 30);
    assert.equal(s.saved, 0);
    assert.equal(s.rejected.ai_check, 30);
    assert.match(s.stoppedReason, /하루 요청 수/);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM questions').get().n, 0);
  });
});

describe('신고 자동 점검', () => {
  const setup = () => {
    const db = openDb(':memory:');
    const ok = insertQuestion(db, prepareCandidate(G1), 'lite', 'lite');
    const wrong = insertQuestion(db, prepareCandidate(AI_WRONG), 'lite', 'lite');
    const few = insertQuestion(db, prepareCandidate(S1), 'lite', 'lite');
    const set = db.prepare('UPDATE questions SET report_count = ? WHERE id = ?');
    set.run(REPORT_CHECK_AT, ok);
    set.run(REPORT_CHECK_AT + 2, wrong);
    set.run(REPORT_CHECK_AT - 1, few); // 아직 기준 미만 → 점검 안 함
    return { db, ok, wrong, few };
  };

  test(`신고 ${REPORT_CHECK_AT}번: 문제없으면 신고 초기화, 틀리면 창고에서 뺌, 기준 미만은 그대로`, async () => {
    const { db, ok, wrong, few } = setup();
    const genai = fakeGenai({ answers: answerMap(G1, AI_WRONG), wrongOn: [AI_WRONG.question] });
    const { client } = await makeClient(genai, { model: 'flash' });
    const s = await checkReported({ db, client, log: quiet });
    assert.deepEqual([s.total, s.cleared, s.removed], [2, 1, 1]);
    assert.equal(genai.calls.length, 1);
    assert.ok(!genai.calls[0].contents.includes(S1.question));
    const get = (id) => db.prepare('SELECT report_count, checked_by FROM questions WHERE id = ?').get(id);
    assert.deepEqual({ ...get(ok) }, { report_count: 0, checked_by: 'flash' });
    assert.equal(get(wrong), undefined); // 창고에서 빠짐
    assert.equal(get(few).report_count, REPORT_CHECK_AT - 1);
    const [rej] = recentRejected(db, 5);
    assert.equal(rej.reason_code, '정답불일치');
    assert.match(rej.reason_detail, new RegExp(`신고 ${REPORT_CHECK_AT + 2}번 → 자동 점검 flash`));
    // 다시 돌려도 더 할 것이 없음
    assert.equal((await checkReported({ db, client, log: quiet })).total, 0);
  });

  test('난이도만 안 맞으면 난이도를 고치고 신고 초기화', async () => {
    const { db, ok } = setup();
    const genai = fakeGenai({ answers: answerMap(G1, AI_WRONG), difficultyOn: { [G1.question]: 'normal' } });
    const { client } = await makeClient(genai, { model: 'flash' });
    const s = await checkReported({ db, client, log: quiet });
    assert.equal(s.relabeled, 1);
    const row = db.prepare('SELECT report_count, difficulty FROM questions WHERE id = ?').get(ok);
    assert.deepEqual({ ...row }, { report_count: 0, difficulty: 'normal' });
  });

  test('한도 초과면 아무것도 안 바뀌고 (대결에서 빠진 채로) 다음에 다시', async () => {
    const { db } = setup();
    const daily = Object.assign(new Error('quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier'), { status: 429 });
    const { client } = await makeClient(fakeGenai({ failPlan: () => daily }), { model: 'flash' });
    const s = await checkReported({ db, client, log: quiet });
    assert.match(s.stoppedReason, /하루 요청 수/);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM questions WHERE report_count >= ?').get(REPORT_CHECK_AT).n, 2);
  });
});

describe('창고 백업·복원', () => {
  test('백업 → 빈 창고에 복원하면 번호·출제 횟수·신고·탈락 기록까지 똑같음, 비어 있지 않은 창고에는 안 넣음', () => {
    const db = openDb(':memory:');
    const id = insertQuestion(db, prepareCandidate(G1), 'gen', 'chk');
    insertQuestion(db, prepareCandidate(H1), 'gen', null);
    db.prepare('UPDATE questions SET used = 3, report_count = 1 WHERE id = ?').run(id);
    insertRejected(db, prepareCandidate(S1), 'ai_check', [{ code: '사실오류', detail: '틀림' }], 'gen');
    const data = exportStore(db);
    assert.deepEqual(data.counts, { questions: 2, rejected: 1 });
    assert.ok(Array.isArray(data.questions[0].choices) && data.questions[0].choices.length === 4); // 보기는 배열로 풀어서
    assert.equal(typeof data.rejected[0].raw_json, 'object'); // 읽기 쉽게 풀어서 저장

    const copy = openDb(':memory:');
    const text = JSON.stringify(data); // 실제로는 파일에 글자로 저장됨
    assert.ok(importStore(copy, JSON.parse(text)).ok);
    assert.deepEqual(exportStore(copy), data);
    assert.match(importStore(copy, data).error, /비어 있지 않습니다/);
    assert.match(importStore(openDb(':memory:'), { hello: 1 }).error, /백업 파일이 아닙니다/);
  });

  test('새 서버: 빈 창고만 백업으로 채우고, 문제가 있거나 백업이 없으면 그대로', () => {
    const src = openDb(':memory:');
    insertQuestion(src, prepareCandidate(G1), 'gen', 'chk');
    const data = exportStore(src);

    const fresh = openDb(':memory:');
    assert.equal(seedIfEmpty(fresh, () => data), 1);
    assert.equal(seedIfEmpty(fresh, () => data), 0); // 두 번째는 이미 차 있어서 안 함
    assert.equal(fresh.prepare('SELECT COUNT(*) AS n FROM questions').get().n, 1);
    assert.equal(seedIfEmpty(openDb(':memory:'), () => { throw new Error('파일 없음'); }), 0);
  });
});

describe('기타 안전장치', () => {
  test('에러 종류 판별', () => {
    assert.equal(classifyError({ status: 429, message: 'x' }), 'rate');
    assert.equal(classifyError({ status: 429, message: 'PerDay' }), 'daily');
    assert.equal(classifyError({ status: 400, message: 'API key not valid. Please pass a valid API key.' }), 'auth');
    assert.equal(classifyError({ status: 404, message: 'models/x is not found' }), 'model');
    assert.equal(classifyError({ status: 503, message: 'The model is overloaded' }), 'server');
    assert.equal(classifyError(new TypeError('fetch failed')), 'network');
    assert.equal(retryDelayFrom({ message: '"retryDelay": "37s"' }), 38000);
  });
  test('API 키처럼 생긴 문자열은 출력에서 가려짐', () => {
    const fakeKey = 'AIza' + 'X'.repeat(35);
    assert.equal(redact(`error with ${fakeKey} inside`), 'error with *** inside');
    assert.equal(redact('https://x.com/v1?key=abc123&alt=json'), 'https://x.com/v1?key=***&alt=json');
  });
  test('분야 배분: 적게 저장된 분야부터 채움', () => {
    const q = distributeCategories(3, { 역사: 5, 과학: 5, 지리: 5, '문화·예술': 0, 스포츠: 0, 생활상식: 0 });
    assert.deepEqual(q, { 역사: 0, 과학: 0, 지리: 0, '문화·예술': 1, 스포츠: 1, 생활상식: 1 });
  });
});
