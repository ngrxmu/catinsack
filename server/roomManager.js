const crypto = require('crypto');
const http = require('http');
const { PLAYER_COLORS } = require('./data');
const engine = require('./engine');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const BOT_NAMES = ['橘猫管家', '黑猫爵士', '大狗保镖', '小狗侦探', '白兔拍师'];

function reportOpenPlayYardMatch(payload) {
  const endpoint = process.env.OPY_INTERNAL_URL || 'http://127.0.0.1:8080/api/internal/match-result';
  if (!endpoint || process.env.OPY_DISABLE_REPORT === '1') return;
  try {
    const url = new URL(endpoint);
    const body = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port || 80,
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: 2500,
      },
      (res) => {
        if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
          console.warn('[catinsack-opy] match report HTTP', res.statusCode);
        }
        res.resume();
      }
    );
    req.on('error', (err) => {
      console.warn('[catinsack-opy] match report failed:', err?.message || err);
    });
    req.on('timeout', () => req.destroy());
    req.write(body);
    req.end();
  } catch {
    // Non-blocking best-effort stats report
  }
}

class RoomManager {
  constructor(options = {}) {
    this.rooms = new Map();
    this.sockets = new Map();
    this.maxRooms = options.maxRooms ?? 100;
    this.sweepIntervalMs = options.sweepIntervalMs ?? 60000;
    this.botThinkMinMs = options.botThinkMinMs ?? 650;
    this.botThinkRangeMs = options.botThinkRangeMs ?? 450;
    this.resolveDelayMs = options.resolveDelayMs ?? 6500;
    this.waitingGraceMs = options.waitingGraceMs ?? 45000;
    this.playingAutoBotMs = options.playingAutoBotMs ?? 60000;
    this.allOfflineDestroyMs = options.allOfflineDestroyMs ?? 180000;
    this.maxIdleMs = options.maxIdleMs ?? 4 * 3600 * 1000;

    this.sweepTimer = setInterval(() => this.sweep(), this.sweepIntervalMs);
    this.sweepTimer.unref?.();
  }

  shutdown() {
    clearInterval(this.sweepTimer);
    for (const room of [...this.rooms.values()]) {
      this.deleteRoom(room);
    }
  }

  send(ws, data) {
    if (ws?.readyState === 1) ws.send(JSON.stringify(data));
  }

  sendClient(id, data) {
    this.send(this.sockets.get(id), data);
  }

  roomCode() {
    let code;
    do {
      code = Array.from({ length: 4 }, () => CODE_CHARS[(Math.random() * CODE_CHARS.length) | 0]).join('');
    } while (this.rooms.has(code));
    return code;
  }

