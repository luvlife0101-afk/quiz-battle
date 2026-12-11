// 대결 규칙 (숫자만 바꾸면 게임 규칙이 바뀐다)
import { findBadWord } from './nicknameFilter.js';
import { CATEGORIES } from '../quiz/rules.js';

/** 방의 분야: null = 🎲 랜덤(모든 분야 섞어서), 아니면 분야 이름 하나 */
export function cleanCategory(c) {
  return CATEGORIES.includes(c) ? c : null;
}

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 4;
export const NICK_MAX = 10;

// 한 판 문제 구성: 쉬운 것부터
export const ROUND_PLAN = [
  { difficulty: 'easy', count: 3 },
  { difficulty: 'normal', count: 4 },
  { difficulty: 'hard', count: 3 },
];
export const QUESTIONS_PER_GAME = ROUND_PLAN.reduce((a, r) => a + r.count, 0);

// 시간 (밀리초)
export const TIMING = {
  countdownMs: 3000, // 게임 시작 전 3·2·1
  questionMs: 10000, // 문제당 제한 시간
  revealMs: 5000, // 정답·해설 보여주는 시간
};

// 연결이 끊긴 사람의 자리를 맡아 두는 시간. 이 안에 다시 들어오면 점수·방장 그대로 이어서.
export const RECONNECT_GRACE_MS = 60000;

// 서버 보호: 동시에 열려 있을 수 있는 방의 최대 수 (방 번호는 4자리라 9000개가 한계)
export const MAX_ROOMS = 1000;
// 첫 화면 '공개 방' 목록에 한 번에 보여 주는 방 수
export const PUBLIC_LIST_MAX = 20;
// 서버 보호: 한 곳(IP)에서 1분에 만들 수 있는 방 수
export const ROOM_CREATE_LIMIT = { max: 10, windowMs: 60000 };

// 대결 중 '이 문제 이상해요' 신고가 이만큼 쌓이면 Gemini로 자동 점검한다.
//   문제없으면 신고를 0으로 되돌리고, 틀렸으면 창고에서 뺀다. 점검이 끝날 때까지는 대결에 내지 않는다.
// 신고 횟수는 서로 다른 판(방)에서 받은 것만 센다 — 한 판에서 여러 명이 신고해도 1번.
export const REPORT_CHECK_AT = 10;

// 점수: 맞히면 기본 500점 + 남은 시간 비율만큼 최대 500점. 틀리거나 안 풀면 0점.
export const SCORE_BASE = 500;
export const SCORE_SPEED = 500;

export function scoreFor(correct, elapsedMs, limitMs) {
  if (!correct) return 0;
  const left = Math.min(Math.max(limitMs - elapsedMs, 0), limitMs);
  return SCORE_BASE + Math.round((SCORE_SPEED * left) / limitMs);
}

/** 닉네임 정리: 앞뒤 공백 제거, 연속 공백 하나로. 틀리면 이유 문자열 반환 */
export function cleanNickname(raw) {
  const nick = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!nick) return { error: '닉네임을 입력하세요.' };
  if ([...nick].length > NICK_MAX) return { error: `닉네임은 ${NICK_MAX}글자까지입니다.` };
  if (findBadWord(nick)) return { error: '사용할 수 없는 말이 들어 있어요. 다른 닉네임을 써주세요.' };
  return { nick };
}

/** 화면 첫 페이지 '게임 방법'에 보여줄 규칙 (이 파일 숫자를 바꾸면 안내도 같이 바뀜) */
export function publicRules(timing = TIMING) {
  return {
    minPlayers: MIN_PLAYERS,
    maxPlayers: MAX_PLAYERS,
    plan: ROUND_PLAN,
    total: QUESTIONS_PER_GAME,
    questionSec: Math.round(timing.questionMs / 1000),
    scoreBase: SCORE_BASE,
    scoreMax: SCORE_BASE + SCORE_SPEED,
    categories: CATEGORIES,
  };
}
