'use strict';

const $ = (selector) => document.querySelector(selector);
const RESOURCES = ['wood', 'brick', 'sheep', 'wheat', 'ore'];
const RESOURCE_INFO = {
  wood: { name: '木材', icon: '🌲', short: '木' },
  brick: { name: '砖块', icon: '🧱', short: '砖' },
  sheep: { name: '羊毛', icon: '🐑', short: '羊' },
  wheat: { name: '小麦', icon: '🌾', short: '麦' },
  ore: { name: '矿石', icon: '⛰', short: '矿' },
};
const TERRAIN_INFO = {
  wood: { name: '木材', terrain: '森林' },
  brick: { name: '砖块', terrain: '丘陵' },
  sheep: { name: '羊毛', terrain: '牧场' },
  wheat: { name: '小麦', terrain: '麦田' },
  ore: { name: '矿石', terrain: '山地' },
  desert: { name: '沙漠', terrain: '沙漠' },
};
const TERRAIN_IMAGES = {
  ore: '/assets/tile-ore.png?v=14',
  wood: '/assets/tile-wood.png?v=14',
  wheat: '/assets/tile-wheat.png?v=14',
  brick: '/assets/tile-brick.png?v=14',
  sheep: '/assets/tile-sheep.png?v=14',
  desert: '/assets/tile-desert.png?v=14',
};
const RESOURCE_CARDS = {
  wood: '/assets/resource-wood.png?v=18',
  brick: '/assets/resource-brick.png?v=18',
  sheep: '/assets/resource-sheep.png?v=18',
  wheat: '/assets/resource-wheat.png?v=18',
  ore: '/assets/resource-ore.png?v=18',
};
const DEV_INFO = {
  knight: { name: '骑士', icon: '♞', description: '移动强盗并夺取资源，计入最大军队' },
  victory: { name: '胜利点', icon: '★', description: '自动计入 1 分' },
  road: { name: '道路建设', icon: '⌁', description: '免费修建 2 条道路' },
  plenty: { name: '丰收之年', icon: '✦', description: '从银行领取任意 2 张资源' },
  monopoly: { name: '垄断', icon: '◉', description: '夺取所有玩家的一种资源' },
};
const COLORS_KEY = 'catania.session';
const NAME_KEY = 'catania.name';
const BGM_KEY = 'catania.setup-bgm';
const BGM_VOLUME_KEY = 'catania.audio.bgm-volume';
const SFX_KEY = 'catania.audio.sfx';
const SFX_VOLUME_KEY = 'catania.audio.sfx-volume';
const API_MODE = Boolean(window.CATAN_API_MODE);

let socket = null;
let state = null;
let you = null;
let entryMode = 'create';
let uiMode = null;
let socialTab = 'chat';
let reconnectAttempts = 0;
let reconnectTimer = null;
let apiPollTimer = null;
let apiPollBusy = false;
let intentionalClose = false;
let resumePending = false;
let hasOpenedGame = false;
let shownWinner = null;
let lastPhase = null;
let lastCurrent = null;
let activeModal = null;
const mapView = { scale: 1, x: 0, y: 0 };
let mapDrag = null;
let suppressBoardClick = false;
let adminEditorOpen = false;
let selectedAdminPortId = null;
let lastDelegatedAction = { button: null, at: 0 };
let lastBoardAction = { key: '', at: 0 };
const recentOutboundMessages = new Map();
const diceAnimation = {
  rolling: false,
  snapshot: null,
  pipTimer: null,
  sendTimer: null,
  hideTimer: null,
};
let audioContext = null;
let setupBgmBlocked = false;
let lastBgmStage = null;
let gameStartTimer = null;
let gameStartHideTimer = null;
let robberAlertTimer = null;
let robberAlertHideTimer = null;
let turnIntroTimer = null;
let turnIntroHideTimer = null;
let audioSettingsOpen = false;
const BGM_TRACKS = {
  setup: {
    label: '准备阶段',
    src: '/assets/catan-setup-bgm.mp4',
  },
  early: {
    label: '游戏前期',
    src: '/assets/catan-early-bgm.m4a',
  },
  late: {
    label: '游戏后期',
    src: '/assets/catan-late-bgm.m4a',
  },
};

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function shadeColor(hex, factor) {
  const value = /^#[0-9a-f]{6}$/i.test(hex || '') ? hex.slice(1) : '999999';
  const number = Number.parseInt(value, 16);
  const channels = [number >> 16, (number >> 8) & 255, number & 255]
    .map((channel) => Math.max(0, Math.min(255, Math.round(channel * factor))));
  return `rgb(${channels.join(',')})`;
}

function getSession() {
  try {
    return JSON.parse(localStorage.getItem(COLORS_KEY) || 'null');
  } catch {
    return null;
  }
}

function saveSession() {
  if (!state || !you) return;
  localStorage.setItem(COLORS_KEY, JSON.stringify({
    code: state.code,
    token: you.token,
    playerId: you.playerId,
  }));
}

function clearSession() {
  localStorage.removeItem(COLORS_KEY);
  you = null;
  state = null;
  hasOpenedGame = false;
}

function setConnection(status, label) {
  const pill = $('#connection-pill');
  if (!pill) return;
  pill.classList.remove('online', 'offline');
  if (status) pill.classList.add(status);
  pill.querySelector('span').textContent = label;
}

function createApiSocket() {
  const listeners = new Map();
  let closed = false;
  let lastStateJson = '';

  const emit = (type, event) => {
    for (const listener of listeners.get(type) || []) listener(event);
  };

  const dispatchMessage = (message, force = false) => {
    if (closed) return;
    if ((message.type === 'welcome' || message.type === 'state') && message.state) {
      const stateJson = JSON.stringify(message.state);
      if (!force && stateJson === lastStateJson) {
        setConnection('online', '联机正常');
        return;
      }
      lastStateJson = stateJson;
      setConnection('online', '联机正常');
      startApiPolling();
    }
    emit('message', { data: JSON.stringify(message) });
  };

  const request = async (message, force = false, attempt = 0, silent = false) => {
    const adminToken = new URLSearchParams(location.search).get('admin') || '';
    const session = getSession();
    const payload = {
      ...message,
      adminToken,
      requestId: message.requestId || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    };
    if (!['create', 'join', 'resume'].includes(message.type) && session?.code && session?.token) {
      payload.code ||= session.code;
      payload.token ||= session.token;
    }
    try {
      const response = await fetch('/api/game', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (response.status === 409 && attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 120 + attempt * 160));
        return request(message, force, attempt + 1, silent);
      }
      if (!response.ok || data.error) {
        if (!silent) dispatchMessage({ type: 'error', message: data.error || '服务器处理失败' });
      } else {
        dispatchMessage(data, force);
      }
    } catch {
      setConnection('offline', '连接中断');
      if (!silent) dispatchMessage({ type: 'error', message: '无法连接 Netlify 游戏服务' });
    }
  };

  const apiSocket = {
    readyState: 1,
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    send(raw) {
      let message;
      try {
        message = JSON.parse(raw);
      } catch {
        return;
      }
      if (message.type === 'ping') {
        dispatchMessage({ type: 'pong' });
        return;
      }
      request(message, ['create', 'join', 'resume'].includes(message.type));
    },
    close() {
      if (closed) return;
      closed = true;
      apiSocket.readyState = 3;
      clearInterval(apiPollTimer);
      apiPollTimer = null;
      emit('close', {});
    },
  };

  const startApiPolling = () => {
    if (apiPollTimer) return;
    apiPollTimer = setInterval(async () => {
      const session = getSession();
      if (!session?.code || !session?.token || apiPollBusy || closed) return;
      apiPollBusy = true;
      await request({ type: 'state', code: session.code, token: session.token }, false, 0, true);
      apiPollBusy = false;
    }, 800);
  };

  queueMicrotask(() => {
    if (!closed) emit('open', {});
  });
  return apiSocket;
}

function connect() {
  clearTimeout(reconnectTimer);
  if (socket && [WebSocket.OPEN, WebSocket.CONNECTING].includes(socket.readyState)) return;
  setConnection('', '正在连接');
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const adminParam = new URLSearchParams(location.search).get('admin');
  const adminSuffix = adminParam ? `?admin=${encodeURIComponent(adminParam)}` : '';
  socket = API_MODE
    ? createApiSocket()
    : new WebSocket(`${protocol}//${location.host}/ws${adminSuffix}`);

  socket.addEventListener('open', () => {
    reconnectAttempts = 0;
    setConnection('online', '联机正常');
    const session = getSession();
    if (session?.code && session?.token) {
      resumePending = true;
      send({ type: 'resume', code: session.code, token: session.token });
    }
  });

  socket.addEventListener('message', (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    handleServerMessage(message);
  });

  socket.addEventListener('close', () => {
    setConnection('offline', '连接中断');
    $('#entry-status').textContent = '无法连接服务器，正在重试…';
    $('#entry-status').classList.add('error');
    safePauseModal();
    if (!intentionalClose && getSession()) {
      const delay = Math.min(1500 * (reconnectAttempts + 1), 8000);
      reconnectAttempts += 1;
      reconnectTimer = setTimeout(connect, delay);
    }
  });

  socket.addEventListener('error', () => {
    setConnection('offline', '连接异常');
  });
}

function send(message) {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    toast('网络尚未连接，请稍候', true);
    return false;
  }
  const signature = JSON.stringify(message);
  const now = Date.now();
  if (!['ping', 'chat'].includes(message.type)) {
    const previous = recentOutboundMessages.get(signature) || 0;
    if (now - previous < 450) return false;
    recentOutboundMessages.set(signature, now);
    if (recentOutboundMessages.size > 80) {
      for (const [key, at] of recentOutboundMessages) {
        if (now - at > 5000) recentOutboundMessages.delete(key);
      }
    }
  }
  socket.send(JSON.stringify({
    ...message,
    requestId: message.requestId || `${now}-${Math.random().toString(36).slice(2)}`,
  }));
  return true;
}

function sendAction(action, payload = {}) {
  send({ type: 'action', action, payload });
}

function unlockAudio() {
  try {
    if (!audioContext) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return null;
      audioContext = new AudioContextClass();
    }
    if (audioContext.state === 'suspended') audioContext.resume();
    return audioContext;
  } catch {
    return null;
  }
}

function playTone(frequency, duration, volume = 0.08, delay = 0, type = 'sine') {
  const outputVolume = volume * sfxVolume();
  if (outputVolume <= 0.0001) return;
  const context = unlockAudio();
  if (!context) return;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  const start = context.currentTime + delay;
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, start);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(outputVolume, start + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  oscillator.connect(gain).connect(context.destination);
  oscillator.start(start);
  oscillator.stop(start + duration + 0.02);
}

function playNoise(duration, volume = 0.05, delay = 0, filterFrequency = 1000) {
  const outputVolume = volume * sfxVolume();
  if (outputVolume <= 0.0001) return;
  const context = unlockAudio();
  if (!context) return;
  const sampleCount = Math.max(1, Math.floor(context.sampleRate * duration));
  const buffer = context.createBuffer(1, sampleCount, context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < sampleCount; i += 1) {
    data[i] = (Math.random() * 2 - 1) * (1 - i / sampleCount);
  }
  const source = context.createBufferSource();
  const filter = context.createBiquadFilter();
  const gain = context.createGain();
  const start = context.currentTime + delay;
  source.buffer = buffer;
  filter.type = 'bandpass';
  filter.frequency.value = filterFrequency;
  gain.gain.setValueAtTime(outputVolume, start);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  source.connect(filter).connect(gain).connect(context.destination);
  source.start(start);
}

function playDiceRollSound() {
  for (let i = 0; i < 8; i += 1) {
    playNoise(0.07, 0.035, i * 0.085, 1200 + i * 90);
    playTone(130 + i * 9, 0.045, 0.025, i * 0.085, 'triangle');
  }
}

function playDiceLandSound(value) {
  playNoise(0.09, 0.08, 0, 520);
  playTone(value === 7 ? 105 : 165, 0.16, 0.08, 0.01, 'triangle');
  playTone(value === 7 ? 82 : 110, 0.22, 0.05, 0.08, 'sine');
}

function playPlacementSound(kind) {
  if (kind === 'road') {
    playNoise(0.075, 0.06, 0, 460);
    playTone(185, 0.1, 0.065, 0.025, 'square');
    playNoise(0.06, 0.04, 0.11, 620);
    return;
  }
  playNoise(0.11, 0.085, 0, kind === 'city' ? 320 : 480);
  playTone(kind === 'city' ? 92 : 132, 0.24, 0.1, 0.015, 'triangle');
  if (kind === 'city') {
    playTone(138, 0.2, 0.07, 0.13, 'triangle');
    playNoise(0.08, 0.05, 0.22, 380);
  }
}

function playResourceArrivalSound() {
  playTone(720, 0.18, 0.035, 0, 'sine');
  playTone(960, 0.22, 0.03, 0.08, 'sine');
}

function playGameStartSound() {
  [220, 330, 440, 660].forEach((frequency, index) => {
    playTone(frequency, 0.34, 0.055, index * 0.11, index % 2 ? 'triangle' : 'sine');
  });
  playNoise(0.34, 0.045, 0.05, 760);
}

function playRobberAlertSound() {
  playNoise(0.18, 0.11, 0, 240);
  playTone(92, 0.42, 0.12, 0.02, 'sawtooth');
  playTone(73, 0.5, 0.09, 0.16, 'triangle');
}

function playRobberMoveSound() {
  playNoise(0.12, 0.1, 0, 360);
  playTone(130, 0.16, 0.09, 0.03, 'triangle');
  playNoise(0.1, 0.09, 0.46, 280);
}

function playRobberStealSound() {
  playTone(520, 0.12, 0.06, 0, 'triangle');
  playTone(390, 0.14, 0.055, 0.12, 'triangle');
  playNoise(0.1, 0.055, 0.22, 820);
}

function playTurnStartSound() {
  playTone(392, 0.16, 0.05, 0, 'sine');
  playTone(523, 0.22, 0.055, 0.1, 'sine');
  playTone(659, 0.25, 0.04, 0.21, 'triangle');
}

function storedVolume(key, fallback) {
  const value = Number.parseFloat(localStorage.getItem(key) || '');
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback;
}

function setupBgmEnabled() {
  return localStorage.getItem(BGM_KEY) !== 'off';
}

function sfxEnabled() {
  return localStorage.getItem(SFX_KEY) !== 'off';
}

function bgmVolume() {
  return storedVolume(BGM_VOLUME_KEY, 0.3);
}

function sfxVolume() {
  return sfxEnabled() ? storedVolume(SFX_VOLUME_KEY, 0.75) : 0;
}

function currentBgmStage() {
  if (!state?.started) return 'setup';
  const highestScore = Math.max(0, ...state.players.map((player) => player.score || 0));
  return highestScore >= 7 ? 'late' : 'early';
}

function updateSetupBgmButton() {
  const button = $('#bgm-toggle');
  if (!button) return;
  const enabled = setupBgmEnabled();
  const stage = currentBgmStage();
  const stageLabel = BGM_TRACKS[stage].label;
  button.hidden = !state;
  button.classList.toggle('music-on', enabled && !setupBgmBlocked);
  button.classList.toggle('music-off', !enabled);
  button.classList.toggle('music-blocked', enabled && setupBgmBlocked);
  button.setAttribute('aria-expanded', String(audioSettingsOpen));
  button.setAttribute('aria-label', '打开声音设置');
  button.title = audioSettingsOpen ? '关闭声音设置' : `声音设置 · ${stageLabel}`;
  updateAudioSettingsUi();
}

function updateAudioSettingsUi() {
  const bgmOn = setupBgmEnabled();
  const sfxOn = sfxEnabled();
  const bgmPercent = Math.round(bgmVolume() * 100);
  const sfxPercent = Math.round(storedVolume(SFX_VOLUME_KEY, 0.75) * 100);
  const bgmSlider = $('#bgm-volume');
  const sfxSlider = $('#sfx-volume');
  if (bgmSlider) {
    bgmSlider.value = String(bgmPercent);
    bgmSlider.disabled = !bgmOn;
  }
  if (sfxSlider) {
    sfxSlider.value = String(sfxPercent);
    sfxSlider.disabled = !sfxOn;
  }
  const bgmLabel = $('#bgm-volume-label');
  const sfxLabel = $('#sfx-volume-label');
  if (bgmLabel) bgmLabel.textContent = bgmOn ? `${bgmPercent}%` : '已关闭';
  if (sfxLabel) sfxLabel.textContent = sfxOn ? `${sfxPercent}%` : '已关闭';
  document.querySelectorAll('[data-audio-toggle]').forEach((button) => {
    const on = button.dataset.audioToggle === 'bgm' ? bgmOn : sfxOn;
    button.setAttribute('aria-checked', String(on));
    button.querySelector('span').textContent = on ? '开启' : '关闭';
  });
}

