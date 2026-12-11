// 창고 읽기/쓰기 함수 모음. SQL은 여기에만 둔다.
import { REPORT_CHECK_AT } from '../game/rules.js';

function rowToQuestion(r) {
  return { ...r, choices: JSON.parse(r.choices) };
}

/** 검수를 모두 통과한 문제를 저장하고 새 번호(id)를 돌려준다. */
export function insertQuestion(db, q, model = null, checkedBy = null) {
  const res = db
    .prepare(
      `INSERT INTO questions
        (question, choices, answer_index, explanation, difficulty, category, question_norm, answer_norm, model, checked_by)
       VALUES (:question, :choices, :answer_index, :explanation, :difficulty, :category, :question_norm, :answer_norm, :model, :checked_by)`
    )
    .run({
      question: q.question,
      choices: JSON.stringify(q.choices),
      answer_index: q.answer_index,
      explanation: q.explanation,
      difficulty: q.difficulty,
      category: q.category,
      question_norm: q.question_norm,
      answer_norm: q.answer_norm,
      model,
      checked_by: checkedBy,
    });
  return Number(res.lastInsertRowid);
}

function formatReasons(reasons) {
  const list = reasons.length ? reasons : [{ code: '알수없음', detail: '' }];
  return { code: list[0].code, detail: list.map((r) => (r.detail ? `${r.code}: ${r.detail}` : r.code)).join(' / ') };
}

/** 채점을 못 받아 탈락한 이유 코드 — 재채점(recheck) 대상 */
export const RECHECK_REASON_CODES = ['채점못함', 'AI응답누락'];

