'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const RESOURCES = ['wood', 'brick', 'sheep', 'wheat', 'ore'];
const RESOURCE_NAMES = {
  wood: '木材',
  brick: '砖块',
  sheep: '羊毛',
  wheat: '小麦',
  ore: '矿石',
};
const PLAYER_COLORS = ['#ef6a5b', '#4e8fe8', '#42b883', '#e5b84b'];
const PLAYER_COLOR_NAMES = ['珊瑚红', '海湾蓝', '森林绿', '琥珀黄'];
const BOT_NAMES = ['拓拓', '晴川', '小岚'];
const TERRAIN_NAMES = {
  wood: '森林',
  brick: '丘陵',
  sheep: '牧场',
  wheat: '麦田',
  ore: '山地',
  desert: '沙漠',
};
const BANK_START = { wood: 19, brick: 19, sheep: 19, wheat: 19, ore: 19 };
const TOKENS = [2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12];
const COSTS = {
  road: { wood: 1, brick: 1 },
  settlement: { wood: 1, brick: 1, sheep: 1, wheat: 1 },
  city: { wheat: 2, ore: 3 },
  dev: { sheep: 1, wheat: 1, ore: 1 },
};
const DEV_NAMES = {
  knight: '骑士',
  victory: '胜利点',
  road: '道路建设',
  plenty: '丰收之年',
  monopoly: '垄断',
};

class GameError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GameError';
  }
}

function fail(message) {
  throw new GameError(message);
}

function shuffle(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function randomId(prefix = '') {
  return `${prefix}${crypto.randomBytes(8).toString('hex')}`;
}

function cleanAmounts(input, allowed = RESOURCES) {
  const result = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('资源格式无效');
  }
  for (const [key, value] of Object.entries(input)) {
    if (!allowed.includes(key) || !Number.isInteger(value) || value < 0) {
      fail('资源格式无效');
    }
    if (value > 0) result[key] = value;
  }
  return result;
}

function total(amounts) {
  return Object.values(amounts).reduce((sum, value) => sum + value, 0);
}

function emptyResources() {
  return Object.fromEntries(RESOURCES.map((resource) => [resource, 0]));
}

function resourceText(amounts) {
  const parts = RESOURCES
    .filter((resource) => amounts[resource])
    .map((resource) => `${RESOURCE_NAMES[resource]}×${amounts[resource]}`);
  return parts.length ? parts.join('、') : '无';
}

function generateBoard() {
  const radius = 66;
  const originX = 500;
  const originY = 410;
  const axial = [];
  for (let r = -2; r <= 2; r += 1) {
    for (let q = Math.max(-2, -r - 2); q <= Math.min(2, -r + 2); q += 1) {
      axial.push({ q, r });
    }
  }

  const terrains = shuffle([
    ...Array(4).fill('wood'),
    ...Array(3).fill('brick'),
    ...Array(4).fill('sheep'),
    ...Array(4).fill('wheat'),
    ...Array(3).fill('ore'),
    'desert',
  ]);

  let tokens;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    tokens = shuffle(TOKENS);
    const tokenByKey = new Map();
    let tokenIndex = 0;
    for (let i = 0; i < axial.length; i += 1) {
      if (terrains[i] !== 'desert') {
        tokenByKey.set(`${axial[i].q},${axial[i].r}`, tokens[tokenIndex]);
        tokenIndex += 1;
      }
    }
    let badPair = false;
    for (let i = 0; i < axial.length && !badPair; i += 1) {
      const value = tokenByKey.get(`${axial[i].q},${axial[i].r}`);
      if (value !== 6 && value !== 8) continue;
      const neighbors = [
        [1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1],
      ];
      for (const [dq, dr] of neighbors) {
        const neighborValue = tokenByKey.get(`${axial[i].q + dq},${axial[i].r + dr}`);
        if (neighborValue === 6 || neighborValue === 8) {
          badPair = true;
          break;
        }
      }
    }
    if (!badPair) break;
  }

  const vertices = {};
  const edges = {};
  const hexes = [];
  const axialToHex = new Map();
  let tokenIndex = 0;

  for (let i = 0; i < axial.length; i += 1) {
    const { q, r } = axial[i];
    const x = originX + Math.sqrt(3) * radius * (q + r / 2);
    const y = originY + 1.5 * radius * r;
    const tileVertexIds = [];
    const points = [];
    for (let corner = 0; corner < 6; corner += 1) {
      const angle = ((-90 + corner * 60) * Math.PI) / 180;
      const vx = x + radius * Math.cos(angle);
      const vy = y + radius * Math.sin(angle);
      const key = `${Math.round(vx * 10)}:${Math.round(vy * 10)}`;
      if (!vertices[key]) {
        vertices[key] = {
          id: key,
          x: Math.round(vx * 100) / 100,
          y: Math.round(vy * 100) / 100,
          hexes: [],
          edges: [],
        };
      }
      const vertex = vertices[key];
      vertex.hexes.push(i);
      tileVertexIds.push(key);
      points.push([Math.round(vx * 100) / 100, Math.round(vy * 100) / 100]);
    }

    const tileEdgeIds = [];
    for (let side = 0; side < 6; side += 1) {
      const a = tileVertexIds[side];
      const b = tileVertexIds[(side + 1) % 6];
      const edgeId = [a, b].sort().join('|');
      if (!edges[edgeId]) {
        edges[edgeId] = { id: edgeId, a, b, tiles: [] };
        vertices[a].edges.push(edgeId);
        vertices[b].edges.push(edgeId);
      }
      if (!edges[edgeId].tiles.includes(i)) edges[edgeId].tiles.push(i);
      tileEdgeIds.push(edgeId);
    }

    const type = terrains[i];
    const token = type === 'desert' ? null : tokens[tokenIndex];
    if (type !== 'desert') tokenIndex += 1;
    hexes.push({
      id: `hex-${i}`,
      q,
      r,
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
      radius,
      type,
      token,
      vertices: tileVertexIds,
      edges: tileEdgeIds,
      points,
    });
    axialToHex.set(`${q},${r}`, i);
  }

  for (const tile of hexes) {
    const directions = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]];
    tile.neighbors = directions
      .map(([dq, dr]) => axialToHex.get(`${tile.q + dq},${tile.r + dr}`))
      .filter((id) => id !== undefined);
  }

  const boundaryEdges = Object.values(edges)
    .filter((edge) => edge.tiles.length === 1)
    .map((edge) => {
      const a = vertices[edge.a];
      const b = vertices[edge.b];
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      return { edge, angle: Math.atan2(my - originY, mx - originX) };
    })
    .sort((a, b) => a.angle - b.angle);

  const portKinds = shuffle([
    { kind: 'generic' },
    { kind: 'generic' },
    { kind: 'generic' },
    { kind: 'generic' },
    { kind: 'resource', resource: 'wood' },
    { kind: 'resource', resource: 'brick' },
    { kind: 'resource', resource: 'sheep' },
    { kind: 'resource', resource: 'wheat' },
    { kind: 'resource', resource: 'ore' },
  ]);
  const ports = portKinds.flatMap((port, index) => {
    const boundary = boundaryEdges[
      Math.floor(((index + 0.5) * boundaryEdges.length) / portKinds.length)
    ].edge;
    return [boundary.a, boundary.b].map((vertexId, side) => ({
      id: `port-${index}-${side}`,
      harborId: `harbor-${index}`,
      vertex: vertexId,
      side,
      edge: boundary.id,
      kind: port.kind,
      resource: port.resource || null,
      label: port.kind === 'generic' ? '任意 3:1' : `${RESOURCE_NAMES[port.resource]} 2:1`,
    }));
  });

  const desert = hexes.find((tile) => tile.type === 'desert');
  return {
    hexes,
    vertices,
    edges,
    ports,
    robberHex: desert.id,
  };
}