function setAudioSettingsOpen(nextOpen) {
  audioSettingsOpen = nextOpen;
  const panel = $('#audio-settings');
  if (panel) panel.hidden = !nextOpen;
  if (nextOpen) {
    unlockAudio();
    if (setupBgmEnabled()) tryPlaySetupBgm();
  }
  updateSetupBgmButton();
}

function tryPlaySetupBgm() {
  const audio = $('#setup-bgm');
  if (!audio) return;
  if (!state || !setupBgmEnabled()) {
    audio.pause();
    setupBgmBlocked = false;
    updateSetupBgmButton();
    return;
  }
  const stage = currentBgmStage();
  if (audio.dataset.stage !== stage) {
    audio.pause();
    audio.src = BGM_TRACKS[stage].src;
    audio.dataset.stage = stage;
    audio.load();
    if (lastBgmStage && lastBgmStage !== stage && state.started) {
      toast(`背景音乐已切换到${BGM_TRACKS[stage].label}`);
    }
    lastBgmStage = stage;
  }
  audio.volume = bgmVolume();
  const attempt = audio.play();
  if (attempt?.then) {
    attempt.then(() => {
      setupBgmBlocked = false;
      updateSetupBgmButton();
    }).catch(() => {
      setupBgmBlocked = true;
      updateSetupBgmButton();
    });
  }
}

function toggleBgmEnabled() {
  const audio = $('#setup-bgm');
  const enabled = setupBgmEnabled();
  if (enabled) {
    localStorage.setItem(BGM_KEY, 'off');
    audio?.pause();
    setupBgmBlocked = false;
  } else {
    localStorage.setItem(BGM_KEY, 'on');
    setupBgmBlocked = false;
    unlockAudio();
    tryPlaySetupBgm();
  }
  updateSetupBgmButton();
}

function toggleSfxEnabled() {
  if (sfxEnabled()) {
    localStorage.setItem(SFX_KEY, 'off');
  } else {
    localStorage.setItem(SFX_KEY, 'on');
    unlockAudio();
    playResourceArrivalSound();
  }
  updateAudioSettingsUi();
}

function setStoredVolume(key, input, labelSelector, preview) {
  const percent = Math.max(0, Math.min(100, Number(input.value) || 0));
  localStorage.setItem(key, String(percent / 100));
  const label = $(labelSelector);
  if (label) label.textContent = `${percent}%`;
  if (key === BGM_VOLUME_KEY) {
    const audio = $('#setup-bgm');
    if (audio) audio.volume = bgmVolume();
  }
  if (preview && sfxEnabled() && percent > 0) playResourceArrivalSound();
}

function toggleAudioSettings() {
  setAudioSettingsOpen(!audioSettingsOpen);
}

const DIE_PIPS = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

function setDieFace(element, value) {
  if (!element) return;
  element.dataset.value = String(value);
  element.innerHTML = Array.from({ length: 9 }, (_, index) => (
    `<span class="${DIE_PIPS[value].includes(index) ? 'active' : ''}"></span>`
  )).join('');
}

function randomDieValue() {
  return Math.floor(Math.random() * 6) + 1;
}

function beginDiceRoll() {
  if (diceAnimation.rolling) return;
  playDiceRollSound();
  diceAnimation.rolling = true;
  diceAnimation.snapshot = { ...state.me.resources };
  clearTimeout(diceAnimation.hideTimer);
  const overlay = $('#dice-overlay');
  overlay.hidden = false;
  overlay.classList.add('rolling');
  overlay.classList.remove('result');
  $('#dice-caption').textContent = '命运之骰';
  $('#dice-result-line').textContent = '骰子滚动中…';
  const updateFaces = () => {
    setDieFace($('#die-one'), randomDieValue());
    setDieFace($('#die-two'), randomDieValue());
  };
  updateFaces();
  diceAnimation.pipTimer = setInterval(updateFaces, 85);
  diceAnimation.sendTimer = setTimeout(() => {
    clearInterval(diceAnimation.pipTimer);
    diceAnimation.pipTimer = null;
    if (!send({ type: 'action', action: 'roll', payload: {} })) {
      cancelDiceAnimation();
    }
  }, 820);
}

function cancelDiceAnimation() {
  diceAnimation.rolling = false;
  clearInterval(diceAnimation.pipTimer);
  clearTimeout(diceAnimation.sendTimer);
  clearTimeout(diceAnimation.hideTimer);
  diceAnimation.pipTimer = null;
  diceAnimation.sendTimer = null;
  diceAnimation.hideTimer = null;
  const overlay = $('#dice-overlay');
  if (overlay) overlay.hidden = true;
}

function showDiceResult(dice, gains = {}, productionEvents = []) {
  clearInterval(diceAnimation.pipTimer);
  clearTimeout(diceAnimation.sendTimer);
  clearTimeout(diceAnimation.hideTimer);
  diceAnimation.rolling = false;
  playDiceLandSound(dice.value);
  const overlay = $('#dice-overlay');
  overlay.hidden = false;
  overlay.classList.remove('rolling');
  overlay.classList.add('result');
  setDieFace($('#die-one'), dice.die1);
  setDieFace($('#die-two'), dice.die2);
  $('#dice-caption').textContent = dice.value === 7 ? '强盗来袭' : '命运之骰';
  $('#dice-result-line').innerHTML = `<strong>${dice.die1} + ${dice.die2} = ${dice.value}</strong>`;
  if (productionEvents.length) {
    setTimeout(() => animateProductionEvents(productionEvents), 900);
  } else if (Object.keys(gains).length) {
    setTimeout(() => animateResourceGains(gains), 430);
  }
  diceAnimation.hideTimer = setTimeout(() => {
    overlay.hidden = true;
    overlay.classList.remove('result');
    diceAnimation.hideTimer = null;
  }, 3000);
}

function animateProductionEvents(events) {
  animateProducingTiles(events);
  events.forEach((event, index) => {
    setTimeout(() => flyResourceCard(event), index * 220);
  });
}

function animateProducingTiles(events) {
  const tileIds = [...new Set(events.map((event) => event.tileId))];
  tileIds.forEach((tileId, index) => {
    setTimeout(() => {
      const tile = document.querySelector(`[data-hex-id="${tileId}"]`);
      if (!tile) return;
      tile.classList.remove('resource-producing');
      void tile.getBoundingClientRect();
      tile.classList.add('resource-producing');
      setTimeout(() => tile.classList.remove('resource-producing'), 2800);
    }, index * 60);
  });
}

function flyResourceCard(event) {
  const tile = state.board?.hexes.find((candidate) => candidate.id === event.tileId);
  const svg = $('#board svg');
  if (!tile || !svg) return;
  const target = event.playerId === you.playerId
    ? document.querySelector(`.resource-card.resource-${event.resource}`)
    : document.querySelector(`.opponent-deck[data-player-id="${event.playerId}"] .opponent-card-stack`);
  if (!target) return;

  const matrix = svg.getScreenCTM();
  let startX = $('#board-stage').getBoundingClientRect().left + $('#board-stage').clientWidth / 2;
  let startY = $('#board-stage').getBoundingClientRect().top + $('#board-stage').clientHeight / 2;
  if (matrix) {
    const point = svg.createSVGPoint();
    point.x = tile.x;
    point.y = tile.y;
    const screenPoint = point.matrixTransform(matrix);
    startX = screenPoint.x;
    startY = screenPoint.y;
  }

  const targetRect = target.getBoundingClientRect();
  const endX = targetRect.left + targetRect.width / 2;
  const endY = targetRect.top + targetRect.height / 2;
  const dx = endX - startX;
  const dy = endY - startY;
  const lift = Math.max(42, Math.abs(dx) * 0.08);
  const card = document.createElement('div');
  card.className = 'flying-resource-card';
  card.innerHTML = `
    <img src="${RESOURCE_CARDS[event.resource]}" alt="${RESOURCE_INFO[event.resource].name}" draggable="false">
    ${event.amount > 1 ? `<b>×${event.amount}</b>` : ''}`;
  card.style.left = `${startX}px`;
  card.style.top = `${startY}px`;
  $('#flight-layer').appendChild(card);

  const animation = card.animate([
    {
      opacity: 0,
      transform: 'translate(-50%, -50%) scale(0.45) rotate(-12deg)',
    },
    {
      offset: 0.08,
      opacity: 1,
      transform: 'translate(-50%, -72%) scale(0.95) rotate(5deg)',
    },
    {
      offset: 0.32,
      opacity: 1,
      transform: 'translate(-50%, -72%) scale(0.95) rotate(5deg)',
    },
    {
      offset: 0.58,
      opacity: 1,
      transform: `translate(calc(-50% + ${dx * 0.46}px), calc(-50% + ${dy * 0.46 - lift}px)) scale(1) rotate(8deg)`,
    },
    {
      offset: 0.9,
      opacity: 1,
      transform: `translate(calc(-50% + ${dx * 0.93}px), calc(-50% + ${dy * 0.93 - 8}px)) scale(0.68) rotate(-3deg)`,
    },
    {
      opacity: 0.2,
      transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(0.12) rotate(0deg)`,
    },
  ], {
    duration: 4200,
    easing: 'cubic-bezier(.22,.8,.32,1)',
    fill: 'forwards',
  });

  animation.finished.then(() => {
    card.remove();
    playResourceArrivalSound();
    target.classList.remove('resource-arrival');
    void target.offsetWidth;
    target.classList.add('resource-arrival');
    setTimeout(() => target.classList.remove('resource-arrival'), 650);
  }).catch(() => card.remove());
}

function collectResourceGains(previousResources, nextResources) {
  if (!previousResources || !nextResources) return {};
  const gains = {};
  for (const resource of RESOURCES) {
    const amount = nextResources[resource] - previousResources[resource];
    if (amount > 0) gains[resource] = amount;
  }
  return gains;
}

function animateBuildChanges(previousState, nextState) {
  if (!previousState || !nextState || previousState.code !== nextState.code || !nextState.started) {
    return;
  }
  const previousRoads = previousState.roads || {};
  const newRoadIds = Object.keys(nextState.roads || {})
    .filter((edgeId) => !previousRoads[edgeId]);
  newRoadIds.forEach((edgeId) => {
    const element = document.querySelector(`[data-edge-id="${edgeId}"]`);
    if (!element) return;
    element.classList.add('road-just-built');
    setTimeout(() => element.classList.remove('road-just-built'), 1000);
  });
  if (newRoadIds.length) playPlacementSound('road');

  const previousBuildings = previousState.buildings || {};
  let strongestBuilding = null;
  for (const [vertexId, building] of Object.entries(nextState.buildings || {})) {
    if (previousBuildings[vertexId]?.type === building.type) continue;
    const element = document.querySelector(`[data-building-vertex="${vertexId}"]`);
    if (element) {
      element.classList.add('building-just-placed');
      setTimeout(() => element.classList.remove('building-just-placed'), 1200);
    }
    if (building.type === 'city' || !strongestBuilding) strongestBuilding = building.type;
  }
  if (strongestBuilding) playPlacementSound(strongestBuilding);
}

function animateResourceGains(gains) {
  Object.entries(gains).forEach(([resource, amount], index) => {
    setTimeout(() => {
      const card = document.querySelector(`.resource-card.resource-${resource}`);
      if (!card) return;
      card.classList.remove('is-gaining');
      void card.offsetWidth;
      card.classList.add('is-gaining');
      const bubble = document.createElement('span');
      bubble.className = 'resource-gain-bubble';
      bubble.textContent = `+${amount}`;
      card.appendChild(bubble);
      setTimeout(() => {
        card.classList.remove('is-gaining');
        bubble.remove();
      }, 1000);
    }, index * 90);
  });
}

function finishGameStartAnimation() {
  const overlay = $('#game-start-overlay');
  if (!overlay || overlay.hidden) return;
  clearTimeout(gameStartTimer);
  clearTimeout(gameStartHideTimer);
  gameStartTimer = null;
  overlay.classList.remove('is-playing');
  overlay.classList.add('is-leaving');
  gameStartHideTimer = setTimeout(() => {
    overlay.hidden = true;
    overlay.classList.remove('is-leaving');
    gameStartHideTimer = null;
  }, 780);
}

function playGameStartAnimation() {
  const overlay = $('#game-start-overlay');
  if (!overlay) return;
  clearTimeout(gameStartTimer);
  clearTimeout(gameStartHideTimer);
  overlay.hidden = false;
  overlay.classList.remove('is-playing', 'is-leaving');
  void overlay.offsetWidth;
  overlay.classList.add('is-playing');
  unlockAudio();
  playGameStartSound();
  gameStartTimer = setTimeout(finishGameStartAnimation, 2350);
}

function finishRobberAlert() {
  const alert = $('#robber-alert');
  if (!alert || alert.hidden) return;
  clearTimeout(robberAlertTimer);
  clearTimeout(robberAlertHideTimer);
  robberAlertTimer = null;
  alert.classList.remove('is-playing');
  alert.classList.add('is-leaving');
  robberAlertHideTimer = setTimeout(() => {
    alert.hidden = true;
    alert.classList.remove('is-leaving');
    robberAlertHideTimer = null;
  }, 480);
}

function playRobberAlertAnimation(copy) {
  const alert = $('#robber-alert');
  if (!alert) return;
  clearTimeout(robberAlertTimer);
  clearTimeout(robberAlertHideTimer);
  $('#robber-alert-copy').textContent = copy;
  alert.hidden = false;
  alert.classList.remove('is-playing', 'is-leaving');
  void alert.offsetWidth;
  alert.classList.add('is-playing');
  playRobberAlertSound();
  robberAlertTimer = setTimeout(finishRobberAlert, 1550);
}

function finishTurnIntro() {
  const intro = $('#turn-intro');
  if (!intro || intro.hidden) return;
  clearTimeout(turnIntroTimer);
  clearTimeout(turnIntroHideTimer);
  turnIntroTimer = null;
  intro.classList.remove('is-playing');
  intro.classList.add('is-leaving');
  turnIntroHideTimer = setTimeout(() => {
    intro.hidden = true;
    intro.classList.remove('is-leaving');
    turnIntroHideTimer = null;
  }, 460);
}

function showTurnIntro(player, turnSerial) {
  const intro = $('#turn-intro');
  if (!intro || !player) return;
  clearTimeout(turnIntroTimer);
  clearTimeout(turnIntroHideTimer);
  const isMe = player.id === you?.playerId;
  intro.style.setProperty('--turn-color', player.color);
  $('#turn-intro-avatar').textContent = player.name.slice(0, 1);
  $('#turn-intro-kicker').textContent = `TURN ${String(turnSerial).padStart(2, '0')}`;
  $('#turn-intro-title').textContent = isMe ? '轮到你了' : `轮到 ${player.name}`;
  $('#turn-intro-subtitle').textContent = isMe
    ? '掷下骰子，开始你的开拓回合'
    : `${player.name} 正在准备这一回合`;
  intro.classList.toggle('is-me', isMe);
  intro.hidden = false;
  intro.classList.remove('is-playing', 'is-leaving');
  void intro.offsetWidth;
  intro.classList.add('is-playing');
  playTurnStartSound();
  turnIntroTimer = setTimeout(finishTurnIntro, 2050);
}

function animateRobberMove(previousState, nextState) {
  if (
    !previousState
    || previousState.code !== nextState.code
    || !previousState.started
    || !nextState.started
  ) {
    return;
  }
  const sourceId = previousState.board?.robberHex;
  const targetId = nextState.board?.robberHex;
  if (!sourceId || !targetId || sourceId === targetId) return;
  const source = nextState.board.hexes.find((tile) => tile.id === sourceId);
  const target = nextState.board.hexes.find((tile) => tile.id === targetId);
  const element = document.querySelector('.robber-piece');
  if (!source || !target || !element) return;
  const targetY = target.y - 2;
  const sourceY = source.y - 2;
  const lift = Math.min(76, 34 + Math.hypot(target.x - source.x, targetY - sourceY) * 0.13);
  const tile = document.querySelector(`[data-hex-id="${targetId}"]`);
  tile?.classList.add('robber-arrival');
  setTimeout(() => tile?.classList.remove('robber-arrival'), 1400);
  playRobberMoveSound();
  if (typeof element.animate !== 'function') return;
  element.animate([
    {
      transform: `translate(${source.x}px, ${sourceY}px) scale(.72) rotate(-16deg)`,
      opacity: 0.2,
      offset: 0,
    },
    {
      transform: `translate(${(source.x + target.x) / 2}px, ${(sourceY + targetY) / 2 - lift}px) scale(1.3) rotate(11deg)`,
      opacity: 1,
      offset: 0.48,
    },
    {
      transform: `translate(${target.x}px, ${targetY}px) scale(1.22) rotate(-2deg)`,
      opacity: 1,
      offset: 0.86,
    },
    {
      transform: `translate(${target.x}px, ${targetY}px) scale(1) rotate(0deg)`,
      opacity: 1,
      offset: 1,
    },
  ], {
    duration: 1100,
    easing: 'cubic-bezier(.2,.72,.25,1)',
  });
}

function playerDeckTarget(playerId, resource = null) {
  if (playerId === you?.playerId) {
    if (resource && RESOURCE_CARDS[resource]) {
      return document.querySelector(`.resource-card.resource-${resource}`);
    }
    return document.querySelector('.resource-card');
  }
  return document.querySelector(
    `.opponent-deck[data-player-id="${playerId}"] .opponent-card-stack`,
  );
}

function animateStolenResource(steal) {
  if (!steal?.id) return;
  const source = playerDeckTarget(steal.targetId, steal.resource);
  const destination = playerDeckTarget(steal.thiefId, steal.resource);
  if (!source || !destination) return;
  const sourceRect = source.getBoundingClientRect();
  const targetRect = destination.getBoundingClientRect();
  const startX = sourceRect.left + sourceRect.width / 2;
  const startY = sourceRect.top + sourceRect.height / 2;
  const endX = targetRect.left + targetRect.width / 2;
  const endY = targetRect.top + targetRect.height / 2;
  const dx = endX - startX;
  const dy = endY - startY;
  const lift = Math.max(64, Math.abs(dx) * 0.14 + 32);
  const card = document.createElement('div');
  card.className = 'flying-resource-card stolen-resource-card';
  if (steal.resource && RESOURCE_CARDS[steal.resource]) {
    card.innerHTML = `
      <img src="${RESOURCE_CARDS[steal.resource]}" alt="${RESOURCE_INFO[steal.resource].name}">
      <span class="steal-card-ribbon">被偷取</span>`;
  } else {
    card.innerHTML = `
      <div class="resource-card-back"><span>?</span></div>
      <span class="steal-card-ribbon">被偷取</span>`;
  }
  card.style.left = `${startX}px`;
  card.style.top = `${startY}px`;
  $('#flight-layer').appendChild(card);
  playRobberStealSound();
  const animation = card.animate([
    {
      opacity: 0,
      transform: 'translate(-50%, -50%) scale(.38) rotate(-12deg)',
      offset: 0,
    },
    {
      opacity: 1,
      transform: 'translate(-50%, -68%) scale(1.02) rotate(6deg)',
      offset: 0.12,
    },
    {
      opacity: 1,
      transform: 'translate(-50%, -68%) scale(1.02) rotate(-5deg)',
      offset: 0.27,
    },
    {
      opacity: 1,
      transform: `translate(calc(-50% + ${dx * 0.32}px), calc(-50% + ${dy * 0.32 - lift}px)) scale(1.12) rotate(9deg)`,
      offset: 0.56,
    },
    {
      opacity: 1,
      transform: `translate(calc(-50% + ${dx * 0.78}px), calc(-50% + ${dy * 0.78 - lift * 0.36}px)) scale(1) rotate(-4deg)`,
      offset: 0.84,
    },
    {
      opacity: 0.15,
      transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(.16) rotate(0deg)`,
      offset: 1,
    },
  ], {
    duration: 2700,
    easing: 'cubic-bezier(.2,.78,.26,1)',
    fill: 'forwards',
  });
  animation.finished.then(() => {
    card.remove();
    destination.classList.remove('resource-arrival');
    void destination.offsetWidth;
    destination.classList.add('resource-arrival');
    setTimeout(() => destination.classList.remove('resource-arrival'), 700);
    playResourceArrivalSound();
  }).catch(() => card.remove());
}

