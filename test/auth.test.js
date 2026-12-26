const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const { WebSocket } = require('ws');
const { createServer, extractProxyAuth, DEFAULT_HOST, DEFAULT_PORT } = require('../server/index');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function connectWs(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const inbox = [];
    ws.on('message', (raw) => {
      inbox.push(JSON.parse(raw.toString('utf8')));
    });
    ws.on('open', () => resolve({ ws, inbox }));
    ws.on('error', reject);
  });
}

async function waitFor(predicate, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = predicate();
    if (val) return val;
    await sleep(15);
  }
  throw new Error('Timed out waiting for condition');
}

function makeAuthHeaders(id, username, nickname, role = 'player') {
  return {
    'X-OPY-User-Id': String(id),
    'X-OPY-Username': username,
    'X-OPY-Nickname': encodeURIComponent(nickname),
    'X-OPY-Role': role,
  };
}

function latestRoomState(inbox) {
  for (let i = inbox.length - 1; i >= 0; i--) {
    if (inbox[i].type === 'ROOM_STATE') return inbox[i];
  }
  return null;
}

function startMockOpyReceiver() {
  const received = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/internal/match-result') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        try {
          received.push(JSON.parse(body));
        } catch {}
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}/api/internal/match-result`,
        received,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function run() {
  console.log('=== 1. 校验默认配置与 OpenPlayYard 代理鉴权头解析 ===');
  assert.strictEqual(DEFAULT_HOST, '127.0.0.1');
  assert.strictEqual(DEFAULT_PORT, 3009);

  const nick = '袋中猫首席拍卖师_OpenPlayYard_32字以内';
  const expectedNick = nick.slice(0, 32);
  const expectedClientId = crypto.createHash('sha256').update('opy:42').digest('hex').slice(0, 32);
  const parsed = extractProxyAuth({
    headers: {
      'x-opy-user-id': '42',
      'x-opy-username': 'ngr',
      'x-opy-nickname': encodeURIComponent(nick),
      'x-opy-role': 'admin',
    },
  });
  assert.ok(parsed);
  assert.strictEqual(parsed.provider, 'openplayyard');
  assert.strictEqual(parsed.userId, '42');
  assert.strictEqual(parsed.username, 'ngr');
  assert.strictEqual(parsed.nickname, expectedNick);
  assert.strictEqual(parsed.role, 'admin');
  assert.strictEqual(parsed.clientId, expectedClientId);
  assert.strictEqual(extractProxyAuth({ headers: {} }), null);

  console.log('=== 2. 校验 /api/health、/api/me、WS WELCOME、强制昵称与跨设备重连 ===');
  const mockOpy = await startMockOpyReceiver();
  const prevOpyUrl = process.env.OPY_INTERNAL_URL;
  const prevDisable = process.env.OPY_DISABLE_REPORT;
  process.env.OPY_INTERNAL_URL = mockOpy.url;
  delete process.env.OPY_DISABLE_REPORT;

  const srv = createServer({
    trustProxyAuth: true,
    heartbeatIntervalMs: 0,
    roomManagerOptions: {
      sweepIntervalMs: 600000,
      botThinkMinMs: 10,
      botThinkRangeMs: 10,
      resolveDelayMs: 60000,
    },
  });

  try {
    const addr = await srv.start(0, '127.0.0.1');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const wsUrl = `ws://127.0.0.1:${addr.port}/ws`;

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.strictEqual(healthRes.status, 200);
    assert.strictEqual(healthRes.headers.get('cache-control'), 'no-store');
    const healthJson = await healthRes.json();
    assert.strictEqual(healthJson.ok, true);
    assert.strictEqual(healthJson.trustProxyAuth, true);

    const h1 = makeAuthHeaders(42, 'ngr', expectedNick, 'admin');
    const meRes = await fetch(`${baseUrl}/api/me`, { headers: h1 });
    assert.strictEqual(meRes.status, 200);
    assert.strictEqual(meRes.headers.get('cache-control'), 'no-store');
    assert.deepStrictEqual(await meRes.json(), {
      ok: true,
      authenticated: true,
      provider: 'openplayyard',
      user: {
        id: '42',
        username: 'ngr',
        nickname: expectedNick,
        role: 'admin',
        clientId: expectedClientId,
      },
    });

    const anonMeRes = await fetch(`${baseUrl}/api/me`);
    assert.deepStrictEqual(await anonMeRes.json(), {
      ok: true,
      authenticated: false,
      user: null,
    });

    // WS ignores forged clientId & forged nickname, sends WELCOME before LOBBY_LIST
    const c1 = await connectWs(wsUrl, h1);
    c1.ws.send(JSON.stringify({ type: 'HELLO', clientId: 'forged-client-1' }));
    await waitFor(() => c1.inbox.length >= 2);

    assert.strictEqual(c1.inbox[0].type, 'WELCOME');
    assert.strictEqual(c1.inbox[0].clientId, expectedClientId);
    assert.strictEqual(c1.inbox[0].authProvider, 'openplayyard');
    assert.strictEqual(c1.inbox[0].username, 'ngr');
    assert.strictEqual(c1.inbox[0].nickname, expectedNick);
    assert.strictEqual(c1.inbox[0].role, 'admin');
    assert.strictEqual(c1.inbox[1].type, 'LOBBY_LIST');

    c1.ws.send(JSON.stringify({ type: 'CREATE_ROOM', name: '伪造的恶意昵称' }));
    const createdMsg = await waitFor(() => latestRoomState(c1.inbox));
    assert.strictEqual(createdMsg.room.hostId, expectedClientId);
    assert.strictEqual(createdMsg.room.players[0].name, expectedNick);
    assert.strictEqual(createdMsg.room.players[0].opyUsername, 'ngr');
    assert.strictEqual('userId' in createdMsg.room.players[0], false, 'userId must not leak in room broadcast');
    const roomCode = createdMsg.room.code;

    // Cross-device reconnect with same OPY account reclaims seat & receives WELCOME before ROOM_STATE
    const c1Device2 = await connectWs(wsUrl, h1);
    c1Device2.ws.send(JSON.stringify({ type: 'HELLO', clientId: 'forged-client-device-2' }));
    await waitFor(() => c1Device2.inbox.length >= 2);
    assert.strictEqual(c1Device2.inbox[0].type, 'WELCOME');
    assert.strictEqual(c1Device2.inbox[0].clientId, expectedClientId);
    assert.strictEqual(c1Device2.inbox[1].type, 'ROOM_STATE');
    assert.strictEqual(c1Device2.inbox[1].room.code, roomCode);
    await waitFor(() => c1.inbox.some((m) => m.type === 'REPLACED'));

    console.log('=== 3. 校验纯真人对局结束上报 OpenPlayYard 胜率且不泄露 userId ===');
    const h2 = makeAuthHeaders(101, 'alice', '爱丽丝');
    const h3 = makeAuthHeaders(102, 'bob', '鲍勃');
    const c2 = await connectWs(wsUrl, h2);
    const c3 = await connectWs(wsUrl, h3);

    c2.ws.send(JSON.stringify({ type: 'HELLO', clientId: 'fake-2' }));
    c3.ws.send(JSON.stringify({ type: 'HELLO', clientId: 'fake-3' }));
    await waitFor(() => c2.inbox.length >= 2 && c3.inbox.length >= 2);

    c2.ws.send(JSON.stringify({ type: 'JOIN_ROOM', name: '冒充名字2', code: roomCode }));
    c3.ws.send(JSON.stringify({ type: 'JOIN_ROOM', name: '冒充名字3', code: roomCode }));
    await waitFor(() => latestRoomState(c1Device2.inbox)?.room.players.length === 3);

    const waitingPlayers = latestRoomState(c1Device2.inbox).room.players;
    assert.deepStrictEqual(
      waitingPlayers.map((p) => [p.name, p.opyUsername]),
      [
        [expectedNick, 'ngr'],
        ['爱丽丝', 'alice'],
        ['鲍勃', 'bob'],
      ]
    );
    assert.strictEqual(JSON.stringify(latestRoomState(c1Device2.inbox)).includes('"userId"'), false);

    // Play full 9-round pure-human game to GAME_OVER
    const clients = [c1Device2, c2, c3];
    c1Device2.ws.send(JSON.stringify({ type: 'START_GAME' }));
    await waitFor(() => latestRoomState(c1Device2.inbox)?.room.game?.phase === 'STUFF');

    for (let round = 1; round <= 9; round++) {
      await waitFor(() =>
        clients.every((c) => {
          const g = latestRoomState(c.inbox)?.room.game;
          return g && g.phase === 'STUFF' && g.round === round && g.myHand.length > 0;
        })
      );

      // Verify in-game player view exposes opyUsername and never leaks userId
      if (round === 1) {
        const gView = latestRoomState(c1Device2.inbox).room.game;
        assert.deepStrictEqual(gView.players.map((p) => p.opyUsername), ['ngr', 'alice', 'bob']);
        assert.strictEqual(JSON.stringify(gView).includes('"userId"'), false);
      }

      for (const c of clients) {
        const g = latestRoomState(c.inbox).room.game;
        c.ws.send(JSON.stringify({
          type: 'GAME_ACTION',
          action: { type: 'STUFF_CARD', cardId: g.myHand[0].id },
        }));
      }

      await waitFor(() => latestRoomState(c1Device2.inbox)?.room.game?.phase === 'AUCTION');

      // Auction: everyone passes until ROUND_RESOLVE
      while (latestRoomState(c1Device2.inbox)?.room.game?.phase === 'AUCTION') {
        const curId = latestRoomState(c1Device2.inbox).room.game.currentTurnId;
        const turnClient = clients.find((c) => c.inbox[0].clientId === curId);
        assert.ok(turnClient, 'Current turn client should exist');
        const prevSeq = latestRoomState(c1Device2.inbox).room.game.actionSeq;
        turnClient.ws.send(JSON.stringify({ type: 'GAME_ACTION', action: { type: 'PASS' } }));
        await waitFor(() => latestRoomState(c1Device2.inbox).room.game.actionSeq > prevSeq);
      }

      assert.strictEqual(latestRoomState(c1Device2.inbox).room.game.phase, 'ROUND_RESOLVE');
      const prevSeq = latestRoomState(c1Device2.inbox).room.game.actionSeq;
      c1Device2.ws.send(JSON.stringify({ type: 'GAME_ACTION', action: { type: 'NEXT_ROUND' } }));
      await waitFor(() => latestRoomState(c1Device2.inbox).room.game.actionSeq > prevSeq);
    }

    const finalState = latestRoomState(c1Device2.inbox);
    assert.strictEqual(finalState.room.game.phase, 'GAME_OVER');
    assert.strictEqual(finalState.room.game.rankings.length, 3);
    assert.ok(finalState.room.game.rankings.every((r) => Boolean(r.opyUsername)));
    assert.strictEqual(JSON.stringify(finalState).includes('"userId"'), false);

    // Wait for fire-and-forget HTTP POST to arrive at mock OPY server
    await waitFor(() => mockOpy.received.length === 1);
    const report = mockOpy.received[0];
    assert.strictEqual(report.game_slug, 'catinsack');
    assert.strictEqual(report.has_ai, false);
    assert.ok(report.match_id.startsWith(`catinsack:${roomCode}:`));
    assert.strictEqual(report.players.length, 3);
    assert.deepStrictEqual(
      report.players.map((p) => p.user_id).sort(),
      ['101', '102', '42']
    );
    assert.ok(report.players.every((p) => p.is_bot === false && Number.isFinite(p.score)));
    assert.ok(report.players.some((p) => p.is_winner === true));

    c1Device2.ws.close();
    c2.ws.close();
    c3.ws.close();
    await sleep(30);

    console.log('=== 4. 校验人机对局（QUICK_PRACTICE）强制昵称且绝不上报 OPY 胜率 ===');
    const hSolo = makeAuthHeaders(201, 'solo_player', '独行猫侠');
    const cSolo = await connectWs(wsUrl, hSolo);
    cSolo.ws.send(JSON.stringify({ type: 'HELLO', clientId: 'fake-solo' }));
    await waitFor(() => cSolo.inbox.length >= 2);

    cSolo.ws.send(JSON.stringify({ type: 'QUICK_PRACTICE', name: '伪造独行名', botCount: 2 }));
    await waitFor(() => latestRoomState(cSolo.inbox)?.room.game?.phase === 'STUFF');

    const aiRoomState = latestRoomState(cSolo.inbox);
    const humanSeat = aiRoomState.room.players.find((p) => !p.isBot);
    const botSeats = aiRoomState.room.players.filter((p) => p.isBot);
    assert.strictEqual(humanSeat.name, '独行猫侠');
    assert.strictEqual(humanSeat.opyUsername, 'solo_player');
    assert.strictEqual(botSeats.length, 2);
    assert.ok(botSeats.every((b) => b.opyUsername === ''), 'Bots must have empty opyUsername');

    for (let round = 1; round <= 9; round++) {
      await waitFor(() => {
        const g = latestRoomState(cSolo.inbox)?.room.game;
        return g && g.phase === 'STUFF' && g.round === round && g.myHand.length > 0;
      });
      const g = latestRoomState(cSolo.inbox).room.game;
      cSolo.ws.send(JSON.stringify({
        type: 'GAME_ACTION',
        action: { type: 'STUFF_CARD', cardId: g.myHand[0].id },
      }));

      await waitFor(() => {
        const cur = latestRoomState(cSolo.inbox)?.room.game;
        return cur && (cur.phase === 'AUCTION' || cur.phase === 'ROUND_RESOLVE');
      });

      while (latestRoomState(cSolo.inbox)?.room.game?.phase === 'AUCTION') {
        const cur = latestRoomState(cSolo.inbox).room.game;
        if (cur.currentTurnId === cSolo.inbox[0].clientId) {
          cSolo.ws.send(JSON.stringify({ type: 'GAME_ACTION', action: { type: 'PASS' } }));
        }
        await sleep(20);
      }

      await waitFor(() => latestRoomState(cSolo.inbox)?.room.game?.phase === 'ROUND_RESOLVE');
      const prevSeq = latestRoomState(cSolo.inbox).room.game.actionSeq;
      cSolo.ws.send(JSON.stringify({ type: 'GAME_ACTION', action: { type: 'NEXT_ROUND' } }));
      await waitFor(() => latestRoomState(cSolo.inbox).room.game.actionSeq > prevSeq);
    }

    assert.strictEqual(latestRoomState(cSolo.inbox).room.game.phase, 'GAME_OVER');
    await sleep(120);
    assert.strictEqual(mockOpy.received.length, 1, 'AI match must NOT be reported to OpenPlayYard');

    cSolo.ws.close();
    await sleep(20);

    console.log('=== 5. 校验纯真人中途离房触发 AI 接管后不上报 OPY 胜率 ===');
    const m1 = await connectWs(wsUrl, makeAuthHeaders(301, 'p_one', '一号拍手'));
    const m2 = await connectWs(wsUrl, makeAuthHeaders(302, 'p_two', '二号拍手'));
    const m3 = await connectWs(wsUrl, makeAuthHeaders(303, 'p_three', '三号拍手'));
    for (const c of [m1, m2, m3]) c.ws.send(JSON.stringify({ type: 'HELLO', clientId: 'mid-fake' }));
    await waitFor(() => m1.inbox.length >= 2 && m2.inbox.length >= 2 && m3.inbox.length >= 2);

    m1.ws.send(JSON.stringify({ type: 'CREATE_ROOM', name: 'x' }));
    const mRoom = await waitFor(() => latestRoomState(m1.inbox));
    const mCode = mRoom.room.code;
    m2.ws.send(JSON.stringify({ type: 'JOIN_ROOM', name: 'y', code: mCode }));
    m3.ws.send(JSON.stringify({ type: 'JOIN_ROOM', name: 'z', code: mCode }));
    await waitFor(() => latestRoomState(m1.inbox)?.room.players.length === 3);

    m1.ws.send(JSON.stringify({ type: 'START_GAME' }));
    await waitFor(() => latestRoomState(m1.inbox)?.room.game?.phase === 'STUFF');

    // Player 3 leaves mid-game -> AI takeover sets room.aiParticipated = true
    m3.ws.send(JSON.stringify({ type: 'LEAVE_ROOM' }));
    await waitFor(() => latestRoomState(m1.inbox)?.room.players.some((p) => p.autoBot));

    const remainingHumans = [m1, m2];
    for (let round = 1; round <= 9; round++) {
      await waitFor(() =>
        remainingHumans.every((c) => {
          const g = latestRoomState(c.inbox)?.room.game;
          return g && g.phase === 'STUFF' && g.round === round && g.myHand.length > 0;
        })
      );
      for (const c of remainingHumans) {
        const g = latestRoomState(c.inbox).room.game;
        c.ws.send(JSON.stringify({
          type: 'GAME_ACTION',
          action: { type: 'STUFF_CARD', cardId: g.myHand[0].id },
        }));
      }

      await waitFor(() => {
        const cur = latestRoomState(m1.inbox)?.room.game;
        return cur && (cur.phase === 'AUCTION' || cur.phase === 'ROUND_RESOLVE');
      });

      while (latestRoomState(m1.inbox)?.room.game?.phase === 'AUCTION') {
        const cur = latestRoomState(m1.inbox).room.game;
        const turnClient = remainingHumans.find((c) => c.inbox[0].clientId === cur.currentTurnId);
        if (turnClient) {
          turnClient.ws.send(JSON.stringify({ type: 'GAME_ACTION', action: { type: 'PASS' } }));
        }
        await sleep(20);
      }

      await waitFor(() => latestRoomState(m1.inbox)?.room.game?.phase === 'ROUND_RESOLVE');
      const prevSeq = latestRoomState(m1.inbox).room.game.actionSeq;
      m1.ws.send(JSON.stringify({ type: 'GAME_ACTION', action: { type: 'NEXT_ROUND' } }));
      await waitFor(() => latestRoomState(m1.inbox).room.game.actionSeq > prevSeq);
    }

    assert.strictEqual(latestRoomState(m1.inbox).room.game.phase, 'GAME_OVER');
    await waitFor(() => mockOpy.received.length === 2);
    assert.strictEqual(mockOpy.received[1].has_ai, true);
    assert.strictEqual(mockOpy.received[1].players.length, 3);
    assert.deepStrictEqual(
      mockOpy.received[1].players.map((p) => p.user_id).sort(),
      ['301', '302', '303']
    );

    m1.ws.close();
    m2.ws.close();
    m3.ws.close();
    await sleep(20);
  } finally {
    await srv.close();
    await mockOpy.close();
    if (prevOpyUrl === undefined) delete process.env.OPY_INTERNAL_URL;
    else process.env.OPY_INTERNAL_URL = prevOpyUrl;
    if (prevDisable === undefined) delete process.env.OPY_DISABLE_REPORT;
    else process.env.OPY_DISABLE_REPORT = prevDisable;
  }

  console.log('🎉 ALL CAT IN THE SACK OPENPLAYYARD AUTH TESTS PASSED!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
