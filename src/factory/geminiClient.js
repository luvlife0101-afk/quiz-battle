// Gemini 호출 담당: 호출 간격 지키기 + 한도 초과(429) 재시도 + JSON 응답 파싱.
// 실패해도 프로그램이 죽지 않도록, 에러를 종류별로 나눠서 던진다.
import { redact } from '../config.js';

/** 한도 초과가 계속되거나 하루 한도를 다 씀 → 이번 실행을 멈춰야 함 */
export class QuotaExceededError extends Error {}
/** 키 오류, 모델 이름 오류 등 → 이번 실행을 멈춰야 함 */
export class GeminiFatalError extends Error {}
/** 응답이 비었거나 JSON이 깨짐 → 이번 회차만 건너뛰면 됨 */
export class BadResponseError extends Error {}

const RETRY_BACKOFF_MS = [15000, 30000, 60000];
const MAX_RETRY_WAIT_MS = 90000;

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

function statusOf(err) {
  if (Number.isInteger(err?.status)) return err.status;
  const m = String(err?.message ?? '').match(/"code"\s*:\s*(\d{3})|\b(4\d\d|5\d\d)\b/);
  return m ? Number(m[1] ?? m[2]) : null;
}

/** 에러 종류 판별 */
export function classifyError(err) {
  const msg = String(err?.message ?? err ?? '');
  const status = statusOf(err);
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg)) {
    return /PerDay|per day|daily/i.test(msg) ? 'daily' : 'rate';
  }
  if (/API key not valid|API_KEY_INVALID|PERMISSION_DENIED|UNAUTHENTICATED/i.test(msg) || status === 401 || status === 403) {
    return 'auth';
  }
  if (status === 404 || /NOT_FOUND|is not found|not supported for generateContent/i.test(msg)) return 'model';
  if ([500, 502, 503, 504].includes(status) || /UNAVAILABLE|overloaded|INTERNAL|DEADLINE_EXCEEDED/i.test(msg)) {
    return 'server';
  }
  if (/fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network/i.test(msg)) return 'network';
  if (status === 400) return 'bad_request';
  return 'unknown';
}

/** 에러 메시지에 "retryDelay": "37s" 가 있으면 그만큼 기다린다 */
export function retryDelayFrom(err) {
  const m = String(err?.message ?? '').match(/retryDelay\\?"?\s*:\s*\\?"?(\d+(?:\.\d+)?)s/);
  if (!m) return null;
  return Math.min(Math.ceil(Number(m[1]) * 1000) + 1000, MAX_RETRY_WAIT_MS);
}

/**
 * @param opts.genai   테스트용 가짜 객체를 넣을 수 있음 (없으면 진짜 @google/genai 사용)
 */
export async function createGeminiClient({
  apiKey,
  model,
  intervalMs = 13000,
  maxRetries = 3,
  log = console.log,
  sleep = defaultSleep,
  genai = null,
}) {
  let ai = genai;
  if (!ai) {
    const { GoogleGenAI } = await import('@google/genai');
    ai = new GoogleGenAI({ apiKey });
  }
  let lastCallAt = 0;
  const stats = { calls: 0 };

  async function paced() {
    const wait = lastCallAt + intervalMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastCallAt = Date.now();
    stats.calls++;
  }

  /** JSON(구조화 출력)으로 응답을 받아 객체로 돌려준다. */
  async function generateJson({ systemInstruction, prompt, schema, temperature = 0.8 }) {
    let badResponses = 0;
    for (let attempt = 0; ; attempt++) {
      await paced();
      let res;
      try {
        res = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            systemInstruction,
            temperature,
            responseMimeType: 'application/json',
            responseJsonSchema: schema,
          },
        });
      } catch (err) {
        const kind = classifyError(err);
        const safeMsg = redact(err?.message ?? err).slice(0, 300);
        if (kind === 'daily') {
          throw new QuotaExceededError(`${model}의 오늘 무료 한도(하루 요청 수)를 다 썼습니다. 내일 다시 실행하세요.`);
        }
        if (kind === 'auth') throw new GeminiFatalError('API 키가 올바르지 않거나 권한이 없습니다. .env 의 GEMINI_API_KEY를 확인하세요.');
        if (kind === 'model') throw new GeminiFatalError(`모델을 찾을 수 없습니다. .env 의 GEMINI_MODEL 이름을 확인하세요. (${safeMsg})`);
        const retryable = kind === 'rate' || kind === 'server' || kind === 'network';
        if (retryable && attempt < maxRetries) {
          const delay = retryDelayFrom(err) ?? RETRY_BACKOFF_MS[Math.min(attempt, RETRY_BACKOFF_MS.length - 1)];
          const why = kind === 'rate' ? '한도 초과(429)' : kind === 'server' ? 'Gemini 서버 혼잡' : '네트워크 오류';
          log(`  ⏳ ${why} — ${Math.round(delay / 1000)}초 기다렸다 다시 시도합니다 (${attempt + 1}/${maxRetries})`);
          await sleep(delay);
          continue;
        }
        if (kind === 'rate') throw new QuotaExceededError(`${model} 한도 초과(429)가 ${maxRetries}번 재시도 후에도 계속됩니다.`);
        throw new GeminiFatalError(`Gemini 호출 실패 (${kind}): ${safeMsg}`);
      }

      const text = res?.text;
      try {
        if (!text) throw new Error('빈 응답');
        return JSON.parse(text);
      } catch (e) {
        badResponses++;
        if (badResponses <= 1) {
          log(`  ⚠️ 응답을 읽지 못했습니다(${e.message}). 한 번 더 요청합니다.`);
          continue;
        }
        throw new BadResponseError(`응답을 JSON으로 읽지 못했습니다: ${e.message}`);
      }
    }
  }

  return { generateJson, stats, model };
}