function handleServerMessage(message) {
  if (message.type === 'welcome' || message.type === 'state') {
    const incomingVersion = Number(message.state.serverVersion || 0);
    const currentVersion = Number(state?.serverVersion || 0);
    if (
      message.type === 'state'
      && state?.code === message.state.code
      && incomingVersion > 0
      && currentVersion > incomingVersion
    ) {
      setConnection('online', '联机正常');
      return;
    }
    resumePending = false;
    const previousState = state;
    const gameJustStarted = Boolean(
      message.state.started
      && previousState?.code === message.state.code
      && !previousState.started,
    );
    const isNewTurn = Boolean(
      previousState?.code === message.state.code
      && message.state.started
      && Number(message.state.turnSerial) > Number(previousState?.turnSerial || 0),
    );
    const previousStealId = previousState?.lastSteal?.id || null;
    const previousResources = diceAnimation.snapshot || previousState?.me?.resources;
    const previousDice = previousState?.dice;
    const roomChanged = state?.code !== message.state.code;
    state = message.state;
    you = message.you;
    saveSession();
    $('#entry-status').classList.remove('error');
    showGame();
    render();
    if (gameJustStarted) playGameStartAnimation();
    if (isNewTurn) {
      const turnPlayer = state.players.find((player) => player.id === state.current);
      const turnSerial = state.turnSerial;
      setTimeout(
        () => showTurnIntro(turnPlayer, turnSerial),
        gameJustStarted ? 900 : 260,
      );
    }
    animateRobberMove(previousState, state);
    animateBuildChanges(previousState, state);
    const nextDice = state.dice;
    const isNewRoll = nextDice && (
      !previousDice
      || previousDice.die1 !== nextDice.die1
      || previousDice.die2 !== nextDice.die2
    ) && previousState?.turnSerial === state.turnSerial;
    if (isNewRoll) {
      const gains = collectResourceGains(previousResources, state.me?.resources);
      diceAnimation.snapshot = null;
      showDiceResult(nextDice, gains, state.lastRoll?.events || []);
      if (nextDice.value === 7) {
        const alertCopy = state.phase === 'discard'
          ? '手牌超过 7 张的开拓者需要弃掉一半'
          : '选择一块新地形，移动强盗';
        setTimeout(() => playRobberAlertAnimation(alertCopy), 720);
      }
    }
    if (state.lastSteal?.id && state.lastSteal.id !== previousStealId) {
      setTimeout(() => animateStolenResource(state.lastSteal), 360);
    }
    const placementReward = state.lastPlacementReward;
    const isNewPlacementReward = placementReward
      && placementReward.id !== previousState?.lastPlacementReward?.id
      && placementReward.events.length > 0;
    if (isNewPlacementReward) {
      setTimeout(() => animateProductionEvents(placementReward.events), 260);
    }
    handleAutomaticPrompts();
    if (roomChanged) {
      hasOpenedGame = true;
      shownWinner = null;
    }
    return;
  }
  if (message.type === 'error') {
    cancelDiceAnimation();
    if (resumePending) {
      resumePending = false;
      clearSession();
      showLanding();
      toast('原房间已失效，请重新创建或加入', true);
      return;
    }
    toast(message.message || '操作失败', true);
    const entryStatus = $('#entry-status');
    if (!state && entryStatus) {
      entryStatus.textContent = message.message;
      entryStatus.classList.add('error');
      $('.entry-submit').disabled = false;
      const session = getSession();
      if (session) {
        clearSession();
        showLanding();
      }
    }
    return;
  }
  if (message.type === 'pong') setConnection('online', '联机正常');
}

function showGame() {
  $('#landing').hidden = true;
  $('#game-shell').hidden = false;
  if (!state) return;
  const lobby = !state.started;
  $('#lobby-view').hidden = !lobby;
  $('#play-view').hidden = lobby;
  $('#copy-code').textContent = state.code;
}

function showLanding() {
  $('#game-shell').hidden = true;
  $('#landing').hidden = false;
  closeModal();
  $('.entry-submit').disabled = false;
  $('#setup-bgm')?.pause();
  const session = getSession();
  if (!session) {
    $('#entry-status').textContent = '支持 2–4 人联机 · 无需注册';
    $('#entry-status').classList.remove('error');
  }
}

function render() {
  if (!state) return;
  showGame();
  updateSetupBgmButton();
  tryPlaySetupBgm();
  $('#copy-code').textContent = state.code;
  if (!state.started) {
    renderLobby();
    $('#board').innerHTML = '';
    if (adminEditorOpen && state.isAdmin) {
      if (activeModal?.type === 'admin-editor') refreshAdminEditorMap();
      else renderAdminPortEditor();
    }
    resetTurnUi();
    return;
  }
  if (adminEditorOpen) {
    adminEditorOpen = false;
    selectedAdminPortId = null;
    closeModal();
  }
  renderTurnBanner();
  renderOpponentDecks();
  renderBoard();
  renderRoster();
  renderResources();
  renderActions();
  renderSocial();
}

function renderLobby() {
  const players = state.players;
  const slots = [...players, ...Array(Math.max(0, 4 - players.length)).fill(null)];
  const me = players.find((player) => player.id === you.playerId);
  const isHost = state.hostId === you.playerId;
  const canStart = isHost
    && players.length >= 2
    && players.every((player) => player.connected);
  const inviteUrl = `${location.origin}${location.pathname}?room=${state.code}`;

  $('#lobby-view').innerHTML = `
    <div class="lobby-card">
      <div class="lobby-island">
        <div class="mini-island" aria-hidden="true">
          <span class="mini-hex mh-1">🌲</span>
          <span class="mini-hex mh-2">🧱</span>
          <span class="mini-hex mh-3">🐑</span>
          <span class="mini-hex mh-4">🌾</span>
          <span class="mini-hex mh-5">⛰</span>
          <span class="mini-hex mh-6">🏜</span>
          <span class="mini-route r-1"></span>
          <span class="mini-route r-2"></span>
          <span class="mini-town">♜</span>
        </div>
      </div>
      <div class="lobby-copy">
        <div class="eyebrow"><span></span> 登岛大厅</div>
        <h2>队伍集结中</h2>
        <p>把邀请码发给朋友。2–4 人即可启航，房主将在全员到齐后开启游戏。</p>
        <div class="invite-box">
          <span>邀请码</span>
          <strong>${escapeHtml(state.code)}</strong>
          <button class="text-button" data-action="copy-invite">复制链接</button>
        </div>
        <div class="lobby-players">
          ${slots.map((player, index) => {
    if (!player) {
      return `
                <div class="lobby-player empty">
                  <div class="player-avatar" style="background:#b7c4bf">+</div>
                  <div><strong>等待开拓者</strong><small>分享邀请码邀请朋友</small></div>
                </div>`;
    }
    const suffix = player.id === you.playerId
      ? '（你）'
      : player.isBot
        ? '人机'
        : player.isHost ? '房主' : '已就位';
    return `
              <div class="lobby-player">
                <div class="player-avatar" style="background:${escapeHtml(player.color)}">${escapeHtml(player.name.slice(0, 1))}</div>
                <div><strong>${escapeHtml(player.name)}${suffix === '（你）' ? suffix : ''}</strong><small>${escapeHtml(suffix)} · ${escapeHtml(player.colorName)}</small></div>
                <span class="ready-tag">${player.isBot ? '人机' : player.connected ? '已连接' : '掉线'}</span>
              </div>`;
  }).join('')}
        </div>
        <div class="lobby-actions">
          ${isHost
    ? `<button class="primary-button" data-action="start-game" ${canStart ? '' : 'disabled'}>
                <span>${players.length < 2 ? '再等一位朋友…' : '开始探索新大陆'}</span>
                <span class="button-arrow">→</span>
              </button>
              ${players.length < 4 ? '<button class="secondary-button lobby-bot-button" data-action="add-bot">＋ 添加人机玩家</button>' : ''}`
    : `<div class="waiting-card">等待房主开启游戏。你可以先规划自己的开拓策略。</div>`}
          ${state.isAdmin
    ? '<button class="secondary-button admin-layout-button" data-action="open-admin-editor">⚙ 管理员：调整码头布局</button>'
    : ''}
          <p class="lobby-note">${players.length} / 4 位玩家 · ${state.code}</p>
        </div>
      </div>
    </div>`;
  $('.text-button')?.setAttribute('data-url', inviteUrl);
  if (me) {
    $('#copy-code').title = '复制邀请链接';
  }
}

function renderAdminEditorMap(board) {
  const portMarkup = board.ports.map((port) => renderPort(port, board)).join('');
  const sharedHarborPorts = board.ports.filter(
    (port, index, ports) => ports.findIndex((candidate) => candidate.harborId === port.harborId) === index,
  );
  const portSignMarkup = sharedHarborPorts.map((port) => renderPortSign(port, board)).join('');
  const hotspots = board.ports.map((port) => {
    const vertex = board.vertices[port.vertex];
    return `<circle class="admin-port-hotspot" data-port-id="${port.id}" cx="${vertex.x}" cy="${vertex.y}" r="23"></circle>`;
  }).join('');
  return `<svg viewBox="120 30 760 760" role="img" aria-label="码头布局编辑地图">
    <defs>
      <radialGradient id="adminOceanGradient" cx="42%" cy="36%" r="72%">
        <stop offset="0%" stop-color="#397e8b"/>
        <stop offset="52%" stop-color="#236775"/>
        <stop offset="100%" stop-color="#123f4c"/>
      </radialGradient>
      <pattern id="adminWavePattern" width="62" height="38" patternUnits="userSpaceOnUse">
        <path d="M-10 13 Q3 4 16 13 T42 13 T68 13" fill="none" stroke="#d8f0e7" stroke-opacity=".13" stroke-width="1.2"/>
      </pattern>
      <linearGradient id="woodGradient" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#71a874"/><stop offset="100%" stop-color="#39785a"/>
      </linearGradient>
      <linearGradient id="brickGradient" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#d98566"/><stop offset="100%" stop-color="#b55c49"/>
      </linearGradient>
      <linearGradient id="sheepGradient" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#b8cf8b"/><stop offset="100%" stop-color="#789f62"/>
      </linearGradient>
      <linearGradient id="wheatGradient" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#e7ca79"/><stop offset="100%" stop-color="#cba44a"/>
      </linearGradient>
      <linearGradient id="oreGradient" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#9aa4ab"/><stop offset="100%" stop-color="#626e78"/>
      </linearGradient>
      <linearGradient id="desertGradient" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#ead8ae"/><stop offset="100%" stop-color="#cbb27b"/>
      </linearGradient>
      ${board.hexes.map((tile) => `
        <clipPath id="terrain-clip-${tile.id}">
          <polygon points="${tile.points.map((point) => point.join(',')).join(' ')}"></polygon>
        </clipPath>`).join('')}
    </defs>
    <polygon class="admin-ocean" points="500,32 878,248 878,572 500,788 122,572 122,248"></polygon>
    <g class="ports">${portMarkup}</g>
    <g class="tiles">${board.hexes.map(renderHex).join('')}</g>
    <g class="port-signs">${portSignMarkup}</g>
    <g class="admin-hotspots">${hotspots}</g>
  </svg>`;
}

function refreshAdminEditorMap() {
  const board = state.board;
  const map = $('.admin-editor-map');
  if (!board || !map || !state.isAdmin) return;
  if (!selectedAdminPortId || !board.ports.some((port) => port.id === selectedAdminPortId)) {
    selectedAdminPortId = board.ports[0]?.id || null;
  }
  map.innerHTML = renderAdminEditorMap(board);
  map.querySelectorAll(`[data-port-id="${selectedAdminPortId}"]`).forEach((element) => {
    element.classList.add('admin-selected');
  });
  const selectedPort = board.ports.find((port) => port.id === selectedAdminPortId);
  const selectedLabel = document.querySelector('.admin-selected-port strong');
  if (selectedLabel) {
    selectedLabel.textContent = selectedPort
      ? `${selectedPort.label} · ${selectedPort.harborId.replace('harbor-', '#')}`
      : '未选择';
  }
}

