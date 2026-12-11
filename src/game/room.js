// 대결 방 하나의 진행 (화면·네트워크와 무관한 순수 규칙)
//   대기실(lobby) → 카운트다운 → [문제 → 정답 공개] × 10 → 결과(finished) → (재대결이면 다시 카운트다운)
// 정답 번호는 정답 공개 때에만 밖으로 내보낸다 (문제를 낼 때는 숨김).
// 연결이 끊긴 사람은 자리를 지운 게 아니라 '끊김'으로 표시만 한다 (다시 들어오면 그대로 이어서).
// 언제 자리를 완전히 지울지는 방 관리(roomManager)가 정한다.
import { MIN_PLAYERS, MAX_PLAYERS, TIMING, scoreFor, cleanNickname, cleanCategory } from './rules.js';

const realClock = { now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t) };

export class Room {
  /**
   * @param code         4자리 방 번호
   * @param getQuestions () => 문제 배열 (게임 시작 때마다 부름)
   * @param broadcast    (이벤트이름, 내용) => 방 안 모두에게 보내기
   */
  constructor({ code, getQuestions, broadcast, onReport = () => {}, timing = TIMING, clock = realClock }) {
    Object.assign(this, { code, getQuestions, broadcast, onReport, timing, clock });
    this.category = null; // null = 🎲 랜덤, 아니면 분야 이름
    this.isPublic = false; // true = 첫 화면 '공개 방' 목록에 보여서 아무나 들어올 수 있음
    this.reports = new Set(); // '문제번호:사람' — 한 사람이 같은 문제를 여러 번 신고하지 못하게
    this.reportedIndexes = new Set(); // 이번 판에서 창고에 신고를 올린 문제 — 한 방(한 판)은 문제당 1번만 센다
    this.players = new Map(); // id → { id, nick, score, answer, connected }
    this.hostId = null;
    this.phase = 'lobby';
    this.questions = [];
    this.index = -1;
    this.startedAt = 0;
    this.timer = null;
    // 다시 들어온 사람에게 지금 상황을 보여주기 위해 마지막으로 보낸 내용을 기억
    this.countdownEndsAt = 0;
    this.lastQuestion = null;
    this.lastReveal = null;
    this.lastGameOver = null;
  }