/** 탈락한 문제를 이유와 함께 저장한다. reasons = [{code, detail}] */
export function insertRejected(db, raw, stage, reasons, model = null) {
  const { code, detail } = formatReasons(reasons);
  const { tempId, question_norm, answer_norm, ...original } = raw ?? {};
  db.prepare(
    `INSERT INTO rejected (raw_json, question, difficulty, category, stage, reason_code, reason_detail, model)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    JSON.stringify(original),
    typeof raw?.question === 'string' ? raw.question : null,
    typeof raw?.difficulty === 'string' ? raw.difficulty : null,
    typeof raw?.category === 'string' ? raw.category : null,
    stage,
    code,
    detail,
    model
  );
}

/** 재채점 대상: 채점을 못 받고 탈락한 문제들 (오래된 것부터) */
export function pendingRechecks(db, limit) {
  const marks = RECHECK_REASON_CODES.map(() => '?').join(', ');
  return db
    .prepare(`SELECT id, raw_json, model FROM rejected WHERE reason_code IN (${marks}) ORDER BY id LIMIT ?`)
    .all(...RECHECK_REASON_CODES, limit)
    .map((r) => {
      let raw = null;
      try {
        raw = JSON.parse(r.raw_json);
      } catch {
        raw = null;
      }
      return { id: r.id, raw, model: r.model };
    });
}

/** 되살리기 후보: AI 채점에서 '난이도불일치' 하나만으로 탈락한 문제 */
export function difficultyOnlyRejects(db) {
  return db
    .prepare(
      `SELECT id, raw_json, model, difficulty, reason_detail FROM rejected
       WHERE stage = 'ai_check' AND reason_code = '난이도불일치' AND reason_detail NOT LIKE '% / %' ORDER BY id`
    )
    .all()
    .map((r) => {
      let raw = null;
      try {
        raw = JSON.parse(r.raw_json);
      } catch {
        raw = null;
      }
      return { id: r.id, raw, model: r.model, difficulty: r.difficulty, detail: r.reason_detail };
    });
}

export function countPendingRechecks(db) {
  const marks = RECHECK_REASON_CODES.map(() => '?').join(', ');
  return db.prepare(`SELECT COUNT(*) AS n FROM rejected WHERE reason_code IN (${marks})`).get(...RECHECK_REASON_CODES).n;
}

/** 재채점 결과 다시 탈락: 그 탈락 기록의 단계·이유만 새로 바꾼다 */
export function updateRejectedReason(db, id, stage, reasons) {
  const { code, detail } = formatReasons(reasons);
  db.prepare('UPDATE rejected SET stage = ?, reason_code = ?, reason_detail = ? WHERE id = ?').run(stage, code, `[재채점] ${detail}`, id);
}

/** 재채점 통과: 창고에 저장하고 탈락 기록은 지운다 (둘이 한 묶음으로 처리됨) */
export function promoteRejected(db, rejectedId, q, model = null, checkedBy = null) {
  db.exec('BEGIN');
  try {
    const id = insertQuestion(db, q, model, checkedBy);
    db.prepare('DELETE FROM rejected WHERE id = ?').run(rejectedId);
    db.exec('COMMIT');
    return id;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** 재검수에서 난이도만 안 맞은 문제: 맞는 난이도로 바꾸고 채점 완료 표시 */
export function relabelQuestion(db, id, difficulty, checkModel) {
  db.prepare('UPDATE questions SET difficulty = ?, checked_by = ? WHERE id = ?').run(difficulty, checkModel, id);
}

/** 재검수 대상: 지정한 채점 모델의 채점을 아직 안 받은 저장 문제 (오래된 것부터) */
export function questionsToReview(db, checkModel, limit) {
  return db
    .prepare('SELECT * FROM questions WHERE checked_by IS NULL OR checked_by <> ? ORDER BY id LIMIT ?')
    .all(checkModel, limit)
    .map(rowToQuestion);
}

export function countToReview(db, checkModel) {
  return db.prepare('SELECT COUNT(*) AS n FROM questions WHERE checked_by IS NULL OR checked_by <> ?').get(checkModel).n;
}

/** 재검수 통과: 채점 모델 기록만 바꾼다 */
export function markChecked(db, id, checkModel) {
  db.prepare('UPDATE questions SET checked_by = ? WHERE id = ?').run(checkModel, id);
}

/** 재검수 탈락: 창고에서 빼서 탈락함으로 옮긴다 (한 묶음 처리) */
export function demoteQuestion(db, q, stage, reasons) {
  const original = {
    question: q.question, choices: q.choices, answer_index: q.answer_index,
    explanation: q.explanation, difficulty: q.difficulty, category: q.category,
  };
  db.exec('BEGIN');
  try {
    insertRejected(db, original, stage, reasons, q.model);
    if (db.prepare('DELETE FROM questions WHERE id = ?').run(q.id).changes !== 1) throw new Error('삭제 실패');
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** 대결 중 신고: 신고 횟수 +1. 돌려주는 값: 새 신고 횟수 (문제가 없으면 0) */
export function reportQuestion(db, id) {
  db.prepare('UPDATE questions SET report_count = report_count + 1 WHERE id = ?').run(id);
  return db.prepare('SELECT report_count FROM questions WHERE id = ?').get(id)?.report_count ?? 0;
}

/** 자동 점검할 문제: 신고가 기준 이상 쌓인 것 (많이 신고된 것부터) */
export function reportedToCheck(db, limit, threshold = REPORT_CHECK_AT) {
  return db
    .prepare('SELECT * FROM questions WHERE report_count >= ? ORDER BY report_count DESC, id LIMIT ?')
    .all(threshold, limit)
    .map(rowToQuestion);
}

/** 신고된 문제 (많이 신고된 것부터) */
export function reportedQuestions(db) {
  return db.prepare('SELECT * FROM questions WHERE report_count > 0 ORDER BY report_count DESC, id').all().map(rowToQuestion);
}

/** 신고가 잘못된 경우: 신고 횟수를 0으로 */
export function clearReports(db, id) {
  return db.prepare('UPDATE questions SET report_count = 0 WHERE id = ?').run(id).changes === 1;
}

/** 중복 검사용: 창고의 모든 문제 (가벼운 항목만) */
export function loadDuplicateIndex(db) {
  return db.prepare('SELECT id, question, question_norm, answer_norm, category FROM questions').all();
}

/** 출제 때 "이런 문제는 피해라"로 알려줄 최근 문제들 */
export function recentQuestionsForPrompt(db, limit = 50) {
  return db
    .prepare('SELECT question, choices, answer_index, category FROM questions ORDER BY id DESC LIMIT ?')
    .all(limit)
    .map((r) => {
      const choices = JSON.parse(r.choices);
      return { question: r.question, answer: choices[r.answer_index], category: r.category };
    });
}

/** 분야별 저장 수 (난이도 지정) — 분야를 고르게 배분할 때 씀 */
export function categoryCounts(db, difficulty) {
  const out = {};
  for (const r of db
    .prepare('SELECT category, COUNT(*) AS n FROM questions WHERE difficulty = ? GROUP BY category')
    .all(difficulty)) {
    out[r.category] = r.n;
  }
  return out;
}

export function getStats(db) {
  const byDifficulty = db
    .prepare(
      `SELECT difficulty, COUNT(*) AS total, SUM(CASE WHEN used = 0 THEN 1 ELSE 0 END) AS unused
       FROM questions GROUP BY difficulty`
    )
    .all();
  const byCategory = db
    .prepare('SELECT difficulty, category, COUNT(*) AS n FROM questions GROUP BY difficulty, category')
    .all();
  const byModel = db
    .prepare(
      `SELECT COALESCE(model, '?') AS model, COALESCE(checked_by, '?') AS checked_by, COUNT(*) AS n
       FROM questions GROUP BY 1, 2 ORDER BY n DESC`
    )
    .all();
  const rejectedTotal = db.prepare('SELECT COUNT(*) AS n FROM rejected').get().n;
  const rejectedByStage = db.prepare('SELECT stage, COUNT(*) AS n FROM rejected GROUP BY stage ORDER BY n DESC').all();
  const rejectedByReason = db
    .prepare('SELECT stage, reason_code, COUNT(*) AS n FROM rejected GROUP BY stage, reason_code ORDER BY n DESC')
    .all();
  const reported = db.prepare('SELECT COUNT(*) AS n FROM questions WHERE report_count > 0').get().n;
  return { byDifficulty, byCategory, byModel, rejectedTotal, rejectedByStage, rejectedByReason, reported };
}

export function sampleQuestions(db, difficulty, limit) {
  return db
    .prepare('SELECT * FROM questions WHERE difficulty = ? ORDER BY RANDOM() LIMIT ?')
    .all(difficulty, limit)
    .map(rowToQuestion);
}

export function countByDifficulty(db, difficulty) {
  return db.prepare('SELECT COUNT(*) AS n FROM questions WHERE difficulty = ?').get(difficulty).n;
}

export function recentRejected(db, limit) {
  return db
    .prepare('SELECT * FROM rejected ORDER BY id DESC LIMIT ?')
    .all(limit)
    .map((r) => {
      let raw = null;
      try {
        raw = JSON.parse(r.raw_json);
      } catch {
        raw = null;
      }
      return { ...r, raw };
    });
}

