'use strict';

const crypto = require('node:crypto');
const { connectLambda, getStore } = require('@netlify/blobs');
const { CatanRoom, GameError } = require('../../lib/game');

const STORE_NAME = 'catan-online-rooms';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';

class ConflictError extends Error {}

function json(statusCode, body) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
    body: JSON.stringify(body),
  };
}

function makeCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i += 1) {
    code += alphabet[crypto.randomInt(alphabet.length)];
  }
  return code;
}

function reviveRoom(roomData) {
  const room = Object.create(CatanRoom.prototype);
  Object.assign(room, roomData);
  return room;
}

function roomStore() {
  return getStore({ name: STORE_NAME });
}

async function loadRoom(code, store) {
  if (!code) throw new GameError('缺少房间邀请码');
  let result;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    result = await store.getWithMetadata(
      `room-${String(code).toUpperCase()}`,
      { type: 'json' },
    );
    if (result?.data?.room) break;
    if (attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 150 + attempt * 250));
    }
  }
  const record = result?.data;
  if (!record?.room) throw new GameError('找不到这个房间');
  record.etag = result.etag;
  record.room = reviveRoom(record.room);
  record.recentRequests ||= {};
  record.botNextAt ||= 0;
  return record;
}

async function saveRoom(record, store) {
  const code = record.room.code;
  const data = { ...record };
  delete data.etag;
  const result = await store.setJSON(`room-${code}`, data, {
    onlyIfMatch: record.etag,
  });
  if (!result.modified) throw new ConflictError('房间状态正在更新');
  record.etag = result.etag;
}

function botActor(room) {
  if (room.phase === 'discard') {
    const id = room.discardPending.find((candidate) => room.getPlayer(candidate).isBot);
    return id ? room.getPlayer(id) : null;
  }
  const player = room.current ? room.getPlayer(room.current) : null;
  return player?.isBot ? player : null;
}

function advanceBotIfDue(record) {
  const room = record.room;
  const bot = botActor(room);
  if (!bot) return false;
  const now = Date.now();
  if (now < record.botNextAt) return false;
  const command = room.chooseBotAction(bot.id);
  if (!command) {
    record.botNextAt = now + 1000;
    return false;
  }
  room.dispatch(bot.id, command.action, command.payload);
  record.botNextAt = now + 700;
  return true;
}

function stateResponse(record, player, isAdmin, forceWelcome = false) {
  return {
    type: forceWelcome ? 'welcome' : 'state',
    state: {
      ...record.room.publicState(player.id, { isAdmin }),
      serverVersion: record.version,
    },
    you: { playerId: player.id, token: player.token },
  };
}

function operationKey(body, player) {
  if (!['action', 'start', 'restart', 'add_bot', 'update_port', 'set_port_default'].includes(body.type)) {
    return '';
  }
  const detail = body.type === 'action'
    ? `${body.action}:${JSON.stringify(body.payload || {})}`
    : body.portId || '';
  return `${player.id}:${body.type}:${detail}`;
}

async function handleEvent(event) {
  connectLambda(event);
  if (event.httpMethod === 'OPTIONS') return json(200, { ok: true });
  if (event.httpMethod !== 'POST') return json(405, { error: '只支持 POST 请求' });

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return json(400, { error: '请求格式错误' });
  }

  try {
    const store = roomStore();
    if (body.type === 'create') {
      let code;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const candidate = makeCode();
        if (!(await store.get(`room-${candidate}`))) {
          code = candidate;
          break;
        }
      }
      if (!code) throw new GameError('暂时无法创建房间，请重试');
      const room = new CatanRoom(code, body.name);
      const record = {
        version: 1,
        room,
        recentRequests: {},
        botNextAt: 0,
      };
      const createResult = await store.setJSON(`room-${code}`, record, { onlyIfNew: true });
      if (!createResult.modified) throw new ConflictError('房间邀请码冲突，请重试');
      return json(200, stateResponse(record, room.players[0], false, true));
    }

    const record = await loadRoom(body.code, store);
    const room = record.room;
    let player;
    if (body.type === 'join') {
      player = room.join(body.name);
      record.version += 1;
      await saveRoom(record, store);
      return json(200, stateResponse(record, player, false, true));
    }
    if (body.type === 'resume') {
      player = room.restorePlayer(body.token);
      record.version += 1;
      await saveRoom(record, store);
      return json(200, stateResponse(record, player, false, true));
    }

    player = room.players.find((candidate) => candidate.token === body.token);
    if (!player) throw new GameError('玩家身份已失效');
    const isAdmin = Boolean(ADMIN_TOKEN && body.adminToken === ADMIN_TOKEN);

    if (body.type === 'state') {
      const botMoved = advanceBotIfDue(record);
      if (botMoved) {
        record.version += 1;
        await saveRoom(record, store);
      }
      return json(200, stateResponse(record, player, isAdmin));
    }

    const key = operationKey(body, player);
    const now = Date.now();
    if (key && record.lastOperation?.key === key && now - record.lastOperation.at < 1000) {
      return json(200, stateResponse(record, player, isAdmin));
    }

    if (body.requestId && record.recentRequests[body.requestId]) {
      return json(200, stateResponse(record, player, isAdmin));
    }

    if (key) record.lastOperation = { key, at: now };

    if (body.type === 'start') {
      room.start(player.id);
      record.botNextAt = Date.now() + 700;
    } else if (body.type === 'restart') {
      room.restart(player.id);
      record.botNextAt = Date.now() + 700;
    } else if (body.type === 'action') {
      room.dispatch(player.id, body.action, body.payload);
      record.botNextAt = Date.now() + 700;
    } else if (body.type === 'chat') {
      room.addChat(player.id, body.text);
    } else if (body.type === 'add_bot') {
      room.addBot(player.id);
    } else if (body.type === 'update_port') {
      if (!isAdmin) throw new GameError('无权调整码头布局');
      room.updatePortLayout(body.portId, body.patch || {});
    } else if (body.type === 'set_port_default') {
      if (!isAdmin) throw new GameError('无权保存码头默认布局');
      room.setPortDefault(body.portId);
    } else {
      throw new GameError('未知操作');
    }

    if (body.requestId) {
      record.recentRequests[body.requestId] = Date.now();
      const requestIds = Object.keys(record.recentRequests);
      if (requestIds.length > 40) {
        requestIds
          .sort((a, b) => record.recentRequests[a] - record.recentRequests[b])
          .slice(0, requestIds.length - 40)
          .forEach((id) => delete record.recentRequests[id]);
      }
    }
    record.version += 1;
    advanceBotIfDue(record);
    await saveRoom(record, store);
    return json(200, stateResponse(record, player, isAdmin));
  } catch (error) {
    if (error instanceof ConflictError) {
      return json(409, { error: error.message, code: 'state_conflict' });
    }
    const message = error instanceof GameError ? error.message : '服务器处理失败';
    if (!(error instanceof GameError)) console.error(error);
    return json(400, { error: message });
  }
}

exports.handler = async (event) => handleEvent(event);
