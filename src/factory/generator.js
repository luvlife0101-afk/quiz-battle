// 출제: Gemini에게 문제를 만들게 한다.
import { CATEGORIES } from '../quiz/rules.js';
import { buildGeneratePrompt, GENERATE_SCHEMA, GENERATE_SYSTEM } from './prompts.js';
import { BadResponseError } from './geminiClient.js';

/** 분야를 고르게: 저장된 수가 적은 분야부터 하나씩 배정 */
export function distributeCategories(n, existingCounts = {}, rng = Math.random) {
  const load = Object.fromEntries(CATEGORIES.map((c) => [c, existingCounts[c] ?? 0]));
  const quotas = Object.fromEntries(CATEGORIES.map((c) => [c, 0]));
  for (let i = 0; i < n; i++) {
    const min = Math.min(...CATEGORIES.map((c) => load[c] + quotas[c]));
    const pool = CATEGORIES.filter((c) => load[c] + quotas[c] === min);
    quotas[pool[Math.floor(rng() * pool.length)]]++;
  }
  return quotas;
}

/** @returns 원본 문제 배열 (각 문제에 difficulty 를 붙여서) */
export async function generateQuestions(client, { difficulty, quotas, avoid }) {
  const data = await client.generateJson({
    systemInstruction: GENERATE_SYSTEM,
    prompt: buildGeneratePrompt({ difficulty, quotas, avoid }),
    schema: GENERATE_SCHEMA,
    temperature: 0.9,
  });
  if (!data || !Array.isArray(data.questions)) throw new BadResponseError('응답에 questions 목록이 없습니다');
  return data.questions.map((q) => ({ ...q, difficulty }));
}
