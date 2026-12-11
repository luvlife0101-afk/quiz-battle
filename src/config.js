// 설정값 모음. 비밀값(API 키)과 모델 이름은 .env 에서만 읽는다 — 코드에 직접 쓰지 않는다.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

try {
  process.loadEnvFile(path.join(ROOT, '.env'));
} catch {
  // .env 가 없으면 그냥 넘어간다 (make 명령에서 키가 없다고 안내함)
}

function intFromEnv(name, fallback) {
  const n = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export const config = {
  apiKey: (process.env.GEMINI_API_KEY ?? '').trim(),
  model: (process.env.GEMINI_MODEL ?? '').trim(),
  // 채점(AI 교차 채점·재채점)만 다른 모델로 할 때. 비워두면 GEMINI_MODEL 과 같은 모델로 채점.
  checkModel: (process.env.GEMINI_CHECK_MODEL ?? '').trim() || (process.env.GEMINI_MODEL ?? '').trim(),
  // (선택) 어려움(hard) 문제만 다른(더 똑똑한) 모델로 출제할 때. 비워두면 GEMINI_MODEL 로 출제.
  hardModel: (process.env.GEMINI_HARD_MODEL ?? '').trim() || (process.env.GEMINI_MODEL ?? '').trim(),
  // .env 에 GEMINI_CHECK_MODEL 을 직접 적었는지 (재검수는 이게 있어야 함)
  checkModelSet: (process.env.GEMINI_CHECK_MODEL ?? '').trim() !== '',
  dbPath: process.env.QUIZ_DB_PATH || path.join(ROOT, 'data', 'quiz.db'),
  // 무료 등급 Flash는 분당 요청 수가 적다. 호출 사이에 이만큼 쉰다.
  callIntervalMs: intFromEnv('GEMINI_CALL_INTERVAL_MS', 13000),
};

/** 로그·화면 출력에서 API 키처럼 보이는 문자열을 가린다. */
export function redact(text) {
  let s = String(text ?? '');
  if (config.apiKey && config.apiKey.length >= 8) s = s.split(config.apiKey).join('***');
  return s.replace(/AIza[0-9A-Za-z_-]{20,}/g, '***').replace(/([?&]key=)[^&\s"']+/gi, '$1***');
}