function createDeveloperDeck() {
  return shuffle([
    ...Array(14).fill('knight'),
    ...Array(5).fill('victory'),
    ...Array(2).fill('road'),
    ...Array(2).fill('plenty'),
    ...Array(2).fill('monopoly'),
  ]).map((type) => ({ id: randomId('dev-'), type }));
}

function makeCode(existingCodes) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 100; attempt += 1) {
    let code = '';
    for (let i = 0; i < 6; i += 1) {
      code += alphabet[crypto.randomInt(alphabet.length)];
    }
    if (!existingCodes.has(code)) return code;
  }
  return crypto.randomBytes(5).toString('hex').toUpperCase();
}

class CatanRoom {
  constructor(code, hostName, portDefaults = {}) {
    this.code = code;
    this.createdAt = Date.now();
    this.updatedAt = Date.now();
    this.hostId = null;
    this.players = [];
    this.started = false;
    this.board = generateBoard();
    this.portLayout = {};
    this.portDefaults = JSON.parse(JSON.stringify(portDefaults));
    this.current = null;
    this.phase = 'lobby';
    this.setupQueue = [];
    this.setupIndex = 0;
    this.setupRoad = false;
    this.lastSetupVertex = null;
    this.buildings = {};
    this.roads = {};
    this.turnSerial = 0;
    this.dice = null;
    this.lastRoll = null;
    this.lastPlacementReward = null;
    this.lastSteal = null;
    this.freeRoads = 0;
    this.devPlayedTurn = null;
    this.bank = { ...BANK_START };
    this.devDeck = [];
    this.robberReturnPhase = 'action';
    this.robberEligible = [];
    this.robberVictims = [];
    this.discardPending = [];
    this.discardNeeded = {};
    this.tradeOffer = null;
    this.longestRoad = null;
    this.largestArmy = null;
    this.log = [];
    this.chat = [];
    this.winnerId = null;
    this.lastActivity = Date.now();
    this.addPlayer(hostName, true);
  }

  touch() {
    const now = Date.now();
    this.updatedAt = now;
    this.lastActivity = now;
  }

  addLog(message, tone = 'neutral') {
    this.log.push({
      id: randomId('log-'),
      message,
      tone,
      at: Date.now(),
    });
    if (this.log.length > 100) this.log.shift();
  }

  addPlayer(name, isHost = false, isBot = false) {
    const player = {
      id: randomId('player-'),
      token: isBot ? null : crypto.randomBytes(24).toString('hex'),
      name: normalizeName(name),
      color: PLAYER_COLORS[this.players.length % PLAYER_COLORS.length],
      colorName: PLAYER_COLOR_NAMES[this.players.length % PLAYER_COLOR_NAMES.length],
      connected: true,
      isBot,
      resources: emptyResources(),
      devCards: [],
      knightsPlayed: 0,
    };
    this.players.push(player);
    if (isHost) this.hostId = player.id;
    this.addLog(`${player.name} 加入了房间`, 'join');
    this.touch();
    return player;
  }

  join(name) {
    if (this.started) fail('游戏已经开始，请使用邀请码和原玩家身份重连');
    if (this.players.length >= 4) fail('房间已满（最多 4 人）');
    if (this.players.some((player) => player.name === normalizeName(name))) {
      fail('房间里已有同名玩家');
    }
    return this.addPlayer(name);
  }

  addBot(playerId) {
    this.requireHost(playerId);
    this.requirePhase('lobby');
    if (this.players.length >= 4) fail('房间已满（最多 4 人）');
    const name = BOT_NAMES.find(
      (candidate) => !this.players.some((player) => player.name === candidate),
    ) || `人机${this.players.length}`;
    return this.addPlayer(name, false, true);
  }

  restorePlayer(token) {
    const player = this.players.find((candidate) => candidate.token === token);
    if (!player) fail('重连凭证无效');
    player.connected = true;
    this.touch();
    return player;
  }

  setConnected(playerId, connected) {
    const player = this.players.find((candidate) => candidate.id === playerId);
    if (!player) return;
    player.connected = connected;
    this.touch();
  }

  isHost(playerId) {
    return playerId === this.hostId;
  }

  getPlayer(playerId) {
    const player = this.players.find((candidate) => candidate.id === playerId);
    if (!player) fail('玩家不存在');
    return player;
  }

  requireHost(playerId) {
    if (!this.isHost(playerId)) fail('只有房主可以执行此操作');
  }

  requireCurrent(playerId) {
    if (this.current !== playerId) fail('还没轮到你');
  }

  requirePhase(...phases) {
    if (!phases.includes(this.phase)) fail('当前阶段不能执行此操作');
  }

  start(playerId) {
    this.requireHost(playerId);
    this.requirePhase('lobby');
    if (this.players.length < 2) fail('至少需要 2 名玩家');
    if (this.players.some((player) => !player.connected)) fail('有玩家尚未连接');
    this.beginGame(false);
  }

  restart(playerId) {
    this.requireHost(playerId);
    this.requirePhase('ended');
    for (const player of this.players) {
      player.resources = emptyResources();
      player.devCards = [];
      player.knightsPlayed = 0;
    }
    this.chat = this.chat.slice(-20);
    this.board = generateBoard();
    this.portLayout = {};
    for (const port of this.board.ports) {
      if (this.portDefaults[port.id]) {
        this.portLayout[port.id] = { ...this.portDefaults[port.id] };
      }
    }
    this.beginGame(true);
  }

