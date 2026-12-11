// 대결 웹서버: 화면 파일(public/) 보내기 + Socket.IO 로 실시간 대결
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Server } from 'socket.io';
import { RoomManager } from '../game/roomManager.js';
import { pickQuestions } from '../game/questionPicker.js';
import { reportQuestion } from '../db/questionStore.js';
import { TIMING, ROOM_CREATE_LIMIT, REPORT_CHECK_AT, publicRules } from '../game/rules.js';
import { RateLimiter, clientKey } from './rateLimit.js';
import { ROOT } from '../config.js';

const PUBLIC_DIR = path.join(ROOT, 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function serveStatic(req, res) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    pathname = '/';
  }
  if (pathname === '/') pathname = '/index.html';
  const file = path.join(PUBLIC_DIR, pathname);
  // public 폴더 밖 파일은 절대 보내지 않음
  if (!file.startsWith(PUBLIC_DIR + path.sep) || !TYPES[path.extname(file)]) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('없는 페이지입니다.');
    return;
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-cache' }).end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('없는 페이지입니다.');
  }
}

/**
 * @param db     문제 창고 (openDb 결과)
 * @param timing 시간 설정 (테스트에서 짧게)
 */
/**
 * @param reportChecker 신고 자동 점검기 (없으면 점검하지 않음 — 신고 쌓인 문제는 대결에서 빠진 채로)
 */
