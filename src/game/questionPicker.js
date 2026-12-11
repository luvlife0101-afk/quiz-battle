// 대결에 쓸 문제를 창고에서 고른다.
//  - 난이도별 개수는 ROUND_PLAN 대로. 덜 나온 문제(used 가 작은 것)부터, 같으면 무작위.
//  - 어떤 난이도가 모자라면 다른 난이도에서 채운다.
//  - 고른 문제는 used 를 1 올린다 (다음 판에 덜 나오게).
//  - 신고가 REPORT_CHECK_AT 번 쌓인 문제는 점검이 끝날 때까지 내지 않는다.
//  - 분야를 고른 방이면 그 분야에서만 고르고, 그 분야 문제가 모자랄 때만 다른 분야에서 채운다.
import { ROUND_PLAN, REPORT_CHECK_AT } from './rules.js';

// $ids = 이미 고른 번호들, $diff = 난이도(없으면 아무거나), $cat = 분야(없으면 아무거나), $n = 개수
const SELECT = `SELECT id, question, choices, answer_index, explanation, difficulty, category
  FROM questions
  WHERE report_count < ${REPORT_CHECK_AT} AND id NOT IN (SELECT value FROM json_each($ids))
    AND ($diff IS NULL OR difficulty = $diff) AND ($cat IS NULL OR category = $cat)
  ORDER BY used ASC, random() LIMIT $n`;

const toQuestion = (r) => ({ ...r, choices: JSON.parse(r.choices) });

export function pickQuestions(db, plan = ROUND_PLAN, category = null) {
  const picked = [];
  const stmt = db.prepare(SELECT);
  const take = (difficulty, cat, count) => {
    if (count <= 0) return 0;
    const rows = stmt.all({ ids: JSON.stringify(picked.map((q) => q.id)), diff: difficulty, cat, n: count }).map(toQuestion);
    picked.push(...rows);
    return rows.length;
  };
  let short = 0;
  for (const { difficulty, count } of plan) short += count - take(difficulty, category, count);
  if (category) short -= take(null, category, short); // 같은 분야의 다른 난이도로 먼저 채움
  take(null, null, short); // 그래도 모자라면 다른 분야에서
  // 쉬운 것부터 나오도록 다시 정렬 (채워 넣은 문제가 중간에 섞이지 않게)
  const order = Object.fromEntries(plan.map((p, i) => [p.difficulty, i]));
  picked.sort((a, b) => (order[a.difficulty] ?? 99) - (order[b.difficulty] ?? 99));
  const mark = db.prepare('UPDATE questions SET used = used + 1 WHERE id = ?');
  for (const q of picked) mark.run(q.id);
  return picked;
}

export function countQuestions(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM questions').get().n;
}