  beginGame(isRestart) {
    this.started = true;
    if (!this.board || isRestart) this.board = generateBoard();
    this.devDeck = createDeveloperDeck();
    this.bank = { ...BANK_START };
    this.buildings = {};
    this.roads = {};
    this.tradeOffer = null;
    this.longestRoad = null;
    this.largestArmy = null;
    this.winnerId = null;
    this.turnSerial = 0;
    this.freeRoads = 0;
    this.devPlayedTurn = null;
    this.robberReturnPhase = 'action';
    this.robberEligible = [];
    this.robberVictims = [];
    this.discardPending = [];
    this.discardNeeded = {};
    this.setupIndex = 0;
    this.setupRoad = false;
    this.lastSetupVertex = null;
    const order = this.players.map((player) => player.id);
    this.setupQueue = [...order, ...order.slice().reverse()];
    this.current = this.setupQueue[0];
    this.phase = 'setup';
    this.dice = null;
    this.lastRoll = null;
    this.lastPlacementReward = null;
    this.lastSteal = null;
    if (isRestart) {
      this.log = [];
      this.addLog('新大陆再次成形，新的争霸开始了', 'system');
    }
    this.addLog('新大陆已经生成，所有人开始放置首个城镇', 'system');
    this.touch();
  }

  updatePortLayout(portId, patch) {
    this.requirePhase('lobby');
    const selected = this.board?.ports.find((port) => port.id === portId);
    if (!selected) fail('码头不存在');
    const harborPorts = this.board.ports.filter((port) => port.harborId === selected.harborId);
    for (const port of harborPorts) {
      const current = this.portLayout[port.id] || {
        rotation: 0,
        labelOffsetX: 0,
        labelOffsetY: 0,
      };
      const next = { ...current };
      if (port.id === portId && patch.rotation !== undefined) {
        const rotation = Number(patch.rotation);
        if (!Number.isFinite(rotation)) fail('码头角度无效');
        next.rotation = Math.max(-180, Math.min(180, rotation));
      }
      if (patch.labelOffsetX !== undefined) {
        const offset = Number(patch.labelOffsetX);
        if (!Number.isFinite(offset)) fail('提示牌位置无效');
        next.labelOffsetX = Math.max(-90, Math.min(90, offset));
      }
      if (patch.labelOffsetY !== undefined) {
        const offset = Number(patch.labelOffsetY);
        if (!Number.isFinite(offset)) fail('提示牌位置无效');
        next.labelOffsetY = Math.max(-90, Math.min(90, offset));
      }
      this.portLayout[port.id] = next;
    }
    this.touch();
  }

  setPortDefault(portId) {
    this.requirePhase('lobby');
    if (portId && !this.board?.ports.some((port) => port.id === portId)) fail('码头不存在');
    for (const port of this.board.ports) {
      const current = this.portLayout[port.id] || {
        rotation: 0,
        labelOffsetX: 0,
        labelOffsetY: 0,
      };
      this.portDefaults[port.id] = {
        rotation: current.rotation,
        labelOffsetX: current.labelOffsetX,
        labelOffsetY: current.labelOffsetY,
      };
    }
    this.addLog('管理员保存了全部码头布局为默认', 'system');
    this.touch();
  }

  dispatch(playerId, action, payload = {}) {
    const player = this.getPlayer(playerId);
    if (!player.connected) fail('玩家不在线');
    switch (action) {
      case 'place_settlement':
        this.placeSettlement(player, payload.vertex);
        break;
      case 'place_road':
        this.placeRoad(player, payload.edge);
        break;
      case 'build_settlement':
        this.buildSettlement(player, payload.vertex);
        break;
      case 'build_city':
        this.buildCity(player, payload.vertex);
        break;
      case 'build_road':
        this.buildRoad(player, payload.edge);
        break;
      case 'buy_dev':
        this.buyDevelopmentCard(player);
        break;
      case 'play_dev':
        this.playDevelopmentCard(player, payload.cardId, payload);
        break;
      case 'roll':
        this.rollDice(player);
        break;
      case 'discard':
        this.discardResources(player, payload.resources);
        break;
      case 'move_robber':
        this.moveRobber(player, payload.hexId);
        break;
      case 'steal':
        this.stealResource(player, payload.targetId);
        break;
      case 'bank_trade':
        this.bankTrade(player, payload.give, payload.get);
        break;
      case 'offer_trade':
        this.offerTrade(player, payload.give, payload.want);
        break;
      case 'accept_trade':
        this.acceptTrade(player, payload.offerId);
        break;
      case 'cancel_trade':
        this.cancelTrade(player, payload.offerId);
        break;
      case 'end_turn':
        this.endTurn(player);
        break;
      default:
        fail('未知操作');
    }
    this.touch();
  }

  hasResources(player, cost) {
    return Object.entries(cost).every(([resource, amount]) => player.resources[resource] >= amount);
  }

  payResources(player, cost) {
    if (!this.hasResources(player, cost)) fail('资源不足');
    for (const [resource, amount] of Object.entries(cost)) {
      player.resources[resource] -= amount;
      this.bank[resource] += amount;
    }
  }

  addResources(player, resources, fromBank = true) {
    for (const [resource, amount] of Object.entries(resources)) {
      if (fromBank) {
        const received = Math.min(amount, this.bank[resource]);
        player.resources[resource] += received;
        this.bank[resource] -= received;
      } else {
        player.resources[resource] += amount;
      }
    }
  }

  vertexIsOpen(vertexId) {
    if (this.buildings[vertexId]) return false;
    const vertex = this.board.vertices[vertexId];
    if (!vertex) return false;
    return vertex.edges.every((edgeId) => {
      const edge = this.board.edges[edgeId];
      const other = edge.a === vertexId ? edge.b : edge.a;
      return !this.buildings[other];
    });
  }

  vertexConnectedToPlayer(vertexId, playerId) {
    const vertex = this.board.vertices[vertexId];
    if (!vertex) return false;
    if (this.buildings[vertexId]?.playerId === playerId) return true;
    return vertex.edges.some((edgeId) => this.roads[edgeId] === playerId);
  }

  edgeIsOpen(edgeId) {
    return Boolean(this.board.edges[edgeId]) && !this.roads[edgeId];
  }

  edgeConnectedToPlayer(edgeId, playerId) {
    const edge = this.board.edges[edgeId];
    if (!edge) return false;
    return [edge.a, edge.b].some((vertexId) => {
      const building = this.buildings[vertexId];
      if (building?.playerId === playerId) return true;
      if (building && building.playerId !== playerId) return false;
      return this.board.vertices[vertexId].edges.some(
        (adjacentEdge) => this.roads[adjacentEdge] === playerId,
      );
    });
  }

