// 퀴즈 배틀 화면. 서버가 알려주는 대로 화면만 바꾼다 (정답 판정·점수는 모두 서버가 함).
(() => {
  const $ = (id) => document.getElementById(id);
  const socket = io();
  const LETTERS = ['1', '2', '3', '4'];
  const DIFF = { easy: '쉬움', normal: '보통', hard: '어려움' };
  const CAT_ICON = { 역사: '📜', 과학: '🔬', 지리: '🌏', '문화·예술': '🎨', 스포츠: '⚽', 생활상식: '💡' };
  const catLabel = (c) => (c ? `${CAT_ICON[c] ?? ''} ${c}`.trim() : '🎲 랜덤');
  let categories = []; // 서버 규칙에서 받음
  let homeCategory = localStorage.getItem('quiz-category') || null;

  let me = null; // 내 id
  let room = null; // 서버가 보낸 방 상태
  let current = null; // 지금 문제
  let myChoice = null;
  let timerRaf = null;

  // ───── 화면 전환 ─────
  const SCREENS = ['home', 'lobby', 'game', 'result'];
  function show(name) {
    for (const s of SCREENS) $(`screen-${s}`).hidden = s !== name;
  }
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text; // 닉네임 등은 항상 글자로만 넣는다
    return e;
  }
  function setError(id, msg) {
    $(id).textContent = msg || '';
  }
  function nickLabel(p) {
    return p.nick + (p.id === me ? ' (나)' : '');
  }
  /** 사람마다 정해진 색의 동그란 첫 글자 */
  const AVATAR_COLORS = ['#ff4d6d', '#3b82f6', '#f5b301', '#10c47a', '#8b5cff', '#22d3ee', '#ff8a3d', '#ff3d9a'];
  function avatar(p) {
    let h = 0;
    for (const ch of String(p.id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const a = el('span', 'avatar', [...p.nick][0] ?? '?');
    a.style.background = AVATAR_COLORS[h % AVATAR_COLORS.length];
    return a;
  }
  /** 이름 칸: 아바타 + 닉네임 (+ 연결 끊김) */
  function nameCell(p, connInfo = p) {
    const span = el('span');
    span.append(avatar(p), el('span', '', nickLabel(p)), offBadge(connInfo));
    return span;
  }
  /** 축하 꽃가루 */
  function confetti(n = 120) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const fx = $('fx');
    const colors = ['#ff3d9a', '#8b5cff', '#22d3ee', '#ffd23f', '#22e584', '#ff4d6d'];
    for (let i = 0; i < n; i++) {
      const c = el('i');
      c.style.left = `${Math.random() * 100}vw`;
      c.style.background = colors[i % colors.length];
      c.style.setProperty('--dx', `${(Math.random() - 0.5) * 200}px`);
      c.style.setProperty('--rot', `${Math.random() * 1080 - 540}deg`);
      c.style.animationDuration = `${2.2 + Math.random() * 2}s`;
      c.style.animationDelay = `${Math.random() * 0.6}s`;
      fx.append(c);
      c.addEventListener('animationend', () => c.remove());
    }
  }
  /** 연결이 끊긴 사람 표시 */
  function offBadge(p) {
    return p.connected === false ? el('span', 'off', ' 연결 끊김') : document.createTextNode('');
  }

  // ───── 입장권: 새로고침해도 같은 자리로 돌아오기 위해 이 창(탭)에만 기억 ─────
  const SESSION_KEY = 'quiz-session';
  const loadSession = () => {
    try {
      return JSON.parse(sessionStorage.getItem(SESSION_KEY));
    } catch {
      return null;
    }
  };
  const saveSession = (code, token) => sessionStorage.setItem(SESSION_KEY, JSON.stringify({ code, token }));
  const clearSession = () => sessionStorage.removeItem(SESSION_KEY);

  // ───── 첫 화면 ─────
  $('nick').value = localStorage.getItem('quiz-nick') || '';
  const urlCode = new URLSearchParams(location.search).get('room');
  if (urlCode) $('code').value = urlCode;

  // 공개 방 체크: 처음엔 켜 두고, 마지막 선택을 기억
  $('public-room').checked = localStorage.getItem('quiz-public') !== '0';
  $('public-room').onchange = () => localStorage.setItem('quiz-public', $('public-room').checked ? '1' : '0');

  function nick() {
    const v = $('nick').value.trim();
    localStorage.setItem('quiz-nick', v);
    return v;
  }
  function entered(res, errId) {
    if (!res?.ok) return setError(errId, res?.error || '실패했습니다.');
    me = res.you;
    saveSession(res.code, res.token);
    setError(errId, '');
    if (room) renderLobby(); // 방 상태가 답장보다 먼저 왔으면 '나' 표시를 위해 다시 그림
    history.replaceState(null, '', `?room=${res.code}`);
  }
  $('btn-create').onclick = () => {
    if (!nick()) return setError('home-error', '닉네임을 입력하세요.');
    socket.emit('create_room', { nick: nick(), category: homeCategory, isPublic: $('public-room').checked }, (res) => entered(res, 'home-error'));
  };
  $('btn-join').onclick = () => {
    if (!nick()) return setError('home-error', '닉네임을 입력하세요.');
    const code = $('code').value.trim();
    if (!/^\d{4}$/.test(code)) return setError('home-error', '방 번호 4자리를 입력하세요.');
    joinCode(code);
  };
  function joinCode(code) {
    if (!nick()) return setError('home-error', '닉네임을 입력하세요.');
    socket.emit('join_room', { code, nick: nick() }, (res) => entered(res, 'home-error'));
  }

  // ───── 첫 화면 '공개 방' 목록 (서버가 바뀔 때마다 보내 줌) ─────
  const watchRooms = () => socket.emit('watch_rooms', null, () => {});
  socket.on('public_rooms', (list) => {
    const ul = $('room-list');
    ul.replaceChildren();
    if (!list.length) {
      ul.append(el('li', 'empty', '지금 기다리는 공개 방이 없어요. 공개 방을 만들고 기다려 보세요!'));
      return;
    }
    for (const r of list) {
      const li = el('li');
      const info = el('span', 'info');
      info.append(el('b', '', `${r.host}님의 방`), el('small', '', `${catLabel(r.category)} · ${r.players}/${r.maxPlayers}명`));
      const b = el('button', '', '들어가기');
      b.type = 'button';
      b.onclick = () => joinCode(r.code);
      li.append(info, b);
      ul.append(li);
    }
  });

  $('code').addEventListener('keydown', (e) => e.key === 'Enter' && $('btn-join').click());
  $('nick').addEventListener('keydown', (e) => e.key === 'Enter' && ($('code').value ? $('btn-join') : $('btn-create')).click());

  // ───── 대기실 / 결과 화면 버튼 ─────
  function leave() {
    socket.emit('leave_room', null, () => {});
    clearSession();
    room = null;
    current = null;
    history.replaceState(null, '', location.pathname);
    show('home');
    watchRooms();
  }
  $('btn-leave').onclick = leave;
  $('btn-leave2').onclick = leave;
  $('btn-public').onclick = () =>
    socket.emit('set_public', { isPublic: !room?.isPublic }, (res) => setError('lobby-error', res?.error));
  $('btn-start').onclick = () => socket.emit('start_game', null, (res) => setError('lobby-error', res?.error));
  $('btn-again').onclick = () => socket.emit('start_game', null, (res) => setError('result-error', res?.error));
  $('btn-copy').onclick = async () => {
    const link = `${location.origin}/?room=${room.code}`;
    try {
      await navigator.clipboard.writeText(link);
      $('btn-copy').textContent = '복사했습니다!';
    } catch {
      $('btn-copy').textContent = link;
    }
    setTimeout(() => ($('btn-copy').textContent = '초대 링크 복사'), 2000);
  };

  /** 분야 고르기 버튼들: 🎲 랜덤 + 분야 6개 */
  function renderCats(box, selected, onPick) {
    box.replaceChildren();
    for (const c of [null, ...categories]) {
      const b = el('button', '', catLabel(c));
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(c === selected));
      b.onclick = () => onPick(c);
      box.append(b);
    }
  }
  function renderHomeCats() {
    if (homeCategory && !categories.includes(homeCategory)) homeCategory = null;
    renderCats($('home-cats'), homeCategory, (c) => {
      homeCategory = c;
      if (c) localStorage.setItem('quiz-category', c);
      else localStorage.removeItem('quiz-category');
      renderHomeCats();
    });
  }

  // ───── 첫 화면 '게임 방법' (숫자는 서버 규칙 파일에서 받음) ─────
  socket.on('rules', (r) => {
    categories = r.categories ?? [];
    renderHomeCats();
    const plan = r.plan.map((p) => `${DIFF[p.difficulty] ?? p.difficulty} ${p.count}`).join(' · ');
    const lines = [
      [`${r.minPlayers}~${r.maxPlayers}명`, '이 친구의 방 번호로 모이거나, 공개 방에 들어가 대결해요.'],
      [`한 판 ${r.total}문제`, ` (${plan}), 쉬운 문제부터 나와요.`],
      [`문제당 ${r.questionSec}초`, '. 모두 답을 고르면 바로 정답이 공개돼요.'],
      [`맞히면 ${r.scoreBase}~${r.scoreMax}점`, '. 빨리 맞힐수록 점수가 높아요. 틀리거나 시간이 지나면 0점.'],
      ['분야를 고를 수 있어요', '. 🎲 랜덤은 모든 분야가 섞여 나와요. 방장은 대기실에서 분야를 바꿀 수 있어요.'],
      ['점수가 가장 높은 사람이 1등', '! 방장이 "한 판 더"를 누르면 같은 방에서 다시 해요.'],
    ];
    const ul = $('rules-list');
    ul.replaceChildren();
    for (const [strong, rest] of lines) {
      const li = el('li');
      li.append(el('b', '', strong), document.createTextNode(rest));
      ul.append(li);
    }
  });

  // ───── 서버 → 화면 ─────
  socket.on('connect', () => {
    $('conn').textContent = '연결됨';
    $('conn').className = 'conn ok';
    const saved = loadSession();
    if (!saved) return watchRooms();
    // 들어가 있던 방이 있으면 같은 자리로 돌아가기 (새로고침·잠깐 끊김 뒤)
    socket.emit('resume', saved, (res) => {
      $('banner').hidden = true;
      if (res?.ok) {
        me = res.you;
        saveSession(res.code, res.token);
        history.replaceState(null, '', `?room=${res.code}`);
        return;
      }
      clearSession();
      room = null;
      show('home');
      watchRooms();
      setError('home-error', res?.error || '방에 다시 들어가지 못했습니다.');
    });
  });
  socket.on('disconnect', () => {
    $('conn').textContent = '다시 연결하는 중…';
    $('conn').className = 'conn';
    cancelAnimationFrame(timerRaf);
    if (loadSession()) {
      // 화면은 그대로 두고 알림만. 연결이 돌아오면 자동으로 같은 자리로 돌아감
      $('banner').hidden = false;
      return;
    }
    room = null;
    show('home');
    setError('home-error', '서버와 연결이 끊겼습니다. 잠시 뒤 다시 시도해 주세요.');
  });

  socket.on('room', (state) => {
    room = state;
    if (state.phase === 'lobby') renderLobby();
    // 결과 화면을 못 본 사람(게임이 끝난 뒤 들어온 사람)은 대기실로 보여준다
    else if (state.phase === 'finished') $('screen-result').hidden ? renderLobby() : renderResultButtons();
    else if (state.phase === 'question') renderScoreBoard(null);
  });

  function renderLobby() {
    show('lobby');
    $('lobby-code').textContent = room.code;
    const ul = $('lobby-players');
    ul.replaceChildren();
    for (const p of room.players) {
      const li = el('li', p.id === me ? 'me' : '');
      li.append(nameCell(p));
      if (p.id === room.hostId) li.append(el('span', 'badge', '방장'));
      ul.append(li);
    }
    const isHost = room.hostId === me;
    $('lobby-cat-name').textContent = catLabel(room.category);
    $('lobby-cats').hidden = !isHost;
    if (isHost)
      renderCats($('lobby-cats'), room.category ?? null, (c) =>
        socket.emit('set_category', { category: c }, (res) => setError('lobby-error', res?.error))
      );
    $('lobby-public-name').textContent = room.isPublic
      ? '🌐 공개 방 (첫 화면 목록에 보여요)'
      : '🔒 친구만 (방 번호로만 들어올 수 있어요)';
    $('btn-public').hidden = !isHost;
    $('btn-public').textContent = room.isPublic ? '🔒 친구만 들어오게 바꾸기' : '🌐 공개 방으로 바꾸기';
    $('btn-start').hidden = !isHost;
    $('btn-start').disabled = room.players.length < 2;
    $('lobby-hint').textContent =
      room.players.length < 2
        ? room.isPublic
          ? '공개 방 목록에 올라가 있어요. 누군가 들어와 2명이 되면 시작할 수 있어요.'
          : '친구에게 방 번호를 알려주세요. 2명 이상 모이면 시작할 수 있어요.'
        : isHost
          ? `${room.players.length}명 모였어요. 준비되면 시작하세요.`
          : '방장이 시작하기를 기다리는 중…';
  }

  socket.on('countdown', ({ ms, total }) => {
    show('game');
    current = null;
    $('q-progress').textContent = `0 / ${total}`;
    $('q-tag').textContent = '';
    $('q-text').textContent = '';
    $('choices').replaceChildren();
    $('explain').hidden = true;
    $('q-status').textContent = '곧 시작합니다!';
    $('q-status').className = 'muted';
    $('btn-report').hidden = true;
    $('score-board').replaceChildren();
    $('countdown').hidden = false;
    let left = Math.round(ms / 1000);
    const popNum = (n) => {
      const c = $('countdown');
      c.textContent = n;
      c.classList.remove('pop');
      void c.offsetWidth; // 같은 효과를 다시 틀기 위해
      c.classList.add('pop');
    };
    popNum(left);
    const t = setInterval(() => {
      left--;
      if (left <= 0) return clearInterval(t);
      popNum(left);
    }, 1000);
  });

  socket.on('question', (q) => {
    show('game');
    current = q;
    myChoice = null;
    $('btn-report').hidden = true;
    $('countdown').hidden = true;
    $('explain').hidden = true;
    $('q-progress').textContent = `${q.index + 1} / ${q.total}`;
    $('q-tag').textContent = `${q.category} · ${DIFF[q.difficulty] ?? q.difficulty}`;
    $('q-text').textContent = q.question;
    $('q-status').textContent = '정답을 골라주세요. 빨리 맞힐수록 점수가 높아요!';
    $('q-status').className = 'muted';
    const box = $('choices');
    box.replaceChildren();
    q.choices.forEach((c, i) => {
      const b = el('button');
      b.append(el('span', 'num', LETTERS[i]), document.createTextNode(c));
      b.onclick = () => pick(i);
      box.append(b);
    });
    // 다시 들어온 경우: 남은 시간만큼만, 이미 고른 답은 표시
    startTimer(q.timeLimitMs, q.remainingMs ?? q.timeLimitMs);
    if (q.myChoice != null) markPicked(q.myChoice);
    renderScoreBoard(null);
  });

  function pick(i) {
    if (myChoice !== null || !current) return;
    markPicked(i);
    socket.emit('answer', { choice: i }, (res) => {
      if (res?.error) $('q-status').textContent = res.error;
    });
  }

  function markPicked(i) {
    myChoice = i;
    [...$('choices').children].forEach((b, j) => {
      b.disabled = true;
      if (j === i) b.classList.add('picked');
    });
    $('q-status').textContent = '답을 골랐어요. 다른 사람을 기다리는 중…';
  }

  /** @param ms 문제 전체 시간  @param remaining 남은 시간 */
  function startTimer(ms, remaining = ms) {
    cancelAnimationFrame(timerRaf);
    const end = performance.now() + remaining;
    const bar = $('timer-bar');
    const tick = () => {
      const left = Math.max(0, end - performance.now());
      bar.style.width = `${(left / ms) * 100}%`;
      bar.parentElement.classList.toggle('danger', left > 0 && left <= 3000);
      if (left > 0) timerRaf = requestAnimationFrame(tick);
    };
    tick();
  }

  socket.on('reveal', (r) => {
    cancelAnimationFrame(timerRaf);
    $('timer-bar').style.width = '0%';
    $('timer-bar').parentElement.classList.remove('danger');
    const buttons = [...$('choices').children];
    buttons.forEach((b, j) => {
      b.disabled = true;
      if (j === r.answerIndex) b.classList.add('correct');
      else if (j === myChoice) b.classList.add('wrong');
    });
    const mine = r.results.find((x) => x.id === me);
    $('q-status').textContent = mine?.correct
      ? `정답! +${mine.gain}점`
      : mine?.choice == null
        ? `시간 초과! 정답은 ${r.answerIndex + 1}번`
        : `아쉬워요. 정답은 ${r.answerIndex + 1}번`;
    $('q-status').className = `muted ${mine?.correct ? 'win' : 'lose'}`;
    if (mine?.correct) $('q-status').textContent = `🎉 정답! +${mine.gain}점`;
    $('explain').hidden = false;
    $('explain').textContent = r.explanation;
    showReportButton(r.index);
    renderScoreBoard(r.results);
  });

  /** '이 문제 이상해요' 신고 (정답·해설이 틀렸거나 애매할 때) */
  function showReportButton(index) {
    const b = $('btn-report');
    b.hidden = false;
    b.disabled = false;
    b.textContent = '🚩 이 문제 이상해요';
    b.onclick = () => {
      b.disabled = true;
      socket.emit('report', { index }, (res) => {
        b.textContent = res?.ok ? '신고했어요. 고마워요!' : res?.error || '신고하지 못했어요.';
      });
    };
  }

  /** 점수판: results 가 있으면 이번 문제 득점도 표시 */
  function renderScoreBoard(results) {
    if (!room) return;
    const gains = new Map((results ?? []).map((x) => [x.id, x]));
    const players = results
      ? [...results].sort((a, b) => b.score - a.score)
      : [...room.players].sort((a, b) => b.score - a.score);
    const ul = $('score-board');
    ul.replaceChildren();
    for (const p of players) {
      const li = el('li', p.id === me ? 'me' : '');
      const left = nameCell(p, room.players.find((x) => x.id === p.id) ?? p);
      const g = gains.get(p.id);
      // 정답 공개 때: 각자 몇 초 만에 골랐는지 모두에게 보여줌
      if (g) {
        const time =
          g.ms == null
            ? el('span', 'time none', '시간 초과')
            : el('span', `time ${g.correct ? 'ok' : 'no'}`, `${g.correct ? '⭕' : '❌'} ${(g.ms / 1000).toFixed(1)}초`);
        left.append(time);
      }
      li.append(left);
      const right = el('span', 'score', `${p.score}점`);
      if (g && g.gain > 0) right.append(el('span', 'gain', `+${g.gain}`));
      if (!results && p.answered) right.prepend(el('span', 'done', '✔ '));
      li.append(right);
      ul.append(li);
    }
  }

  socket.on('game_over', ({ standings }) => {
    show('result');
    const ol = $('standings');
    ol.replaceChildren();
    for (const s of standings) {
      const li = el('li', [s.rank === 1 ? 'first' : '', s.id === me ? 'me' : ''].join(' ').trim());
      const name = el('span');
      name.append(el('span', 'medal', ['🥇', '🥈', '🥉'][s.rank - 1] ?? `${s.rank}등`), document.createTextNode(`${s.nick}${s.id === me ? ' (나)' : ''}`));
      li.append(name, el('span', 'pts', `${s.score}점`));
      ol.append(li);
    }
    const mineRank = standings.find((s) => s.id === me)?.rank;
    confetti(mineRank === 1 ? 160 : 60);
    renderResultButtons();
  });

  function renderResultButtons() {
    if (!room) return;
    const isHost = room.hostId === me;
    $('btn-again').hidden = !isHost;
    $('btn-again').disabled = room.players.length < 2;
    $('result-hint').textContent = isHost
      ? room.players.length < 2
        ? '다른 사람이 모두 나갔어요. 2명 이상이어야 다시 할 수 있어요.'
        : '방장이 "한 판 더"를 누르면 같은 방에서 다시 시작합니다.'
      : '방장이 "한 판 더"를 누르기를 기다리는 중…';
  }
})();