function renderAdminPortEditor() {
  const board = state.board;
  if (!board || !state.isAdmin) return;
  if (!selectedAdminPortId || !board.ports.some((port) => port.id === selectedAdminPortId)) {
    selectedAdminPortId = board.ports[0]?.id || null;
  }
  const selectedPort = board.ports.find((port) => port.id === selectedAdminPortId);

  openModal({
    type: 'admin-editor',
    title: '码头布局调整',
    subtitle: '仅管理员在大厅可见。点击码头或转角，然后调整朝向和提示牌位置；开局后自动锁定。',
    wide: true,
    body: `
      <div class="admin-editor-map">
        ${renderAdminEditorMap(board)}
      </div>
      <div class="admin-port-controls">
        <div class="admin-selected-port">
          <span>当前选择</span>
          <strong>${selectedPort ? `${selectedPort.label} · ${selectedPort.harborId.replace('harbor-', '#')}` : '未选择'}</strong>
        </div>
        <div class="admin-control-group">
          <label>码头朝向</label>
          <button data-admin-rotate="-15">↺ 左转 15°</button>
          <button data-admin-rotate="15">右转 15° ↻</button>
        </div>
        <div class="admin-control-group">
          <label>提示牌位置</label>
          <button data-admin-move="left">←</button>
          <button data-admin-move="up">↑</button>
          <button data-admin-move="down">↓</button>
          <button data-admin-move="right">→</button>
        </div>
        <button class="admin-save-default" data-admin-default="port">保存全部布局为默认</button>
        <button class="admin-reset-port" data-admin-reset="port">恢复当前码头</button>
      </div>`,
    footer: '<button class="confirm" data-action="close-admin-editor">保存并返回大厅</button>',
    onOpen: () => {
      document.querySelectorAll(`[data-port-id="${selectedAdminPortId}"]`).forEach((element) => {
        element.classList.add('admin-selected');
      });
    },
  });
}

function updateSelectedPort(patch) {
  if (!selectedAdminPortId) return;
  send({ type: 'update_port', portId: selectedAdminPortId, patch });
}

function handleAdminPortAction(target) {
  const port = state.board?.ports.find((candidate) => candidate.id === selectedAdminPortId);
  if (!port) return;
  if (target.dataset.adminRotate) {
    const delta = Number(target.dataset.adminRotate);
    updateSelectedPort({
      rotation: Math.max(-180, Math.min(180, (port.rotation || 0) + delta)),
    });
    return;
  }
  if (target.dataset.adminMove) {
    const step = 6;
    const dx = target.dataset.adminMove === 'left' ? -step : target.dataset.adminMove === 'right' ? step : 0;
    const dy = target.dataset.adminMove === 'up' ? -step : target.dataset.adminMove === 'down' ? step : 0;
    updateSelectedPort({
      labelOffsetX: (port.labelOffsetX || 0) + dx,
      labelOffsetY: (port.labelOffsetY || 0) + dy,
    });
    return;
  }
  if (target.dataset.adminReset === 'port') {
    updateSelectedPort({
      rotation: port.defaultRotation || 0,
      labelOffsetX: port.defaultLabelOffsetX || 0,
      labelOffsetY: port.defaultLabelOffsetY || 0,
    });
    return;
  }
  if (target.dataset.adminDefault === 'port') {
    send({ type: 'set_port_default', portId: selectedAdminPortId });
    toast('全部码头布局已保存为默认');
  }
}

function renderTurnBanner() {
  const current = state.players.find((player) => player.id === state.current);
  const me = state.players.find((player) => player.id === you.playerId);
  if (!current) {
    $('#turn-banner').innerHTML = '<span>等待游戏状态…</span>';
    return;
  }
  let message = '';
  if (state.phase === 'setup') {
    const item = state.setupRoad ? '一条相邻道路' : '一座城镇';
    message = `<strong>${escapeHtml(current.name)}</strong> 正在放置${item}`;
  } else if (state.phase === 'preRoll') {
    message = state.current === you.playerId
      ? '<strong>轮到你了</strong> · 掷骰子，开始这一回合'
      : `等待 <strong>${escapeHtml(current.name)}</strong> 掷骰子`;
  } else if (state.phase === 'discard') {
    const waiting = state.discardPending
      .map((id) => state.players.find((player) => player.id === id)?.name)
      .filter(Boolean)
      .join('、');
    message = `<strong>强盗来袭</strong> · 等待 ${escapeHtml(waiting)} 弃牌`;
  } else if (state.phase === 'robber') {
    message = `<strong>${escapeHtml(current.name)}</strong> 正在移动强盗`;
  } else if (state.phase === 'steal') {
    message = `<strong>${escapeHtml(current.name)}</strong> 正在选择偷取目标`;
  } else if (state.phase === 'action') {
    message = state.current === you.playerId
      ? '<strong>你的行动阶段</strong> · 建造、交易或结束回合'
      : `等待 <strong>${escapeHtml(current.name)}</strong> 行动`;
  } else if (state.phase === 'ended') {
    const winner = state.players.find((player) => player.id === state.winnerId);
    message = `<strong>${escapeHtml(winner?.name || '开拓者')}</strong> 赢得了新大陆`;
  }
  const setupProgress = state.phase === 'setup'
    ? ` · 初始布局 ${Math.min(state.setupIndex + 1, state.setupQueueLength)}/${state.setupQueueLength}`
    : '';
  const dice = state.dice
    ? `<span class="dice-inline">${state.dice.die1} + ${state.dice.die2} = ${state.dice.value}</span>`
    : '';
  $('#turn-banner').innerHTML = `
    <span class="turn-dot" style="background:${escapeHtml(current.color)}"></span>
    <span>${message}${setupProgress}</span>
    ${dice}`;
  $('#turn-banner').title = me?.name || '';
}

function renderRoster() {
  $('#player-roster').innerHTML = state.players.map((player) => `
    <div class="roster-player ${player.id === state.current ? 'active' : ''} ${player.connected ? '' : 'offline'}">
      <span class="roster-color" style="background:${escapeHtml(player.color)}"></span>
      <div class="roster-main">
        <strong>${escapeHtml(player.name)}${player.id === you.playerId ? ' · 你' : player.isBot ? ' · 人机' : ''}</strong>
        <small>🛖 ${player.settlements} · 🏛 ${player.cities} · 🛣 ${player.roads}</small>
      </div>
      <span class="score-badge" title="胜利点">${player.score}</span>
    </div>`).join('');
}

function renderOpponentDecks() {
  const opponents = state.players.filter((player) => player.id !== you.playerId);
  const container = $('#opponent-decks');
  container.hidden = opponents.length === 0;
  container.innerHTML = opponents.map((player) => `
    <div class="opponent-deck" data-player-id="${player.id}" style="--deck-color:${escapeHtml(player.color)}">
      <span class="opponent-deck-name">${escapeHtml(player.name)}${player.isBot ? ' · 人机' : ''}</span>
      <span class="opponent-card-stack" aria-label="${player.handCount} 张手牌">
        <i></i><i></i><i></i>
        <b>${player.handCount}</b>
      </span>
    </div>`).join('');
}

function renderResources() {
  const me = state.me;
  $('#resource-panel').innerHTML = `
    <div class="resource-row">
      ${RESOURCES.map((resource) => `
        <div class="resource-card resource-${resource}" title="${RESOURCE_INFO[resource].name}：${me.resources[resource]} 张">
          <span class="resource-count">${me.resources[resource]}</span>
          <img class="resource-card-art" src="${RESOURCE_CARDS[resource]}" alt="" draggable="false">
        </div>`).join('')}
    </div>`;
}

function renderActions() {
  const me = state.players.find((player) => player.id === you.playerId);
  const current = state.players.find((player) => player.id === state.current);
  const myTurn = state.current === you.playerId;
  const incomingTrade = state.tradeOffer && state.tradeOffer.fromPlayerId !== you.playerId;
  let mainContent = '';
  let gridDisabled = true;

  if (state.phase === 'ended') {
    const winner = state.players.find((player) => player.id === state.winnerId);
    mainContent = `
      <div class="waiting-card">游戏结束 · ${escapeHtml(winner?.name || '胜者')} 获得 ${winner?.score || 10} 分</div>
      ${state.hostId === you.playerId
    ? '<button class="primary-button" style="margin-top:7px" data-action="restart-game"><span>再来一局</span><span class="button-arrow">↻</span></button>'
    : ''}`;
  } else if (state.phase === 'setup') {
    mainContent = myTurn
      ? `<div class="waiting-card">在棋盘上点击发光的${state.setupRoad ? '道路位置' : '城镇位置'}</div>`
      : `<div class="waiting-card">等待 ${escapeHtml(current?.name || '玩家')} 完成初始布局</div>`;
  } else if (state.phase === 'discard') {
    mainContent = state.me.discardNeeded > 0
      ? `<button class="primary-button" data-action="discard-modal"><span>需要弃掉 ${state.me.discardNeeded} 张牌</span><span class="button-arrow">→</span></button>`
      : '<div class="waiting-card">你已经完成弃牌，正在等其他玩家…</div>';
  } else if (state.phase === 'robber') {
    mainContent = myTurn
      ? '<div class="waiting-card">点击任意一块非当前地形，移动强盗</div>'
      : `<div class="waiting-card">等待 ${escapeHtml(current?.name || '玩家')} 移动强盗</div>`;
  } else if (state.phase === 'steal') {
    if (!myTurn) {
      mainContent = `<div class="waiting-card">等待 ${escapeHtml(current?.name || '玩家')} 偷取资源</div>`;
    } else {
      mainContent = `
        <div class="waiting-card">
          <strong>选择一名相邻玩家</strong>
          <div class="secondary-row">
            ${state.robberEligible.map((id) => {
    const target = state.players.find((player) => player.id === id);
    return target ? `<button class="secondary-button" data-action="steal" data-target="${id}">从 ${escapeHtml(target.name)} 偷取</button>` : '';
  }).join('')}
          </div>
        </div>`;
    }
  } else if (state.phase === 'preRoll') {
    mainContent = myTurn
      ? `<div class="action-main"><button class="primary-button" data-action="roll"><span>掷骰子</span><span class="button-arrow">⚄</span></button></div>`
      : `<div class="waiting-card">等待 ${escapeHtml(current?.name || '玩家')} 掷骰子</div>`;
    gridDisabled = !myTurn || state.freeRoads <= 0;
  } else if (state.phase === 'action') {
    if (myTurn) {
      mainContent = `
        <div class="action-main">
          <button class="primary-button" data-action="buy-dev"><span>购买发展卡</span><span class="button-arrow">+</span></button>
          <button class="secondary-button" data-action="end-turn">结束回合</button>
        </div>`;
      gridDisabled = false;
    } else {
      mainContent = incomingTrade
        ? ''
        : `<div class="waiting-card">等待 ${escapeHtml(current?.name || '玩家')} 行动</div>`;
    }
  }

  const offer = state.tradeOffer;
  const offerFrom = offer && state.players.find((player) => player.id === offer.fromPlayerId);
  const tradeHtml = offer && offer.fromPlayerId !== you.playerId ? `
    <div class="trade-incoming">
      <strong>${escapeHtml(offerFrom?.name || '玩家')} 提议交易</strong><br>
      给：${formatAmounts(offer.give)}<br>
      想换：${formatAmounts(offer.want)}
      <div class="secondary-row">
        <button data-action="accept-trade" data-offer="${offer.id}">接受交易</button>
        ${myTurn ? `<button data-action="cancel-trade" data-offer="${offer.id}">取消</button>` : ''}
      </div>
    </div>` : '';
  const ownOffer = offer && offer.fromPlayerId === you.playerId ? `
    <div class="trade-incoming">
      你的交易等待回应：${formatAmounts(offer.give)} → ${formatAmounts(offer.want)}
      <button data-action="cancel-trade" data-offer="${offer.id}">取消交易</button>
    </div>` : '';

  const showGrid = state.phase !== 'ended' && state.phase !== 'setup'
    && state.phase !== 'robber' && state.phase !== 'discard' && state.phase !== 'steal';
  const canFreeRoad = state.freeRoads > 0 && myTurn;
  const roadMode = uiMode === 'road';
  const settlementMode = uiMode === 'settlement';
  const cityMode = uiMode === 'city';

  $('#action-panel').innerHTML = `
    <div class="panel-title">
      <strong>行动营地</strong>
      <span>${state.freeRoads > 0 ? `免费道路 ${state.freeRoads}` : state.devPlayed ? '本回合已用发展卡' : phaseLabel(state.phase)}</span>
    </div>
    ${tradeHtml}
    ${ownOffer}
    ${mainContent}
    ${showGrid && gridDisabled
    ? `<div class="action-grid" aria-disabled="true">
          ${['road', 'settlement', 'city', 'dev'].map((mode) => actionButton(mode, true)).join('')}
        </div>`
    : ''}
    ${showGrid && !gridDisabled ? `
      <div class="action-grid">
        <button class="action-button ${roadMode ? 'selected' : ''}" data-action="mode" data-mode="road">
          <span>⌁</span><span>道路</span>
        </button>
        <button class="action-button ${settlementMode ? 'selected' : ''}" data-action="mode" data-mode="settlement">
          <span>⌂</span><span>城镇</span>
        </button>
        <button class="action-button ${cityMode ? 'selected' : ''}" data-action="mode" data-mode="city">
          <span>♜</span><span>城市</span>
        </button>
        <button class="action-button" data-action="buy-dev">
          <span>▣</span><span>发展卡</span>
        </button>
      </div>
      <div class="secondary-row">
        <button class="secondary-button" data-action="bank-trade">银行兑换</button>
        <button class="secondary-button" data-action="player-trade">发起交易</button>
      </div>` : ''}
    ${canFreeRoad && !roadMode ? '<button class="text-button" style="width:100%;margin-top:6px" data-action="mode" data-mode="road">放置免费道路（剩余 '+state.freeRoads+'）</button>' : ''}
    ${state.me.devCards.length ? `
      <div class="dev-strip">
        ${state.me.devCards.map((card) => {
    const info = DEV_INFO[card.type];
    const locked = card.boughtTurn === state.turnSerial || state.devPlayed;
    return `<button class="dev-card ${locked ? 'locked' : ''}" data-action="play-dev" data-card="${card.id}" title="${escapeHtml(info.description)}">
            <span>${info.icon}</span><span>${info.name}</span>
          </button>`;
  }).join('')}
      </div>` : (myTurn ? '<div class="dev-empty">还没有发展卡</div>' : '')}
  `;
}

function actionButton(mode, disabled) {
  const labels = {
    road: ['⌁', '道路'],
    settlement: ['⌂', '城镇'],
    city: ['♜', '城市'],
    dev: ['▣', '发展卡'],
  };
  return `<button class="action-button" ${disabled ? 'disabled' : ''}><span>${labels[mode][0]}</span><span>${labels[mode][1]}</span></button>`;
}

function phaseLabel(phase) {
  return {
    preRoll: '准备掷骰',
    action: '行动阶段',
    setup: '初始布局',
    discard: '强盗弃牌',
    robber: '移动强盗',
    steal: '选择目标',
    ended: '游戏结束',
  }[phase] || '';
}

function formatAmounts(amounts) {
  const parts = RESOURCES
    .filter((resource) => amounts?.[resource])
    .map((resource) => `${RESOURCE_INFO[resource].icon} ${RESOURCE_INFO[resource].name}×${amounts[resource]}`);
  return parts.length ? parts.join('、') : '无';
}

function renderSocial() {
  document.querySelectorAll('.social-tab').forEach((button) => {
    button.classList.toggle('active', button.dataset.social === socialTab);
  });
  if (socialTab === 'chat') {
    $('#social-content').innerHTML = state.chat.length
      ? state.chat.map((message) => `
        <div class="chat-message">
          <b style="color:${escapeHtml(message.color)}">${escapeHtml(message.name)}</b>${escapeHtml(message.text)}
        </div>`).join('')
      : '<div class="dev-empty">在营火旁打个招呼吧</div>';
  } else {
    $('#social-content').innerHTML = state.log.length
      ? state.log.slice(-60).map((item) => `
        <div class="log-item" data-tone="${escapeHtml(item.tone)}">${escapeHtml(item.message)}</div>
      `).join('')
      : '<div class="dev-empty">岛屿还没有留下记录</div>';
  }
  const content = $('#social-content');
  content.scrollTop = content.scrollHeight;
}

