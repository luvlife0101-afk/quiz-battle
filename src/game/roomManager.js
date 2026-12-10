// 여러 방 관리: 방 번호 만들기, 누가 어느 방에 있는지
import { Room } from './room.js';

export class RoomManager {
  /**
   * @param makeRoomDeps (code) => Room 에 넘길 { getQuestions, broadcast, timing, clock }
   */
  constructor({ makeRoomDeps, random = Math.random }) {
    this.makeRoomDeps = makeRoomDeps;
    this.random = random;
    this.rooms = new Map(); // code → Room
    this.where = new Map(); // playerId → code
  }

  newCode() {
    if (this.rooms.size >= 9000) throw new Error('방이 너무 많습니다.');
    for (;;) {
      const code = String(1000 + Math.floor(this.random() * 9000)); // 1000~9999
      if (!this.rooms.has(code)) return code;
    }
  }

  create(playerId, nick) {
    this.leave(playerId);
    const code = this.newCode();
    const room = new Room({ code, ...this.makeRoomDeps(code) });
    const res = room.addPlayer(playerId, nick);
    if (res.error) {
      room.dispose();
      return res;
    }
    this.rooms.set(code, room);
    this.where.set(playerId, code);
    return { ok: true, code };
  }

  join(playerId, code, nick) {
    const room = this.rooms.get(String(code ?? '').trim());
    if (!room) return { error: '그런 방 번호가 없습니다. 번호를 다시 확인하세요.' };
    if (this.where.get(playerId) === room.code) return { ok: true, code: room.code };
    this.leave(playerId);
    const res = room.addPlayer(playerId, nick);
    if (res.error) return res;
    this.where.set(playerId, room.code);
    return { ok: true, code: room.code };
  }

  roomOf(playerId) {
    return this.rooms.get(this.where.get(playerId));
  }

  leave(playerId) {
    const room = this.roomOf(playerId);
    this.where.delete(playerId);
    if (room && room.removePlayer(playerId)) this.rooms.delete(room.code);
    return room?.code ?? null;
  }
}