  validSetupVertex(vertexId) {
    return this.vertexIsOpen(vertexId);
  }

  validSetupRoad(edgeId) {
    if (!this.edgeIsOpen(edgeId)) return false;
    const edge = this.board.edges[edgeId];
    return edge.a === this.lastSetupVertex || edge.b === this.lastSetupVertex;
  }

  validSettlementVertex(playerId, vertexId) {
    return this.vertexIsOpen(vertexId)
      && this.vertexConnectedToPlayer(vertexId, playerId);
  }

  validCityVertex(playerId, vertexId) {
    return this.buildings[vertexId]?.playerId === playerId
      && this.buildings[vertexId]?.type === 'settlement';
  }

  validRoadEdge(playerId, edgeId) {
    return this.edgeIsOpen(edgeId) && this.edgeConnectedToPlayer(edgeId, playerId);
  }

  placeSettlement(player, vertexId) {
    this.requirePhase('setup');
    this.requireCurrent(player.id);
    if (this.setupRoad) fail('请先放置相邻道路');
    if (!this.validSetupVertex(vertexId)) fail('这里不能放置城镇');
    this.buildings[vertexId] = { playerId: player.id, type: 'settlement' };
    this.lastSetupVertex = vertexId;
    this.setupRoad = true;

    const isSecondRound = this.setupIndex >= this.players.length;
    if (isSecondRound) {
      const production = emptyResources();
      const events = [];
      for (const hexIndex of this.board.vertices[vertexId].hexes) {
        const tile = this.board.hexes[hexIndex];
        if (tile.type !== 'desert' && tile.id !== this.board.robberHex) {
          production[tile.type] += 1;
          events.push({
            tileId: tile.id,
            playerId: player.id,
            resource: tile.type,
            amount: 1,
          });
        }
      }
      this.addResources(player, production);
      this.lastPlacementReward = {
        id: randomId('setup-reward-'),
        playerId: player.id,
        events,
      };
      this.addLog(`${player.name} 放置第二座城镇，获得 ${resourceText(production)}`, 'build');
    } else {
      this.lastPlacementReward = null;
      this.addLog(`${player.name} 放置了初始城镇`, 'build');
    }
    this.recalculateAwards();
  }

  placeRoad(player, edgeId) {
    this.requirePhase('setup');
    this.requireCurrent(player.id);
    if (!this.setupRoad) fail('请先放置城镇');
    if (!this.validSetupRoad(edgeId)) fail('道路必须紧贴刚放置的城镇');
    this.roads[edgeId] = player.id;
    this.setupRoad = false;
    this.setupIndex += 1;
    this.lastSetupVertex = null;
    this.recalculateAwards();
    if (this.setupIndex >= this.setupQueue.length) {
      this.addLog('初始布局完成，游戏正式开始', 'system');
      this.startTurn(this.players[0].id);
    } else {
      this.current = this.setupQueue[this.setupIndex];
    }
  }

  buildSettlement(player, vertexId) {
    this.requireCurrent(player.id);
    this.requirePhase('action');
    if (!this.validSettlementVertex(player.id, vertexId)) {
      fail('城镇必须建在你的道路旁，且不能与其他城镇相邻');
    }
    this.payResources(player, COSTS.settlement);
    this.buildings[vertexId] = { playerId: player.id, type: 'settlement' };
    this.addLog(`${player.name} 建造了一座城镇`, 'build');
    this.recalculateAwards();
    this.checkVictory();
  }

  buildCity(player, vertexId) {
    this.requireCurrent(player.id);
    this.requirePhase('action');
    if (!this.validCityVertex(player.id, vertexId)) fail('这里没有你的城镇');
    this.payResources(player, COSTS.city);
    this.buildings[vertexId].type = 'city';
    this.addLog(`${player.name} 将城镇升级为城市`, 'build');
    this.recalculateAwards();
    this.checkVictory();
  }

  buildRoad(player, edgeId) {
    this.requireCurrent(player.id);
    this.requirePhase('action', 'preRoll');
    if (this.phase === 'preRoll' && this.freeRoads <= 0) fail('请先掷骰子');
    if (!this.validRoadEdge(player.id, edgeId)) fail('道路必须连接你的道路或建筑');
    if (this.freeRoads > 0) {
      this.freeRoads -= 1;
    } else {
      this.payResources(player, COSTS.road);
    }
    this.roads[edgeId] = player.id;
    this.addLog(`${player.name} 修建了一段道路`, 'build');
    this.recalculateAwards();
    this.checkVictory();
  }

  buyDevelopmentCard(player) {
    this.requireCurrent(player.id);
    this.requirePhase('action');
    if (!this.devDeck.length) fail('发展卡牌堆已经空了');
    this.payResources(player, COSTS.dev);
    const card = this.devDeck.pop();
    card.boughtTurn = this.turnSerial;
    player.devCards.push(card);
    this.addLog(`${player.name} 购买了一张发展卡`, 'card');
    this.checkVictory();
  }

  playDevelopmentCard(player, cardId, payload) {
    this.requireCurrent(player.id);
    this.requirePhase('preRoll', 'action');
    if (this.devPlayedTurn === this.turnSerial) fail('每回合只能使用一张发展卡');
    const cardIndex = player.devCards.findIndex((card) => card.id === cardId);
    if (cardIndex < 0) fail('没有这张发展卡');
    const card = player.devCards[cardIndex];
    if (card.boughtTurn === this.turnSerial) fail('本回合购买的发展卡要下回合才能使用');
    if (card.type === 'victory') fail('胜利点会直接计入你的分数');

    if (card.type === 'knight') {
      player.devCards.splice(cardIndex, 1);
      player.knightsPlayed += 1;
      this.devPlayedTurn = this.turnSerial;
      this.robberReturnPhase = this.phase;
      this.phase = 'robber';
      this.addLog(`${player.name} 使用了骑士，强盗必须移动`, 'card');
      this.recalculateAwards();
      this.checkVictory();
      return;
    }

    if (card.type === 'road') {
      player.devCards.splice(cardIndex, 1);
      this.devPlayedTurn = this.turnSerial;
      this.freeRoads += 2;
      this.addLog(`${player.name} 使用道路建设，可免费修建 2 条道路`, 'card');
      return;
    }

    if (card.type === 'plenty') {
      const wanted = Array.isArray(payload.resources) ? payload.resources : [];
      if (wanted.length !== 2 || wanted.some((resource) => !RESOURCES.includes(resource))) {
        fail('请选择两张资源');
      }
      for (const resource of wanted) {
        if (this.bank[resource] <= 0) fail(`${RESOURCE_NAMES[resource]}在银行中不足`);
      }
      player.devCards.splice(cardIndex, 1);
      this.devPlayedTurn = this.turnSerial;
      for (const resource of wanted) {
        player.resources[resource] += 1;
        this.bank[resource] -= 1;
      }
      this.addLog(`${player.name} 使用丰收之年，领取了 2 张资源`, 'card');
      return;
    }

    if (card.type === 'monopoly') {
      if (!RESOURCES.includes(payload.resource)) fail('请选择一种资源');
      player.devCards.splice(cardIndex, 1);
      this.devPlayedTurn = this.turnSerial;
      let collected = 0;
      for (const other of this.players) {
        if (other.id === player.id) continue;
        const amount = other.resources[payload.resource];
        if (amount > 0) {
          other.resources[payload.resource] = 0;
          player.resources[payload.resource] += amount;
          collected += amount;
        }
      }
      this.addLog(
        `${player.name} 垄断${RESOURCE_NAMES[payload.resource]}，共夺取 ${collected} 张`,
        'card',
      );
    }
  }