function renderBoard() {
  const board = state.board;
  if (!board) {
    $('#board').innerHTML = '';
    return;
  }
  const myTurn = state.current === you.playerId;
  const targetMode = state.phase === 'setup'
    ? (state.setupRoad ? 'setupRoad' : 'setupSettlement')
    : state.phase === 'robber'
      ? 'robber'
      : uiMode;
  const legal = state.legal;
  const playerColors = Object.fromEntries(state.players.map((player) => [player.id, player.color]));
  const portMarkup = board.ports.map((port) => renderPort(port, board)).join('');
  const sharedHarborPorts = board.ports.filter(
    (port, index, ports) => ports.findIndex((candidate) => candidate.harborId === port.harborId) === index,
  );
  const portSignMarkup = sharedHarborPorts.map((port) => renderPortSign(port, board)).join('');
  const coastMarkup = Object.values(board.edges)
    .filter((edge) => edge.tiles.length === 1)
    .map((edge) => {
      const a = board.vertices[edge.a];
      const b = board.vertices[edge.b];
      return `
        <line class="coast-shadow" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"></line>
        <line class="coast-sand" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"></line>`;
    }).join('');
  const roadMarkup = Object.entries(state.roads).map(([edgeId, owner]) => {
    const edge = board.edges[edgeId];
    const a = board.vertices[edge.a];
    const b = board.vertices[edge.b];
    const color = playerColors[owner] || '#fff';
    const sideColor = shadeColor(color, 0.62);
    return `
      <g class="road-piece" data-edge-id="${edgeId}">
        <line class="road-shadow" x1="${a.x + 1}" y1="${a.y + 4}" x2="${b.x + 1}" y2="${b.y + 4}"></line>
        <line class="road-side" x1="${a.x}" y1="${a.y + 2}" x2="${b.x}" y2="${b.y + 2}" stroke="${escapeHtml(sideColor)}"></line>
        <line class="road-top" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${escapeHtml(color)}"></line>
        <line class="road-highlight" x1="${a.x}" y1="${a.y - 1.2}" x2="${b.x}" y2="${b.y - 1.2}"></line>
      </g>`;
  }).join('');
  const buildingMarkup = Object.entries(state.buildings).map(([vertexId, building]) => {
    const vertex = board.vertices[vertexId];
    return renderBuilding(vertex, building, playerColors[building.playerId]);
  }).join('');
  const robberTile = board.hexes.find((tile) => tile.id === board.robberHex);
  const robberMarkup = robberTile ? renderRobber(robberTile) : '';

  let legalMarkup = '';
  if (myTurn && targetMode && targetMode !== 'robber') {
    const vertexIds = targetMode === 'city'
      ? legal.cities
      : (targetMode === 'settlement' || targetMode === 'setupSettlement')
        ? legal.vertices
        : [];
    for (const vertexId of vertexIds) {
      const vertex = board.vertices[vertexId];
      if (!vertex) continue;
      legalMarkup += `
        <g class="legal-target" data-vertex="${vertexId}">
          <circle class="legal-ring" cx="${vertex.x}" cy="${vertex.y}" r="16"></circle>
          <circle class="legal-fill" cx="${vertex.x}" cy="${vertex.y}" r="8"></circle>
        </g>`;
    }
    if (targetMode === 'road' || targetMode === 'setupRoad') {
      for (const edgeId of legal.edges) {
        const edge = board.edges[edgeId];
        const a = board.vertices[edge.a];
        const b = board.vertices[edge.b];
        legalMarkup += `
          <g class="legal-edge" data-edge="${edgeId}">
            <line class="edge-glow" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"></line>
            <line class="edge-line" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"></line>
          </g>`;
      }
    }
  }
  if (myTurn && targetMode === 'robber') {
    for (const hexId of legal.robberHexes) {
      const tile = board.hexes.find((candidate) => candidate.id === hexId);
      if (!tile) continue;
      legalMarkup += `<polygon class="robber-target" data-hex="${hexId}" points="${tile.points.map((point) => point.join(',')).join(' ')}"></polygon>`;
    }
  }

  $('#board').innerHTML = `
    <svg viewBox="120 30 760 760" role="img" aria-label="卡坦岛游戏地图">
      <defs>
        <radialGradient id="oceanGradient" cx="42%" cy="36%" r="72%">
          <stop offset="0%" stop-color="#397e8b"/>
          <stop offset="52%" stop-color="#236775"/>
          <stop offset="100%" stop-color="#123f4c"/>
        </radialGradient>
        <radialGradient id="oceanShimmer" cx="35%" cy="28%" r="70%">
          <stop offset="0%" stop-color="#a3d9d3" stop-opacity=".32"/>
          <stop offset="48%" stop-color="#6cb7bd" stop-opacity=".08"/>
          <stop offset="100%" stop-color="#071f2a" stop-opacity=".15"/>
        </radialGradient>
        <pattern id="wavePattern" width="62" height="38" patternUnits="userSpaceOnUse">
          <path d="M-10 13 Q3 4 16 13 T42 13 T68 13" fill="none" stroke="#d8f0e7" stroke-opacity=".13" stroke-width="1.2"/>
          <path d="M8 31 Q21 22 34 31 T60 31" fill="none" stroke="#d8f0e7" stroke-opacity=".08" stroke-width="1"/>
        </pattern>
        <linearGradient id="woodGradient" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#71a874"/><stop offset="100%" stop-color="#39785a"/>
        </linearGradient>
        <linearGradient id="brickGradient" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#d98566"/><stop offset="100%" stop-color="#b55c49"/>
        </linearGradient>
        <linearGradient id="sheepGradient" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#b8cf8b"/><stop offset="100%" stop-color="#789f62"/>
        </linearGradient>
        <linearGradient id="wheatGradient" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#e7ca79"/><stop offset="100%" stop-color="#cba44a"/>
        </linearGradient>
        <linearGradient id="oreGradient" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#9aa4ab"/><stop offset="100%" stop-color="#626e78"/>
        </linearGradient>
        <linearGradient id="desertGradient" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#ead8ae"/><stop offset="100%" stop-color="#cbb27b"/>
        </linearGradient>
        <filter id="softShadow" x="-30%" y="-30%" width="160%" height="160%">
          <feDropShadow dx="0" dy="3" stdDeviation="3" flood-color="#18352e" flood-opacity=".28"/>
        </filter>
        ${board.hexes.map((tile) => `
          <clipPath id="terrain-clip-${tile.id}">
            <polygon points="${tile.points.map((point) => point.join(',')).join(' ')}"></polygon>
          </clipPath>`).join('')}
      </defs>
      ${renderOcean()}
      <g class="coastline">${coastMarkup}</g>
      <g class="ports">${portMarkup}</g>
      <g class="tiles">
        ${board.hexes.map(renderHex).join('')}
      </g>
      <g class="roads">${roadMarkup}</g>
      <g class="buildings">${buildingMarkup}</g>
      <g class="port-signs">${portSignMarkup}</g>
      <g class="robber">${robberMarkup}</g>
      <g class="legal">${legalMarkup}</g>
    </svg>`;
  fitBoardToStage();
  applyBoardTransform();
  renderBoardHint(targetMode, myTurn);
}

function fitBoardToStage() {
  const stage = $('#board-stage');
  const board = $('#board');
  if (!stage || !board) return;
  const rect = stage.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const size = Math.max(180, Math.floor(Math.min(rect.width, rect.height, 860)));
  board.style.width = `${size}px`;
  board.style.height = `${size}px`;
}

function clampMapPosition() {
  const stage = $('#board-stage');
  if (!stage) return;
  const maxX = Math.max(0, (mapView.scale - 1) * stage.clientWidth * 0.55);
  const maxY = Math.max(0, (mapView.scale - 1) * stage.clientHeight * 0.55);
  mapView.x = Math.max(-maxX, Math.min(maxX, mapView.x));
  mapView.y = Math.max(-maxY, Math.min(maxY, mapView.y));
}

function applyBoardTransform() {
  const svg = $('#board svg');
  if (!svg) return;
  clampMapPosition();
  const baseSize = 760;
  const viewSize = baseSize / mapView.scale;
  const centerX = 500;
  const centerY = 410;
  const width = Math.max(1, svg.clientWidth);
  const height = Math.max(1, svg.clientHeight);
  const offsetX = mapView.x * (viewSize / width);
  const offsetY = mapView.y * (viewSize / height);
  const viewX = centerX - viewSize / 2 - offsetX;
  const viewY = centerY - viewSize / 2 - offsetY;
  svg.style.transform = 'none';
  svg.setAttribute('viewBox', `${viewX} ${viewY} ${viewSize} ${viewSize}`);
  const level = $('#zoom-level');
  if (level) level.textContent = `${Math.round(mapView.scale * 100)}%`;
}

function setMapZoom(nextScale, anchorX = 0, anchorY = 0) {
  const previous = mapView.scale;
  const next = Math.max(0.8, Math.min(3, nextScale));
  if (Math.abs(previous - next) < 0.001) return;
  const ratio = next / previous;
  mapView.x = anchorX - (anchorX - mapView.x) * ratio;
  mapView.y = anchorY - (anchorY - mapView.y) * ratio;
  mapView.scale = next;
  applyBoardTransform();
}

function resetMapView() {
  mapView.scale = 1;
  mapView.x = 0;
  mapView.y = 0;
  applyBoardTransform();
}

function setupMapInteraction() {
  const stage = $('#board-stage');
  stage.addEventListener('wheel', (event) => {
    if (event.target.closest('.map-controls') || !state?.started) return;
    event.preventDefault();
    const rect = stage.getBoundingClientRect();
    const anchorX = event.clientX - rect.left - rect.width / 2;
    const anchorY = event.clientY - rect.top - rect.height / 2;
    const factor = event.deltaY < 0 ? 1.12 : 0.89;
    setMapZoom(mapView.scale * factor, anchorX, anchorY);
  }, { passive: false });

  stage.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest('.map-controls') || !state?.started) return;
    mapDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: mapView.x,
      originY: mapView.y,
      moved: false,
    };
    stage.classList.add('is-dragging');
  });

  window.addEventListener('pointermove', (event) => {
    if (!mapDrag || event.pointerId !== mapDrag.pointerId) return;
    const dx = event.clientX - mapDrag.startX;
    const dy = event.clientY - mapDrag.startY;
    if (Math.abs(dx) + Math.abs(dy) > 4) mapDrag.moved = true;
    if (!mapDrag.moved) return;
    mapView.x = mapDrag.originX + dx;
    mapView.y = mapDrag.originY + dy;
    applyBoardTransform();
  });

  const endDrag = (event) => {
    if (!mapDrag || event.pointerId !== mapDrag.pointerId) return;
    if (mapDrag.moved) {
      suppressBoardClick = true;
      setTimeout(() => { suppressBoardClick = false; }, 0);
    }
    mapDrag = null;
    stage.classList.remove('is-dragging');
  };
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
  stage.addEventListener('dblclick', (event) => {
    if (!event.target.closest('.map-controls')) resetMapView();
  });

  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-map-action]');
    if (!button) return;
    event.stopPropagation();
    if (button.dataset.mapAction === 'zoom-in') setMapZoom(mapView.scale + 0.2);
    if (button.dataset.mapAction === 'zoom-out') setMapZoom(mapView.scale - 0.2);
    if (button.dataset.mapAction === 'reset') resetMapView();
  });
}

function renderOcean() {
  const currentLines = [
    'M174 407 C181 300 263 177 391 116',
    'M220 641 C306 711 411 740 515 742',
    'M824 438 C810 531 748 624 670 691',
    'M744 111 C800 149 825 204 838 271',
  ];
  const bubbles = [
    [189, 258, 2.2], [211, 298, 1.4], [178, 506, 1.8], [226, 582, 2.4],
    [307, 719, 1.5], [412, 733, 1.8], [578, 736, 1.4], [690, 696, 2.2],
    [786, 630, 1.5], [823, 515, 1.8], [810, 303, 1.5], [758, 153, 1.8],
    [624, 83, 1.4], [346, 82, 1.8], [238, 143, 1.5],
  ];
  const oceanShape = '500,32 878,248 878,572 500,788 122,572 122,248';
  const oceanInner = '500,52 857,255 857,565 500,768 143,565 143,255';
  return `
    <g class="ocean-decoration" aria-hidden="true">
      <polygon class="ocean-base" points="${oceanShape}"></polygon>
      <polygon class="ocean-texture" points="${oceanInner}"></polygon>
      <polygon class="ocean-shimmer" points="${oceanInner}"></polygon>
      <polygon class="ocean-rim-outer" points="${oceanShape}"></polygon>
      <polygon class="ocean-rim-inner" points="${oceanInner}"></polygon>
      <g class="ocean-currents">
        ${currentLines.map((path) => `<path d="${path}"></path>`).join('')}
      </g>
      <g class="ocean-foam">
        <path d="M206 344 Q222 337 238 344 T270 344"></path>
        <path d="M705 190 Q721 183 737 190 T769 190"></path>
        <path d="M704 646 Q720 639 736 646 T768 646"></path>
        <path d="M260 682 Q276 675 292 682 T324 682"></path>
      </g>
      <g class="ocean-bubbles">
        ${bubbles.map(([cx, cy, radius]) => `<circle cx="${cx}" cy="${cy}" r="${radius}"></circle>`).join('')}
      </g>
    </g>`;
}

function renderTerrainArt(tile) {
  return `
    <g transform="translate(${tile.x} ${tile.y})" class="terrain-photo terrain-photo-${tile.type}">
      <image href="${TERRAIN_IMAGES[tile.type]}" x="-59" y="-68" width="118" height="136" preserveAspectRatio="xMidYMid slice"></image>
    </g>`;
}

function renderTree(x, y, scale, tilt = 0, tone = 0) {
  return `
    <g class="tree tree-tone-${tone % 3}" transform="translate(${x} ${y}) scale(${scale}) rotate(${tilt})">
      <path class="tree-trunk" d="M-1.7 12 L-1 2 L1 2 L2.2 12 Z"></path>
      <circle class="tree-leaf" cx="-5" cy="1" r="7.5"></circle>
      <circle class="tree-leaf" cx="4.5" cy="-1" r="8"></circle>
      <circle class="tree-leaf" cx="0" cy="-6" r="7"></circle>
      <circle class="tree-light" cx="-2" cy="-7" r="2.5"></circle>
    </g>`;
}

function renderWoodArt(lean) {
  return `
    <path class="forest-floor" d="M-61 -31 C-49 -47 -25 -49 -9 -44 L-3 -16 L19 -13 L45 -34 C58 -16 66 12 58 44 C40 59 19 67 0 68 C-25 66 -49 57 -63 42 Z"></path>
    ${renderTree(-38 + lean, -30, 0.82, -5, 0)}
    ${renderTree(-15, -35, 1.02, 3, 1)}
    ${renderTree(13 + lean, -30, 0.87, -3, 2)}
    ${renderTree(38, -25, 0.76, 5, 0)}
    ${renderTree(-39, 24, 0.72, 3, 1)}
    ${renderTree(-16 - lean, 30, 0.91, -5, 2)}
    ${renderTree(13, 27, 0.8, 2, 0)}
    ${renderTree(37, 22, 0.75, -4, 1)}
    <path class="forest-shrub" d="M-53 3 C-45 -2 -38 4 -32 2 M43 44 C51 38 58 41 61 47 M-47 -3 C-40 1 -35 -4 -29 0"></path>`;
}

function renderBrickArt(seed) {
  return `
    <g class="brick-hills">
      <path class="hill-back" d="M-64 35 C-56 -5 -43 -2 -36 -19 C-24 0 -15 -11 -8 -31 C4 -8 14 -5 22 -23 C33 1 44 -5 55 -21 C61 3 70 14 66 43 C48 60 20 67 -3 67 C-28 66 -50 55 -64 35 Z"></path>
      <path class="hill-front" d="M-61 46 C-43 8 -22 17 -6 -4 C11 18 25 9 38 31 C50 13 61 30 67 48 C47 63 20 69 -4 67 C-27 66 -47 59 -61 46 Z"></path>
      <path class="hill-ridge" d="M-51 29 C-38 22 -27 28 -16 19 M9 19 C20 13 30 23 41 17 M-36 51 C-23 44 -12 52 1 45"></path>
      <path class="clay-crack" d="M-20 31 L-15 41 L-7 43 M31 37 L25 45 L29 54 M-45 12 L-39 20 L-41 27"></path>
      <g class="brick-stack" transform="translate(${seed % 2 ? 29 : -35} -45)">
        <path d="M-12 -5 H-1 V2 H-12 Z M1 -5 H12 V2 H1 Z M-6 4 H5 V11 H-6 Z"></path>
      </g>
    </g>`;
}

function renderSheep(x, y, scale, flip = 1) {
  return `
    <g class="sheep-art" transform="translate(${x} ${y}) scale(${scale * flip} ${scale})">
      <path class="sheep-legs" d="M-8 9 L-8 16 M0 9 L0 16 M8 9 L8 16"></path>
      <circle class="sheep-wool" cx="-9" cy="0" r="7"></circle>
      <circle class="sheep-wool" cx="-2" cy="-5" r="8"></circle>
      <circle class="sheep-wool" cx="6" cy="-1" r="7"></circle>
      <rect class="sheep-wool-border" x="-11" y="-3" width="20" height="12" rx="6"></rect>
      <path class="sheep-face" d="M7 -4 C12 -8 17 -5 17 0 C17 4 12 5 7 2 Z"></path>
      <circle class="sheep-eye" cx="15" cy="-2" r="1"></circle>
    </g>`;
}

