// 여러 방 관리: 방 번호 만들기, 누가 어느 방에 있는지, 끊겼다 다시 들어오기
//
// 들어온 사람에게는 '입장권(token)'을 준다. 화면이 이걸 기억해 두었다가
// 새로고침·잠깐 끊김 뒤에 다시 보내면 같은 자리(점수·방장)로 돌아온다.
// 끊긴 자리는 RECONNECT_GRACE_MS 동안 맡아 두고, 그동안 안 돌아오면 지운다.
// '방 나가기'를 직접 누르면 바로 지운다.
import { randomBytes } from 'node:crypto';
import { Room } from './room.js';
import { RECONNECT_GRACE_MS, MAX_ROOMS, PUBLIC_LIST_MAX, cleanCategory } from './rules.js';

const realClock = { now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t) };
const randomToken = () => randomBytes(18).toString('base64url'); // 남이 짐작할 수 없는 입장권
const randomId = () => randomBytes(6).toString('hex'); // 화면에 보이는 사람 번호 (입장권과 별개)

export class RoomManager {
  /**
   * @param makeRoomDeps (code) => Room 에 넘길 { getQuestions, broadcast, timing, clock }
   */
  constructor({ makeRoomDeps, random = Math.random, clock = realClock, graceMs = RECONNECT_GRACE_MS, newToken = randomToken, newId = randomId, maxRooms = MAX_ROOMS, onRoomsChanged = () => {} }) {
    Object.assign(this, { makeRoomDeps, random, clock, graceMs, newToken, newId, onRoomsChanged });
    this.maxRooms = Math.min(maxRooms, 9000); // 4자리 번호(1000~9999)는 9000개뿐
    this.rooms = new Map(); // code → Room
    this.sessions = new Map(); // token → { code, playerId, socketId, graceTimer }
    this.bySocket = new Map(); // socketId → token
  }

  /** 빈 방 번호. 남은 번호가 없으면 null (예외를 던지면 서버가 꺼지므로 던지지 않는다) */
  newCode() {
    if (this.rooms.size >= 9000) return null;
    for (let i = 0; i < 100; i++) {
      const code = String(1000 + Math.floor(this.random() * 9000)); // 1000~9999
      if (!this.rooms.has(code)) return code;
    }
    for (let n = 1000; n <= 9999; n++) if (!this.rooms.has(String(n))) return String(n); // 운이 나쁘면 차례로 찾기
    return null;
  }

  create(socketId, nick, category = null, isPublic = false) {
    // 지금 내가 혼자 있는 방은 나가면 없어지니, 그만큼은 빼고 센다
    const mine = this.sessionOf(socketId);
    const freed = mine && mine.room.players.size === 1 ? 1 : 0;
    if (this.rooms.size - freed >= this.maxRooms) return { error: '지금 열린 방이 너무 많아요. 잠시 뒤에 다시 만들어 주세요.' };
    this.leave(socketId);
    const code = this.newCode();
    if (!code) return { error: '지금 열린 방이 너무 많아요. 잠시 뒤에 다시 만들어 주세요.' };
    const room = new Room({ code, ...this.makeRoomDeps(code) });
    room.category = cleanCategory(category);
    room.isPublic = isPublic === true;
    const playerId = this.newId();
    const res = room.addPlayer(playerId, nick);
    if (res.error) {
      room.dispose();
      return res;
    }
    this.rooms.set(code, room);
    return this.bind(socketId, code, playerId);
  }

  join(socketId, code, nick) {
    const room = this.rooms.get(String(code ?? '').trim());
    if (!room) return { error: '그런 방 번호가 없습니다. 번호를 다시 확인하세요.' };
    const mine = this.sessions.get(this.bySocket.get(socketId));
    if (mine?.code === room.code) return { ok: true, code: room.code, token: this.bySocket.get(socketId), playerId: mine.playerId };
    this.leave(socketId);
    const playerId = this.newId();
    const res = room.addPlayer(playerId, nick);
    if (res.error) return res;
    return this.bind(socketId, room.code, playerId);
  }

  bind(socketId, code, playerId) {
    const token = this.newToken();
    this.sessions.set(token, { code, playerId, socketId, graceTimer: null });
    this.bySocket.set(socketId, token);
    return { ok: true, code, token, playerId };
  }

  /**
   * 입장권으로 다시 들어오기
   * @returns { ok, code, token, playerId, replacedSocketId } 또는 { error }
   */
  resume(socketId, token, code) {
    const s = this.sessions.get(String(token ?? ''));
    const room = s && this.rooms.get(s.code);
    if (!s || !room || s.code !== String(code ?? '') || !room.players.has(s.playerId)) {
      return { error: '다시 들어갈 자리가 없습니다. 방 번호로 새로 들어와 주세요.' };
    }
    const mine = this.bySocket.get(socketId);
    if (mine && mine !== token) this.leave(socketId); // 이 연결이 다른 자리를 갖고 있었다면 정리
    this.clock.clearTimeout(s.graceTimer);
    s.graceTimer = null;
    const replacedSocketId = s.socketId && s.socketId !== socketId ? s.socketId : null;
    if (replacedSocketId) this.bySocket.delete(replacedSocketId); // 예전 연결은 더 이상 이 자리가 아님
    s.socketId = socketId;
    this.bySocket.set(socketId, token);
    room.setConnected(s.playerId, true);
    return { ok: true, code: s.code, token, playerId: s.playerId, replacedSocketId };
  }

  /** 연결이 끊김: 자리는 잠시 맡아 둔다 */
  disconnect(socketId) {
    const token = this.bySocket.get(socketId);
    this.bySocket.delete(socketId);
    const s = token && this.sessions.get(token);
    if (!s || s.socketId !== socketId) return; // 이미 새 연결로 옮겨간 자리
    s.socketId = null;
    this.rooms.get(s.code)?.setConnected(s.playerId, false);
    s.graceTimer = this.clock.setTimeout(() => this.removeSession(token), this.graceMs);
  }

  /** '방 나가기': 자리를 바로 지운다 */
  leave(socketId) {
    const token = this.bySocket.get(socketId);
    return token ? this.removeSession(token) : null;
  }

  removeSession(token) {
    const s = this.sessions.get(token);
    if (!s) return null;
    this.sessions.delete(token);
    this.clock.clearTimeout(s.graceTimer);
    if (s.socketId) this.bySocket.delete(s.socketId);
    const room = this.rooms.get(s.code);
    if (room && room.removePlayer(s.playerId)) {
      this.rooms.delete(s.code);
      this.onRoomsChanged(); // 방이 없어짐 → 공개 방 목록도 바뀔 수 있음
    }
    return s.code;
  }

  /** 첫 화면 '공개 방' 목록: 들어갈 수 있는 방만, 사람이 많은 방(곧 시작할 방) 먼저 */
  publicRooms(limit = PUBLIC_LIST_MAX) {
    return [...this.rooms.values()]
      .filter((r) => r.isListed())
      .sort((a, b) => b.players.size - a.players.size)
      .slice(0, limit)
      .map((r) => r.listing());
  }

  /** 이 연결이 들어가 있는 방과 그 안에서의 사람 번호 */
  sessionOf(socketId) {
    const s = this.sessions.get(this.bySocket.get(socketId));
    const room = s && this.rooms.get(s.code);
    return room ? { room, playerId: s.playerId } : null;
  }

  roomOf(socketId) {
    return this.sessionOf(socketId)?.room;
  }

  dispose() {
    for (const s of this.sessions.values()) this.clock.clearTimeout(s.graceTimer);
    for (const room of this.rooms.values()) room.dispose();
  }
}
