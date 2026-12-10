// 대결 방 하나의 진행 (화면·네트워크와 무관한 순수 규칙)
//   대기실(lobby) → 카운트다운 → [문제 → 정답 공개] × 10 → 결과(finished) → (재대결이면 다시 카운트다운)
// 정답 번호는 정답 공개 때에만 밖으로 내보낸다 (문제를 낼 때는 숨김).
import { MIN_PLAYERS, MAX_PLAYERS, TIMING, scoreFor, cleanNickname } from './rules.js';

const realClock = { now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t) };

export class Room {
  /**
   * @param code         4자리 방 번호
   * @param getQuestions () => 문제 배열 (게임 시작 때마다 부름)
   * @param broadcast    (이벤트이름, 내용) => 방 안 모두에게 보내기
   */
  constructor({ code, getQuestions, broadcast, timing = TIMING, clock = realClock }) {
    Object.assign(this, { code, getQuestions, broadcast, timing, clock });
    this.players = new Map(); // id → { id, nick, score, answer }
    this.hostId = null;
    this.phase = 'lobby';
    this.questions = [];
    this.index = -1;
    this.startedAt = 0;
    this.timer = null;
  }

  // ───── 사람 들어오고 나가기 ─────
  addPlayer(id, rawNick) {
    const { nick, error } = cleanNickname(rawNick);
    if (error) return { error };
    if (this.phase !== 'lobby' && this.phase !== 'finished') return { error: '이미 게임이 진행 중인 방입니다.' };
    if (this.players.size >= MAX_PLAYERS) return { error: `방이 꽉 찼습니다 (최대 ${MAX_PLAYERS}명).` };
    if ([...this.players.values()].some((p) => p.nick === nick)) return { error: '방에 같은 닉네임이 있습니다.' };
    this.players.set(id, { id, nick, score: 0, answer: null });
    if (!this.hostId) this.hostId = id;
    this.sendState();
    return { ok: true };
  }

  /** @returns true 면 방이 비었음 (지워도 됨) */
  removePlayer(id) {
    if (!this.players.delete(id)) return this.players.size === 0;
    if (this.players.size === 0) {
      this.dispose();
      return true;
    }
    if (this.hostId === id) this.hostId = this.players.keys().next().value;
    if (this.phase === 'question' && this.allAnswered()) this.reveal();
    else this.sendState();
    return false;
  }

  // ───── 진행 ─────
  start(byId) {
    if (byId !== this.hostId) return { error: '방장만 시작할 수 있습니다.' };
    if (this.phase !== 'lobby' && this.phase !== 'finished') return { error: '이미 진행 중입니다.' };
    if (this.players.size < MIN_PLAYERS) return { error: `${MIN_PLAYERS}명 이상 모여야 시작할 수 있습니다.` };
    const questions = this.getQuestions();
    if (!questions.length) return { error: '창고에 문제가 없습니다. 먼저 npm run make 로 문제를 만드세요.' };
    this.questions = questions;
    this.index = -1;
    for (const p of this.players.values()) Object.assign(p, { score: 0, answer: null });
    this.phase = 'countdown';
    this.sendState();
    this.broadcast('countdown', { ms: this.timing.countdownMs, total: questions.length });
    this.schedule(() => this.nextQuestion(), this.timing.countdownMs);
    return { ok: true };
  }

  nextQuestion() {
    this.index++;
    if (this.index >= this.questions.length) return this.finish();
    const q = this.questions[this.index];
    for (const p of this.players.values()) p.answer = null;
    this.phase = 'question';
    this.startedAt = this.clock.now();
    this.sendState();
    this.broadcast('question', {
      index: this.index,
      total: this.questions.length,
      question: q.question,
      choices: q.choices,
      difficulty: q.difficulty,
      category: q.category,
      timeLimitMs: this.timing.questionMs,
    });
    this.schedule(() => this.reveal(), this.timing.questionMs);
  }

  answer(id, choice) {
    const p = this.players.get(id);
    if (!p) return { error: '방에 없는 사람입니다.' };
    if (this.phase !== 'question') return { error: '지금은 답을 고를 수 없습니다.' };
    if (p.answer) return { error: '이미 답을 골랐습니다.' };
    if (!Number.isInteger(choice) || choice < 0 || choice > 3) return { error: '보기 번호가 올바르지 않습니다.' };
    p.answer = { choice, elapsedMs: this.clock.now() - this.startedAt };
    if (this.allAnswered()) this.reveal(); // 모두 골랐으면 시간 안 기다리고 바로 공개
    else this.sendState();
    return { ok: true };
  }

  reveal() {
    if (this.phase !== 'question') return;
    this.clearTimer();
    const q = this.questions[this.index];
    const results = [];
    for (const p of this.players.values()) {
      const correct = p.answer?.choice === q.answer_index;
      const gain = scoreFor(correct, p.answer?.elapsedMs ?? Infinity, this.timing.questionMs);
      p.score += gain;
      results.push({
        id: p.id,
        nick: p.nick,
        choice: p.answer?.choice ?? null,
        ms: p.answer?.elapsedMs ?? null, // 몇 밀리초 만에 골랐는지 (안 골랐으면 null) — 모두에게 공개
        correct,
        gain,
        score: p.score,
      });
    }
    this.phase = 'reveal';
    this.sendState();
    this.broadcast('reveal', {
      index: this.index,
      answerIndex: q.answer_index,
      explanation: q.explanation,
      results,
      last: this.index === this.questions.length - 1,
    });
    this.schedule(() => this.nextQuestion(), this.timing.revealMs);
  }

  finish() {
    this.clearTimer();
    this.phase = 'finished';
    this.sendState();
    this.broadcast('game_over', { standings: this.standings() });
  }

  // ───── 도우미 ─────
  allAnswered() {
    return [...this.players.values()].every((p) => p.answer);
  }

  /** 점수 높은 순. 같은 점수는 같은 등수 */
  standings() {
    const list = [...this.players.values()].sort((a, b) => b.score - a.score);
    return list.map((p) => ({
      id: p.id,
      nick: p.nick,
      score: p.score,
      rank: 1 + list.filter((o) => o.score > p.score).length,
    }));
  }

  publicState() {
    return {
      code: this.code,
      phase: this.phase,
      hostId: this.hostId,
      index: this.index,
      total: this.questions.length,
      players: [...this.players.values()].map((p) => ({ id: p.id, nick: p.nick, score: p.score, answered: !!p.answer })),
    };
  }

  sendState() {
    this.broadcast('room', this.publicState());
  }

  schedule(fn, ms) {
    this.clearTimer();
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      fn();
    }, ms);
  }

  clearTimer() {
    if (this.timer) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  dispose() {
    this.clearTimer();
    this.phase = 'closed';
  }
}