function renderSheepArt(lean, seed) {
  return `
    <g class="pasture-art">
      <path class="pasture-track" d="M-55 46 C-35 29 -8 33 12 19 C29 7 43 14 59 3 M-60 -11 C-42 -7 -24 -18 -5 -12 C16 -4 32 -13 60 -27"></path>
      ${renderSheep(-33 + lean, -27, 0.82, 1)}
      ${renderSheep(22, -25, 0.76, -1)}
      ${renderSheep(-20, 30, 0.86, -1)}
      ${renderSheep(39, 32, 0.74, 1)}
      <g class="grass-tufts">
        <path d="M-52 4 L-49 -3 M-49 5 L-45 -1 M45 -1 L48 -8 M48 1 L52 -5 M2 47 L5 40 M6 47 L9 42"></path>
      </g>
      <circle class="pasture-flower" cx="${-43 + (seed % 4)}" cy="-8" r="1.4"></circle>
      <circle class="pasture-flower" cx="15" cy="41" r="1.5"></circle>
      <circle class="pasture-flower" cx="50" cy="18" r="1.2"></circle>
    </g>`;
}

function renderWheatStalk(x, y, scale, tilt = 0) {
  return `
    <g class="wheat-stalk" transform="translate(${x} ${y}) scale(${scale}) rotate(${tilt})">
      <path class="wheat-stem" d="M0 13 L0 -12"></path>
      <path class="wheat-grain" d="M0 -10 C-6 -11 -8 -16 -7 -18 C-2 -17 0 -14 0 -10 Z"></path>
      <path class="wheat-grain" d="M0 -4 C6 -5 8 -10 7 -12 C2 -11 0 -8 0 -4 Z"></path>
      <path class="wheat-grain" d="M0 2 C-6 1 -8 -4 -7 -6 C-2 -5 0 -2 0 2 Z"></path>
      <path class="wheat-grain" d="M0 8 C6 7 8 2 7 0 C2 1 0 4 0 8 Z"></path>
    </g>`;
}

function renderWheatArt(lean) {
  return `
    <g class="wheat-field">
      <path class="wheat-row" d="M-62 34 C-43 18 -17 29 3 13 C24 0 43 14 64 1"></path>
      <path class="wheat-row second" d="M-65 49 C-39 32 -16 47 6 30 C28 16 47 31 67 16"></path>
      ${renderWheatStalk(-43, -27, 0.95, -7 + lean)}
      ${renderWheatStalk(-21, -34, 0.85, 4)}
      ${renderWheatStalk(3, -29, 0.9, -3)}
      ${renderWheatStalk(28, -33, 0.82, 7)}
      ${renderWheatStalk(46, -23, 0.78, -6)}
      ${renderWheatStalk(-38, 22, 0.88, 5 - lean)}
      ${renderWheatStalk(-12, 30, 0.9, -4)}
      ${renderWheatStalk(15, 25, 0.82, 5)}
      ${renderWheatStalk(37, 30, 0.88, -5)}
    </g>`;
}

function renderMountain(x, y, scale, variant = 0) {
  return `
    <g class="mountain mountain-${variant % 3}" transform="translate(${x} ${y}) scale(${scale})">
      <path class="mountain-shadow" d="M-20 18 L0 -24 L22 18 Z"></path>
      <path class="mountain-rock" d="M-18 16 L-2 -22 L7 -7 L12 -13 L23 16 Z"></path>
      <path class="mountain-snow" d="M-9 -10 L-2 -22 L6 -9 L2 -12 L0 -7 L-4 -11 Z"></path>
      <path class="mountain-crease" d="M0 -7 L-2 11 L-7 16 M7 13 L4 1"></path>
    </g>`;
}

function renderOreArt(lean) {
  return `
    <g class="ore-ridge">
      <path class="ore-ground" d="M-65 55 L-46 15 L-30 30 L-8 -24 L14 13 L30 -16 L49 20 L66 55 Z"></path>
      ${renderMountain(-33 + lean, -25, 0.9, 0)}
      ${renderMountain(16, -30, 1.08, 1)}
      ${renderMountain(-5, 26, 1.05, 2)}
      ${renderMountain(38, 24, 0.82, 0)}
      <g class="ore-crystals">
        <path d="M-45 40 L-42 33 L-39 42 Z M46 12 L50 5 L53 14 Z"></path>
      </g>
    </g>`;
}

function renderDesertArt(seed) {
  return `
    <g class="desert-scene">
      <circle class="desert-sun" cx="${31 + (seed % 4)}" cy="-34" r="8"></circle>
      <path class="dune dune-back" d="M-64 18 C-43 -10 -21 8 -2 -5 C18 -20 40 -5 64 12 L64 62 L-64 62 Z"></path>
      <path class="dune dune-front" d="M-65 41 C-42 19 -20 36 2 20 C25 5 47 24 65 32 L65 62 L-65 62 Z"></path>
      <path class="dune-ridge" d="M-51 37 C-36 28 -27 35 -14 25 M9 49 C22 37 36 46 48 37"></path>
      <g class="desert-tuft">
        <path d="M-42 -14 L-39 -21 M-39 -13 L-35 -18 M43 35 L46 28 M46 36 L50 31"></path>
      </g>
    </g>`;
}

function renderHex(tile) {
  const terrain = TERRAIN_INFO[tile.type];
  const points = tile.points.map((point) => point.join(',')).join(' ');
  const hot = tile.token === 6 || tile.token === 8;
  const pipCount = {
    2: 1, 12: 1, 3: 2, 11: 2, 4: 3, 10: 3, 5: 4, 9: 4, 6: 5, 8: 5,
  }[tile.token] || 0;
  const pips = tile.token
    ? Array.from({ length: pipCount }, (_, index) => `
      <circle class="token-pips" cx="${tile.x + (index - (pipCount - 1) / 2) * 4}" cy="${tile.y + 14}" r="1.35"></circle>
    `).join('')
    : '';
  return `
    <g class="tile-group" data-hex-id="${tile.id}">
      <title>${escapeHtml(terrain.terrain)} · ${tile.token ? `骰点 ${tile.token} · ` : ''}产出${escapeHtml(terrain.name)}</title>
      <polygon class="hex-tile hex-${tile.type}" points="${points}"></polygon>
      <g clip-path="url(#terrain-clip-${tile.id})">
        ${renderTerrainArt(tile)}
      </g>
      <polygon class="hex-inner" points="${points}" transform="translate(${tile.x} ${tile.y}) scale(.86) translate(${-tile.x} ${-tile.y})"></polygon>
      ${TERRAIN_IMAGES[tile.type] ? '' : renderTerrainSymbol(tile)}
      ${tile.token ? `
        <circle class="number-disc ${hot ? 'hot' : ''}" cx="${tile.x}" cy="${tile.y}" r="20"></circle>
        <text class="number-text ${hot ? 'hot' : ''}" x="${tile.x}" y="${tile.y + 1}">${tile.token}</text>
        ${pips}` : ''}
    </g>`;
}

function renderTerrainSymbol(tile) {
  const symbols = {
    wood: `
      <path class="terrain-symbol-fill" d="M0 -15 L-10 -1 L-4 -1 L-13 10 L-2 10 L-2 15 L2 15 L2 10 L13 10 L4 -1 L10 -1 Z"></path>
      <path class="terrain-symbol-line" d="M0 -8 L0 5"></path>`,
    brick: `
      <g class="terrain-symbol-line">
        <rect class="terrain-symbol-fill" x="-13" y="-9" width="11" height="7" rx="1"></rect>
        <rect class="terrain-symbol-fill" x="2" y="-9" width="11" height="7" rx="1"></rect>
        <rect class="terrain-symbol-fill" x="-6" y="-1" width="12" height="7" rx="1"></rect>
        <rect class="terrain-symbol-fill" x="-14" y="7" width="11" height="7" rx="1"></rect>
        <rect class="terrain-symbol-fill" x="1" y="7" width="12" height="7" rx="1"></rect>
      </g>`,
    sheep: `
      <g class="terrain-symbol-line">
        <circle class="terrain-symbol-fill" cx="-8" cy="-1" r="6"></circle>
        <circle class="terrain-symbol-fill" cx="0" cy="-5" r="7"></circle>
        <circle class="terrain-symbol-fill" cx="8" cy="0" r="6"></circle>
        <rect class="terrain-symbol-fill" x="-9" y="-1" width="18" height="10" rx="5"></rect>
        <path class="terrain-symbol-accent" d="M8 -4 C12 -8 17 -7 18 -3 C18 1 14 3 10 2 Z"></path>
        <circle class="terrain-symbol-dark" cx="16" cy="-4" r="1"></circle>
        <path d="M-6 8 L-6 14 M6 8 L6 14"></path>
      </g>`,
    wheat: `
      <g class="terrain-symbol-line">
        <path d="M0 15 L0 -14"></path>
        <path d="M0 -7 C-9 -8 -11 -14 -10 -16 C-4 -16 0 -12 0 -7 Z"></path>
        <path d="M0 1 C9 0 11 -6 10 -8 C4 -8 0 -4 0 1 Z"></path>
        <path d="M0 9 C-9 8 -11 2 -10 0 C-4 0 0 4 0 9 Z"></path>
        <path d="M0 9 C9 8 11 2 10 0 C4 0 0 4 0 9 Z"></path>
      </g>`,
    ore: `
      <g class="terrain-symbol-line">
        <path class="terrain-symbol-fill" d="M-16 13 L-5 -11 L1 0 L7 -7 L17 13 Z"></path>
        <path class="terrain-symbol-accent" d="M-8 12 L-5 -4 L0 5 L4 12 Z"></path>
        <path class="terrain-symbol-dark" d="M4 12 L7 -1 L12 7 L16 13 Z"></path>
      </g>`,
    desert: `
      <g class="terrain-symbol-line">
        <circle class="terrain-symbol-accent" cx="-8" cy="-7" r="6"></circle>
        <path class="terrain-symbol-fill" d="M-17 11 C-9 1 -3 1 2 9 C5 3 11 2 17 11 Z"></path>
        <path d="M-14 15 C-7 10 0 10 6 15 C10 12 14 12 17 15"></path>
      </g>`,
  };
  return `
    <g class="terrain-marker terrain-marker-${tile.type}" transform="translate(${tile.x} ${tile.y - 43})" aria-hidden="true">
      ${symbols[tile.type]}
      <text class="terrain-name" x="0" y="29">${escapeHtml(TERRAIN_INFO[tile.type].name)}</text>
    </g>`;
}

function renderPort(port, board) {
  const vertex = board.vertices[port.vertex];
  const mx = vertex.x;
  const my = vertex.y;
  const edge = board.edges[port.edge];
  const ea = board.vertices[edge.a];
  const eb = board.vertices[edge.b];
  const centerX = (ea.x + eb.x) / 2;
  const centerY = (ea.y + eb.y) / 2;
  const edgeX = eb.x - ea.x;
  const edgeY = eb.y - ea.y;
  const edgeLength = Math.hypot(edgeX, edgeY) || 1;
  let nx = -edgeY / edgeLength;
  let ny = edgeX / edgeLength;
  if (nx * (centerX - 500) + ny * (centerY - 410) < 0) {
    nx = -nx;
    ny = -ny;
  }
  const tangentX = edgeX / edgeLength;
  const tangentY = edgeY / edgeLength;
  const towardPairX = port.side === 0 ? tangentX : -tangentX;
  const towardPairY = port.side === 0 ? tangentY : -tangentY;
  const inwardSign = Math.sign(nx * towardPairY - ny * towardPairX) || 1;
  const angle = Math.atan2(ny, nx) * 180 / Math.PI
    + inwardSign * 30
    + (port.rotation || 0);
  return `
    <g class="port-dock" data-port-id="${port.id}">
      <title>${escapeHtml(port.label)}</title>
      <g transform="translate(${mx} ${my}) rotate(${angle}) scale(.82)">
        <ellipse class="dock-shadow" cx="19" cy="3" rx="24" ry="7"></ellipse>
        <path class="dock-sand" d="M-4 -10 L13 -7 L19 -3 L17 4 L4 9 L-4 10 Z"></path>
        <path class="dock-support" d="M4 -6 L4 6 M12 -6 L12 6 M20 -6 L20 6 M28 -6 L28 6 M34 -5 L34 5"></path>
        <path class="dock-rail" d="M1 -6 L36 -6 M1 6 L36 6"></path>
        <path class="dock-planks" d="M3 -6 L3 6 M8 -6 L8 6 M13 -6 L13 6 M18 -6 L18 6 M23 -6 L23 6 M28 -6 L28 6 M33 -6 L33 6"></path>
        <path class="dock-end" d="M33 -8 L42 -6 L42 6 L33 8 Z"></path>
        <circle class="dock-post" cx="42" cy="-5" r="2.3"></circle>
        <circle class="dock-post" cx="42" cy="5" r="2.3"></circle>
      </g>
    </g>`;
}

function renderPortSign(port, board) {
  const harborPorts = board.ports.filter((candidate) => candidate.harborId === port.harborId);
  const endpoints = harborPorts.map((candidate) => board.vertices[candidate.vertex]);
  const edge = board.edges[port.edge];
  const ea = board.vertices[edge.a];
  const eb = board.vertices[edge.b];
  const centerX = (ea.x + eb.x) / 2;
  const centerY = (ea.y + eb.y) / 2;
  const edgeX = eb.x - ea.x;
  const edgeY = eb.y - ea.y;
  const edgeLength = Math.hypot(edgeX, edgeY) || 1;
  let nx = -edgeY / edgeLength;
  let ny = edgeX / edgeLength;
  if (nx * (centerX - 500) + ny * (centerY - 410) < 0) {
    nx = -nx;
    ny = -ny;
  }
  const centerVertexX = endpoints.reduce((sum, vertex) => sum + vertex.x, 0) / endpoints.length;
  const centerVertexY = endpoints.reduce((sum, vertex) => sum + vertex.y, 0) / endpoints.length;
  const labelX = centerVertexX + nx * 49 + (port.labelOffsetX || 0);
  const labelY = centerVertexY + ny * 49 + (port.labelOffsetY || 0);
  const ratio = port.kind === 'generic' ? '3:1' : '2:1';
  const resourceIcon = port.kind === 'generic' ? '◇' : RESOURCE_INFO[port.resource].icon;
  return `
    <g class="port-sign" data-port-id="${port.id}" transform="translate(${labelX} ${labelY})">
      <title>${escapeHtml(port.label)}</title>
      <rect x="-15" y="-10" width="30" height="20" rx="9"></rect>
      <text class="port-sign-icon" x="0" y="-3">${resourceIcon}</text>
      <text class="port-sign-ratio" x="0" y="6">${ratio}</text>
    </g>`;
}