  // ───── 사람 들어오고 나가기 ─────
  addPlayer(id, rawNick) {
    const { nick, error } = cleanNickname(rawNick);
    if (error) return { error };
    if (this.phase !== 'lobby' && this.phase !== 'finished') return { error: '이미 게임이 진행 중인 방입니다.' };
    if (this.players.size >= MAX_PLAYERS) return { error: `방이 꽉 찼습니다 (최대 ${MAX_PLAYERS}명).` };
    if ([...this.players.values()].some((p) => p.nick === nick)) return { error: '방에 같은 닉네임이 있습니다.' };
    this.players.set(id, { id, nick, score: 0, answer: null, connected: true });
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

  /** 연결 끊김/다시 연결. 끊긴 사람은 답을 기다리지 않는다 (남은 사람이 다 골랐으면 바로 공개) */
  setConnected(id, connected) {
    const p = this.players.get(id);
    if (!p || p.connected === connected) return;
    p.connected = connected;
    if (!connected && this.phase === 'question' && this.allAnswered()) this.reveal();
    else this.sendState();
  }

  /** 다시 들어온 사람에게 보낼 지금 상황 [[이벤트, 내용], …] */
  snapshotFor(id) {
    const p = this.players.get(id);
    if (!p) return [];
    const now = this.clock.now();
    const myChoice = p.answer?.choice ?? null;
    switch (this.phase) {
      case 'countdown':
        return [['countdown', { ms: Math.max(0, this.countdownEndsAt - now), total: this.questions.length }]];
      case 'question':
        return [['question', { ...this.lastQuestion, remainingMs: Math.max(0, this.timing.questionMs - (now - this.startedAt)), myChoice }]];
      case 'reveal':
        return [
          ['question', { ...this.lastQuestion, remainingMs: 0, myChoice }],
          ['reveal', this.lastReveal],
        ];
      case 'finished':
        return this.lastGameOver?.standings.some((s) => s.id === id) ? [['game_over', this.lastGameOver]] : [];
      default:
        return [];
    }
  }

  connectedCount() {
    return [...this.players.values()].filter((p) => p.connected).length;
  }

  /** 분야 바꾸기: 방장만, 게임 중이 아닐 때만 */
  setCategory(byId, category) {
    if (byId !== this.hostId) return { error: '방장만 분야를 바꿀 수 있습니다.' };
    if (this.phase !== 'lobby' && this.phase !== 'finished') return { error: '게임 중에는 바꿀 수 없습니다.' };
    this.category = cleanCategory(category);
    this.sendState();
    return { ok: true };
  }

  /** 공개 방 켜기/끄기: 방장만. 꺼도 방 번호를 아는 사람은 그대로 들어올 수 있다 */
  setPublic(byId, isPublic) {
    if (byId !== this.hostId) return { error: '방장만 바꿀 수 있습니다.' };
    this.isPublic = isPublic === true;
    this.sendState();
    return { ok: true };
  }

  /** 공개 방 목록에 올릴 수 있나: 공개 + 게임 중 아님(대기실·결과) + 자리 남음 + 연결된 사람 있음 */
  isListed() {
    return this.isPublic && (this.phase === 'lobby' || this.phase === 'finished') && this.players.size < MAX_PLAYERS && this.connectedCount() > 0;
  }

  /** 공개 방 목록 한 줄 (방 번호·방장 닉네임·분야·인원만) */
  listing() {
    return {
      code: this.code,
      host: this.players.get(this.hostId)?.nick ?? '',
      category: this.category,
      players: this.players.size,
      maxPlayers: MAX_PLAYERS,
    };
  }

  // ───── 진행 ─────
  start(byId) {
    if (byId !== this.hostId) return { error: '방장만 시작할 수 있습니다.' };
    if (this.phase !== 'lobby' && this.phase !== 'finished') return { error: '이미 진행 중입니다.' };
    if (this.connectedCount() < MIN_PLAYERS) return { error: `${MIN_PLAYERS}명 이상 모여야 시작할 수 있습니다.` };
    const questions = this.getQuestions(this.category);
    if (!questions.length) return { error: '창고에 문제가 없습니다. 먼저 npm run make 로 문제를 만드세요.' };
    this.questions = questions;
    this.index = -1;
    this.reports.clear();
    this.reportedIndexes.clear();
    for (const p of this.players.values()) Object.assign(p, { score: 0, answer: null });
    this.phase = 'countdown';
    this.countdownEndsAt = this.clock.now() + this.timing.countdownMs;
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
    this.lastQuestion = {
      index: this.index,
      total: this.questions.length,
      question: q.question,
      choices: q.choices,
      difficulty: q.difficulty,
      category: q.category,
      timeLimitMs: this.timing.questionMs,
    };
    this.broadcast('question', this.lastQuestion);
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

  /**
   * '이 문제 이상해요' 신고: 정답이 공개된 문제만, 한 사람당 한 번.
   * 창고의 신고 횟수는 한 판에 문제당 1번만 올린다 (한 사람이 창 여러 개로 같은 방에 들어와 신고해도 1번).
   */
  report(id, index) {
    if (!this.players.has(id)) return { error: '방에 없는 사람입니다.' };
    if (!Number.isInteger(index) || index < 0 || index >= this.questions.length) return { error: '신고할 문제가 없습니다.' };
    const lastRevealed = this.phase === 'question' || this.phase === 'countdown' ? this.index - 1 : this.index;
    if (index > lastRevealed) return { error: '정답이 공개된 뒤에 신고할 수 있어요.' };
    const key = `${index}:${id}`;
    if (this.reports.has(key)) return { error: '이미 신고했어요.' };
    this.reports.add(key);
    if (!this.reportedIndexes.has(index)) {
      this.reportedIndexes.add(index);
      this.onReport(this.questions[index].id);
    }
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
    this.lastReveal = {
      index: this.index,
      answerIndex: q.answer_index,
      explanation: q.explanation,
      results,
      last: this.index === this.questions.length - 1,
    };
    this.broadcast('reveal', this.lastReveal);
    this.schedule(() => this.nextQuestion(), this.timing.revealMs);
  }

  finish() {
    this.clearTimer();
    this.phase = 'finished';
    this.sendState();
    this.lastGameOver = { standings: this.standings() };
    this.broadcast('game_over', this.lastGameOver);
  }

  // ───── 도우미 ─────
  /** 연결된 사람이 모두 골랐는지 (끊긴 사람은 기다리지 않음) */
  allAnswered() {
    const live = [...this.players.values()].filter((p) => p.connected);
    return live.length > 0 && live.every((p) => p.answer);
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
      category: this.category,
      isPublic: this.isPublic,
      index: this.index,
      total: this.questions.length,
      players: [...this.players.values()].map((p) => ({
        id: p.id,
        nick: p.nick,
        score: p.score,
        answered: !!p.answer,
        connected: p.connected,
      })),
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