  rollDice(player) {
    this.requireCurrent(player.id);
    this.requirePhase('preRoll');
    const die1 = crypto.randomInt(1, 7);
    const die2 = crypto.randomInt(1, 7);
    const value = die1 + die2;
    this.dice = { die1, die2, value };
    this.lastRoll = {
      id: randomId('roll-'),
      die1,
      die2,
      value,
      events: [],
    };
    this.addLog(`${player.name} 掷出 ${die1} + ${die2} = ${value}`, 'dice');

    if (value === 7) {
      this.startDiscardOrRobber();
      return;
    }

    this.produceForRoll(value, player.id);
    this.phase = 'action';
  }

  startDiscardOrRobber() {
    this.discardPending = [];
    this.discardNeeded = {};
    for (const player of this.players) {
      const hand = total(player.resources);
      if (hand > 7) {
        this.discardPending.push(player.id);
        this.discardNeeded[player.id] = Math.floor(hand / 2);
      }
    }
    if (this.discardPending.length) {
      this.phase = 'discard';
      this.addLog('强盗来袭！手牌超过 7 张的玩家必须弃掉一半', 'robber');
    } else {
      this.phase = 'robber';
      this.robberReturnPhase = 'action';
      this.addLog('强盗来袭！请选择一块新地形', 'robber');
    }
  }

  produceForRoll(value, currentPlayerId) {
    const demand = emptyResources();
    const events = [];

    for (const [vertexId, building] of Object.entries(this.buildings)) {
      const amount = building.type === 'city' ? 2 : 1;
      for (const hexIndex of this.board.vertices[vertexId].hexes) {
        const tile = this.board.hexes[hexIndex];
        if (tile.token !== value || tile.id === this.board.robberHex || tile.type === 'desert') {
          continue;
        }
        demand[tile.type] += amount;
        events.push({
          tileId: tile.id,
          playerId: building.playerId,
          resource: tile.type,
          amount,
        });
      }
    }

    for (const resource of RESOURCES) {
      if (demand[resource] > this.bank[resource]) {
        this.addLog(
          `银行没有足够的${RESOURCE_NAMES[resource]}，本轮${RESOURCE_NAMES[resource]}不发放`,
          'warning',
        );
        continue;
      }
      for (const event of events.filter((entry) => entry.resource === resource)) {
        const player = this.getPlayer(event.playerId);
        player.resources[resource] += event.amount;
        this.bank[resource] -= event.amount;
        this.lastRoll.events.push({ ...event });
      }
    }
  }

  discardResources(player, input) {
    this.requirePhase('discard');
    if (!this.discardPending.includes(player.id)) fail('你不需要弃牌');
    const resources = cleanAmounts(input);
    const needed = this.discardNeeded[player.id];
    if (total(resources) !== needed) fail(`必须正好弃掉 ${needed} 张资源`);
    for (const [resource, amount] of Object.entries(resources)) {
      if (player.resources[resource] < amount) fail('你没有这么多资源');
    }
    for (const [resource, amount] of Object.entries(resources)) {
      player.resources[resource] -= amount;
      this.bank[resource] += amount;
    }
    this.discardPending = this.discardPending.filter((id) => id !== player.id);
    this.addLog(`${player.name} 弃掉了 ${needed} 张资源`, 'robber');
    if (!this.discardPending.length) {
      this.phase = 'robber';
      this.robberReturnPhase = 'action';
    }
  }

  moveRobber(player, hexId) {
    this.requireCurrent(player.id);
    this.requirePhase('robber');
    const target = this.board.hexes.find((tile) => tile.id === hexId);
    if (!target) fail('目标地形不存在');
    if (hexId === this.board.robberHex) fail('强盗必须移动到另一块地形');
    this.board.robberHex = hexId;
    this.robberEligible = this.playersAdjacentToHex(hexId)
      .filter((candidate) => candidate.id !== player.id && total(candidate.resources) > 0)
      .map((candidate) => candidate.id);
    this.addLog(`${player.name} 将强盗移到了${TERRAIN_NAMES[target.type]}`, 'robber');
    if (!this.robberEligible.length) {
      this.phase = this.robberReturnPhase;
    } else {
      this.phase = 'steal';
    }
  }

  playersAdjacentToHex(hexId) {
    const tile = this.board.hexes.find((candidate) => candidate.id === hexId);
    if (!tile) return [];
    const ids = new Set();
    for (const vertexId of tile.vertices) {
      const building = this.buildings[vertexId];
      if (building) ids.add(building.playerId);
    }
    return this.players.filter((player) => ids.has(player.id));
  }

  stealResource(player, targetId) {
    this.requireCurrent(player.id);
    this.requirePhase('steal');
    if (!this.robberEligible.includes(targetId)) fail('不能从该玩家偷取资源');
    const target = this.getPlayer(targetId);
    const pool = [];
    for (const resource of RESOURCES) {
      for (let i = 0; i < target.resources[resource]; i += 1) pool.push(resource);
    }
    if (!pool.length) {
      this.phase = this.robberReturnPhase;
      return;
    }
    const resource = pool[crypto.randomInt(pool.length)];
    target.resources[resource] -= 1;
    player.resources[resource] += 1;
    this.lastSteal = {
      id: randomId('steal-'),
      thiefId: player.id,
      targetId: target.id,
      resource,
      amount: 1,
    };
    this.addLog(`${player.name} 从 ${target.name} 手中偷走了 1 张资源`, 'robber');
    this.robberEligible = [];
    this.phase = this.robberReturnPhase;
  }