function renderBuilding(vertex, building, color) {
  const dark = shadeColor(color, 0.66);
  const light = shadeColor(color, 1.18);
  const panel = shadeColor(color, 0.88);
  if (building.type === 'city') {
    return `
      <g class="building-piece city-piece" data-building-vertex="${vertex.id}" data-building-type="city" transform="translate(${vertex.x} ${vertex.y})" filter="url(#softShadow)">
        <circle class="building-spawn-ring" cx="0" cy="9" r="22"></circle>
        <ellipse class="building-ground-shadow" cx="3" cy="13" rx="25" ry="8"></ellipse>
        <path class="building-plinth-side" d="M-23 8 L-15 14 L16 14 L24 8 L16 17 L-15 17 Z"></path>
        <path class="building-plinth-top" d="M-23 8 L-16 3 L15 3 L24 8 L16 13 L-15 13 Z"></path>

        <g class="building-model">
          <path class="building-back-wall" fill="${escapeHtml(dark)}" d="M-21 5 L-21 -12 L-12 -18 L-4 -13 L-4 5 Z"></path>
          <path class="building-back-wall" fill="${escapeHtml(panel)}" d="M5 5 L5 -14 L13 -19 L22 -13 L22 5 Z"></path>
          <path class="building-back-wall" fill="${escapeHtml(dark)}" d="M-8 4 L-8 -20 L0 -27 L8 -20 L8 4 Z"></path>

          <path class="building-face" fill="${escapeHtml(panel)}" d="M-21 5 L-21 11 L-4 11 L-4 5 Z"></path>
          <path class="building-face" fill="${escapeHtml(color)}" d="M-4 5 L-4 11 L9 11 L9 5 Z"></path>
          <path class="building-face" fill="${escapeHtml(dark)}" d="M9 5 L9 11 L23 11 L23 5 Z"></path>

          <path class="building-roof" fill="${escapeHtml(light)}" d="M-24 -12 L-12 -19 L-3 -13 L-15 -6 Z"></path>
          <path class="building-roof side" fill="${escapeHtml(dark)}" d="M-15 -6 L-3 -13 L-3 -8 L-15 -1 Z"></path>
          <path class="building-roof" fill="${escapeHtml(light)}" d="M2 -14 L13 -20 L24 -13 L13 -6 Z"></path>
          <path class="building-roof side" fill="${escapeHtml(dark)}" d="M13 -6 L24 -13 L24 -8 L13 -1 Z"></path>
          <path class="building-roof" fill="${escapeHtml(light)}" d="M-10 -20 L0 -29 L10 -20 L0 -14 Z"></path>
          <path class="building-roof side" fill="${escapeHtml(dark)}" d="M0 -14 L10 -20 L8 -15 L0 -9 Z"></path>

          <path class="city-crenel" d="M-23 -15 L-19 -15 L-19 -19 L-15 -19 L-15 -15 L-12 -15 M2 -17 L6 -17 L6 -21 L10 -21 L10 -17 L14 -17"></path>
          <path class="building-edge" d="M-21 5 L-21 -12 L-12 -18 L-4 -13 L-4 11 M9 5 L9 -14 L13 -19 L22 -13 L22 11 M-8 4 L-8 -20 L0 -27 L8 -20 L8 11"></path>
          <path class="building-window" fill="#ffe9aa" d="M-17 -5 L-11 -8 L-11 -2 L-17 1 Z M-17 3 L-11 0 L-11 6 L-17 9 Z M12 -8 L17 -4 L17 2 L12 0 Z M17 1 L20 4 L20 9 L17 7 Z M-2 -14 L2 -17 L2 -10 L-2 -7 Z"></path>
          <path class="building-door" fill="#25413a" d="M-1 2 L3 0 L3 9 L-1 11 Z"></path>
        </g>
      </g>`;
  }
  return `
    <g class="building-piece settlement-piece" data-building-vertex="${vertex.id}" data-building-type="settlement" transform="translate(${vertex.x} ${vertex.y})" filter="url(#softShadow)">
      <circle class="building-spawn-ring" cx="0" cy="9" r="16"></circle>
      <ellipse class="building-ground-shadow" cx="2" cy="12" rx="18" ry="6"></ellipse>
      <path class="building-plinth-side" d="M-16 7 L-9 13 L10 13 L17 7 L9 16 L-9 16 Z"></path>
      <path class="building-plinth-top" d="M-16 7 L-9 3 L10 3 L17 7 L9 12 L-9 12 Z"></path>
      <g class="building-model">
        <path class="building-face" fill="${escapeHtml(dark)}" d="M-11 5 L-11 -5 L0 -12 L0 5 Z"></path>
        <path class="building-face" fill="${escapeHtml(color)}" d="M0 5 L0 -12 L11 -5 L11 5 Z"></path>
        <path class="building-side" fill="${escapeHtml(panel)}" d="M-11 5 L-6 8 L-6 -2 L-11 -5 Z"></path>
        <path class="building-roof" fill="${escapeHtml(light)}" d="M-14 -5 L0 -16 L0 -10 L-11 -1 Z"></path>
        <path class="building-roof side" fill="${escapeHtml(color)}" d="M0 -16 L14 -5 L11 -1 L0 -10 Z"></path>
        <path class="building-edge" d="M-11 5 L-11 -5 L0 -12 L0 5 L11 5 L11 -5 M-11 5 L0 12 L11 5"></path>
        <path class="building-window" fill="#ffe9aa" d="M-8 -2 L-4 -4 L-4 1 L-8 3 Z"></path>
        <path class="building-door" fill="#25413a" d="M5 1 L8 -1 L8 7 L5 9 Z"></path>
        <path class="building-chimney" d="M7 -10 L9 -11 L9 -15 L12 -14 L12 -7 L9 -9"></path>
      </g>
    </g>`;
}

function renderRobber(tile) {
  return `
    <g class="robber-piece" transform="translate(${tile.x} ${tile.y - 2})" filter="url(#softShadow)">
      <ellipse class="robber-shadow" cx="2" cy="20" rx="20" ry="6"></ellipse>
      <path class="robber-body" d="M-9 18 C-12 11 -10 6 -6 3 C-8 -1 -8 -5 -6 -10 C-3 -16 6 -16 9 -10 C11 -5 10 1 8 4 C13 8 14 13 12 19 Z"></path>
      <path class="robber-body" d="M-8 -12 C-12 -17 -7 -22 -2 -19 C2 -23 8 -20 8 -15 C13 -17 16 -11 11 -8 Z"></path>
      <circle class="robber-eye" cx="-2" cy="-7" r="1.5"></circle>
      <circle class="robber-eye" cx="4" cy="-7" r="1.5"></circle>
    </g>`;
}

function renderBoardHint(mode, myTurn) {
  let hint = '观察岛屿上的资源分布、骰点概率与港口位置';
  if (state.phase === 'setup' && myTurn) {
    hint = state.setupRoad ? '点击发光的道路位置，完成这次初始布局' : '点击发光落点，建立初始城镇';
  } else if (state.phase === 'robber') {
    hint = myTurn ? '点击一块没有强盗的地形，将强盗移过去' : '强盗正在逼近…';
  } else if (state.phase === 'action' && myTurn && mode === 'road') {
    hint = state.freeRoads > 0
      ? `点击发光道路免费建造 · 还可免费建造 ${state.freeRoads} 条`
      : '点击发光位置建造道路 · 消耗 1 木材 + 1 砖块';
  } else if (state.phase === 'action' && myTurn && mode === 'settlement') {
    hint = '点击发光位置建立城镇 · 消耗 木、砖、羊、麦各 1';
  } else if (state.phase === 'action' && myTurn && mode === 'city') {
    hint = '点击你的城镇升级为城市 · 消耗 2 小麦 + 3 矿石';
  } else if (state.phase === 'discard') {
    hint = state.me.discardNeeded > 0 ? '强盗来袭，你需要弃掉一半手牌' : '等待其他玩家弃牌…';
  } else if (state.phase === 'preRoll') {
    hint = myTurn ? '使用操作面板掷骰子，资源会按骰点自动产出' : '等待当前玩家掷骰子';
  } else if (state.phase === 'action') {
    hint = myTurn ? '选择建造项目，或在银行、玩家之间开展交易' : '观察岛上的道路与资源分布';
  }
  $('#board-hint').textContent = hint;
}

function handleBoardClick(event) {
  if (suppressBoardClick) return;
  if (!state?.started) return;
  const vertexTarget = event.target.closest('[data-vertex]');
  const edgeTarget = event.target.closest('[data-edge]');
  const hexTarget = event.target.closest('[data-hex]');
  const actionKey = vertexTarget
    ? `vertex:${vertexTarget.dataset.vertex}`
    : edgeTarget
      ? `edge:${edgeTarget.dataset.edge}`
      : hexTarget
        ? `hex:${hexTarget.dataset.hex}`
        : '';
  if (actionKey) {
    const now = Date.now();
    if (lastBoardAction.key === actionKey && now - lastBoardAction.at < 450) return;
    lastBoardAction = { key: actionKey, at: now };
  }
  if (vertexTarget) {
    if (state.phase === 'setup') sendAction('place_settlement', { vertex: vertexTarget.dataset.vertex });
    else if (uiMode === 'settlement') sendAction('build_settlement', { vertex: vertexTarget.dataset.vertex });
    else if (uiMode === 'city') sendAction('build_city', { vertex: vertexTarget.dataset.vertex });
    return;
  }
  if (edgeTarget) {
    if (state.phase === 'setup') sendAction('place_road', { edge: edgeTarget.dataset.edge });
    else sendAction('build_road', { edge: edgeTarget.dataset.edge });
    return;
  }
  if (hexTarget && state.phase === 'robber') {
    sendAction('move_robber', { hexId: hexTarget.dataset.hex });
  }
}

function resetTurnUi() {
  lastPhase = null;
  lastCurrent = null;
  uiMode = null;
}

function handleAutomaticPrompts() {
  if (!state?.started) return;
  if (state.current !== you.playerId) uiMode = null;
  if (state.phase !== 'discard' && activeModal?.type === 'discard') closeModal();
  if (state.phase !== 'steal' && activeModal?.type === 'steal') closeModal();

  if (lastPhase !== state.phase || lastCurrent !== state.current) {
    if (state.phase !== 'action' && state.phase !== 'preRoll' && !(state.freeRoads > 0)) {
      uiMode = null;
    }
  }
  if (state.freeRoads > 0 && state.current === you.playerId) uiMode = 'road';

  if (state.phase === 'discard' && state.me.discardNeeded > 0
      && !(activeModal?.type === 'discard' && activeModal.value === state.turnSerial)) {
    openDiscardModal();
  }
  if (state.phase === 'steal' && state.current === you.playerId
      && !(activeModal?.type === 'steal' && activeModal.value === state.turnSerial)) {
    openStealModal();
  }
  if (state.phase === 'ended' && state.winnerId && shownWinner !== state.winnerId) {
    shownWinner = state.winnerId;
    openWinnerModal();
  }
  lastPhase = state.phase;
  lastCurrent = state.current;
}

function openModal({ type = 'generic', value = null, title, subtitle = '', body = '', footer = '', wide = false, onOpen }) {
  activeModal = { type, value, title };
  $('#modal-root').innerHTML = `
    <div class="modal-backdrop" data-modal-backdrop>
      <section class="modal ${wide ? 'wide' : ''} ${type === 'admin-editor' ? 'admin-editor-modal' : ''}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
        <div class="modal-head">
          <div><h3>${escapeHtml(title)}</h3>${subtitle ? `<p>${subtitle}</p>` : ''}</div>
          <button class="modal-close" data-action="close-modal" aria-label="关闭">×</button>
        </div>
        <div class="modal-body">${body}</div>
        ${footer ? `<div class="modal-footer">${footer}</div>` : ''}
      </section>
    </div>`;
  onOpen?.();
}

function closeModal() {
  if (activeModal?.type === 'admin-editor') {
    adminEditorOpen = false;
    selectedAdminPortId = null;
  }
  activeModal = null;
  $('#modal-root').innerHTML = '';
}

function safePauseModal() {
  if (activeModal && !['discard', 'steal'].includes(activeModal.type)) {
    activeModal = null;
    $('#modal-root').innerHTML = '';
  }
}

function toast(message, error = false) {
  const item = document.createElement('div');
  item.className = `toast ${error ? 'error' : ''}`;
  item.textContent = message;
  $('#toast-root').appendChild(item);
  setTimeout(() => item.remove(), 2800);
}

function copyInvite() {
  const url = `${location.origin}${location.pathname}?room=${state.code}`;
  navigator.clipboard?.writeText(url).then(
    () => toast('邀请链接已复制'),
    () => toast(`邀请码：${state.code}`),
  );
}

function openConfirm(title, subtitle, confirmText, onConfirm) {
  openModal({
    title,
    subtitle,
    body: '',
    footer: `
      <button class="cancel" data-action="close-modal">取消</button>
      <button class="confirm" id="confirm-modal-button">${escapeHtml(confirmText)}</button>`,
    onOpen: () => {
      $('#confirm-modal-button').addEventListener('click', () => {
        closeModal();
        onConfirm();
      });
    },
  });
}

function openRules() {
  openModal({
    title: '开拓者手册',
    subtitle: '快速掌握这座岛屿的生存法则',
    wide: true,
    body: `
      <div class="rules-content">
        <h4>01 · 你的目标</h4>
        <p>率先获得 <b>10 个胜利点</b>。每座城镇 1 分，城市 2 分；最长道路和最大军队各额外提供 2 分。</p>
        <h4>02 · 每回合</h4>
        <p>掷两枚骰子 → 按骰点获得资源 → 建造、购买发展卡或交易 → 结束回合。城镇产出 1 张资源，城市产出 2 张。</p>
        <h4>03 · 强盗与 7 点</h4>
        <p>掷出 7 点时，手牌超过 7 张的玩家弃掉一半；当前玩家移动强盗，并可从相邻玩家手中随机偷取 1 张资源。</p>
        <h4>04 · 建造费用</h4>
        <p>道路：1 木 + 1 砖 · 城镇：木、砖、羊、麦各 1 · 城市：2 麦 + 3 矿 · 发展卡：羊、麦、矿各 1。</p>
        <h4>05 · 交易</h4>
        <p>通常可按 4:1 与银行兑换。拥有 3:1 通用港后可用任意资源兑换；资源港可 2:1 兑换指定资源。也可以向任意玩家发起交易。</p>
        <h4>06 · 发展卡</h4>
        <p>骑士移动强盗并累计军队；道路建设免费修 2 条路；丰收之年领取 2 张资源；垄断夺取所有人的一种资源；胜利点自动计分。</p>
      </div>`,
  });
}

function openBankTrade() {
  let draft = { give: 'wood', get: 'wheat' };
  const renderTrade = () => {
    const ratio = state.me.tradeRatios[draft.give];
    const canTrade = state.me.resources[draft.give] >= ratio
      && state.bank[draft.get] > 0
      && draft.give !== draft.get;
    openModal({
      title: '与银行兑换',
      subtitle: '港口会显著改善你的兑换率，占领港口旁落点后自动生效。',
      body: `
        <strong style="font-size:10px;color:#53736c">支付</strong>
        <div class="choice-grid" style="margin:8px 0 12px">
          ${RESOURCES.map((resource) => `
            <button class="choice-card ${draft.give === resource ? 'selected' : ''}" data-bank-side="give" data-resource="${resource}">
              <span>${RESOURCE_INFO[resource].icon}</span><span>${RESOURCE_INFO[resource].name}</span>
            </button>`).join('')}
        </div>
        <div class="trade-swap" style="margin:5px auto">↓</div>
        <strong style="font-size:10px;color:#53736c">获得</strong>
        <div class="choice-grid" style="margin:8px 0 12px">
          ${RESOURCES.map((resource) => `
            <button class="choice-card ${draft.get === resource ? 'selected' : ''}" data-bank-side="get" data-resource="${resource}">
              <span>${RESOURCE_INFO[resource].icon}</span><span>${RESOURCE_INFO[resource].name}</span>
            </button>`).join('')}
        </div>
        <div class="quick-rates">
          本次兑换率：<b>${ratio}:1</b> · 你持有 ${RESOURCE_INFO[draft.give].icon} ${state.me.resources[draft.give]} 张
          · 银行剩余 ${RESOURCE_INFO[draft.get].icon} ${state.bank[draft.get]} 张
          ${!canTrade ? '<br><b style="color:#ad5146">当前不能完成这项兑换</b>' : ''}
        </div>`,
      footer: `
        <button class="cancel" data-action="close-modal">取消</button>
        <button class="confirm" id="bank-confirm" ${canTrade ? '' : 'disabled'}>确认兑换</button>`,
      onOpen: () => {
        document.querySelectorAll('[data-bank-side]').forEach((button) => {
          button.addEventListener('click', () => {
            draft[button.dataset.bankSide] = button.dataset.resource;
            renderTrade();
          });
        });
        $('#bank-confirm')?.addEventListener('click', () => {
          closeModal();
          sendAction('bank_trade', draft);
        });
      },
    });
  };
  renderTrade();
}

function emptyDraft() {
  return {
    give: Object.fromEntries(RESOURCES.map((resource) => [resource, 0])),
    want: Object.fromEntries(RESOURCES.map((resource) => [resource, 0])),
  };
}