export function createGameServer({ db, timing = TIMING, log = console.log, roomCreateLimit = ROOM_CREATE_LIMIT, reportChecker = null, listDelayMs = 300 }) {
  const createLimiter = new RateLimiter(roomCreateLimit);
  const httpServer = http.createServer((req, res) => {
    serveStatic(req, res).catch(() => res.writeHead(500).end());
  });
  const io = new Server(httpServer, { maxHttpBufferSize: 10_000 });

  // ───── 첫 화면 '공개 방' 목록 ─────
  // 첫 화면을 보고 있는 사람은 LIST_CHANNEL에 들어가 있다 (방에 들어가면 자동으로 빠짐).
  // 방이 바뀔 때마다 바로 보내지 않고 잠깐 모았다가, 목록이 실제로 달라졌을 때만 한 번 보낸다.
  const LIST_CHANNEL = 'public-room-list';
  let listTimer = null;
  let lastList = '[]';
  const roomsChanged = () => {
    if (listTimer) return;
    listTimer = setTimeout(() => {
      listTimer = null;
      const list = manager.publicRooms();
      const json = JSON.stringify(list);
      if (json === lastList) return;
      lastList = json;
      io.to(LIST_CHANNEL).emit('public_rooms', list);
    }, listDelayMs);
  };

  const manager = new RoomManager({
    onRoomsChanged: roomsChanged,
    makeRoomDeps: (code) => ({
      getQuestions: (category) => pickQuestions(db, undefined, category),
      broadcast: (event, data) => {
        io.to(code).emit(event, data);
        if (event === 'room') roomsChanged(); // 인원·진행 단계·분야·공개 여부가 바뀜
      },
      onReport: (questionId) => {
        const count = reportQuestion(db, questionId);
        log(`🚩 문제 #${questionId} 신고됨 (${count}번째)`);
        if (count >= REPORT_CHECK_AT) reportChecker?.request();
      },
      timing,
    }),
  });

  io.on('connection', (socket) => {
    socket.emit('rules', publicRules(timing)); // 첫 화면 '게임 방법' 안내용
    const reply = (ack, value) => typeof ack === 'function' && ack(value);
    // 처리 중 예상 못 한 오류가 나도 서버 전체가 꺼지지 않게: 오류를 기록하고 그 사람에게만 실패로 답한다
    const on = (event, handler) =>
      socket.on(event, (data, ack) => {
        try {
          handler(data, ack);
        } catch (e) {
          log(`⚠️ ${event} 처리 중 오류: ${e?.message ?? e}`);
          reply(ack, { error: '서버에서 문제가 생겼어요. 잠시 뒤 다시 해 주세요.' });
        }
      });
    const joinChannel = (code) => {
      for (const r of socket.rooms) if (r !== socket.id) socket.leave(r);
      socket.join(code);
    };
    // 입장 성공: 화면에 내 번호(you)와 입장권(token)을 알려준다. 입장권은 다시 들어올 때 씀.
    const welcome = (res, ack) => reply(ack, { ok: true, code: res.code, you: res.playerId, token: res.token });
    const enter = (res, ack) => {
      if (!res.ok) return reply(ack, res);
      joinChannel(res.code);
      welcome(res, ack);
      manager.roomOf(socket.id)?.sendState(); // 방 입장 직후 본인에게도 상태가 가도록
    };

    on('create_room', (data, ack) => {
      if (!createLimiter.allow(clientKey(socket))) return reply(ack, { error: '방을 너무 자주 만들었어요. 1분 뒤에 다시 해 주세요.' });
      const res = manager.create(socket.id, data?.nick, data?.category, data?.isPublic === true);
      if (res.ok) {
        const r = manager.rooms.get(res.code);
        log(`🏠 방 ${res.code} 생성 · ${r.category ?? '랜덤'}${r.isPublic ? ' · 공개' : ''} (방 ${manager.rooms.size}개)`);
      }
      enter(res, ack);
    });
    on('join_room', (data, ack) => enter(manager.join(socket.id, data?.code, data?.nick), ack));

    // 새로고침·잠깐 끊김 뒤 같은 자리로 돌아오기
    on('resume', (data, ack) => {
      const res = manager.resume(socket.id, data?.token, data?.code);
      if (!res.ok) return reply(ack, res);
      if (res.replacedSocketId) io.sockets.sockets.get(res.replacedSocketId)?.leave(res.code);
      joinChannel(res.code);
      welcome(res, ack);
      const room = manager.roomOf(socket.id);
      socket.emit('room', room.publicState());
      for (const [event, payload] of room.snapshotFor(res.playerId)) socket.emit(event, payload); // 지금 문제·정답 공개·결과
    });

    const mine = () => manager.sessionOf(socket.id);
    on('start_game', (_data, ack) => {
      const s = mine();
      reply(ack, s ? s.room.start(s.playerId) : { error: '방에 들어가 있지 않습니다.' });
    });
    on('answer', (data, ack) => {
      const s = mine();
      reply(ack, s ? s.room.answer(s.playerId, data?.choice) : { error: '방에 들어가 있지 않습니다.' });
    });
    on('set_category', (data, ack) => {
      const s = mine();
      reply(ack, s ? s.room.setCategory(s.playerId, data?.category) : { error: '방에 들어가 있지 않습니다.' });
    });
    on('set_public', (data, ack) => {
      const s = mine();
      reply(ack, s ? s.room.setPublic(s.playerId, data?.isPublic) : { error: '방에 들어가 있지 않습니다.' });
    });
    // 첫 화면에 들어오면 공개 방 목록을 받기 시작 (방에 들어가면 joinChannel이 자동으로 뺌)
    on('watch_rooms', (_data, ack) => {
      if (!manager.roomOf(socket.id)) socket.join(LIST_CHANNEL);
      const list = manager.publicRooms();
      socket.emit('public_rooms', list);
      reply(ack, { ok: true, rooms: list });
    });
    on('report', (data, ack) => {
      const s = mine();
      reply(ack, s ? s.room.report(s.playerId, data?.index) : { error: '방에 들어가 있지 않습니다.' });
    });
    on('leave_room', (_data, ack) => {
      const code = manager.leave(socket.id);
      if (code) socket.leave(code);
      reply(ack, { ok: true });
    });
    socket.on('disconnect', () => {
      manager.disconnect(socket.id); // 자리는 잠시 맡아 둠
      roomsChanged(); // 끊긴 사람만 남은 공개 방은 목록에서 빠짐
    });
  });

  return {
    httpServer,
    io,
    manager,
    listen: (port, host) => new Promise((resolve) => httpServer.listen(port, host, () => resolve(httpServer.address().port))),
    close: () =>
      new Promise((resolve) => {
        // 연결을 먼저 끊고 나서 정리한다 (거꾸로 하면 끊기는 순간 '1분 자리 맡아 두기' 타이머가 새로 걸려 1분간 안 꺼짐)
        io.close(() => {
          clearTimeout(listTimer);
          manager.dispose();
          resolve();
        });
      }),
  };
}
