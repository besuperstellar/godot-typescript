import { createServer } from 'node:net';

import { delay, startGodot } from './harness.mjs';

const encodeVariant = (value) => {
	if (typeof value === 'boolean') {
		const encoded = Buffer.alloc(8);
		encoded.writeUInt32LE(1, 0);
		encoded.writeUInt32LE(value ? 1 : 0, 4);
		return encoded;
	}
	if (typeof value === 'string') {
		const text = Buffer.from(value);
		const padded = Buffer.alloc((text.length + 3) & ~3);
		text.copy(padded);
		const head = Buffer.alloc(8);
		head.writeUInt32LE(4, 0);
		head.writeUInt32LE(text.length, 4);
		return Buffer.concat([head, padded]);
	}
	if (typeof value === 'bigint' || typeof value === 'number') {
		const encoded = Buffer.alloc(12);
		encoded.writeUInt32LE(2 | (1 << 16), 0);
		encoded.writeBigInt64LE(BigInt(value), 4);
		return encoded;
	}
	if (Array.isArray(value)) {
		const head = Buffer.alloc(8);
		head.writeUInt32LE(28, 0);
		head.writeUInt32LE(value.length, 4);
		return Buffer.concat([head, ...value.map(encodeVariant)]);
	}
	throw new Error(`cannot encode ${value}`);
};

const decodeVariant = (buffer, offset) => {
	const header = buffer.readUInt32LE(offset);
	const type = header & 0xff;
	const isWide = (header & (1 << 16)) !== 0;
	let at = offset + 4;
	if (type === 0) return [null, at];
	if (type === 1) return [buffer.readUInt32LE(at) !== 0, at + 4];
	if (type === 2) return isWide ? [buffer.readBigInt64LE(at), at + 8] : [buffer.readInt32LE(at), at + 4];
	if (type === 3) return isWide ? [buffer.readDoubleLE(at), at + 8] : [buffer.readFloatLE(at), at + 4];
	if (type === 4 || type === 21 || type === 22) {
		const length = buffer.readUInt32LE(at);
		at += 4;
		return [buffer.subarray(at, at + length).toString(), at + ((length + 3) & ~3)];
	}
	if (type === 28) {
		const count = buffer.readUInt32LE(at) & 0x7fffffff;
		at += 4;
		const items = [];
		for (let index = 0; index < count; index += 1) {
			const [item, next] = decodeVariant(buffer, at);
			items.push(item);
			at = next;
		}
		return [items, at];
	}
	throw new Error(`variant type ${type}`);
};

const decodeMessage = (packet) => {
	try {
		return decodeVariant(packet, 0)[0];
	} catch {
		const count = packet.readUInt32LE(4) & 0x7fffffff;
		return count > 0 ? [decodeVariant(packet, 8)[0]] : [];
	}
};

export async function runEditorDebuggerChecks(check) {
	let godot;
	let breaks = 0;
	const server = createServer();
	const finished = new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('no two error breaks within 20 s')), 20000);
		server.on('connection', (socket) => {
			let buffer = Buffer.alloc(0);
			const send = (thread, command, data = []) => {
				const body = encodeVariant([command, thread, data]);
				const length = Buffer.alloc(4);
				length.writeUInt32LE(body.length, 0);
				socket.write(Buffer.concat([length, body]));
			};
			socket.on('data', (chunk) => {
				buffer = Buffer.concat([buffer, chunk]);
				while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
					const length = buffer.readUInt32LE(0);
					const [name, thread, data] = decodeMessage(buffer.subarray(4, 4 + length));
					buffer = buffer.subarray(4 + length);
					if (name === 'debug_enter') {
						breaks += 1;
						check(`a JS error enters Godot's debugger (break ${breaks})`, data[0] === true && typeof data[1] === 'string', `can_continue=${data[0]} error="${data[1]}"`);
						send(thread, 'get_stack_dump');
					} else if (name === 'stack_dump') {
						const frames = [];
						for (let index = 1; index + 2 < data.length + 1; index += 3) frames.push(`${data[index + 2]} ${data[index]}:${data[index + 1]}`);
						check("the Debugger panel's frames come from V8's stack trace", frames[0]?.startsWith('explode res://src/debugger/target.ts:') && frames.some((frame) => frame.startsWith('_process ')), frames.join(' <- '));
						if (breaks >= 2) {
							send(thread, 'set_ignore_error_breaks', [true]);
							clearTimeout(timer);
							resolve();
						}
						send(thread, 'continue');
					}
				}
			});
			socket.on('error', () => {});
		});
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	try {
		godot = startGodot({ scene: 'res://debugger/target.tscn', engineArguments: ['--remote-debug', `tcp://127.0.0.1:${server.address().port}`] });
		await finished;
		await delay(2500);
		check("Godot's \"Ignore Error Breaks\" skips JS errors too", breaks === 2, `${breaks} breaks`);
	} catch (error) {
		check("two JS errors break in Godot's debugger", false, error.message);
	} finally {
		await godot?.stop();
		server.close();
	}
}