  tradeRatio(player, resource) {
    let ratio = 4;
    if (!this.board) return ratio;
    for (const port of this.board.ports) {
      if (this.buildings[port.vertex]?.playerId !== player.id) continue;
      if (port.kind === 'generic') ratio = Math.min(ratio, 3);
      if (port.kind === 'resource' && port.resource === resource) ratio = Math.min(ratio, 2);
    }
    return ratio;
  }

  bankTrade(player, rawGive, rawGet) {
    this.requireCurrent(player.id);
    this.requirePhase('action');
    if (!RESOURCES.includes(rawGive) || !RESOURCES.includes(rawGet)) fail('请选择有效资源');
    if (rawGive === rawGet) fail('不能交换同一种资源');
    const ratio = this.tradeRatio(player, rawGive);
    if (player.resources[rawGive] < ratio) fail(`银行兑换率是 ${ratio}:1，资源不足`);
    if (this.bank[rawGet] < 1) fail('银行没有这种资源');
    player.resources[rawGive] -= ratio;
    this.bank[rawGive] += ratio;
    this.bank[rawGet] -= 1;
    player.resources[rawGet] += 1;
    this.addLog(
      `${player.name} 与银行交易：${ratio} ${RESOURCE_NAMES[rawGive]} → 1 ${RESOURCE_NAMES[rawGet]}`,
      'trade',
    );
  }

  offerTrade(player, rawGive, rawWant) {
    this.requireCurrent(player.id);
    this.requirePhase('action');
    if (this.tradeOffer) fail('已有待处理交易');
    const give = cleanAmounts(rawGive);
    const want = cleanAmounts(rawWant);
    if (!total(give) || !total(want)) fail('交易双方都必须提供资源');
    if (!this.hasResources(player, give)) fail('你没有足够的资源用于这项交易');
    this.tradeOffer = {
      id: randomId('offer-'),
      fromPlayerId: player.id,
      give,
      want,
    };
    this.addLog(`${player.name} 发起了玩家交易`, 'trade');
  }

  acceptTrade(player, offerId) {
    this.requirePhase('action');
    const offer = this.tradeOffer;
    if (!offer || offer.id !== offerId) fail('这项交易已经失效');
    if (offer.fromPlayerId === player.id) fail('不能接受自己的交易');
    const sender = this.getPlayer(offer.fromPlayerId);
    if (!this.hasResources(sender, offer.give)) {
      this.tradeOffer = null;
      fail('发起者已没有足够资源，交易取消');
    }
    if (!this.hasResources(player, offer.want)) fail('你没有足够的资源');
    for (const [resource, amount] of Object.entries(offer.give)) {
      sender.resources[resource] -= amount;
      player.resources[resource] += amount;
    }
    for (const [resource, amount] of Object.entries(offer.want)) {
      player.resources[resource] -= amount;
      sender.resources[resource] += amount;
    }
    this.tradeOffer = null;
    this.addLog(`${player.name} 接受了 ${sender.name} 的交易`, 'trade');
  }

  cancelTrade(player, offerId) {
    if (!this.tradeOffer || this.tradeOffer.id !== offerId) fail('交易已经失效');
    if (this.tradeOffer.fromPlayerId !== player.id && this.current !== player.id) {
      fail('你不能取消这项交易');
    }
    this.tradeOffer = null;
    this.addLog(`${player.name} 取消了交易`, 'trade');
  }

  startTurn(playerId) {
    this.current = playerId;
    this.phase = 'preRoll';
    this.turnSerial += 1;
    this.dice = null;
    this.freeRoads = 0;
    this.devPlayedTurn = null;
    this.tradeOffer = null;
    this.robberEligible = [];
    this.lastSteal = null;
    const player = this.getPlayer(playerId);
    this.addLog(`轮到 ${player.name}，请掷骰子`, 'turn');
  }

  endTurn(player) {
    this.requireCurrent(player.id);
    this.requirePhase('action');
    const index = this.players.findIndex((candidate) => candidate.id === player.id);
    this.startTurn(this.players[(index + 1) % this.players.length].id);
  }

  stats(playerId) {
    let settlements = 0;
    let cities = 0;
    let roads = 0;
    for (const building of Object.values(this.buildings)) {
      if (building.playerId !== playerId) continue;
      if (building.type === 'city') cities += 1;
      else settlements += 1;
    }
    for (const owner of Object.values(this.roads)) {
      if (owner === playerId) roads += 1;
    }
    return { settlements, cities, roads };
  }

  longestRoadLength(playerId) {
    const ownEdges = Object.entries(this.roads)
      .filter(([, owner]) => owner === playerId)
      .map(([edgeId]) => edgeId);
    if (!ownEdges.length) return 0;
    const blocked = new Set(
      Object.entries(this.buildings)
        .filter(([, building]) => building.playerId !== playerId)
        .map(([vertexId]) => vertexId),
    );
    const adjacency = new Map();
    for (const edgeId of ownEdges) {
      const edge = this.board.edges[edgeId];
      if (!adjacency.has(edge.a)) adjacency.set(edge.a, []);
      if (!adjacency.has(edge.b)) adjacency.set(edge.b, []);
      adjacency.get(edge.a).push({ edgeId, next: edge.b });
      adjacency.get(edge.b).push({ edgeId, next: edge.a });
    }

    let best = 0;
    for (const start of adjacency.keys()) {
      if (blocked.has(start)) continue;
      const used = new Set();
      const walk = (vertex, length) => {
        best = Math.max(best, length);
        for (const { edgeId, next } of adjacency.get(vertex) || []) {
          if (used.has(edgeId) || blocked.has(next)) continue;
          used.add(edgeId);
          walk(next, length + 1);
          used.delete(edgeId);
        }
      };
      walk(start, 0);
    }
    return best;
  }

  recalculateAwards() {
    if (!this.started) return;
    const roadLengths = this.players.map((player) => ({
      playerId: player.id,
      length: this.longestRoadLength(player.id),
    }));
    const maxRoad = Math.max(...roadLengths.map((entry) => entry.length));
    if (maxRoad >= 5) {
      const contenders = roadLengths.filter((entry) => entry.length === maxRoad);
      if (this.longestRoad && contenders.some((entry) => entry.playerId === this.longestRoad)) {
        // The current holder retains the card on a tie.
      } else if (contenders.length === 1) {
        const previous = this.players.find((player) => player.id === this.longestRoad);
        this.longestRoad = contenders[0].playerId;
        const current = this.getPlayer(this.longestRoad);
        if (!previous || previous.id !== current.id) {
          this.addLog(`${current.name} 获得最长道路（${maxRoad} 段）`, 'award');
        }
      } else {
        this.longestRoad = null;
      }
    } else {
      this.longestRoad = null;
    }

    const armyContenders = this.players.filter((player) => player.knightsPlayed >= 3);
    const maxArmy = Math.max(0, ...armyContenders.map((player) => player.knightsPlayed));
    if (maxArmy >= 3) {
      const top = armyContenders.filter((player) => player.knightsPlayed === maxArmy);
      if (this.largestArmy && top.some((player) => player.id === this.largestArmy)) {
        // The current holder retains the card on a tie.
      } else if (top.length === 1) {
        const previous = this.largestArmy;
        this.largestArmy = top[0].id;
        if (previous !== this.largestArmy) {
          this.addLog(`${top[0].name} 获得最大军队（${maxArmy} 名骑士）`, 'award');
        }
      } else {
        this.largestArmy = null;
      }
    } else {
      this.largestArmy = null;
    }
  }

