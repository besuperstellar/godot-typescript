// Local RFC 6455 test server for test/src/workers/websocket-suite.ts (TLS or plain TCP):
//   /echo: replies to text with { echo, protocol }, to binary with { bytes, fnv1a }, and to
//     SEND_256K, SEND_4MIB, and CLOSE_3001 with 256 KiB/4 MiB pattern payloads or close code 3001.
//   /close-at-once: /echo, but sends the close reply and ends the socket in one write (coalescing
//     TLS close_notify with the close frame).
//   /message-then-close: writes REFUSAL_TEXT, REFUSAL_BYTES of binary data, and close 4001
//     ("refused") together, then waits for the client's close frame.
//   /message-then-close-at-once: same as /message-then-close, ending the socket immediately.
//   /fragmented: sends FRAGMENTED_BYTES across three frames with a ping between the first two.
//   /close-without-code: sends an empty close frame and waits for the client's reply.
//   /drop: closes the TCP/TLS stream immediately after HTTP 101 without a close frame.
//   /stream: continuously sends 4 MiB binary frames subject to socket backpressure.
//   /slow-handshake: accepts TCP/TLS without replying to the HTTP upgrade request.
import { createHash } from 'node:crypto'
import { createServer as createHttpServer, type IncomingMessage, type Server } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import type { AddressInfo, Socket } from 'node:net'
import type { Duplex } from 'node:stream'

const ACCEPT_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
export const OPCODE = { continuation: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 } as const
export const SMALL_BYTES = 256 * 1024
const LARGE_BYTES = 4 * 1024 * 1024
export const REFUSAL_TEXT = '{"error":"invalid token"}'
export const REFUSAL_BYTES = 1000
export const FRAGMENTED_BYTES = 300_000

type Frame = { readonly fin: boolean; readonly opcode: number; readonly payload: Buffer }

// Deterministic byte pattern shared with websocket.worker.ts for end-to-end payload verification.
export function patternBytes(length: number): Buffer {
  const bytes = Buffer.allocUnsafe(length)
  for (let index = 0; index < length; index++) bytes[index] = (Math.imul(index, 131) + 19) & 255
  return bytes
}

export function fnv1a(bytes: Uint8Array): number {
  let hash = 0x811c9dc5
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0
  return hash
}

// Encodes one RFC 6455 frame (masked when `mask` is provided, fragmented when `fin` is false).
export function encodeFrame(
  opcode: number,
  payload: Uint8Array,
  mask?: Uint8Array,
  fin = true,
): Buffer {
  const length = payload.length
  const extended = length < 126 ? 0 : length < 65536 ? 2 : 8
  const header = Buffer.alloc(2 + extended + (mask === undefined ? 0 : 4))
  header[0] = (fin ? 0x80 : 0) | opcode
  header[1] =
    (mask === undefined ? 0 : 0x80) | (extended === 0 ? length : extended === 2 ? 126 : 127)
  if (extended === 2) header.writeUInt16BE(length, 2)
  if (extended === 8) header.writeBigUInt64BE(BigInt(length), 2)
  if (mask === undefined) return Buffer.concat([header, payload])
  header.set(mask, 2 + extended)
  const masked = Buffer.from(payload)
  for (let index = 0; index < masked.length; index++) {
    masked[index] = (masked[index] ?? 0) ^ (mask[index & 3] ?? 0)
  }
  return Buffer.concat([header, masked])
}

// Incremental RFC 6455 frame parser returning complete unmasked frames from arbitrary TCP chunks.
export class FrameReader {
  #pending: Buffer = Buffer.alloc(0)

  push(chunk: Buffer): Frame[] {
    this.#pending = this.#pending.length === 0 ? chunk : Buffer.concat([this.#pending, chunk])
    const frames: Frame[] = []
    for (;;) {
      const frame = this.#take()
      if (frame === undefined) return frames
      frames.push(frame)
    }
  }

