const crypto = require('crypto');
const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');
const RoomManager = require('./roomManager');

const DEFAULT_PORT = 3009;
const DEFAULT_HOST = '127.0.0.1';
const HEARTBEAT_INTERVAL_MS = 30 * 1000;
const MAX_PAYLOAD_BYTES = 64 * 1024;

function safeDecodeHeader(val) {
  if (typeof val !== 'string' || !val) return '';
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

function sanitizeDisplayName(raw) {
  return String(raw || '').replace(/[\r\n\t<>]/g, '').trim().slice(0, 32);
}

function extractProxyAuth(req) {
  if (!req || !req.headers) return null;
  const rawUserId = req.headers['x-opy-user-id'];
  const userId = typeof rawUserId === 'string' ? rawUserId.trim() : '';
  if (!userId || userId.length > 64) return null;

  const rawUsername = req.headers['x-opy-username'];
  const username = typeof rawUsername === 'string' ? rawUsername.trim().slice(0, 64) : '';
  const rawNickname = req.headers['x-opy-nickname'];
  const decodedNickname = safeDecodeHeader(typeof rawNickname === 'string' ? rawNickname.trim() : '');
  const nickname = sanitizeDisplayName(decodedNickname || username) || '玩家';
  const rawRole = req.headers['x-opy-role'];
  const role = typeof rawRole === 'string' ? rawRole.trim().slice(0, 32) : 'player';

  const clientId = crypto
    .createHash('sha256')
    .update(`opy:${userId}`)
    .digest('hex')
    .slice(0, 32);

  return {
    provider: 'openplayyard',
    userId,
    username,
    nickname,
    role: role || 'player',
    clientId,
  };
}

function createServer(options = {}) {
  const trustProxyAuth = Boolean(options.trustProxyAuth);
  const heartbeatMs =
    typeof options.heartbeatIntervalMs === 'number'
      ? options.heartbeatIntervalMs
      : HEARTBEAT_INTERVAL_MS;
  const publicDir = options.publicDir || path.join(__dirname, '..', 'public');

  const app = express();
  const server = http.createServer(app);
  const roomManager = new RoomManager(options.roomManagerOptions || {});

  app.use('/assets', express.static(path.join(publicDir, 'assets'), {
    maxAge: '7d',
    immutable: true,
  }));
  app.use(express.static(publicDir, { maxAge: 0 }));

  app.get('/api/health', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      ok: true,
      service: 'catinsack-web',
      trustProxyAuth,
      rooms: roomManager.rooms.size,
      clients: roomManager.sockets.size,
    });
  });

  app.get('/api/me', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const auth = trustProxyAuth ? extractProxyAuth(req) : null;
    if (!auth) {
      res.json({ ok: true, authenticated: false, user: null });
      return;
    }
    res.json({
      ok: true,
      authenticated: true,
      provider: auth.provider,
      user: {
        id: auth.userId,
        username: auth.username,
        nickname: auth.nickname,
        role: auth.role,
        clientId: auth.clientId,
      },
    });
  });

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: MAX_PAYLOAD_BYTES,
  });

  wss.on('connection', (ws, req) => {
    ws.isAlive = true;
    ws.clientId = null;
    ws.proxyAuth = trustProxyAuth ? extractProxyAuth(req) : null;

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        roomManager.send(ws, { type: 'ERROR', error: 'BAD_MESSAGE', message: '消息格式错误' });
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'PING') {
        ws.isAlive = true;
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'PONG', ts: msg.ts || Date.now() }));
        return;
      }

      if (msg.type === 'HELLO') {
        const proxyAuth = ws.proxyAuth;
        const clientId = proxyAuth
          ? proxyAuth.clientId
          : String(msg.clientId || '').trim().slice(0, 64);
        if (!clientId) return;

        ws.clientId = clientId;

        const welcome = { type: 'WELCOME', clientId };
        if (proxyAuth) {
          welcome.authProvider = proxyAuth.provider;
          welcome.username = proxyAuth.username;
          welcome.nickname = proxyAuth.nickname;
          welcome.role = proxyAuth.role;
        }
        if (ws.readyState === 1) ws.send(JSON.stringify(welcome));

        const rejoined = roomManager.registerSocket(clientId, ws, proxyAuth);
        if (!rejoined && ws.readyState === 1) {
          ws.send(JSON.stringify({
            type: 'LOBBY_LIST',
            rooms: roomManager.lobbyListPayload(),
            resetRoom: true,
          }));
        }
        return;
      }

      if (!ws.clientId) {
        roomManager.send(ws, { type: 'ERROR', message: '请先初始化连接' });
        return;
      }

      roomManager.handle(ws, msg);
    });

    ws.on('close', () => {
      roomManager.onClose(ws);
    });

    ws.on('error', () => {
      // Errors are followed by close or cleanup
    });
  });

  let heartbeat = null;
  if (heartbeatMs > 0) {
    heartbeat = setInterval(() => {
      for (const ws of wss.clients) {
        if (ws.isAlive === false) {
          ws.terminate();
          continue;
        }
        ws.isAlive = false;
        try { ws.ping(); } catch {}
      }
    }, heartbeatMs);
    if (typeof heartbeat.unref === 'function') heartbeat.unref();
  }

  wss.on('close', () => {
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
  });

  function start(port, host) {
    const listenPort = port !== undefined ? port : (Number(process.env.PORT) || DEFAULT_PORT);
    const listenHost = host !== undefined ? host : (process.env.HOST || DEFAULT_HOST);
    return new Promise((resolve, reject) => {
      const onError = (err) => {
        server.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve(server.address());
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(listenPort, listenHost);
    });
  }

  function close() {
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
    roomManager.shutdown();
    for (const ws of wss.clients) {
      try { ws.terminate(); } catch {}
    }
    return new Promise((resolve) => {
      wss.close(() => {
        if (server.listening) {
          server.close(() => resolve());
        } else {
          resolve();
        }
      });
    });
  }

  return { app, server, wss, roomManager, rooms: roomManager, start, close };
}

if (require.main === module) {
  const trustProxyAuth =
    process.env.TRUST_PROXY_AUTH === '1' ||
    process.env.TRUST_PROXY_AUTH === 'true' ||
    process.argv.includes('--trust-proxy-auth');

  const srv = createServer({ trustProxyAuth });
  srv.start().then((addr) => {
    console.log(
      `[CatInSack] Server running on http://${addr.address}:${addr.port}` +
        (trustProxyAuth ? ' [proxy-auth enabled]' : '')
    );
  });

  const shutdown = () => {
    srv.close().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = {
  createServer,
  extractProxyAuth,
  DEFAULT_HOST,
  DEFAULT_PORT,
};