  score(player, viewerId) {
    const stats = this.stats(player.id);
    let points = stats.settlements + stats.cities * 2;
    if (this.longestRoad === player.id) points += 2;
    if (this.largestArmy === player.id) points += 2;
    if (viewerId === player.id) {
      points += player.devCards.filter((card) => card.type === 'victory').length;
    }
    if (viewerId !== player.id && this.winnerId === player.id) return 10;
    return points;
  }

  checkVictory() {
    for (const player of this.players) {
      if (this.score(player, player.id) >= 10) {
        this.winnerId = player.id;
        this.phase = 'ended';
        this.tradeOffer = null;
        this.addLog(`${player.name} 达到 10 分，赢得了游戏！`, 'victory');
        return;
      }
    }
  }

  addChat(playerId, text) {
    const player = this.getPlayer(playerId);
    const clean = String(text || '').trim().slice(0, 240);
    if (!clean) fail('消息不能为空');
    this.chat.push({
      id: randomId('chat-'),
      playerId,
      name: player.name,
      color: player.color,
      text: clean,
      at: Date.now(),
    });
    if (this.chat.length > 80) this.chat.shift();
    this.touch();
  }

  legalFor(playerId) {
    const empty = { vertices: [], cities: [], edges: [], robberHexes: [] };
    if (!this.started || this.phase === 'ended') return empty;
    if (this.phase === 'setup' && this.current === playerId) {
      if (this.setupRoad) {
        empty.edges = Object.keys(this.board.edges).filter((edgeId) => this.validSetupRoad(edgeId));
      } else {
        empty.vertices = Object.keys(this.board.vertices)
          .filter((vertexId) => this.validSetupVertex(vertexId));
      }
      return empty;
    }
    if (this.current === playerId && ['action', 'preRoll'].includes(this.phase)) {
      empty.vertices = Object.keys(this.board.vertices)
        .filter((vertexId) => this.validSettlementVertex(playerId, vertexId));
      empty.cities = Object.keys(this.board.vertices)
        .filter((vertexId) => this.validCityVertex(playerId, vertexId));
      empty.edges = Object.keys(this.board.edges)
        .filter((edgeId) => this.validRoadEdge(playerId, edgeId));
    }
    if (this.current === playerId && this.phase === 'robber') {
      empty.robberHexes = this.board.hexes
        .filter((tile) => tile.id !== this.board.robberHex)
        .map((tile) => tile.id);
    }
    return empty;
  }

  botVertexScore(vertexId) {
    const values = { 2: 1, 12: 1, 3: 2, 11: 2, 4: 3, 10: 3, 5: 4, 9: 4, 6: 5, 8: 5 };
    const resources = new Set();
    let score = 0;
    for (const hexIndex of this.board.vertices[vertexId].hexes) {
      const tile = this.board.hexes[hexIndex];
      if (tile.type === 'desert' || tile.id === this.board.robberHex) continue;
      resources.add(tile.type);
      score += values[tile.token] || 0;
    }
    score += resources.size * 2;
    if (resources.has('ore') && resources.has('wheat')) score += 3;
    return score;
  }

  chooseBotVertex(playerId, vertices) {
    return vertices
      .slice()
      .sort((a, b) => this.botVertexScore(b) - this.botVertexScore(a))[0];
  }

  chooseBotRoad(playerId, edges) {
    return edges
      .slice()
      .sort((a, b) => {
        const edgeA = this.board.edges[a];
        const edgeB = this.board.edges[b];
        const scoreA = Math.max(this.botVertexScore(edgeA.a), this.botVertexScore(edgeA.b));
        const scoreB = Math.max(this.botVertexScore(edgeB.a), this.botVertexScore(edgeB.b));
        return scoreB - scoreA;
      })[0];
  }

  chooseBotAction(playerId) {
    const player = this.getPlayer(playerId);
    if (!player.isBot) return null;

    if (this.phase === 'discard') {
      if (!this.discardPending.includes(playerId)) return null;
      let remaining = this.discardNeeded[playerId];
      const resources = {};
      const ordered = RESOURCES
        .slice()
        .sort((a, b) => player.resources[b] - player.resources[a]);
      for (const resource of ordered) {
        const amount = Math.min(remaining, player.resources[resource]);
        if (amount > 0) resources[resource] = amount;
        remaining -= amount;
        if (remaining <= 0) break;
      }
      return { action: 'discard', payload: { resources } };
    }

    if (this.current !== playerId) return null;
    const legal = this.legalFor(playerId);

    if (this.phase === 'setup') {
      if (this.setupRoad) {
        return { action: 'place_road', payload: { edge: this.chooseBotRoad(playerId, legal.edges) } };
      }
      return {
        action: 'place_settlement',
        payload: { vertex: this.chooseBotVertex(playerId, legal.vertices) },
      };
    }

    if (this.phase === 'preRoll') {
      return { action: 'roll', payload: {} };
    }

    if (this.phase === 'robber') {
      const hexId = legal.robberHexes
        .slice()
        .sort((a, b) => {
          const score = (id) => this.playersAdjacentToHex(id)
            .filter((candidate) => candidate.id !== playerId)
            .reduce((sum, candidate) => sum + candidate.settlements + candidate.cities * 2, 0);
          return score(b) - score(a);
        })[0];
      return { action: 'move_robber', payload: { hexId } };
    }

    if (this.phase === 'steal') {
      return { action: 'steal', payload: { targetId: this.robberEligible[0] } };
    }

    if (this.phase !== 'action') return null;

    if (this.freeRoads > 0 && legal.edges.length) {
      return { action: 'build_road', payload: { edge: this.chooseBotRoad(playerId, legal.edges) } };
    }

    if (this.devPlayedTurn !== this.turnSerial) {
      const card = player.devCards.find(
        (candidate) => candidate.type !== 'victory' && candidate.boughtTurn !== this.turnSerial,
      );
      if (card) {
        const payload = { cardId: card.id };
        if (card.type === 'plenty') {
          const wanted = RESOURCES
            .slice()
            .sort((a, b) => player.resources[a] - player.resources[b]);
          payload.resources = [wanted[0], wanted[1]];
        }
        if (card.type === 'monopoly') {
          payload.resource = RESOURCES
            .slice()
            .sort((a, b) => this.players.reduce(
              (sum, candidate) => sum + (candidate.id === playerId ? 0 : candidate.resources[b]),
              0,
            ) - this.players.reduce(
              (sum, candidate) => sum + (candidate.id === playerId ? 0 : candidate.resources[a]),
              0,
            ))[0];
        }
        return { action: 'play_dev', payload };
      }
    }

    if (COSTS.city && legal.cities.length && this.hasResources(player, COSTS.city)) {
      return { action: 'build_city', payload: { vertex: legal.cities[0] } };
    }
    if (legal.vertices.length && this.hasResources(player, COSTS.settlement)) {
      return {
        action: 'build_settlement',
        payload: { vertex: this.chooseBotVertex(playerId, legal.vertices) },
      };
    }
    if (this.devDeck.length && this.hasResources(player, COSTS.dev)) {
      return { action: 'buy_dev', payload: {} };
    }
    if (legal.edges.length && this.hasResources(player, COSTS.road)) {
      return { action: 'build_road', payload: { edge: this.chooseBotRoad(playerId, legal.edges) } };
    }
    return { action: 'end_turn', payload: {} };
  }

