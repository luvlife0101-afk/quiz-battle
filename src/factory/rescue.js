// 되살리기: AI 채점에서 '난이도만' 안 맞아 탈락한 문제를 맞는 난이도로 옮겨 창고에 넣는다.
// Gemini를 부르지 않는다. 정답·애매함·사실 오류는 이미 통과한 문제들이다.
//  - 탈락 기록에 "AI 판단 normal" 처럼 AI가 본 난이도가 있으면 그대로 따른다.
//  - 없으면(예전 기록) AI 의견 글로 판단: "쉽다"면 한 단계 아래, "어렵다"면 한 단계 위. 애매하면 건드리지 않는다.
//  - 옮기기 전에 코드 검사·중복 검사를 다시 한다 (창고가 그사이 바뀌었을 수 있음).
//  - 채점 표시(checked_by)는 비워 둔다 → 나중에 npm run review 가 지금 채점 모델로 다시 확인한다.
import { DIFFICULTIES } from '../quiz/rules.js';
import { difficultyOnlyRejects, loadDuplicateIndex, promoteRejected } from '../db/questionStore.js';
import { codeCheck, prepareCandidate } from './codeCheck.js';
import { findDuplicate } from './duplicateCheck.js';

const EASIER = /쉽|쉬운|쉬워|기초|초등|대중적|널리 알려|잘 알려/;
const HARDER = /어렵|어려운|어려워|전문적|까다롭/;

/** 탈락 기록 하나를 보고 옮길 난이도를 정한다. 정할 수 없으면 null */
export function decideDifficulty(from, detail) {
  const said = /AI 판단 (easy|normal|hard)/.exec(detail ?? '');
  if (said) return said[1] !== from ? said[1] : null;
  const i = DIFFICULTIES.indexOf(from);
  if (i < 0) return null;
  const easier = EASIER.test(detail ?? '');
  const harder = HARDER.test(detail ?? '');
  if (easier === harder) return null; // 둘 다 없거나 둘 다 있으면 애매
  return DIFFICULTIES[i + (easier ? -1 : 1)] ?? null;
}

/**
 * @param apply false 면 무엇을 옮길지 보여주기만 한다
 */
export function rescueDifficultyRejects({ db, apply = false, log = console.log, rng = Math.random }) {
  const rows = difficultyOnlyRejects(db);
  const summary = { total: rows.length, moved: [], skipped: { unclear: 0, codeCheck: 0, duplicate: 0 } };
  const existing = loadDuplicateIndex(db);
  const taken = [];
  for (const row of rows) {
    const to = row.raw ? decideDifficulty(row.difficulty, row.detail) : null;
    if (!to) {
      summary.skipped.unclear++;
      continue;
    }
    const raw = { ...row.raw, difficulty: to };
    if (!codeCheck(raw, to).ok) {
      summary.skipped.codeCheck++;
      continue;
    }
    const cand = prepareCandidate(raw, rng);
    const dup = findDuplicate(cand, [...existing, ...taken]);
    if (dup) {
      summary.skipped.duplicate++;
      continue;
    }
    taken.push(cand);
    const item = { rejectedId: row.id, from: row.difficulty, to, category: cand.category, question: cand.question };
    if (apply) item.id = promoteRejected(db, row.id, cand, row.model, null);
    summary.moved.push(item);
    log(`  ${apply ? '↪️ 옮김' : '→ 옮길 예정'}${item.id ? ` #${item.id}` : ''} [${item.from}→${item.to}/${item.category}] ${short(item.question)}`);
  }
  return summary;
}

function short(s, n = 40) {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, n)}…` : t;
}
