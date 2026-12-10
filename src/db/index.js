// 창고(SQLite 데이터베이스) 열기와 표 만들기.
// Node.js에 기본으로 들어 있는 node:sqlite 를 쓴다 → 별도 설치·빌드 도구가 필요 없다.
// 나중에 웹서버·대결 서버도 이 openDb() 를 그대로 가져다 쓰면 된다.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS questions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  question      TEXT    NOT NULL,
  choices       TEXT    NOT NULL,              -- 보기 4개 (JSON 배열)
  answer_index  INTEGER NOT NULL CHECK (answer_index BETWEEN 0 AND 3),
  explanation   TEXT    NOT NULL,
  difficulty    TEXT    NOT NULL CHECK (difficulty IN ('easy','normal','hard')),
  category      TEXT    NOT NULL,
  question_norm TEXT    NOT NULL,              -- 중복 검사용으로 정리한 질문
  answer_norm   TEXT    NOT NULL,              -- 중복 검사용으로 정리한 정답
  model         TEXT,                          -- 출제한 Gemini 모델
  checked_by    TEXT,                          -- 채점(AI 교차 채점)한 Gemini 모델
  created_at    TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  used          INTEGER NOT NULL DEFAULT 0,    -- 대결에서 사용했는지 (0/1)
  report_count  INTEGER NOT NULL DEFAULT 0     -- 신고 횟수
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_questions_norm ON questions(question_norm);
CREATE INDEX IF NOT EXISTS idx_questions_diff_used ON questions(difficulty, used);

CREATE TABLE IF NOT EXISTS rejected (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  raw_json      TEXT    NOT NULL,              -- 문제 원본 그대로
  question      TEXT,
  difficulty    TEXT,
  category      TEXT,
  stage         TEXT    NOT NULL,              -- code_check | duplicate | ai_check
  reason_code   TEXT    NOT NULL,              -- 대표 탈락 이유 (집계용)
  reason_detail TEXT,                          -- 자세한 이유 (여러 개면 모두)
  model         TEXT,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_rejected_created ON rejected(created_at);
`;

export function openDb(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL;'); // 나중에 서버가 동시에 읽기 좋게
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** 예전에 만든 창고 파일에 새 칸이 없으면 추가한다 (기존 데이터는 그대로) */
export function migrate(db) {
  const cols = db.prepare('PRAGMA table_info(questions)').all().map((c) => c.name);
  if (!cols.includes('checked_by')) db.exec('ALTER TABLE questions ADD COLUMN checked_by TEXT');
}