  #take(): Frame | undefined {
    const bytes = this.#pending
    if (bytes.length < 2) return undefined
    const first = bytes[0] ?? 0
    const second = bytes[1] ?? 0
    let length = second & 0x7f
    let offset = 2
    if (length === 126) {
      if (bytes.length < 4) return undefined
      length = bytes.readUInt16BE(2)
      offset = 4
    } else if (length === 127) {
      if (bytes.length < 10) return undefined
      length = Number(bytes.readBigUInt64BE(2))
      offset = 10
    }
    const masked = (second & 0x80) !== 0
    const mask = masked ? bytes.subarray(offset, offset + 4) : undefined
    if (masked) offset += 4
    if (bytes.length < offset + length) return undefined
    const payload = Buffer.from(bytes.subarray(offset, offset + length))
    if (mask !== undefined) {
      for (let index = 0; index < payload.length; index++) {
        payload[index] = (payload[index] ?? 0) ^ (mask[index & 3] ?? 0)
      }
    }
    this.#pending = bytes.subarray(offset + length)
    return { fin: (first & 0x80) !== 0, opcode: first & 0x0f, payload }
  }
}

// Selects the first offered `bearer_*` subprotocol, falling back to the first offered token.
export function selectedProtocol(offered: string | undefined): string {
  const names = (offered ?? '')
    .split(',')
    .map(name => name.trim())
    .filter(name => name.length > 0)
  return names.find(name => name.startsWith('bearer_')) ?? names[0] ?? ''
}

export type WebSocketServer = { readonly port: number; close(): Promise<void> }

type ServerOptions = { readonly tls?: { readonly cert: string; readonly key: string } }

export async function startWebSocketServer(options: ServerOptions): Promise<WebSocketServer> {
  const server: Server =
    options.tls === undefined
      ? createHttpServer()
      : createHttpsServer({ cert: options.tls.cert, key: options.tls.key })
  const connections = new Set<Socket>()
  server.on('connection', (socket: Socket) => {
    connections.add(socket)
    socket.on('close', () => connections.delete(socket))
    socket.on('error', () => {})
  })
  // Ignore expected TLS handshake rejections from the untrusted-CA test case.
  server.on('tlsClientError', () => {})
  server.on('upgrade', (request: IncomingMessage, socket: Duplex) => answerUpgrade(request, socket))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = isAddressInfo(address) ? address.port : 0
  return {
    port,
    close: () =>
      new Promise<void>(resolve => {
        for (const connection of connections) connection.destroy()
        server.close(() => resolve())
      }),
  }
}

function isAddressInfo(address: string | AddressInfo | null): address is AddressInfo {
  return typeof address === 'object' && address !== null
}

function answerUpgrade(request: IncomingMessage, socket: Duplex): void {
  socket.on('error', () => {})
  const path = request.url ?? '/'
  if (path.startsWith('/slow-handshake')) return
  const key = request.headers['sec-websocket-key']
  if (typeof key !== 'string') {
    socket.destroy()
    return
  }
  const accept = createHash('sha1')
    .update(key + ACCEPT_GUID)
    .digest('base64')
  const protocol = selectedProtocol(request.headers['sec-websocket-protocol'])
  const lines = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
  ]
  if (protocol !== '') lines.push(`Sec-WebSocket-Protocol: ${protocol}`)
  socket.write(`${lines.join('\r\n')}\r\n\r\n`)
  if (path.startsWith('/stream')) {
    streamLarge(socket)
    return
  }
  if (path.startsWith('/drop')) {
    socket.end()
    return
  }
  if (path.startsWith('/message-then-close-at-once')) {
    socket.end(refusalFrames())
    return
  }
  const conversation = converse(socket, protocol, path.startsWith('/close-at-once'))
  if (path.startsWith('/message-then-close')) conversation.sendRaw(refusalFrames(), true)
  else if (path.startsWith('/close-without-code'))
    conversation.sendRaw(encodeFrame(OPCODE.close, Buffer.alloc(0)), true)
  else if (path.startsWith('/fragmented')) conversation.sendRaw(fragmentedFrames(), false)
}

