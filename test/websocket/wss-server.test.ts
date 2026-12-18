import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  closePayload,
  encodeFrame,
  FRAGMENTED_BYTES,
  FrameReader,
  fnv1a,
  OPCODE,
  patternBytes,
  REFUSAL_BYTES,
  REFUSAL_TEXT,
  SMALL_BYTES,
  selectedProtocol,
  startWebSocketServer,
  type WebSocketServer,
} from './wss-server.ts'

describe('FrameReader', () => {
  it('reads a masked frame split across chunks, with each length encoding', () => {
    const mask = new Uint8Array([1, 2, 3, 4])
    for (const length of [5, 300, 70_000]) {
      const payload = patternBytes(length)
      const frame = encodeFrame(OPCODE.binary, payload, mask)
      const reader = new FrameReader()
      expect(reader.push(frame.subarray(0, 3))).toEqual([])
      const [read] = reader.push(frame.subarray(3))
      expect(read?.opcode).toBe(OPCODE.binary)
      expect(read?.fin).toBe(true)
      expect(read?.payload.equals(payload)).toBe(true)
    }
  })

  it('reads a frame that leaves its message unfinished', () => {
    const [read] = new FrameReader().push(
      encodeFrame(OPCODE.binary, patternBytes(3), undefined, false),
    )
    expect(read?.fin).toBe(false)
  })

  it('reads two frames from one chunk', () => {
    const reader = new FrameReader()
    const both = Buffer.concat([
      encodeFrame(OPCODE.text, Buffer.from('a')),
      encodeFrame(OPCODE.close, closePayload(1000, 'bye')),
    ])
    expect(reader.push(both).map(frame => frame.opcode)).toEqual([OPCODE.text, OPCODE.close])
  })
})

describe('selectedProtocol', () => {
  it('picks the first bearer_ protocol, else the first, else none', () => {
    expect(selectedProtocol('chat, bearer_abc, bearer_def')).toBe('bearer_abc')
    expect(selectedProtocol('chat, other')).toBe('chat')
    expect(selectedProtocol(undefined)).toBe('')
  })
})

describe('startWebSocketServer', () => {
  let server: WebSocketServer
  beforeEach(async () => {
    server = await startWebSocketServer({})
  })
  afterEach(async () => {
    await server.close()
  })

  // Connects Node's built-in WebSocket client over ws: to verify parity with worker WebSocket behavior.
  function connect(path: string): Promise<{ socket: WebSocket; messages: unknown[] }> {
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}${path}`, ['chat', 'bearer_token'])
    socket.binaryType = 'arraybuffer'
    const messages: unknown[] = []
    socket.addEventListener('message', event => messages.push(event.data))
    return new Promise((resolve, reject) => {
      socket.addEventListener('open', () => resolve({ socket, messages }))
      socket.addEventListener('error', () => reject(new Error(`connecting to ${path} failed`)))
    })
  }

  async function nextMessage(messages: unknown[], count: number): Promise<unknown> {
    for (let wait = 0; messages.length < count && wait < 200; wait++) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    return messages[count - 1]
  }

  it('negotiates bearer_ and answers text, binary and SEND_256K', async () => {
    const { socket, messages } = await connect('/echo')
    expect(socket.protocol).toBe('bearer_token')
    socket.send('hello')
    expect(JSON.parse(String(await nextMessage(messages, 1)))).toEqual({
      echo: 'hello',
      protocol: 'bearer_token',
    })
    const sent = patternBytes(1000)
    socket.send(sent)
    expect(JSON.parse(String(await nextMessage(messages, 2)))).toEqual({
      bytes: 1000,
      fnv1a: fnv1a(sent),
    })
    socket.send('SEND_256K')
    const received = await nextMessage(messages, 3)
    expect(
      received instanceof ArrayBuffer && Buffer.from(received).equals(patternBytes(SMALL_BYTES)),
    ).toBe(true)
    socket.close()
  })

  it('closes with 3001 when asked, cleanly', async () => {
    const { socket } = await connect('/echo')
    const closed = new Promise<CloseEvent>(resolve => socket.addEventListener('close', resolve))
    socket.send('CLOSE_3001')
    const event = await closed
    expect([event.code, event.reason, event.wasClean]).toEqual([3001, 'server done', true])
  })

  // Records open/message/error/close events in order, matching eventsUntilClosed in
  // test/src/workers/websocket.worker.ts.
  async function eventsUntilClosed(path: string, closeAfter?: number): Promise<string[]> {
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}${path}`)
    socket.binaryType = 'arraybuffer'
    const events: string[] = []
    let messages = 0
    socket.addEventListener('open', () => events.push('open'))
    socket.addEventListener('error', () => events.push('error'))
    socket.addEventListener('message', event => {
      const data: unknown = event.data
      events.push(
        data instanceof ArrayBuffer
          ? `binary ${data.byteLength} ${Buffer.from(data).equals(patternBytes(data.byteLength))}`
          : `text ${String(data)}`,
      )
      messages += 1
      if (messages === closeAfter) socket.close(1000, 'done')
    })
    const close = await new Promise<CloseEvent>(resolve =>
      socket.addEventListener('close', resolve),
    )
    events.push(`close ${close.code} '${close.reason}' ${close.wasClean ? 'clean' : 'unclean'}`)
    return events
  }

  it('delivers the messages sent with a close frame before a clean close, on both refusal paths', async () => {
    const refusal = [
      'open',
      `text ${REFUSAL_TEXT}`,
      `binary ${REFUSAL_BYTES} true`,
      "close 4001 'refused' clean",
    ]
    expect(await eventsUntilClosed('/message-then-close')).toEqual(refusal)
    expect(await eventsUntilClosed('/message-then-close-at-once')).toEqual(refusal)
  })

  it('joins a fragmented message, answering the ping between its frames', async () => {
    expect(await eventsUntilClosed('/fragmented', 1)).toEqual([
      'open',
      `binary ${FRAGMENTED_BYTES} true`,
      "close 1000 'done' clean",
    ])
  })

  it('reports a close frame with no code as a clean 1005', async () => {
    expect(await eventsUntilClosed('/close-without-code')).toEqual(['open', "close 1005 '' clean"])
  })

  it('fails a connection that ends with no close frame: an error, then an unclean 1006', async () => {
    expect(await eventsUntilClosed('/drop')).toEqual(['open', 'error', "close 1006 '' unclean"])
  })

  it("answers the client's close on /close-at-once", async () => {
    const { socket } = await connect('/close-at-once')
    const closed = new Promise<CloseEvent>(resolve => socket.addEventListener('close', resolve))
    socket.close(1000, 'bye')
    const event = await closed
    expect([event.code, event.reason, event.wasClean]).toEqual([1000, 'bye', true])
  })
})
