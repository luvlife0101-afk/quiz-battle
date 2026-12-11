// 명령어: 다른 곳에서 쓴 문제 들여오기
//   npm run import -- 파일.json                      → 검사(형식·중복·Gemini 채점) 통과한 것만 창고에
//   npm run import -- 파일.json --check=gemini-3.5-flash   (이번만 채점 모델 바꾸기)
// 파일 모양: { "model": "claude-opus-5-5", "questions": [ {question, choices, answer_index, explanation, difficulty, category}, ... ] }
//            (문제 배열만 있어도 됨. 그때 출제자는 'claude')
// 한 번에 30개까지.
import fs from 'node:fs';
import path from 'node:path';
import { config, ROOT, redact } from '../config.js';
import { openDb } from '../db/index.js';
import { createGeminiClient } from '../factory/geminiClient.js';
import { importQuestions } from '../factory/importer.js';

const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split('=')[1]?.trim();
const file = args.find((a) => !a.startsWith('--'));

async function main() {
  if (!file) {
    console.log('⛔ 들여올 파일을 적어 주세요. 예: npm run import -- data/import/claude-hard-1.json');
    process.exitCode = 1;
    return;
  }
  const full = path.resolve(ROOT, file);
  let data;
  try {
    data = JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch (e) {
    console.log(`⛔ 파일을 읽지 못했습니다: ${e.message}`);
    process.exitCode = 1;
    return;
  }
  const questions = Array.isArray(data) ? data : data?.questions;
  const model = (Array.isArray(data) ? null : data?.model) || 'claude';
  if (!Array.isArray(questions) || !questions.length) {
    console.log('⛔ 파일에 문제가 없습니다. { "questions": [ ... ] } 모양이어야 합니다.');
    process.exitCode = 1;
    return;
  }
  const checkModel = flag('check') || config.checkModel;
  if (!config.apiKey || !checkModel) {
    console.log('⛔ 채점에 쓸 Gemini 키와 채점 모델이 .env 에 있어야 합니다.');
    process.exitCode = 1;
    return;
  }

  console.log(`📥 문제 들여오기 — ${questions.length}개 (출제 ${model} / 채점 ${checkModel})`);
  const db = openDb(config.dbPath);
  const checkClient = await createGeminiClient({ apiKey: config.apiKey, model: checkModel, intervalMs: config.callIntervalMs });
  try {
    const s = await importQuestions({ db, questions, model, checkClient });
    const r = s.rejected;
    console.log('\n──────── 결과 ────────');
    console.log(`✅ 저장: ${s.saved}개${s.relabeled ? ` (+ 난이도 바꿔 저장 ${s.relabeled}개)` : ''} / 검사한 문제 ${s.used}개`);
    console.log(`❌ 탈락: ${r.code_check + r.duplicate + r.ai_check}개 (코드 검사 ${r.code_check}, 중복 검사 ${r.duplicate}, AI 교차 채점 ${r.ai_check})`);
    if (s.checkCalls != null) console.log(`📡 Gemini 채점 호출: ${s.checkCalls}번`);
    if (s.stoppedReason) console.log(`⛔ 중간에 멈춤: ${s.stoppedReason}`);
    if (r.code_check + r.duplicate + r.ai_check) console.log('탈락 문제는 npm run rejected 로 확인할 수 있습니다.');
  } catch (e) {
    console.log(`⛔ 오류: ${redact(e?.message ?? e)}`);
    process.exitCode = 1;
  } finally {
    db.close();
  }
}
await main();