// Simulates a server sending text + binary error details and close 4001 in a single write.
function refusalFrames(): Buffer {
  return Buffer.concat([
    encodeFrame(OPCODE.text, Buffer.from(REFUSAL_TEXT)),
    encodeFrame(OPCODE.binary, patternBytes(REFUSAL_BYTES)),
    encodeFrame(OPCODE.close, closePayload(4001, 'refused')),
  ])
}

function fragmentedFrames(): Buffer {
  const message = patternBytes(FRAGMENTED_BYTES)
  const third = Math.floor(FRAGMENTED_BYTES / 3)
  return Buffer.concat([
    encodeFrame(OPCODE.binary, message.subarray(0, third), undefined, false),
    encodeFrame(OPCODE.ping, Buffer.from('between')),
    encodeFrame(OPCODE.continuation, message.subarray(third, 2 * third), undefined, false),
    encodeFrame(OPCODE.continuation, message.subarray(2 * third)),
  ])
}

function streamLarge(socket: Duplex): void {
  const frame = encodeFrame(OPCODE.binary, patternBytes(LARGE_BYTES))
  const pump = () => {
    while (!socket.destroyed && socket.writable) {
      if (!socket.write(frame)) {
        socket.once('drain', pump)
        return
      }
    }
  }
  pump()
}

// Handles /echo client frames and replies to peer close frames (coalescing socket.end when
// `endsAtOnce` is true).
function converse(
  socket: Duplex,
  protocol: string,
  endsAtOnce: boolean,
): { sendRaw(frames: Buffer, closes: boolean): void } {
  const reader = new FrameReader()
  let message: Buffer[] = []
  let messageOpcode: number = OPCODE.text
  let closeSent = false
  const send = (opcode: number, payload: Uint8Array) => {
    if (closeSent || socket.destroyed) return
    socket.write(encodeFrame(opcode, payload))
    if (opcode === OPCODE.close) closeSent = true
  }
  const answer = (opcode: number, payload: Buffer) => {
    if (opcode === OPCODE.binary) {
      const reply = { bytes: payload.length, fnv1a: fnv1a(payload) }
      send(OPCODE.text, Buffer.from(JSON.stringify(reply)))
      return
    }
    const text = payload.toString('utf8')
    if (text === 'SEND_256K') send(OPCODE.binary, patternBytes(SMALL_BYTES))
    else if (text === 'SEND_4MIB') send(OPCODE.binary, patternBytes(LARGE_BYTES))
    else if (text === 'CLOSE_3001') send(OPCODE.close, closePayload(3001, 'server done'))
    else send(OPCODE.text, Buffer.from(JSON.stringify({ echo: text, protocol })))
  }
  socket.on('data', (chunk: Buffer) => {
    for (const frame of reader.push(chunk)) {
      if (frame.opcode === OPCODE.close) {
        if (endsAtOnce) {
          socket.end(encodeFrame(OPCODE.close, frame.payload))
          closeSent = true
          return
        }
        send(OPCODE.close, frame.payload)
        socket.end()
        return
      }
      if (frame.opcode === OPCODE.ping) {
        send(OPCODE.pong, frame.payload)
        continue
      }
      if (frame.opcode === OPCODE.pong) continue
      if (frame.opcode !== OPCODE.continuation) {
        messageOpcode = frame.opcode
        message = []
      }
      message.push(frame.payload)
      if (frame.fin) answer(messageOpcode, Buffer.concat(message))
    }
  })
  return {
    sendRaw(frames: Buffer, closes: boolean) {
      socket.write(frames)
      if (closes) closeSent = true
    },
  }
}

export function closePayload(code: number, reason: string): Buffer {
  const text = Buffer.from(reason, 'utf8')
  const payload = Buffer.alloc(2 + text.length)
  payload.writeUInt16BE(code, 0)
  text.copy(payload, 2)
  return payload
}
