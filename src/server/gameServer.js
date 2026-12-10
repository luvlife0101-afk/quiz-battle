// 대결 웹서버: 화면 파일(public/) 보내기 + Socket.IO 로 실시간 대결
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Server } from 'socket.io';
import { RoomManager } from '../game/roomManager.js';
import { pickQuestions } from '../game/questionPicker.js';
import { TIMING, publicRules } from '../game/rules.js';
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
export function createGameServer({ db, timing = TIMING, log = console.log }) {
  const httpServer = http.createServer((req, res) => {
    serveStatic(req, res).catch(() => res.writeHead(500).end());
  });
  const io = new Server(httpServer, { maxHttpBufferSize: 10_000 });

  const manager = new RoomManager({
    makeRoomDeps: (code) => ({
      getQuestions: () => pickQuestions(db),
      broadcast: (event, data) => io.to(code).emit(event, data),
      timing,
    }),
  });

  io.on('connection', (socket) => {
    socket.emit('rules', publicRules(timing)); // 첫 화면 '게임 방법' 안내용
    const reply = (ack, value) => typeof ack === 'function' && ack(value);
    const enter = (res, ack) => {
      if (res.ok) {
        for (const r of socket.rooms) if (r !== socket.id) socket.leave(r);
        socket.join(res.code);
        manager.roomOf(socket.id)?.sendState(); // 방 입장 직후 본인에게도 상태가 가도록
      }
      reply(ack, res.ok ? { ok: true, code: res.code, you: socket.id } : res);
    };

    socket.on('create_room', (data, ack) => {
      const res = manager.create(socket.id, data?.nick);
      if (res.ok) log(`🏠 방 ${res.code} 생성 (방 ${manager.rooms.size}개)`);
      enter(res, ack);
    });
    socket.on('join_room', (data, ack) => enter(manager.join(socket.id, data?.code, data?.nick), ack));
    socket.on('start_game', (_data, ack) => {
      const room = manager.roomOf(socket.id);
      reply(ack, room ? room.start(socket.id) : { error: '방에 들어가 있지 않습니다.' });
    });
    socket.on('answer', (data, ack) => {
      const room = manager.roomOf(socket.id);
      reply(ack, room ? room.answer(socket.id, data?.choice) : { error: '방에 들어가 있지 않습니다.' });
    });
    const leave = () => {
      const code = manager.leave(socket.id);
      if (code) socket.leave(code);
    };
    socket.on('leave_room', (_data, ack) => {
      leave();
      reply(ack, { ok: true });
    });
    socket.on('disconnect', leave);
  });

  return {
    httpServer,
    io,
    manager,
    listen: (port, host) => new Promise((resolve) => httpServer.listen(port, host, () => resolve(httpServer.address().port))),
    close: () =>
      new Promise((resolve) => {
        for (const room of manager.rooms.values()) room.dispose();
        io.close(() => resolve());
      }),
  };
}