  cleanName(name) {
    return String(name || '').replace(/[<>&"'`\r\n\t]/g, '').trim().slice(0, 32) || '玩家';
  }

  findRoom(id) {
    for (const room of this.rooms.values()) {
      if (room.players.some((p) => p.id === id && !p.isBot)) return room;
    }
    return null;
  }

  assignSeats(room) {
    room.players.forEach((p, idx) => {
      p.seat = idx;
      p.color = PLAYER_COLORS[idx % PLAYER_COLORS.length];
    });
  }

  syncIdentityToMember(room, member, identity) {
    if (!member || !identity) return;
    const syncedName = identity.nickname ? this.cleanName(identity.nickname) : '';
    if (syncedName) {
      member.baseName = syncedName;
      member.name = syncedName;
    }
    if (identity.userId) member.userId = identity.userId;
    if (identity.username) member.username = identity.username;

    if (room.game) {
      const gp = room.game.players.find((p) => p.id === member.id);
      if (gp) {
        if (syncedName) gp.name = syncedName;
        if (identity.username) {
          gp.username = identity.username;
          gp.opyUsername = identity.username;
        }
      }
    }
  }

  lobbyListPayload() {
    return [...this.rooms.values()].map((r) => {
      const host = r.players.find((p) => p.id === r.hostId) || r.players[0];
      return {
        code: r.code,
        hostName: host?.name || '房主',
        status: !r.game ? 'WAITING' : (r.game.phase === 'GAME_OVER' ? 'FINISHED' : 'PLAYING'),
        playerCount: r.players.length,
        maxPlayers: 5,
      };
    });
  }

  broadcastLobby() {
    const payload = { type: 'LOBBY_LIST', rooms: this.lobbyListPayload() };
    for (const [clientId, ws] of this.sockets.entries()) {
      if (!this.findRoom(clientId)) this.send(ws, payload);
    }
  }

  stateFor(room, id) {
    this.assignSeats(room);
    const status = !room.game ? 'WAITING' : (room.game.phase === 'GAME_OVER' ? 'FINISHED' : 'PLAYING');
    return {
      type: 'ROOM_STATE',
      room: {
        code: room.code,
        hostId: room.hostId,
        status,
        players: room.players.map((p) => ({
          id: p.id,
          name: p.autoBot && !p.isBot ? `${p.baseName || p.name}(AI托管)` : p.name,
          opyUsername: p.isBot ? '' : (p.username || ''),
          seat: p.seat,
          color: p.color,
          online: p.online,
          isBot: Boolean(p.isBot),
          autoBot: Boolean(p.autoBot),
        })),
        chat: room.chat.slice(-50),
        game: room.game ? engine.buildClientView(room.game, id) : null,
      },
    };
  }

  update(room) {
    for (const player of room.players) {
      if (player.online && !player.isBot) {
        this.sendClient(player.id, this.stateFor(room, player.id));
      }
    }
  }

  addSystemChat(room, text) {
    room.chat.push({ id: `sys-${Date.now()}-${Math.random()}`, name: '系统', text, system: true, ts: Date.now() });
    if (room.chat.length > 80) room.chat.splice(0, room.chat.length - 80);
  }

  transferHost(room) {
    const current = room.players.find((p) => p.id === room.hostId && !p.isBot && p.online);
    if (current) return;
    const next = room.players.find((p) => !p.isBot && p.online) || room.players.find((p) => !p.isBot) || room.players[0];
    if (next) room.hostId = next.id;
  }

  registerSocket(clientId, ws, identity = null) {
    const old = this.sockets.get(clientId);
    if (old && old !== ws) {
      try {
        this.send(old, {
          type: 'REPLACED',
          message: '你在其他标签页打开了游戏，当前连接已切换至新页面',
        });
        old.close(4001, 'REPLACED');
      } catch {
        // ignore
      }
    }
    this.sockets.set(clientId, ws);

    const existing = this.findRoom(clientId);
    const member = existing?.players.find((p) => p.id === clientId && !p.isBot);
    if (!existing || !member) {
      return false;
    }

    const wasAutoBot = member.autoBot;
    this.syncIdentityToMember(existing, member, identity);
    member.online = true;
    member.autoBot = false;
    member.disconnectedAt = null;
    existing.lastAllOffline = null;
    existing.updatedAt = Date.now();
    if (wasAutoBot) this.addSystemChat(existing, `${member.name} 已重连并接管控制权`);
    this.update(existing);
    this.broadcastLobby();
    this.scheduleBots(existing);
    return true;
  }

  checkFinishedAndRecord(room) {
    if (!room.game || room.game.phase !== 'GAME_OVER' || room.statsRecorded) return;
    room.statsRecorded = true;
    clearTimeout(room.botTimer);
    clearTimeout(room.resolveTimer);

    const memberById = new Map(room.players.map((m) => [m.id, m]));
    const hasAi = Boolean(room.aiParticipated) || room.players.some((p) => p.isBot || p.autoBot);

    // 只要开局有 >=2 名已登录真人玩家，无论是否有 AI 补位或中途 AI 接管均按原真人账号记账
    const rankings = room.game.rankings || [];
    const topScore = rankings[0]?.totalScore;
    const topCatScore = rankings[0]?.catScore;
    const opyPlayers = [];
    for (const r of rankings) {
      const member = memberById.get(r.id);
      const uid = member?.userId ? String(member.userId).trim() : '';
      if (/^\d+$/.test(uid)) {
        opyPlayers.push({
          user_id: uid,
          is_winner: typeof r.isWinner === 'boolean'
            ? r.isWinner
            : (r.totalScore === topScore && r.catScore === topCatScore),
          score: Number(r.totalScore) || 0,
          is_bot: false,
        });
      }
    }
    if (opyPlayers.length >= 2) {
      reportOpenPlayYardMatch({
        match_id: `catinsack:${room.code}:${room.matchStartedAt || Date.now()}`,
        game_slug: 'catinsack',
        has_ai: hasAi,
        players: opyPlayers,
      });
    }

    this.broadcastLobby();
  }

  scheduleBots(room) {
    if (room.botTimer) clearTimeout(room.botTimer);
    room.botTimer = null;
    const game = room.game;
    if (!game) return;
    const anyHumanOnline = room.players.some((p) => !p.isBot && p.online);
    if (!anyHumanOnline) return;
    if (game.phase === 'ROUND_RESOLVE') {
      this.scheduleResolve(room);
      return;
    }
    if (!['DISCARD', 'STUFF', 'AUCTION'].includes(game.phase)) return;

    let actor = null;
    if (game.phase === 'AUCTION') {
      const rp = room.players.find((p) => p.id === game.currentTurnId);
      if (rp && (rp.isBot || rp.autoBot)) actor = rp;
    } else {
      actor = room.players.find((rp) => {
        if (!(rp.isBot || rp.autoBot)) return false;
        const gp = game.players.find((x) => x.id === rp.id);
        if (!gp) return false;
        return game.phase === 'DISCARD' ? gp.hand.length === 10 : !gp.submittedCardId;
      });
    }
    if (!actor) return;

    const delay = this.botThinkMinMs + Math.random() * this.botThinkRangeMs;
    room.botTimer = setTimeout(() => {
      room.botTimer = null;
      if (!room.game || room.game !== game) return;
      const action = engine.decideBotAction(game, actor.id);
      if (action) engine.handleAction(game, actor.id, action);
      this.checkFinishedAndRecord(room);
      this.update(room);
      this.scheduleBots(room);
    }, delay);
    room.botTimer.unref?.();
  }

  scheduleResolve(room) {
    if (room.resolveTimer) clearTimeout(room.resolveTimer);
    room.resolveTimer = null;
    if (room.game?.phase !== 'ROUND_RESOLVE') return;
    room.resolveTimer = setTimeout(() => {
      room.resolveTimer = null;
      if (room.game?.phase === 'ROUND_RESOLVE') {
        engine.handleAction(room.game, room.game.startPlayerId, { type: 'NEXT_ROUND' });
        this.checkFinishedAndRecord(room);
        this.update(room);
        this.scheduleBots(room);
      }
    }, this.resolveDelayMs);
    room.resolveTimer.unref?.();
  }

  createRoomInternal(id, rawName, identity) {
    const existing = this.findRoom(id);
    if (existing) return { ok: false, error: '你已经在房间内' };
    if (this.rooms.size >= this.maxRooms) return { ok: false, error: '房间数量已满' };

    const displayName = this.cleanName(identity?.nickname || rawName);
    const room = {
      code: this.roomCode(),
      hostId: id,
      players: [
        {
          id,
          name: displayName,
          baseName: displayName,
          userId: identity?.userId || '',
          username: identity?.username || '',
          seat: 0,
          color: PLAYER_COLORS[0],
          online: true,
          isBot: false,
          autoBot: false,
        },
      ],
      chat: [],
      game: null,
      botTimer: null,
      resolveTimer: null,
      lastAllOffline: null,
      aiParticipated: false,
      statsRecorded: false,
      matchStartedAt: null,
      updatedAt: Date.now(),
    };
    this.addSystemChat(room, `${displayName} 创建了拍卖房间`);
    this.rooms.set(room.code, room);
    return { ok: true, room };
  }

  addBotInternal(room) {
    if (room.players.length >= 5) return { ok: false, error: '房间最多支持 5 名玩家' };
    const usedNames = new Set(room.players.map((p) => p.name));
    const botName = BOT_NAMES.find((n) => !usedNames.has(n)) || `AI 拍手 ${room.players.length}`;
    room.players.push({
      id: `bot-${crypto.randomUUID().slice(0, 8)}`,
      name: botName,
      baseName: botName,
      userId: '',
      username: '',
      seat: room.players.length,
      color: PLAYER_COLORS[room.players.length % PLAYER_COLORS.length],
      online: true,
      isBot: true,
      autoBot: false,
    });
    this.addSystemChat(room, `AI 玩家「${botName}」已入座`);
    return { ok: true };
  }

  startGameInternal(room) {
    if (room.players.length < 3 || room.players.length > 5) {
      return { ok: false, error: '袋中猫需要 3～5 名玩家才能开局（可先添加 AI 补位）' };
    }
    this.assignSeats(room);
    room.aiParticipated = room.players.some((p) => p.isBot || p.autoBot);
    room.statsRecorded = false;
    room.matchStartedAt = Date.now();
    room.game = engine.createGameState(room.players);
    this.addSystemChat(room, '拍卖会正式开始！每人已随机暗弃 1 张牌，直接进入第 1 轮装袋。');
    return { ok: true };
  }

  handle(ws, msg) {
    if (!msg || typeof msg !== 'object') return;
    const identity = ws.proxyAuth || null;
    const id = String(ws.clientId || msg.clientId || '');
    if (!id) return;

    if (msg.type === 'HELLO') {
      const effectiveId = identity ? identity.clientId : id;
      ws.clientId = effectiveId;
      const rejoined = this.registerSocket(effectiveId, ws, identity);
      if (!rejoined) {
        this.send(ws, { type: 'LOBBY_LIST', rooms: this.lobbyListPayload(), resetRoom: true });
      }
      return;
    }

    if (this.sockets.get(id) !== ws) return;
    if (msg.type === 'PING') return this.send(ws, { type: 'PONG', ts: msg.ts || Date.now() });
    if (msg.type === 'LIST_ROOMS') return this.send(ws, { type: 'LOBBY_LIST', rooms: this.lobbyListPayload() });

    let room = this.findRoom(id);
    if (msg.type === 'CREATE_ROOM') {
      const res = this.createRoomInternal(id, msg.name, identity);
      if (!res.ok) return this.send(ws, { type: 'ERROR', message: res.error });
      this.update(res.room);
      this.broadcastLobby();
      return;
    }

    if (msg.type === 'QUICK_PRACTICE') {
      const res = this.createRoomInternal(id, msg.name, identity);
      if (!res.ok) return this.send(ws, { type: 'ERROR', message: res.error });
      const bots = Math.max(2, Math.min(4, Number(msg.botCount) || 2));
      for (let i = 0; i < bots; i++) this.addBotInternal(res.room);
      const startRes = this.startGameInternal(res.room);
      if (!startRes.ok) return this.send(ws, { type: 'ERROR', message: startRes.error });
      this.update(res.room);
      this.broadcastLobby();
      this.scheduleBots(res.room);
      return;
    }

    if (msg.type === 'JOIN_ROOM') {
      const code = String(msg.code || '').trim().toUpperCase();
      room = this.rooms.get(code);
      if (!room) return this.send(ws, { type: 'ERROR', message: '未找到该房间码' });
      const displayName = this.cleanName(identity?.nickname || msg.name);
      let member = room.players.find((p) => p.id === id && !p.isBot);
      if (!member) {
        if (room.game || room.players.length >= 5) return this.send(ws, { type: 'ERROR', message: '房间已满或正在对局中' });
        member = {
          id,
          name: displayName,
          baseName: displayName,
          userId: identity?.userId || '',
          username: identity?.username || '',
          seat: room.players.length,
          color: PLAYER_COLORS[room.players.length % PLAYER_COLORS.length],
          online: true,
          isBot: false,
          autoBot: false,
        };
        room.players.push(member);
        this.addSystemChat(room, `${member.name} 加入了房间`);
      } else {
        this.syncIdentityToMember(room, member, identity);
        member.online = true;
        member.autoBot = false;
        member.disconnectedAt = null;
      }
      room.lastAllOffline = null;
      room.updatedAt = Date.now();
      this.update(room);
      this.broadcastLobby();
      this.scheduleBots(room);
      return;
    }

    if (!room) return this.send(ws, { type: 'ERROR', message: '请先进入房间' });
    room.updatedAt = Date.now();

    if (msg.type === 'LEAVE_ROOM') {
      const leaver = room.players.find((p) => p.id === id);
      const inProgress = Boolean(room.game && room.game.phase !== 'GAME_OVER');
      if (inProgress && leaver) {
        leaver.isBot = true;
        leaver.autoBot = true;
        leaver.online = false;
        room.aiParticipated = true;
        if (room.game) {
          const gp = room.game.players.find((p) => p.id === id);
          if (gp) {
            gp.isBot = true;
            gp.opyUsername = '';
          }
        }
        this.send(ws, { type: 'LEFT_ROOM', rooms: this.lobbyListPayload() });
        const humansLeft = room.players.some((p) => !p.isBot);
        if (!humansLeft) {
          this.deleteRoom(room);
        } else {
          this.addSystemChat(room, `${leaver.baseName || leaver.name} 离开了牌局，已由 AI 接管`);
          this.transferHost(room);
          this.update(room);
          this.scheduleBots(room);
        }
      } else {
        room.players = room.players.filter((p) => p.id !== id);
        this.send(ws, { type: 'LEFT_ROOM', rooms: this.lobbyListPayload() });
        const humansLeft = room.players.some((p) => !p.isBot);
        if (!room.players.length || !humansLeft) {
          this.deleteRoom(room);
        } else {
          if (leaver) this.addSystemChat(room, `${leaver.name} 离开了房间`);
          this.transferHost(room);
          this.update(room);
        }
      }
      this.broadcastLobby();
      return;
    }

    if (msg.type === 'REMOVE_PLAYER' && room.hostId === id && !room.game) {
      const targetId = String(msg.targetId || msg.playerId || '');
      if (!targetId || targetId === id) return;
      const removed = room.players.find((p) => p.id === targetId);
      room.players = room.players.filter((p) => p.id !== targetId);
      if (removed && !removed.isBot) {
        this.sendClient(targetId, { type: 'LEFT_ROOM', rooms: this.lobbyListPayload() });
      }
      if (removed) this.addSystemChat(room, `${removed.name} 已被移出房间`);
      this.update(room);
      this.broadcastLobby();
      return;
    }

    if (msg.type === 'ADD_BOT' && room.hostId === id && !room.game) {
      const res = this.addBotInternal(room);
      if (!res.ok) return this.send(ws, { type: 'ERROR', message: res.error });
      this.update(room);
      this.broadcastLobby();
      return;
    }

    if (msg.type === 'START_GAME' && room.hostId === id && !room.game) {
      const res = this.startGameInternal(room);
      if (!res.ok) return this.send(ws, { type: 'ERROR', message: res.error });
      this.update(room);
      this.broadcastLobby();
      this.scheduleBots(room);
      return;
    }

    if (msg.type === 'RETURN_TO_WAITING' && room.hostId === id && room.game?.phase === 'GAME_OVER') {
      clearTimeout(room.resolveTimer);
      clearTimeout(room.botTimer);
      room.game = null;
      room.statsRecorded = false;
      room.aiParticipated = false;
      room.players = room.players.filter((p) => p.isBot || p.online);
      for (const p of room.players) {
        if (p.isBot) {
          p.userId = '';
          p.username = '';
        } else if (p.autoBot) {
          p.autoBot = false;
          p.name = p.baseName || p.name;
        }
      }
      this.update(room);
      this.broadcastLobby();
      return;
    }

    if (msg.type === 'GAME_ACTION' && room.game) {
      const ok = engine.handleAction(room.game, id, msg.action || {});
      if (!ok) return this.send(ws, { type: 'ERROR', message: '当前无法执行此操作' });
      if (room.game.phase === 'ROUND_RESOLVE') this.scheduleResolve(room);
      else clearTimeout(room.resolveTimer);
      this.checkFinishedAndRecord(room);
      this.update(room);
      this.scheduleBots(room);
      return;
    }

    if (msg.type === 'CHAT') {
      const sender = room.players.find((p) => p.id === id);
      const text = String(msg.text || '').replace(/[<>&"'`\r\n\t]/g, '').trim().slice(0, 140);
      if (!text) return;
      room.chat.push({ id: `c-${Date.now()}-${Math.random()}`, name: sender?.name || '玩家', text, system: false, ts: Date.now() });
      if (room.chat.length > 80) room.chat.splice(0, room.chat.length - 80);
      this.update(room);
    }
  }

  deleteRoom(room) {
    clearTimeout(room.botTimer);
    clearTimeout(room.resolveTimer);
    this.rooms.delete(room.code);
  }

  onClose(ws) {
    if (!ws.clientId || this.sockets.get(ws.clientId) !== ws) return;
    this.sockets.delete(ws.clientId);
    const room = this.findRoom(ws.clientId);
    if (!room) return;
    const player = room.players.find((p) => p.id === ws.clientId && !p.isBot);
    if (player) {
      player.online = false;
      player.disconnectedAt = Date.now();
    }
    const anyHumanOnline = room.players.some((p) => !p.isBot && p.online);
    if (!anyHumanOnline) {
      room.lastAllOffline = Date.now();
      clearTimeout(room.botTimer);
    }
    this.transferHost(room);
    this.update(room);
  }

  sweep(now = Date.now()) {
    let lobbyChanged = false;
    for (const room of [...this.rooms.values()]) {
      const anyHumanOnline = room.players.some((p) => !p.isBot && p.online);
      if (!anyHumanOnline) {
        if (!room.lastAllOffline) room.lastAllOffline = now;
        if (now - room.lastAllOffline >= this.allOfflineDestroyMs) {
          this.deleteRoom(room);
          lobbyChanged = true;
          continue;
        }
      } else {
        room.lastAllOffline = null;
      }

      if (now - (room.updatedAt || now) >= this.maxIdleMs) {
        this.deleteRoom(room);
        lobbyChanged = true;
        continue;
      }

      let changed = false;
      if (!room.game) {
        const before = room.players.length;
        room.players = room.players.filter((p) => p.isBot || p.online || !p.disconnectedAt || now - p.disconnectedAt < this.waitingGraceMs);
        if (room.players.length !== before) {
          changed = true;
          lobbyChanged = true;
          if (!room.players.some((p) => !p.isBot)) {
            this.deleteRoom(room);
            continue;
          }
          this.transferHost(room);
        }
      } else {
        for (const p of room.players) {
          if (!p.isBot && !p.online && !p.autoBot && p.disconnectedAt && now - p.disconnectedAt >= this.playingAutoBotMs) {
            p.autoBot = true;
            room.aiParticipated = true;
            this.addSystemChat(room, `${p.baseName || p.name} 断线超时，已由 AI 临时托管`);
            changed = true;
          }
        }
      }

      if (changed) {
        this.update(room);
        this.scheduleBots(room);
      }
    }
    if (lobbyChanged) this.broadcastLobby();
  }
}

module.exports = RoomManager;
