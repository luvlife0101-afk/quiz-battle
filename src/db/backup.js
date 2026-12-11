// 문제 창고 백업·복원: 창고(SQLite 파일)를 사람이 읽을 수 있는 JSON 글자 파일로 꺼내고, 다시 넣는다.
// 글자 파일이라 git(비공개 GitHub)에 올려 두면 무엇이 바뀌었는지도 볼 수 있다.
// 출력은 항상 같은 순서(번호순)로 써서, 창고가 안 바뀌었으면 파일도 똑같다.

export const BACKUP_VERSION = 1;

const QUESTION_COLS = ['id', 'question', 'choices', 'answer_index', 'explanation', 'difficulty', 'category',
  'question_norm', 'answer_norm', 'model', 'checked_by', 'created_at', 'used', 'report_count'];
const REJECTED_COLS = ['id', 'raw_json', 'question', 'difficulty', 'category', 'stage', 'reason_code', 'reason_detail',
  'model', 'created_at'];

const pick = (row, cols) => Object.fromEntries(cols.map((c) => [c, row[c] ?? null]));

/** 창고 전체를 백업용 객체로 */
export function exportStore(db) {
  const questions = db
    .prepare('SELECT * FROM questions ORDER BY id')
    .all()
    .map((r) => ({ ...pick(r, QUESTION_COLS), choices: JSON.parse(r.choices) }));
  const rejected = db
    .prepare('SELECT * FROM rejected ORDER BY id')
    .all()
    .map((r) => {
      const o = pick(r, REJECTED_COLS);
      try {
        o.raw_json = JSON.parse(r.raw_json); // 읽기 쉽게 풀어서 저장
      } catch {
        // 깨진 원본은 글자 그대로 둔다
      }
      return o;
    });
  return { version: BACKUP_VERSION, counts: { questions: questions.length, rejected: rejected.length }, questions, rejected };
}

/** 백업 객체를 빈 창고에 그대로(번호까지) 넣는다. 창고가 비어 있지 않으면 거부 */
export function importStore(db, data) {
  if (data?.version !== BACKUP_VERSION || !Array.isArray(data.questions) || !Array.isArray(data.rejected))
    return { error: '퀴즈 배틀 창고 백업 파일이 아닙니다.' };
  const existing = db.prepare('SELECT (SELECT COUNT(*) FROM questions) + (SELECT COUNT(*) FROM rejected) AS n').get().n;
  if (existing > 0) return { error: `창고가 비어 있지 않습니다 (문제·탈락 ${existing}개). 덮어쓰지 않으려고 멈췄습니다.` };

  const qMarks = QUESTION_COLS.map((c) => `:${c}`).join(', ');
  const rMarks = REJECTED_COLS.map((c) => `:${c}`).join(', ');
  const insQ = db.prepare(`INSERT INTO questions (${QUESTION_COLS.join(', ')}) VALUES (${qMarks})`);
  const insR = db.prepare(`INSERT INTO rejected (${REJECTED_COLS.join(', ')}) VALUES (${rMarks})`);
  db.exec('BEGIN');
  try {
    for (const q of data.questions) insQ.run({ ...pick(q, QUESTION_COLS), choices: JSON.stringify(q.choices) });
    for (const r of data.rejected)
      insR.run({ ...pick(r, REJECTED_COLS), raw_json: typeof r.raw_json === 'string' ? r.raw_json : JSON.stringify(r.raw_json) });
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    return { error: `복원 중 오류로 아무것도 넣지 않았습니다: ${e.message}` };
  }
  return { ok: true, questions: data.questions.length, rejected: data.rejected.length };
}

/**
 * 창고가 완전히 비어 있으면 백업 파일로 채운다 (새 서버에 처음 올렸을 때용).
 * 문제가 하나라도 있으면 아무것도 하지 않는다. 돌려주는 값: 채운 문제 수 (안 채웠으면 0)
 */
export function seedIfEmpty(db, readBackup) {
  const n = db.prepare('SELECT COUNT(*) AS n FROM questions').get().n;
  if (n > 0) return 0;
  let data;
  try {
    data = readBackup();
  } catch {
    return 0; // 백업 파일이 없거나 못 읽으면 그냥 넘어간다
  }
  const res = importStore(db, data);
  return res.ok ? res.questions : 0;
}
