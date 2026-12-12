'use strict';

const crypto = require('node:crypto');

const MAX_MESSAGE_BYTES = 1024 * 1024;

function encodeFrame(payload, opcode = 0x1) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
  let header;
  if (data.length < 126) {
    header = Buffer.alloc(2);
    header[1] = data.length;
  } else if (data.length < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(data.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(data.length), 2);
  }
  header[0] = 0x80 | opcode;
  return Buffer.concat([header, data]);
}

function frameSize(buffer) {
  if (buffer.length < 2) return null;
  const masked = Boolean(buffer[1] & 0x80);
  let length = buffer[1] & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < 4) return null;
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (buffer.length < 10) return null;
    const bigLength = buffer.readBigUInt64BE(2);
    if (bigLength > BigInt(MAX_MESSAGE_BYTES)) return { tooLarge: true };
    length = Number(bigLength);
    offset = 10;
  }
  const maskOffset = offset;
  if (masked) offset += 4;
  if (buffer.length < offset + length) return null;
  return { masked, length, offset, maskOffset, total: offset + length };
}

class WsConnection {
  constructor(socket, request) {
    this.socket = socket;
    this.request = request;
    this.open = true;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentOpcode = null;
    this.onMessage = null;
    this.onClose = null;
    this.lastSeen = Date.now();

    socket.on('data', (chunk) => {
      this.lastSeen = Date.now();
      this.buffer = Buffer.concat([this.buffer, chunk]);
      try {
        this.parse();
      } catch {
        this.close(1002, 'Protocol error');
      }
    });
    socket.on('close', () => this.cleanup());
    socket.on('error', () => this.cleanup());
  }

  parse() {
    while (this.buffer.length >= 2) {
      const info = frameSize(this.buffer);
      if (!info) return;
      if (info.tooLarge) {
        this.close(1009, 'Message too large');
        return;
      }
      const frame = this.buffer.subarray(0, info.total);
      this.buffer = this.buffer.subarray(info.total);
      const first = frame[0];
      const fin = Boolean(first & 0x80);
      const opcode = first & 0x0f;
      let payload = Buffer.from(frame.subarray(info.offset));

      if (info.masked) {
        const mask = frame.subarray(info.maskOffset, info.maskOffset + 4);
        for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
      } else {
        this.close(1002, 'Client frames must be masked');
        return;
      }

      if (opcode === 0x8) {
        this.close(1000, '');
        return;
      }
      if (opcode === 0x9) {
        this.sendRaw(payload, 0xA);
        continue;
      }
      if (opcode === 0xA) continue;

      if (opcode === 0x1 || opcode === 0x2) {
        if (!fin) {
          this.fragmentOpcode = opcode;
          this.fragments = [payload];
        } else {
          this.emitPayload(opcode, payload);
        }
        continue;
      }
      if (opcode === 0x0 && this.fragmentOpcode !== null) {
        this.fragments.push(payload);
        const combined = Buffer.concat(this.fragments);
        if (combined.length > MAX_MESSAGE_BYTES) {
          this.close(1009, 'Message too large');
          return;
        }
        if (fin) {
          const fragmentOpcode = this.fragmentOpcode;
          this.fragments = [];
          this.fragmentOpcode = null;
          this.emitPayload(fragmentOpcode, combined);
        }
      }
    }
  }

  emitPayload(opcode, payload) {
    if (opcode !== 0x1 || !this.onMessage) return;
    let value;
    try {
      value = JSON.parse(payload.toString('utf8'));
    } catch {
      this.send({ type: 'error', message: '消息格式错误' });
      return;
    }
    this.onMessage(value);
  }

  send(value) {
    if (!this.open) return;
    this.sendRaw(Buffer.from(JSON.stringify(value)), 0x1);
  }

  sendRaw(payload, opcode) {
    if (!this.open || this.socket.destroyed) return;
    this.socket.write(encodeFrame(payload, opcode));
  }

  ping() {
    if (!this.open) return false;
    if (Date.now() - this.lastSeen > 75000) {
      this.close(1001, 'Idle timeout');
      return false;
    }
    this.sendRaw(Buffer.from('ping'), 0x9);
    return true;
  }

  close(code = 1000, reason = '') {
    if (!this.open) return;
    this.open = false;
    const reasonBuffer = Buffer.from(reason);
    const payload = Buffer.alloc(2 + reasonBuffer.length);
    payload.writeUInt16BE(code, 0);
    reasonBuffer.copy(payload, 2);
    if (!this.socket.destroyed) {
      this.socket.write(encodeFrame(payload, 0x8));
      this.socket.end();
    }
    this.cleanup();
  }

  cleanup() {
    const wasOpen = this.open;
    this.open = false;
    if (wasOpen && this.onClose) this.onClose();
    this.onClose = null;
  }
}

function acceptUpgrade(request, socket) {
  const key = request.headers['sec-websocket-key'];
  const version = request.headers['sec-websocket-version'];
  if (!key || version !== '13') {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return null;
  }
  const accept = crypto
    .createHash('sha1')
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64');
  socket.write([
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
    '\r\n',
  ].join('\r\n'));
  return new WsConnection(socket, request);
}

module.exports = { acceptUpgrade, encodeFrame };