  publicState(viewerId, options = {}) {
    const boardPorts = this.board?.ports.map((port) => {
      const active = this.portLayout[port.id] || {};
      const defaults = this.portDefaults[port.id] || {};
      return {
        ...port,
        rotation: active.rotation || 0,
        labelOffsetX: active.labelOffsetX || 0,
        labelOffsetY: active.labelOffsetY || 0,
        defaultRotation: defaults.rotation || 0,
        defaultLabelOffsetX: defaults.labelOffsetX || 0,
        defaultLabelOffsetY: defaults.labelOffsetY || 0,
      };
    }) || [];
    const publicBoard = this.board
      ? {
        hexes: this.board.hexes,
        vertices: this.board.vertices,
        edges: this.board.edges,
        ports: boardPorts,
        robberHex: this.board.robberHex,
      }
      : null;
    const viewer = this.players.find((player) => player.id === viewerId);
    return {
      code: this.code,
      isAdmin: Boolean(options.isAdmin),
      hostId: this.hostId,
      started: this.started,
      phase: this.phase,
      current: this.current,
      turnSerial: this.turnSerial,
      setupIndex: this.setupIndex,
      setupQueueLength: this.setupQueue.length,
      setupRoad: this.setupRoad,
      dice: this.dice,
      lastRoll: this.lastRoll,
      lastPlacementReward: this.lastPlacementReward,
      lastSteal: this.lastSteal
        ? {
          ...this.lastSteal,
          resource: viewerId === this.lastSteal.thiefId || viewerId === this.lastSteal.targetId
            ? this.lastSteal.resource
            : null,
        }
        : null,
      freeRoads: this.freeRoads,
      devPlayed: this.devPlayedTurn === this.turnSerial,
      bank: this.bank,
      board: publicBoard,
      buildings: this.buildings,
      roads: this.roads,
      ports: publicBoard?.ports || [],
      players: this.players.map((player) => {
        const stats = this.stats(player.id);
        return {
          id: player.id,
          name: player.name,
          color: player.color,
          colorName: player.colorName,
          connected: player.connected,
          isBot: player.isBot,
          handCount: total(player.resources),
          devCount: player.devCards.length,
          knightsPlayed: player.knightsPlayed,
          ...stats,
          score: this.started ? this.score(player, viewerId) : 0,
          isHost: player.id === this.hostId,
        };
      }),
      me: viewer
        ? {
          id: viewer.id,
          resources: viewer.resources,
          devCards: viewer.devCards,
          tradeRatios: Object.fromEntries(
            RESOURCES.map((resource) => [resource, this.tradeRatio(viewer, resource)]),
          ),
          discardNeeded: this.discardNeeded[viewer.id] || 0,
        }
        : null,
      tradeOffer: this.tradeOffer,
      discardPending: this.discardPending,
      discardNeeded: this.discardNeeded,
      robberEligible: this.robberEligible,
      awards: {
        longestRoad: this.longestRoad,
        largestArmy: this.largestArmy,
      },
      winnerId: this.winnerId,
      legal: this.legalFor(viewerId),
      log: this.log,
      chat: this.chat,
    };
  }
}

function normalizeName(name) {
  const clean = String(name || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16);
  if (!clean) fail('请输入玩家名称');
  return clean;
}

class GameStore {
  constructor() {
    this.rooms = new Map();
    this.defaultsPath = process.env.PORT_LAYOUT_FILE
      || path.join(__dirname, '..', 'data', 'admin-port-defaults.json');
    this.portDefaults = {};
    try {
      this.portDefaults = JSON.parse(fs.readFileSync(this.defaultsPath, 'utf8'));
    } catch {
      this.portDefaults = {};
    }
  }

  createRoom(name) {
    const code = makeCode(this.rooms);
    const room = new CatanRoom(code, name, this.portDefaults);
    this.rooms.set(code, room);
    return room;
  }

  savePortDefaults(defaults) {
    this.portDefaults = JSON.parse(JSON.stringify(defaults));
    try {
      fs.mkdirSync(path.dirname(this.defaultsPath), { recursive: true });
      fs.writeFileSync(this.defaultsPath, JSON.stringify(this.portDefaults, null, 2));
    } catch (error) {
      console.error('Could not persist dock defaults:', error);
    }
  }

  getRoom(code) {
    const room = this.rooms.get(String(code || '').toUpperCase());
    if (!room) fail('找不到这个房间');
    return room;
  }

  deleteIfExpired(maxIdleMs = 3 * 60 * 60 * 1000) {
    const now = Date.now();
    for (const [code, room] of this.rooms) {
      if (now - room.lastActivity > maxIdleMs) this.rooms.delete(code);
    }
  }
}

module.exports = {
  BANK_START,
  COSTS,
  DEV_NAMES,
  GameError,
  GameStore,
  PLAYER_COLORS,
  RESOURCES,
  RESOURCE_NAMES,
  TERRAIN_NAMES,
  CatanRoom,
  cleanAmounts,
  emptyResources,
  generateBoard,
  resourceText,
  total,
};