function openPlayerTrade() {
  const draft = emptyDraft();
  const renderTrade = () => {
    const hasGive = RESOURCES.some((resource) => draft.give[resource] > 0);
    const hasWant = RESOURCES.some((resource) => draft.want[resource] > 0);
    const validGive = RESOURCES.every((resource) => draft.give[resource] <= state.me.resources[resource]);
    openModal({
      title: '发起玩家交易',
      subtitle: '任何满足条件的其他玩家都能接受。对方接受时，服务器会再次检查双方资源。',
      wide: true,
      body: `
        <div class="trade-layout">
          <div class="trade-side">
            <strong>你给出</strong>
            ${RESOURCES.map((resource) => amountStepper('give', resource, draft.give[resource], state.me.resources[resource])).join('')}
          </div>
          <div class="trade-swap">⇄</div>
          <div class="trade-side">
            <strong>你希望获得</strong>
            ${RESOURCES.map((resource) => amountStepper('want', resource, draft.want[resource], 99)).join('')}
          </div>
        </div>
        <div class="quick-rates">交易会在所有其他玩家面前广播。只有双方都拥有所示资源时才会成交。</div>`,
      footer: `
        <button class="cancel" data-action="close-modal">取消</button>
        <button class="confirm" id="player-trade-confirm" ${hasGive && hasWant && validGive ? '' : 'disabled'}>广播交易</button>`,
      onOpen: () => {
        document.querySelectorAll('[data-trade-step]').forEach((button) => {
          button.addEventListener('click', () => {
            const side = button.dataset.tradeSide;
            const resource = button.dataset.resource;
            const delta = Number(button.dataset.tradeStep);
            const max = side === 'give' ? state.me.resources[resource] : 19;
            draft[side][resource] = Math.max(0, Math.min(max, draft[side][resource] + delta));
            renderTrade();
          });
        });
        $('#player-trade-confirm')?.addEventListener('click', () => {
          const give = Object.fromEntries(Object.entries(draft.give).filter(([, amount]) => amount > 0));
          const want = Object.fromEntries(Object.entries(draft.want).filter(([, amount]) => amount > 0));
          closeModal();
          sendAction('offer_trade', { give, want });
        });
      },
    });
  };
  renderTrade();
}

function amountStepper(side, resource, amount, max) {
  return `
    <div class="amount-row">
      <span>${RESOURCE_INFO[resource].icon} ${RESOURCE_INFO[resource].name}</span>
      <div class="stepper">
        <button data-trade-step="-1" data-trade-side="${side}" data-resource="${resource}">−</button>
        <span>${amount}</span>
        <button data-trade-step="1" data-trade-side="${side}" data-resource="${resource}" ${amount >= max ? 'disabled' : ''}>+</button>
      </div>
    </div>`;
}

function openDiscardModal() {
  const needed = state.me.discardNeeded;
  if (!needed) return;
  const draft = Object.fromEntries(RESOURCES.map((resource) => [resource, 0]));
  const renderDiscard = () => {
    const selected = RESOURCES.reduce((sum, resource) => sum + draft[resource], 0);
    openModal({
      type: 'discard',
      value: state.turnSerial,
      title: '强盗来袭，留下最好的牌',
      subtitle: `你手牌超过 7 张，必须弃掉 ${needed} 张。已选择 ${selected} / ${needed}。`,
      body: `
        <div style="display:grid;gap:8px">
          ${RESOURCES.map((resource) => `
            <div class="amount-row" style="padding:8px 11px;background:#f4eee2;border-radius:10px">
              <span>${RESOURCE_INFO[resource].icon} ${RESOURCE_INFO[resource].name} · 持有 ${state.me.resources[resource]}</span>
              <div class="stepper">
                <button data-discard-step="-1" data-resource="${resource}">−</button>
                <span>${draft[resource]}</span>
                <button data-discard-step="1" data-resource="${resource}" ${draft[resource] >= state.me.resources[resource] ? 'disabled' : ''}>+</button>
              </div>
            </div>`).join('')}
        </div>`,
      footer: `
        <button class="confirm" id="discard-confirm" ${selected === needed ? '' : 'disabled'}>确认弃牌</button>`,
      onOpen: () => {
        document.querySelectorAll('[data-discard-step]').forEach((button) => {
          button.addEventListener('click', () => {
            const resource = button.dataset.resource;
            const delta = Number(button.dataset.discardStep);
            draft[resource] = Math.max(
              0,
              Math.min(state.me.resources[resource], draft[resource] + delta),
            );
            renderDiscard();
          });
        });
        $('#discard-confirm')?.addEventListener('click', () => {
          const resources = Object.fromEntries(Object.entries(draft).filter(([, amount]) => amount > 0));
          closeModal();
          sendAction('discard', { resources });
        });
      },
    });
  };
  renderDiscard();
}

function openStealModal() {
  if (!state.robberEligible.length) return;
  openModal({
    type: 'steal',
    value: state.turnSerial,
    title: '选择偷取目标',
    subtitle: '这些玩家都有一座建筑紧邻强盗所在地形。',
    body: `
      <div style="display:grid;gap:8px">
        ${state.robberEligible.map((id) => {
    const player = state.players.find((candidate) => candidate.id === id);
    return player ? `
          <button class="lobby-player" style="border:0;cursor:pointer;text-align:left" data-action="steal" data-target="${id}">
            <span class="player-avatar" style="background:${escapeHtml(player.color)}">${escapeHtml(player.name.slice(0, 1))}</span>
            <div><strong>${escapeHtml(player.name)}</strong><small>持有 ${player.handCount} 张资源 · 随机偷取 1 张</small></div>
          </button>` : '';
  }).join('')}
      </div>`,
  });
}

function openPlentyModal(cardId) {
  const choices = [];
  const renderChoice = () => {
    openModal({
      title: '丰收之年',
      subtitle: '从银行领取任意 2 张资源，可以选择相同种类。',
      body: `
        <div class="choice-grid">
          ${RESOURCES.map((resource) => `
            <button class="choice-card" data-plenty-resource="${resource}">
              <span>${RESOURCE_INFO[resource].icon}</span><span>${RESOURCE_INFO[resource].name}</span>
            </button>`).join('')}
        </div>
        <div class="quick-rates">已选择：${choices.length ? choices.map((resource) => RESOURCE_INFO[resource].icon).join(' ') : '尚未选择'}</div>`,
      footer: `<button class="confirm" id="plenty-confirm" ${choices.length === 2 ? '' : 'disabled'}>领取资源</button>`,
      onOpen: () => {
        document.querySelectorAll('[data-plenty-resource]').forEach((button) => {
          button.addEventListener('click', () => {
            if (choices.length >= 2) return;
            choices.push(button.dataset.plentyResource);
            if (choices.length < 2) renderChoice();
            else {
              button.classList.add('selected');
              $('#plenty-confirm').disabled = false;
            }
          });
        });
        $('#plenty-confirm')?.addEventListener('click', () => {
          closeModal();
          sendAction('play_dev', { cardId, resources: choices });
        });
      },
    });
  };
  renderChoice();
}

function openMonopolyModal(cardId) {
  openModal({
    title: '垄断',
    subtitle: '选择一种资源，所有其他玩家手中的该资源都会归你所有。',
    body: `
      <div class="choice-grid">
        ${RESOURCES.map((resource) => `
          <button class="choice-card" data-monopoly-resource="${resource}">
            <span>${RESOURCE_INFO[resource].icon}</span><span>${RESOURCE_INFO[resource].name}</span>
          </button>`).join('')}
      </div>`,
    onOpen: () => {
      document.querySelectorAll('[data-monopoly-resource]').forEach((button) => {
        button.addEventListener('click', () => {
          closeModal();
          sendAction('play_dev', { cardId, resource: button.dataset.monopolyResource });
        });
      });
    },
  });
}

function openWinnerModal() {
  const winner = state.players.find((player) => player.id === state.winnerId);
  const isMe = winner?.id === you.playerId;
  openModal({
    title: isMe ? '你成为了岛屿总督' : '新大陆的胜者诞生',
    body: `
      <div class="winner-burst">
        <div class="winner-icon">♛</div>
        <h4>${escapeHtml(winner?.name || '开拓者')} · ${winner?.score || 10} 分</h4>
        <p>${isMe ? '你用道路、贸易和策略征服了整座岛屿。' : '这局已经结束，你仍可以查看地图和聊天。'}</p>
      </div>`,
    footer: `
      <button class="cancel" data-action="close-modal">继续查看岛屿</button>
      ${state.hostId === you.playerId ? '<button class="confirm" data-action="restart-game">再来一局</button>' : ''}`,
  });
}

function playDevelopmentCard(cardId) {
  const card = state.me.devCards.find((candidate) => candidate.id === cardId);
  if (!card) return;
  if (card.boughtTurn === state.turnSerial) {
    toast('本回合购买的发展卡，下回合才能使用', true);
    return;
  }
  if (state.devPlayed) {
    toast('每回合只能使用一张发展卡', true);
    return;
  }
  if (card.type === 'victory') {
    toast('胜利点发展卡会自动计分，无需使用');
    return;
  }
  if (card.type === 'plenty') {
    openPlentyModal(cardId);
    return;
  }
  if (card.type === 'monopoly') {
    openMonopolyModal(cardId);
    return;
  }
  sendAction('play_dev', { cardId });
}

function handleActionButton(button) {
  const action = button.dataset.action;
  if (!action || action === 'close-modal') {
    if (action === 'close-modal') closeModal();
    return;
  }
  if (action === 'copy-invite') {
    copyInvite();
    return;
  }
  if (action === 'start-game') {
    if (button.disabled) return;
    send({ type: 'start' });
    return;
  }
  if (action === 'add-bot') {
    send({ type: 'add_bot' });
    return;
  }
  if (action === 'open-admin-editor') {
    if (!state.isAdmin || state.started) return;
    adminEditorOpen = true;
    renderAdminPortEditor();
    return;
  }
  if (action === 'close-admin-editor') {
    closeModal();
    renderLobby();
    return;
  }
  if (action === 'restart-game') {
    closeModal();
    send({ type: 'restart' });
    return;
  }
  if (action === 'mode') {
    uiMode = uiMode === button.dataset.mode ? null : button.dataset.mode;
    render();
    return;
  }
  if (action === 'roll') {
    beginDiceRoll();
    return;
  }
  if (action === 'end-turn') {
    openConfirm(
      '结束这一回合？',
      '结束前请确认你已经完成建造和交易。',
      '结束回合',
      () => sendAction('end_turn'),
    );
    return;
  }
  if (action === 'buy-dev') {
    sendAction('buy_dev');
    return;
  }
  if (action === 'bank-trade') {
    openBankTrade();
    return;
  }
  if (action === 'player-trade') {
    openPlayerTrade();
    return;
  }
  if (action === 'accept-trade') {
    sendAction('accept_trade', { offerId: button.dataset.offer });
    return;
  }
  if (action === 'cancel-trade') {
    sendAction('cancel_trade', { offerId: button.dataset.offer });
    return;
  }
  if (action === 'steal') {
    closeModal();
    sendAction('steal', { targetId: button.dataset.target });
    return;
  }
  if (action === 'discard-modal') {
    openDiscardModal();
    return;
  }
  if (action === 'play-dev') {
    playDevelopmentCard(button.dataset.card);
  }
}

function setupEventDelegation() {
  document.addEventListener('pointerdown', (event) => {
    unlockAudio();
    if (!event.target.closest?.('#bgm-toggle')) tryPlaySetupBgm();
  });
  document.addEventListener('click', (event) => {
    const closeBackdrop = event.target.matches('[data-modal-backdrop]');
    if (closeBackdrop) {
      if (!['discard', 'steal'].includes(activeModal?.type)) closeModal();
      return;
    }
    if (
      audioSettingsOpen
      && !event.target.closest?.('.audio-settings')
      && !event.target.closest?.('#bgm-toggle')
    ) {
      setAudioSettingsOpen(false);
    }
    if (adminEditorOpen) {
      const portElement = event.target.closest('[data-port-id]');
      if (portElement) {
        selectedAdminPortId = portElement.dataset.portId;
        document.querySelectorAll('.admin-editor-map .admin-selected').forEach((element) => {
          element.classList.remove('admin-selected');
        });
        document.querySelectorAll(`.admin-editor-map [data-port-id="${selectedAdminPortId}"]`).forEach((element) => {
          element.classList.add('admin-selected');
        });
        const selectedPort = state.board?.ports.find((port) => port.id === selectedAdminPortId);
        const selectedLabel = document.querySelector('.admin-selected-port strong');
        if (selectedLabel && selectedPort) {
          selectedLabel.textContent = `${selectedPort.label} · ${selectedPort.harborId.replace('harbor-', '#')}`;
        }
        return;
      }
      const adminControl = event.target.closest(
        '[data-admin-rotate], [data-admin-move], [data-admin-reset], [data-admin-default]',
      );
      if (adminControl) {
        event.preventDefault();
        handleAdminPortAction(adminControl);
        return;
      }
    }
    const button = event.target.closest('[data-action]');
    if (button) {
      const now = Date.now();
      if (lastDelegatedAction.button === button && now - lastDelegatedAction.at < 450) {
        event.preventDefault();
        return;
      }
      lastDelegatedAction = { button, at: now };
      handleActionButton(button);
    }
  });

  $('#board').addEventListener('click', handleBoardClick);
  setupMapInteraction();

  $('.entry-tabs').addEventListener('click', (event) => {
    const tab = event.target.closest('[data-entry-tab]');
    if (!tab) return;
    entryMode = tab.dataset.entryTab;
    document.querySelectorAll('.entry-tab').forEach((item) => {
      item.classList.toggle('active', item === tab);
    });
    $('.join-only').hidden = entryMode !== 'join';
    $('#entry-submit-label').textContent = entryMode === 'join' ? '加入朋友的岛屿' : '创建我的岛屿';
    $('#room-code').required = entryMode === 'join';
    if (entryMode === 'join') $('#room-code').focus();
    else $('#player-name').focus();
  });

  $('#entry-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const name = $('#player-name').value.trim();
    if (!name) return;
    localStorage.setItem(NAME_KEY, name);
    $('.entry-submit').disabled = true;
    $('#entry-status').classList.remove('error');
    $('#entry-status').textContent = entryMode === 'create' ? '正在创建房间…' : '正在加入房间…';
    if (entryMode === 'create') {
      send({ type: 'create', name });
    } else {
      const code = $('#room-code').value.trim().toUpperCase();
      if (code.length < 6) {
        toast('请输入 6 位邀请码', true);
        $('.entry-submit').disabled = false;
        return;
      }
      send({ type: 'join', code, name });
    }
  });

  $('#copy-code').addEventListener('click', copyInvite);
  $('#bgm-toggle').addEventListener('click', toggleAudioSettings);
  $('[data-audio-close]')?.addEventListener('click', () => setAudioSettingsOpen(false));
  document.querySelectorAll('[data-audio-toggle]').forEach((button) => {
    button.addEventListener('click', () => {
      if (button.dataset.audioToggle === 'bgm') toggleBgmEnabled();
      else toggleSfxEnabled();
    });
  });
  $('#bgm-volume')?.addEventListener('input', (event) => {
    setStoredVolume(BGM_VOLUME_KEY, event.target, '#bgm-volume-label', false);
  });
  $('#sfx-volume')?.addEventListener('input', (event) => {
    setStoredVolume(SFX_VOLUME_KEY, event.target, '#sfx-volume-label', false);
  });
  $('#sfx-volume')?.addEventListener('change', (event) => {
    setStoredVolume(SFX_VOLUME_KEY, event.target, '#sfx-volume-label', true);
  });
  $('[data-skip-start-animation]')?.addEventListener('click', finishGameStartAnimation);
  $('#rules-button').addEventListener('click', openRules);
  $('#leave-button').addEventListener('click', () => {
    openConfirm(
      '离开这张地图？',
      '你的角色会保留在房间中，可通过原浏览器身份重新连接。',
      '离开',
      () => {
        send({ type: 'leave' });
        clearSession();
        state = null;
        showLanding();
      },
    );
  });

  document.querySelector('.social-tabs').addEventListener('click', (event) => {
    const tab = event.target.closest('[data-social]');
    if (!tab) return;
    socialTab = tab.dataset.social;
    renderSocial();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && audioSettingsOpen) setAudioSettingsOpen(false);
  });

  $('#chat-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const text = $('#chat-input').value.trim();
    if (!text) return;
    if (send({ type: 'chat', text })) $('#chat-input').value = '';
  });
}

function initialize() {
  const queryCode = new URLSearchParams(location.search).get('room');
  if (queryCode) {
    entryMode = 'join';
    $('#room-code').value = queryCode.toUpperCase();
    $('.join-only').hidden = false;
    $('.entry-tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.entryTab === 'join'));
    $('#entry-submit-label').textContent = '加入朋友的岛屿';
    $('#room-code').required = true;
  }
  const savedName = localStorage.getItem(NAME_KEY);
  if (savedName) $('#player-name').value = savedName;
  setupEventDelegation();
  connect();
  window.addEventListener('resize', fitBoardToStage);
  if ('ResizeObserver' in window) {
    new ResizeObserver(fitBoardToStage).observe($('#board-stage'));
  }

  setInterval(() => {
    if (socket?.readyState === WebSocket.OPEN) send({ type: 'ping' });
  }, 25000);

  window.addEventListener('beforeunload', () => {
    intentionalClose = true;
    socket?.close();
  });
}

initialize();
