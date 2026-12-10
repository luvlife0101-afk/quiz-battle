// 대결에 쓸 문제를 창고에서 고른다.
//  - 난이도별 개수는 ROUND_PLAN 대로. 덜 나온 문제(used 가 작은 것)부터, 같으면 무작위.
//  - 어떤 난이도가 모자라면 다른 난이도에서 채운다.
//  - 고른 문제는 used 를 1 올린다 (다음 판에 덜 나오게).
//  - 신고가 REPORT_HIDE_AT 번 쌓인 문제는 내지 않는다.
import { ROUND_PLAN, REPORT_HIDE_AT } from './rules.js';

const SELECT = `SELECT id, question, choices, answer_index, explanation, difficulty, category
  FROM questions WHERE difficulty = ? AND report_count < ${REPORT_HIDE_AT} AND id NOT IN (SELECT value FROM json_each(?))
  ORDER BY used ASC, random() LIMIT ?`;
const SELECT_ANY = `SELECT id, question, choices, answer_index, explanation, difficulty, category
  FROM questions WHERE report_count < ${REPORT_HIDE_AT} AND id NOT IN (SELECT value FROM json_each(?))
  ORDER BY used ASC, random() LIMIT ?`;

const toQuestion = (r) => ({ ...r, choices: JSON.parse(r.choices) });

export function pickQuestions(db, plan = ROUND_PLAN) {
  const picked = [];
  const ids = () => JSON.stringify(picked.map((q) => q.id));
  let short = 0;
  for (const { difficulty, count } of plan) {
    const rows = db.prepare(SELECT).all(difficulty, ids(), count).map(toQuestion);
    picked.push(...rows);
    short += count - rows.length;
  }
  if (short > 0) picked.push(...db.prepare(SELECT_ANY).all(ids(), short).map(toQuestion));
  const mark = db.prepare('UPDATE questions SET used = used + 1 WHERE id = ?');
  for (const q of picked) mark.run(q.id);
  return picked;
}

export function countQuestions(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM questions').get().n;
}
