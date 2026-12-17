#include "worker_runtime.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdlib>
#include <deque>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>
#include <utility>
#include <variant>

#include <libplatform/libplatform.h>
#include <pthread.h>

#include <godot_cpp/classes/file_access.hpp>
#include <godot_cpp/classes/os.hpp>
#include <godot_cpp/variant/utility_functions.hpp>

#include "declarations.h"
#include "import_scanner.h"
#include "language.h"
#include "marshal.h"
#include "runtime.h"
#include "script_files.h"
#include "shared_memory_bridge.h"
#include "utf8_codec.h"
#include "waking_platform.h"
#include "worker_wake.h"
#include "worker_websocket.h"

using godot::String;

namespace jsb {

namespace {

using Clock = std::chrono::steady_clock;

// Installs pure-JS worker globals (`self`, events, timers, queueMicrotask, performance, console, atob/btoa, Blob,
// TextEncoder/TextDecoder, WebSocket, openSharedMemory) over native callbacks `N`, returning event dispatchers.
constexpr const char* WORKER_GLOBALS = R"((function (N) {
	'use strict';
	const scope = globalThis;
	const define = (name, value) => Object.defineProperty(scope, name, { value, writable: true, configurable: true, enumerable: false });
	const named = (name, message) => Object.defineProperty(new Error(message), 'name', { value: name, writable: true, configurable: true, enumerable: false });

	// self and its events. A listener that throws is reported as an uncaught error, and the others still run.
	const listeners = new Map();
	const call = (listener, event, target = scope) => {
		try {
			if (typeof listener === 'function') listener.call(target, event);
			else if (typeof listener?.handleEvent === 'function') listener.handleEvent(event);
		} catch (error) {
			N.reportError(error);
		}
	};
	define('self', scope);
	scope.onmessage = null;
	scope.onerror = null;
	define('addEventListener', function addEventListener(type, listener) {
		if (listener === null || listener === undefined) return;
		const list = listeners.get(String(type)) ?? [];
		if (!list.includes(listener)) list.push(listener);
		listeners.set(String(type), list);
	});
	define('removeEventListener', function removeEventListener(type, listener) {
		const list = listeners.get(String(type)) ?? [];
		const at = list.indexOf(listener);
		if (at >= 0) list.splice(at, 1);
	});
	define('postMessage', function postMessage(message, transfer) {
		N.post(message, transfer);
	});
	define('close', function close() {
		N.close();
	});

	const timerCallback = (callback, args) => {
		if (typeof callback !== 'function') throw new TypeError('a timer needs a function: this runtime evaluates no strings');
		return args.length === 0 ? callback : () => callback.apply(scope, args);
	};
	define('setTimeout', function setTimeout(callback, delay = 0, ...args) {
		return N.setTimer(timerCallback(callback, args), Number(delay), false);
	});
	define('setInterval', function setInterval(callback, delay = 0, ...args) {
		return N.setTimer(timerCallback(callback, args), Number(delay), true);
	});
	define('clearTimeout', function clearTimeout(id) {
		N.clearTimer(Number(id));
	});
	define('clearInterval', function clearInterval(id) {
		N.clearTimer(Number(id));
	});
	define('queueMicrotask', function queueMicrotask(callback) {
		if (typeof callback !== 'function') throw new TypeError('queueMicrotask needs a function');
		N.enqueue(() => {
			try {
				callback();
			} catch (error) {
				N.reportError(error);
			}
		});
	});
	define('performance', Object.freeze({ timeOrigin: Date.now() - N.now(), now: () => N.now() }));

	const describe = (value, depth) => {
		if (typeof value === 'string') return depth === 0 ? value : JSON.stringify(value);
		if (typeof value === 'bigint') return `${value}n`;
		if (typeof value === 'symbol') return value.toString();
		if (typeof value === 'function') return `[Function ${value.name || 'anonymous'}]`;
		if (typeof value !== 'object' || value === null) return String(value);
		if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
		if (depth > 2) return Array.isArray(value) ? '[…]' : '{…}';
		if (Array.isArray(value)) return `[${value.map((item) => describe(item, depth + 1)).join(', ')}]`;
		if (value instanceof Map) return `Map(${[...value].map(([key, item]) => `${describe(key, depth + 1)} => ${describe(item, depth + 1)}`).join(', ')})`;
		if (ArrayBuffer.isView(value)) return `${value.constructor.name}(${value.length ?? value.byteLength})`;
		if (value instanceof ArrayBuffer) return `ArrayBuffer(${value.byteLength})`;
		const entries = Object.entries(value).map(([key, item]) => `${key}: ${describe(item, depth + 1)}`);
		const name = value.constructor && value.constructor !== Object ? `${value.constructor.name} ` : '';
		return `${name}{ ${entries.join(', ')} }`;
	};
	const line = (values) => values.map((value) => describe(value, 0)).join(' ');
	define('console', {
		log: (...values) => N.print(line(values)),
		info: (...values) => N.print(line(values)),
		debug: (...values) => N.print(line(values)),
		warn: (...values) => N.warn(line(values)),
		error: (...values) => N.error(line(values)),
	});

	// WHATWG's forgiving base64 over Latin-1 strings, one character a byte.
	const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
	const SEXTET = new Int8Array(128).fill(-1);
	for (let at = 0; at < BASE64.length; at++) SEXTET[BASE64.charCodeAt(at)] = at;
	const latin1 = (bytes, length) => {
		let text = '';
		for (let at = 0; at < length; at += 8192) text += String.fromCharCode.apply(null, bytes.subarray(at, Math.min(length, at + 8192)));
		return text;
	};
	define('btoa', function btoa(data) {
		if (arguments.length === 0) throw new TypeError('btoa needs a string');
		const text = String(data);
		const length = text.length;
		const out = new Uint8Array(Math.ceil(length / 3) * 4);
		let written = 0;
		for (let at = 0; at < length; at += 3) {
			const a = text.charCodeAt(at);
			const b = at + 1 < length ? text.charCodeAt(at + 1) : 0;
			const c = at + 2 < length ? text.charCodeAt(at + 2) : 0;
			if (a > 255 || b > 255 || c > 255) throw named('InvalidCharacterError', 'btoa: the string holds a character outside Latin-1');
			const triple = (a << 16) | (b << 8) | c;
			out[written++] = BASE64.charCodeAt(triple >> 18);
			out[written++] = BASE64.charCodeAt((triple >> 12) & 63);
			out[written++] = at + 1 < length ? BASE64.charCodeAt((triple >> 6) & 63) : 61;
			out[written++] = at + 2 < length ? BASE64.charCodeAt(triple & 63) : 61;
		}
		return latin1(out, written);
	});
	define('atob', function atob(data) {
		if (arguments.length === 0) throw new TypeError('atob needs a string');
		let text = String(data).replace(/[\t\n\f\r ]+/g, '');
		if (text.length % 4 === 0) text = text.replace(/={1,2}$/, '');
		if (text.length % 4 === 1 || /[^A-Za-z0-9+/]/.test(text)) throw named('InvalidCharacterError', 'atob: the string is not base64');
		const out = new Uint8Array(Math.floor((text.length * 3) / 4));
		let written = 0;
		let bits = 0;
		let buffer = 0;
		for (let at = 0; at < text.length; at++) {
			buffer = ((buffer << 6) | SEXTET[text.charCodeAt(at)]) & 0xffffff;
			bits += 6;
			if (bits >= 8) {
				bits -= 8;
				out[written++] = (buffer >> bits) & 255;
			}
		}
		return latin1(out, written);
	});

	const copiedBytes = (part) => {
		if (part instanceof ArrayBuffer || (typeof SharedArrayBuffer === 'function' && part instanceof SharedArrayBuffer)) return new Uint8Array(part.slice(0));
		if (ArrayBuffer.isView(part)) return new Uint8Array(part.buffer, part.byteOffset, part.byteLength).slice();
		return N.utf8Encode(String(part));
	};
	const relativeIndex = (index, size, fallback) => {
		if (index === undefined) return fallback;
		const integer = Math.trunc(Number(index)) || 0;
		return integer < 0 ? Math.max(size + integer, 0) : Math.min(integer, size);
	};
	const blobType = (type) => {
		const text = type === undefined ? '' : String(type);
		return /^[\x20-\x7e]*$/.test(text) ? text.toLowerCase() : '';
	};
	// Blobs share their bytes: a Blob is never changed once made.
	let blobBytes;
	let blobHolding;
	class Blob {
		static {
			blobBytes = (blob) => blob.#bytes;
			// A Blob of `bytes` themselves, which nothing else may change.
			blobHolding = (bytes) => {
				const blob = new Blob();
				blob.#bytes = bytes;
				return blob;
			};
		}
		#bytes;
		#type;
		constructor(parts = [], options = undefined) {
			if (parts === null || typeof parts !== 'object' || typeof parts[Symbol.iterator] !== 'function') throw new TypeError('new Blob(parts): parts must be iterable');
			const chunks = [];
			let size = 0;
			for (const part of parts) {
				const bytes = part instanceof Blob ? part.#bytes : copiedBytes(part);
				chunks.push(bytes);
				size += bytes.byteLength;
			}
			this.#bytes = new Uint8Array(size);
			let at = 0;
			for (const chunk of chunks) {
				this.#bytes.set(chunk, at);
				at += chunk.byteLength;
			}
			this.#type = blobType(options?.type);
		}
		get size() {
			return this.#bytes.byteLength;
		}
		get type() {
			return this.#type;
		}
		slice(start = undefined, end = undefined, contentType = undefined) {
			const size = this.#bytes.byteLength;
			const from = relativeIndex(start, size, 0);
			const to = Math.max(relativeIndex(end, size, size), from);
			const sliced = new Blob([], { type: contentType });
			sliced.#bytes = this.#bytes.subarray(from, to);
			return sliced;
		}
		arrayBuffer() {
			return Promise.resolve(this.#bytes.slice().buffer);
		}
		bytes() {
			return Promise.resolve(this.#bytes.slice());
		}
		text() {
			return Promise.resolve(N.utf8Decode(this.#bytes));
		}
		get [Symbol.toStringTag]() {
			return 'Blob';
		}
	}
	define('Blob', Blob);

	class TextEncoder {
		get encoding() {
			return 'utf-8';
		}
		encode(input = '') {
			return N.utf8Encode(String(input));
		}
		encodeInto(source, destination) {
			if (!(destination instanceof Uint8Array)) throw new TypeError('encodeInto needs a Uint8Array');
			return N.utf8EncodeInto(String(source), destination);
		}
	}
	define('TextEncoder', TextEncoder);

	const UTF8_LABELS = ['utf-8', 'utf8', 'unicode-1-1-utf-8'];
	// The bytes at the end of `bytes` that start a UTF-8 sequence its end cuts short.
	const unfinishedTail = (bytes) => {
		for (let back = 1; back <= Math.min(3, bytes.length); back++) {
			const byte = bytes[bytes.length - back];
			if ((byte & 0xc0) === 0x80) continue;
			const length = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
			return length > back ? back : 0;
		}
		return 0;
	};
	// Whether `bytes` is well-formed UTF-8 (no overlong form, surrogate or code point past U+10FFFF).
	const wellFormed = (bytes) => {
		for (let at = 0; at < bytes.length; ) {
			const byte = bytes[at];
			const length = byte < 0x80 ? 1 : byte >= 0xc2 && byte < 0xe0 ? 2 : byte >= 0xe0 && byte < 0xf0 ? 3 : byte >= 0xf0 && byte < 0xf5 ? 4 : 0;
			if (length === 0 || at + length > bytes.length) return false;
			for (let next = 1; next < length; next++) if ((bytes[at + next] & 0xc0) !== 0x80) return false;
			if (length === 3 && ((byte === 0xe0 && bytes[at + 1] < 0xa0) || (byte === 0xed && bytes[at + 1] >= 0xa0))) return false;
			if (length === 4 && ((byte === 0xf0 && bytes[at + 1] < 0x90) || (byte === 0xf4 && bytes[at + 1] >= 0x90))) return false;
			at += length;
		}
		return true;
	};
	class TextDecoder {
		#fatal;
		#ignoreBOM;
		#pending = new Uint8Array(0);
		#started = false;
		constructor(label = 'utf-8', options = undefined) {
			if (!UTF8_LABELS.includes(String(label).trim().toLowerCase())) throw new RangeError(`TextDecoder: only utf-8 is supported, not ${label}`);
			this.#fatal = Boolean(options?.fatal);
			this.#ignoreBOM = Boolean(options?.ignoreBOM);
		}
		get encoding() {
			return 'utf-8';
		}
		get fatal() {
			return this.#fatal;
		}
		get ignoreBOM() {
			return this.#ignoreBOM;
		}
		decode(input = undefined, options = undefined) {
			let bytes = input === undefined ? new Uint8Array(0) : input instanceof ArrayBuffer ? new Uint8Array(input) : ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : null;
			if (bytes === null) throw new TypeError('TextDecoder.decode needs an ArrayBuffer or an ArrayBufferView');
			if (this.#pending.length > 0) {
				const joined = new Uint8Array(this.#pending.length + bytes.length);
				joined.set(this.#pending);
				joined.set(bytes, this.#pending.length);
				bytes = joined;
			}
			const stream = Boolean(options?.stream);
			const kept = stream ? unfinishedTail(bytes) : 0;
			this.#pending = bytes.slice(bytes.length - kept);
			bytes = bytes.subarray(0, bytes.length - kept);
			if (this.#fatal && !wellFormed(bytes)) {
				this.#pending = new Uint8Array(0);
				this.#started = false;
				throw new TypeError('TextDecoder: the data is not valid UTF-8');
			}
			let text = N.utf8Decode(bytes);
			if (!this.#started && !this.#ignoreBOM && text.charCodeAt(0) === 0xfeff) text = text.slice(1);
			this.#started = stream && (this.#started || bytes.length > 0);
			return text;
		}
	}
	define('TextDecoder', TextDecoder);

	// The receiver of each socket the worker's loop still has events for, by id: an open socket is kept until its close
	// event, referenced or not, as a browser keeps one.
	const openSockets = new Map();
	const SOCKET_STATES = ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'];
	// RFC 6455's subprotocol names are RFC 2616's tokens.
	const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
	class WebSocket {
		#id;
		#url;
		#state = 0;
		#protocol = '';
		#binaryType = 'blob';
		#listeners = new Map();
		constructor(url, protocols = []) {
			const text = String(url);
			if (!/^wss?:\/\/[^/?#]/.test(text) || text.includes('#')) throw named('SyntaxError', `new WebSocket('${text}'): the URL is not a ws: or wss: URL, or has a fragment`);
			const list = typeof protocols === 'string' ? [protocols] : [...protocols].map(String);
			for (const protocol of list) {
				if (!TOKEN.test(protocol)) throw named('SyntaxError', `new WebSocket('${text}'): the protocol '${protocol}' is not a token`);
				if (list.indexOf(protocol) !== list.lastIndexOf(protocol)) throw named('SyntaxError', `new WebSocket('${text}'): the protocol '${protocol}' is named twice`);
			}
			this.#url = text;
			this.#id = N.socketOpen(text, list);
			openSockets.set(this.#id, (kind, first, second, third) => this.#receive(kind, first, second, third));
			this.onopen = null;
			this.onmessage = null;
			this.onerror = null;
			this.onclose = null;
		}
		get url() {
			return this.#url;
		}
		get readyState() {
			return this.#state;
		}
		get protocol() {
			return this.#protocol;
		}
		get extensions() {
			return '';
		}
		get bufferedAmount() {
			return this.#state === 1 || this.#state === 2 ? N.socketBuffered(this.#id) : 0;
		}
		get binaryType() {
			return this.#binaryType;
		}
		// Another value is ignored, as WebIDL ignores a value outside an enumeration.
		set binaryType(type) {
			if (type === 'blob' || type === 'arraybuffer') this.#binaryType = type;
		}
		send(data) {
			if (arguments.length === 0) throw new TypeError('WebSocket.send needs the data to send');
			if (this.#state === 0) throw named('InvalidStateError', 'WebSocket.send: the socket is still connecting');
			// A browser drops what a closing or closed socket is sent.
			if (this.#state !== 1) return;
			N.socketSend(this.#id, data instanceof Blob ? blobBytes(data) : data instanceof ArrayBuffer || ArrayBuffer.isView(data) ? data : String(data));
		}
		close(code = undefined, reason = undefined) {
			const number = code === undefined ? 1000 : Math.round(Number(code));
			if (code !== undefined && number !== 1000 && !(number >= 3000 && number <= 4999)) throw named('InvalidAccessError', `WebSocket.close: the code is 1000 or from 3000 to 4999, not ${code}`);
			const text = reason === undefined ? '' : String(reason);
			if (N.utf8Encode(text).byteLength > 123) throw named('SyntaxError', 'WebSocket.close: the reason is longer than 123 bytes of UTF-8');
			if (this.#state >= 2) return;
			this.#state = 2;
			N.socketClose(this.#id, number, text);
		}
		addEventListener(type, listener) {
			if (listener === null || listener === undefined) return;
			const list = this.#listeners.get(String(type)) ?? [];
			if (!list.includes(listener)) list.push(listener);
			this.#listeners.set(String(type), list);
		}
		removeEventListener(type, listener) {
			const list = this.#listeners.get(String(type)) ?? [];
			const at = list.indexOf(listener);
			if (at >= 0) list.splice(at, 1);
		}
		#fire(type, fields) {
			const event = { type, target: this, currentTarget: this, ...fields };
			const handler = this[`on${type}`];
			if (typeof handler === 'function') call(handler, event, this);
			for (const listener of [...(this.#listeners.get(type) ?? [])]) call(listener, event, this);
		}
		#receive(kind, first, second, third) {
			if (kind === 'open') {
				if (this.#state === 0) this.#state = 1;
				this.#protocol = first;
				this.#fire('open', {});
			} else if (kind === 'message') {
				const data = typeof first === 'string' || this.#binaryType === 'arraybuffer' ? first : blobHolding(new Uint8Array(first));
				this.#fire('message', { data });
			} else {
				this.#state = 3;
				openSockets.delete(this.#id);
				if (!third) this.#fire('error', {});
				this.#fire('close', { code: first, reason: second, wasClean: third });
			}
		}
		get [Symbol.toStringTag]() {
			return 'WebSocket';
		}
	}
	SOCKET_STATES.forEach((name, value) => {
		Object.defineProperty(WebSocket, name, { value, enumerable: true });
		Object.defineProperty(WebSocket.prototype, name, { value, enumerable: true });
	});
	define('WebSocket', WebSocket);

	// Each region the worker mapped and hasn't closed, by id.
	const mappedRegions = new Map();
	class SharedMemoryRegion {
		#id;
		#buffer;
		constructor(id, buffer) {
			this.#id = id;
			this.#buffer = buffer;
			this.onnotify = null;
		}
		get buffer() {
			return this.#buffer;
		}
		notify() {
			N.regionNotify(this.#id);
		}
		close() {
			if (mappedRegions.delete(this.#id)) N.regionClose(this.#id);
		}
		get [Symbol.toStringTag]() {
			return 'SharedMemoryRegion';
		}
	}
	define('openSharedMemory', function openSharedMemory(name) {
		if (arguments.length === 0) throw new TypeError("openSharedMemory needs a region's name");
		const [id, buffer] = N.regionOpen(String(name));
		const region = new SharedMemoryRegion(id, buffer);
		mappedRegions.set(id, region);
		return region;
	});

	return {
		dispatchMessage(data) {
			const event = { type: 'message', data, target: scope, currentTarget: scope };
			if (scope.onmessage !== null && scope.onmessage !== undefined) call(scope.onmessage, event);
			for (const listener of [...(listeners.get('message') ?? [])]) call(listener, event);
		},
		// Whether a handler prevented the error's default: an onerror that returned true, or a listener's preventDefault.
		dispatchError(init) {
			let prevented = false;
			const event = { type: 'error', target: scope, currentTarget: scope, ...init, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
			if (typeof scope.onerror === 'function') prevented = scope.onerror.call(scope, init.message, init.filename, init.lineno, init.colno, init.error) === true;
			for (const listener of [...(listeners.get('error') ?? [])]) {
				if (typeof listener === 'function') listener.call(scope, event);
				else if (typeof listener?.handleEvent === 'function') listener.handleEvent(event);
			}
			return prevented || event.defaultPrevented;
		},
		// One of a socket's events (WorkerSockets::poll): 'open' with its protocol, 'message' with its data, or 'close'
		// with its code, reason and wasClean.
		dispatchSocket(id, kind, first, second, third) {
			openSockets.get(id)?.(kind, first, second, third);
		},
		// A mapped region's notification (WorkerRegions::take_notified).
		dispatchNotify(id) {
			const region = mappedRegions.get(id);
			if (typeof region?.onnotify === 'function') region.onnotify();
		},
	};
}))";

constexpr int64_t LONGEST_TIMER_MS = 2147483647;
// Match Node's 4 MiB worker stack. macOS defaults secondary pthreads to 512 KiB, smaller than V8's 984 KiB default
// stack budget, which would crash the process on unbounded recursion before V8's stack guard throws RangeError.
constexpr size_t WORKER_STACK_BYTES = 4 * 1024 * 1024;
// Headroom reserved below V8's JS stack limit for native C++ frames entered from JavaScript.
constexpr size_t NATIVE_STACK_BYTES = 512 * 1024;
// StreamPeerTCP does not expose its socket fd through godot-cpp, so workers cannot block in poll()/kevent() and must
// poll at a fixed interval while any socket is active (~0.7% of one core for an idle wss: connection).
constexpr std::chrono::milliseconds SOCKET_POLL_INTERVAL{5};
// Grace period after self.close() to flush outgoing 1001 close frames and read peer close replies before teardown.
constexpr std::chrono::milliseconds SOCKET_CLOSE_TIME{250};

std::atomic<int64_t> workers_started{0};
std::atomic<int64_t> workers_ended{0};
std::atomic<int64_t> workers_active{0};
std::atomic<int64_t> worker_errors{0};

v8::Local<v8::String> js_text(v8::Isolate* isolate, const std::string& text) {
	return v8::String::NewFromUtf8(isolate, text.data(), v8::NewStringType::kNormal, static_cast<int>(text.size())).ToLocalChecked();
}

std::string utf8_of(v8::Isolate* isolate, v8::Local<v8::Value> value) {
	v8::String::Utf8Value text(isolate, value);
	return *text == nullptr ? std::string() : std::string(*text, static_cast<size_t>(text.length()));
}

v8::Local<v8::Value> property(v8::Local<v8::Context> context, v8::Local<v8::Object> object, const char* name) {
	v8::Local<v8::Value> value;
	if (!object->Get(context, v8::String::NewFromUtf8(context->GetIsolate(), name).ToLocalChecked()).ToLocal(&value)) return v8::Undefined(context->GetIsolate());
	return value;
}

// Cross-isolate payload produced by v8::ValueSerializer::Release (freed with std::free) plus detached BackingStores
// for transferred ArrayBuffers.
struct SerializedMessage {
	std::unique_ptr<uint8_t, decltype(&std::free)> bytes{nullptr, &std::free};
	size_t size = 0;
	std::vector<std::shared_ptr<v8::BackingStore>> transferred;
};

v8::Local<v8::Value> data_clone_error(v8::Isolate* isolate, const std::string& message) {
	v8::Local<v8::Value> error = v8::Exception::Error(js_text(isolate, message));
	error.As<v8::Object>()->CreateDataProperty(isolate->GetCurrentContext(), v8::String::NewFromUtf8Literal(isolate, "name"), v8::String::NewFromUtf8Literal(isolate, "DataCloneError")).Check();
	return error;
}

// Parses postMessage's transfer list (an array or `{ transfer }`), validating every entry before any ArrayBuffer is
// detached so failed calls leave caller buffers intact.
bool transferred_buffers(v8::Isolate* isolate, v8::Local<v8::Context> context, v8::Local<v8::Value> argument, std::vector<v8::Local<v8::ArrayBuffer>>& buffers) {
	v8::Local<v8::Value> list = argument;
	if (!list.IsEmpty() && list->IsObject() && !list->IsArray()) list = property(context, list.As<v8::Object>(), "transfer");
	if (list.IsEmpty() || list->IsNullOrUndefined()) return true;
	if (!list->IsArray()) {
		isolate->ThrowException(v8::Exception::TypeError(v8::String::NewFromUtf8Literal(isolate, "postMessage: transfer is an array of ArrayBuffers, or { transfer: [...] }")));
		return false;
	}
	v8::Local<v8::Array> array = list.As<v8::Array>();
	for (uint32_t at = 0; at < array->Length(); ++at) {
		v8::Local<v8::Value> item;
		if (!array->Get(context, at).ToLocal(&item)) return false;
		std::string index = std::to_string(at);
		if (item->IsSharedArrayBuffer()) {
			isolate->ThrowException(data_clone_error(isolate, "postMessage: the SharedArrayBuffer at index " + index + " of transfer can't be transferred"));
			return false;
		}
		if (!item->IsArrayBuffer()) {
			isolate->ThrowException(data_clone_error(isolate, "postMessage: the item at index " + index + " of transfer is not an ArrayBuffer, the only transferable natively; a MessagePort transfers on the web only"));
			return false;
		}
		v8::Local<v8::ArrayBuffer> buffer = item.As<v8::ArrayBuffer>();
		std::string problem;
		if (buffer->WasDetached()) problem = " is already detached";
		else if (!buffer->IsDetachable()) problem = " can't be detached";
		else if (std::any_of(buffers.begin(), buffers.end(), [&buffer](v8::Local<v8::ArrayBuffer> earlier) { return earlier->StrictEquals(buffer); })) problem = " is a duplicate of an earlier one";
		if (!problem.empty()) {
			isolate->ThrowException(data_clone_error(isolate, "postMessage: the ArrayBuffer at index " + index + " of transfer" + problem));
			return false;
		}
		buffers.push_back(buffer);
	}
	return true;
}

// Serializes `value` and detaches `transfer` buffers. Rebrands V8's plain Error("... could not be cloned") (thrown
// for functions or wrapped Godot objects) as DataCloneError to match browsers.
std::optional<SerializedMessage> serialized_message(v8::Isolate* isolate, v8::Local<v8::Context> context, v8::Local<v8::Value> value, v8::Local<v8::Value> transfer) {
	std::vector<v8::Local<v8::ArrayBuffer>> buffers;
	if (!transferred_buffers(isolate, context, transfer, buffers)) return std::nullopt;
	v8::ValueSerializer serializer(isolate);
	serializer.WriteHeader();
	for (size_t at = 0; at < buffers.size(); ++at) serializer.TransferArrayBuffer(static_cast<uint32_t>(at), buffers[at]);
	{
		v8::TryCatch caught(isolate);
		if (serializer.WriteValue(context, value).IsNothing()) {
			if (!caught.HasCaught() || caught.HasTerminated()) return std::nullopt;
			v8::Local<v8::Value> exception = caught.Exception();
			if (exception->IsNativeError() && utf8_of(isolate, exception).find("could not be cloned") != std::string::npos)
				exception.As<v8::Object>()->CreateDataProperty(context, v8::String::NewFromUtf8Literal(isolate, "name"), v8::String::NewFromUtf8Literal(isolate, "DataCloneError")).Check();
			caught.ReThrow();
			return std::nullopt;
		}
	}
	SerializedMessage message;
	for (v8::Local<v8::ArrayBuffer> buffer : buffers) {
		message.transferred.push_back(buffer->GetBackingStore());
		buffer->Detach(v8::Local<v8::Value>()).Check();
	}
	std::pair<uint8_t*, size_t> released = serializer.Release();
	message.bytes.reset(released.first);
	message.size = released.second;
	return message;
}

v8::MaybeLocal<v8::Value> deserialized_message(v8::Isolate* isolate, v8::Local<v8::Context> context, SerializedMessage& message) {
	v8::ValueDeserializer deserializer(isolate, message.bytes.get(), message.size);
	for (size_t at = 0; at < message.transferred.size(); ++at)
		deserializer.TransferArrayBuffer(static_cast<uint32_t>(at), v8::ArrayBuffer::New(isolate, std::move(message.transferred[at])));
	if (deserializer.ReadHeader(context).IsNothing()) return {};
	return deserializer.ReadValue(context);
}

// Pre-stripped source and pre-resolved static imports (specifier -> res:// target or error message) built on the main thread.
struct WorkerModule {
	std::string javascript;
	std::map<std::string, std::string> targets;
	std::map<std::string, std::string> refusals;
};
using WorkerModules = std::map<std::string, WorkerModule>;

struct WorkerStackFrame {
	std::string source;
	std::string function;
	int line = 0;
};
struct WorkerError {
	std::string message; // "Uncaught Error: ...", or "Uncaught (in promise) ..." for rejections
	std::string filename;
	int lineno = 0;
	int colno = 0;
	std::string stack;
	std::vector<WorkerStackFrame> frames;
};
using WorkerEvent = std::variant<SerializedMessage, WorkerError>;

struct WorkerTimer {
	Clock::time_point due;
	std::chrono::milliseconds interval{0};
	bool repeats = false;
	v8::Global<v8::Function> callback;
};

// State for one running worker thread and its V8 isolate. The main thread accesses `inbox` and `isolate` under
// `inbox_mutex` and `outbox` under `outbox_mutex`; all fields after `isolate` are accessed exclusively by the worker
// thread.
struct WorkerRuntime {
	const int64_t id;
	const std::string entry;
	const std::shared_ptr<const WorkerModules> modules;
	const Clock::time_point started_at = Clock::now();
	// Signalled whenever new work arrives; null if all 65,536 pool slots are in use (start_worker then throws).
	WorkerWakeSlot* const wake = acquire_wake_slot();
	pthread_t thread{};
	bool thread_started = false; // main thread only: true while `thread` needs pthread_join

	std::atomic<bool> stopping{false};
	std::atomic<bool> finished{false};       // set by worker thread under `outbox_mutex` after Isolate::Dispose
	std::atomic<int64_t> pending_events{0};  // queued in `outbox`, read lock-free by runtime_statistics
	std::mutex inbox_mutex;
	std::deque<SerializedMessage> inbox;
	std::mutex outbox_mutex;
	std::deque<WorkerEvent> outbox;
	v8::Isolate* isolate = nullptr; // guarded by `inbox_mutex` for TerminateExecution; cleared before Dispose

	bool closing = false; // set by self.close() to exit loop() after the current task
	bool dispatching_error = false;
	v8::Global<v8::Function> dispatch_message;
	v8::Global<v8::Function> dispatch_error;
	v8::Global<v8::Function> dispatch_socket;
	v8::Global<v8::Function> dispatch_notify;
	WorkerSockets sockets;
	WorkerRegions regions;
	std::map<std::string, v8::Global<v8::Module>> compiled;
	std::unordered_multimap<int, std::pair<v8::Global<v8::Module>, std::string>> module_paths;
	std::map<int32_t, WorkerTimer> timers;
	int32_t next_timer_id = 1;
	std::vector<std::pair<v8::Global<v8::Promise>, v8::Global<v8::Value>>> rejections;

	WorkerRuntime(int64_t id, std::string entry, std::shared_ptr<const WorkerModules> modules, std::string test_ca_pem) :
			id(id), entry(std::move(entry)), modules(std::move(modules)), sockets(id, std::move(test_ca_pem)), regions(id, wake) {}
	~WorkerRuntime() {
		stop();
		release_wake_slot(wake);
	}

	// Main thread only.
	int start() {
		pthread_attr_t attributes;
		pthread_attr_init(&attributes);
		pthread_attr_setstacksize(&attributes, WORKER_STACK_BYTES);
		int error = pthread_create(&thread, &attributes, &WorkerRuntime::thread_entry, this);
		pthread_attr_destroy(&attributes);
		thread_started = error == 0;
		return error;
	}

	// Main thread only.
	void post(SerializedMessage message) {
		{
			std::lock_guard<std::mutex> lock(inbox_mutex);
			if (finished) return;
			inbox.push_back(std::move(message));
		}
		wake->signal();
	}

	// Main thread only: interrupts JS execution (including infinite loops), joins `thread`, and discards undelivered outbox
	// events.
	void stop() {
		{
			std::lock_guard<std::mutex> lock(inbox_mutex);
			stopping = true;
			if (isolate != nullptr) isolate->TerminateExecution();
		}
		if (wake != nullptr) wake->signal();
		if (thread_started) pthread_join(thread, nullptr);
		thread_started = false;
		std::lock_guard<std::mutex> lock(outbox_mutex);
		pending_events -= static_cast<int64_t>(outbox.size());
		outbox.clear();
	}

	// Main thread only: drains `outbox` and reports whether the worker thread has finished.
	std::pair<std::deque<WorkerEvent>, bool> take_events() {
		std::lock_guard<std::mutex> lock(outbox_mutex);
		std::deque<WorkerEvent> events;
		events.swap(outbox);
		pending_events -= static_cast<int64_t>(events.size());
		return {std::move(events), finished.load()};
	}

	// Worker thread methods below.
	static void* thread_entry(void* worker) {
		static_cast<WorkerRuntime*>(worker)->run();
		return nullptr;
	}

	void send(WorkerEvent event) {
		std::lock_guard<std::mutex> lock(outbox_mutex);
		if (stopping) return;
		outbox.push_back(std::move(event));
		pending_events += 1;
	}

	void run();
	bool install_globals(v8::Local<v8::Context> local);
	void evaluate_entry(v8::Local<v8::Context> local);
	void loop(v8::Local<v8::Context> local, WorkerForegroundTasks& tasks);
	void poll_sockets(v8::Local<v8::Context> local);
	void dispatch_region_notifications(v8::Local<v8::Context> local);
	void finish_sockets();
	void run_due_timers(v8::Local<v8::Context> local);
	std::optional<Clock::time_point> next_timer_due() const;
	void end_task(v8::Local<v8::Context> local);
	v8::MaybeLocal<v8::Module> module_at(v8::Local<v8::Context> local, const std::string& path, std::string& error);
	std::string path_of_module(v8::Local<v8::Module> module) const;
	void report_caught(v8::Local<v8::Context> local, v8::TryCatch& caught);
	void report_error(v8::Local<v8::Context> local, v8::Local<v8::Value> exception, v8::Local<v8::Message> message, bool rejected);
	void forget_rejection(v8::Local<v8::Promise> promise);
	void release_handles();
};

WorkerRuntime* worker_of(v8::Isolate* isolate) {
	return static_cast<WorkerRuntime*>(isolate->GetData(0));
}

// Active workers indexed by id until terminated or closed (main thread only).
std::map<int64_t, std::shared_ptr<WorkerRuntime>> running_workers;
int64_t next_worker_id = 1;

void worker_promise_rejected(v8::PromiseRejectMessage message) {
	v8::Local<v8::Promise> promise = message.GetPromise();
	WorkerRuntime* worker = worker_of(promise->GetIsolate());
	if (message.GetEvent() == v8::kPromiseRejectWithNoHandler) {
		worker->rejections.emplace_back(v8::Global<v8::Promise>(promise->GetIsolate(), promise), v8::Global<v8::Value>(promise->GetIsolate(), message.GetValue()));
	} else if (message.GetEvent() == v8::kPromiseHandlerAddedAfterReject) {
		worker->forget_rejection(promise);
	}
}

v8::MaybeLocal<v8::Promise> refuse_dynamic_import(v8::Local<v8::Context> context, v8::Local<v8::Data>, v8::Local<v8::Value>, v8::Local<v8::String> specifier, v8::Local<v8::FixedArray>) {
	v8::Isolate* isolate = context->GetIsolate();
	v8::Local<v8::Promise::Resolver> resolver;
	if (!v8::Promise::Resolver::New(context).ToLocal(&resolver)) return {};
	std::string text = "import('" + utf8_of(isolate, specifier) + "'): a worker's modules import statically, so the modules a worker runs are known when it starts: import it with a static import";
	resolver->Reject(context, v8::Exception::TypeError(js_text(isolate, text))).Check();
	return resolver->GetPromise();
}

void initialize_worker_import_meta(v8::Local<v8::Context> context, v8::Local<v8::Module> module, v8::Local<v8::Object> meta) {
	WorkerRuntime* worker = worker_of(context->GetIsolate());
	initialize_module_meta(context, meta, String::utf8(worker->path_of_module(module).c_str()));
}

v8::MaybeLocal<v8::Module> resolve_worker_import(v8::Local<v8::Context> context, v8::Local<v8::String> specifier, v8::Local<v8::FixedArray>, v8::Local<v8::Module> referrer) {
	v8::Isolate* isolate = context->GetIsolate();
	WorkerRuntime* worker = worker_of(isolate);
	std::string name = utf8_of(isolate, specifier);
	std::string referrer_path = worker->path_of_module(referrer);
	std::string error = "it resolves to no module";
	auto module = worker->modules->find(referrer_path);
	if (module != worker->modules->end()) {
		auto target = module->second.targets.find(name);
		auto refusal = module->second.refusals.find(name);
		if (refusal != module->second.refusals.end()) error = refusal->second;
		v8::Local<v8::Module> imported;
		if (target != module->second.targets.end() && worker->module_at(context, target->second, error).ToLocal(&imported)) return imported;
	}
	isolate->ThrowException(v8::Exception::TypeError(js_text(isolate, "import '" + name + "': " + error)));
	return {};
}

void post_from_worker(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	std::optional<SerializedMessage> message = serialized_message(isolate, isolate->GetCurrentContext(), info[0], info[1]);
	if (message) worker_of(isolate)->send(std::move(*message));
}

void close_from_worker(const v8::FunctionCallbackInfo<v8::Value>& info) {
	worker_of(info.GetIsolate())->closing = true;
}

void set_worker_timer(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	WorkerRuntime* worker = worker_of(isolate);
	double delay = info[1]->IsNumber() ? info[1].As<v8::Number>()->Value() : 0;
	int64_t milliseconds = delay > 0 ? static_cast<int64_t>(std::min(delay, static_cast<double>(LONGEST_TIMER_MS))) : 0;
	int32_t id = worker->next_timer_id++;
	WorkerTimer& timer = worker->timers[id];
	timer.interval = std::chrono::milliseconds(milliseconds);
	timer.due = Clock::now() + timer.interval;
	timer.repeats = info[2]->BooleanValue(isolate);
	timer.callback.Reset(isolate, info[0].As<v8::Function>());
	info.GetReturnValue().Set(id);
}

void clear_worker_timer(const v8::FunctionCallbackInfo<v8::Value>& info) {
	double id = info[0]->IsNumber() ? info[0].As<v8::Number>()->Value() : 0;
	// Ignore undefined and out-of-range ids to match browser clearTimeout/clearInterval.
	if (id >= 1 && id <= LONGEST_TIMER_MS) worker_of(info.GetIsolate())->timers.erase(static_cast<int32_t>(id));
}

void enqueue_from_worker(const v8::FunctionCallbackInfo<v8::Value>& info) {
	if (info[0]->IsFunction()) info.GetIsolate()->EnqueueMicrotask(info[0].As<v8::Function>());
}

void worker_now(const v8::FunctionCallbackInfo<v8::Value>& info) {
	WorkerRuntime* worker = worker_of(info.GetIsolate());
	info.GetReturnValue().Set(std::chrono::duration<double, std::milli>(Clock::now() - worker->started_at).count());
}

// Godot's print, push_warning, and push_error are thread-safe, so worker console calls invoke them directly.
void print_from_worker(const v8::FunctionCallbackInfo<v8::Value>& info) {
	godot::UtilityFunctions::print(String::utf8(utf8_of(info.GetIsolate(), info[0]).c_str()));
}

void warn_from_worker(const v8::FunctionCallbackInfo<v8::Value>& info) {
	godot::UtilityFunctions::push_warning(String::utf8(utf8_of(info.GetIsolate(), info[0]).c_str()));
}

void error_from_worker(const v8::FunctionCallbackInfo<v8::Value>& info) {
	godot::UtilityFunctions::push_error(String::utf8(utf8_of(info.GetIsolate(), info[0]).c_str()));
}

void report_error_from_worker(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	worker_of(isolate)->report_error(isolate->GetCurrentContext(), info[0], v8::Local<v8::Message>(), false);
}

void WorkerRuntime::run() {
	char stack_top = 0;
	v8::Isolate::CreateParams params;
	params.array_buffer_allocator = Runtime::current_allocator();
	WakingPlatform* platform = Runtime::waking_platform();
	v8::Isolate* created = v8::Isolate::Allocate();
	std::shared_ptr<WorkerForegroundTasks> tasks = platform->register_worker(created, wake);
	v8::Isolate::Initialize(created, params);
	// Stack grows downward: place V8's lowest allowed JS stack address WORKER_STACK_BYTES - NATIVE_STACK_BYTES below
	// `stack_top`, reserving NATIVE_STACK_BYTES at the bottom of the pthread stack for C++ calls.
	created->SetStackLimit(reinterpret_cast<uintptr_t>(&stack_top) - (WORKER_STACK_BYTES - NATIVE_STACK_BYTES));
	{
		std::lock_guard<std::mutex> lock(inbox_mutex);
		isolate = created;
	}
	created->SetData(0, this);
	// Explicit policy lets end_task() run microtasks after each task, matching browser worker event turns.
	created->SetMicrotasksPolicy(v8::MicrotasksPolicy::kExplicit);
	created->SetCaptureStackTraceForUncaughtExceptions(true, 32);
	created->SetPromiseRejectCallback(worker_promise_rejected);
	created->SetHostImportModuleDynamicallyCallback(refuse_dynamic_import);
	created->SetHostInitializeImportMetaObjectCallback(initialize_worker_import_meta);
	{
		v8::Isolate::Scope isolate_scope(created);
		v8::HandleScope handle_scope(created);
		v8::Local<v8::Context> local = v8::Context::New(created);
		v8::Context::Scope context_scope(local);
		if (!stopping && install_globals(local)) {
			evaluate_entry(local);
			end_task(local);
			loop(local, *tasks);
		}
		if (!stopping) finish_sockets();
		sockets.drop_all();
		regions.unmap_all();
		// Clear any pending termination flag in case terminate() raced with normal loop exit.
		created->CancelTerminateExecution();
		release_handles();
	}
	{
		std::lock_guard<std::mutex> lock(inbox_mutex);
		isolate = nullptr;
	}
	v8::platform::NotifyIsolateShutdown(platform->inner(), created);
	created->Dispose();
	platform->unregister_worker(created, tasks);
	workers_ended.fetch_add(1, std::memory_order_relaxed);
	workers_active.fetch_sub(1, std::memory_order_relaxed);
	std::lock_guard<std::mutex> lock(outbox_mutex);
	finished = true;
}

bool WorkerRuntime::install_globals(v8::Local<v8::Context> local) {
	v8::Isolate* current = local->GetIsolate();
	v8::TryCatch caught(current);
	v8::Local<v8::Object> natives = v8::Object::New(current);
	auto add = [&](const char* name, v8::FunctionCallback callback) {
		natives->Set(local, v8::String::NewFromUtf8(current, name).ToLocalChecked(), v8::Function::New(local, callback).ToLocalChecked()).Check();
	};
	add("post", post_from_worker);
	add("close", close_from_worker);
	add("setTimer", set_worker_timer);
	add("clearTimer", clear_worker_timer);
	add("enqueue", enqueue_from_worker);
	add("now", worker_now);
	add("print", print_from_worker);
	add("warn", warn_from_worker);
	add("error", error_from_worker);
	add("reportError", report_error_from_worker);
	add("utf8Decode", utf8_decode);
	add("utf8Encode", utf8_encode);
	add("utf8EncodeInto", utf8_encode_into);
	sockets.add_natives(local, natives);
	regions.add_natives(local, natives);
	v8::Local<v8::Script> script;
	v8::Local<v8::Value> installer;
	v8::Local<v8::Value> dispatchers;
	v8::Local<v8::Value> argument = natives;
	if (!v8::Script::Compile(local, v8::String::NewFromUtf8(current, WORKER_GLOBALS).ToLocalChecked()).ToLocal(&script) || !script->Run(local).ToLocal(&installer) ||
			!installer.As<v8::Function>()->Call(local, v8::Undefined(current), 1, &argument).ToLocal(&dispatchers)) {
		report_caught(local, caught);
		return false;
	}
	dispatch_message.Reset(current, property(local, dispatchers.As<v8::Object>(), "dispatchMessage").As<v8::Function>());
	dispatch_error.Reset(current, property(local, dispatchers.As<v8::Object>(), "dispatchError").As<v8::Function>());
	dispatch_socket.Reset(current, property(local, dispatchers.As<v8::Object>(), "dispatchSocket").As<v8::Function>());
	dispatch_notify.Reset(current, property(local, dispatchers.As<v8::Object>(), "dispatchNotify").As<v8::Function>());
	return true;
}

void WorkerRuntime::evaluate_entry(v8::Local<v8::Context> local) {
	v8::Isolate* current = local->GetIsolate();
	v8::TryCatch caught(current);
	std::string error;
	v8::Local<v8::Module> module;
	if (!module_at(local, entry, error).ToLocal(&module)) {
		WorkerError failed;
		failed.message = error;
		failed.filename = entry;
		send(std::move(failed));
		worker_errors.fetch_add(1, std::memory_order_relaxed);
		return;
	}
	v8::Local<v8::Value> evaluated;
	if (module->InstantiateModule(local, resolve_worker_import).IsNothing() || !module->Evaluate(local).ToLocal(&evaluated)) {
		report_caught(local, caught);
		return;
	}
	if (!evaluated->IsPromise() || evaluated.As<v8::Promise>()->State() != v8::Promise::kRejected) return;
	v8::Local<v8::Promise> promise = evaluated.As<v8::Promise>();
	promise->MarkAsHandled();
	forget_rejection(promise);
	report_error(local, promise->Result(), v8::Local<v8::Message>(), false);
}

// Drains posted messages, shared-region notifications, due timers, V8 foreground tasks, and WebSocket I/O, then sleeps
// on `wake` until the earliest deadline or signal.
void WorkerRuntime::loop(v8::Local<v8::Context> local, WorkerForegroundTasks& tasks) {
	v8::Isolate* current = local->GetIsolate();
	v8::Platform* default_platform = Runtime::current_platform();
	while (!stopping && !closing) {
		v8::HandleScope scope(current);
		std::deque<SerializedMessage> messages;
		{
			std::lock_guard<std::mutex> lock(inbox_mutex);
			messages.swap(inbox);
		}
		for (SerializedMessage& message : messages) {
			if (stopping || closing) break;
			v8::TryCatch caught(current);
			v8::Local<v8::Value> data;
			v8::Local<v8::Value> ignored;
			if (deserialized_message(current, local, message).ToLocal(&data)) (void)dispatch_message.Get(current)->Call(local, local->Global(), 1, &data).ToLocal(&ignored);
			report_caught(local, caught);
			end_task(local);
		}
		dispatch_region_notifications(local);
		run_due_timers(local);
		double pumped_at = default_platform->MonotonicallyIncreasingTime();
		while (!stopping && v8::platform::PumpMessageLoop(default_platform, current)) {
		}
		end_task(local);
		poll_sockets(local);
		if (stopping || closing) break;
		// Re-poll immediately while outgoing bytes or capped incoming reads remain.
		if (sockets.draining()) continue;
		std::optional<Clock::time_point> due = next_timer_due();
		if (std::optional<double> task_due = tasks.next_due(pumped_at)) {
			Clock::time_point task_time = Clock::now() + std::chrono::ceil<std::chrono::microseconds>(std::chrono::duration<double>(*task_due - default_platform->MonotonicallyIncreasingTime()));
			due = std::min(due.value_or(task_time), task_time);
		}
		if (sockets.active()) due = std::min(due.value_or(Clock::time_point::max()), Clock::now() + SOCKET_POLL_INTERVAL);
		if (due) wake->wait_until(*due);
		else wake->wait();
	}
}

// Dispatches each socket event as an individual task with its microtask checkpoint.
void WorkerRuntime::poll_sockets(v8::Local<v8::Context> local) {
	if (stopping || closing) return;
	v8::Isolate* current = local->GetIsolate();
	sockets.poll(local, [&](std::span<v8::Local<v8::Value>> arguments) {
		v8::TryCatch caught(current);
		v8::Local<v8::Value> ignored;
		(void)dispatch_socket.Get(current)->Call(local, local->Global(), static_cast<int>(arguments.size()), arguments.data()).ToLocal(&ignored);
		report_caught(local, caught);
		end_task(local);
		return !stopping && !closing;
	});
}

// Dispatches each notified region's `onnotify` callback as an individual task.
void WorkerRuntime::dispatch_region_notifications(v8::Local<v8::Context> local) {
	v8::Isolate* current = local->GetIsolate();
	for (int32_t id : regions.take_notified()) {
		if (stopping || closing) return;
		// An earlier onnotify closed it.
		if (!regions.mappings.contains(id)) continue;
		v8::HandleScope scope(current);
		v8::TryCatch caught(current);
		v8::Local<v8::Value> argument = v8::Integer::New(current, id);
		v8::Local<v8::Value> ignored;
		(void)dispatch_notify.Get(current)->Call(local, local->Global(), 1, &argument).ToLocal(&ignored);
		report_caught(local, caught);
		end_task(local);
	}
}

// Flushes closing handshakes briefly after self.close() without running further JS callbacks.
void WorkerRuntime::finish_sockets() {
	if (!sockets.active()) return;
	sockets.close_all();
	Clock::time_point deadline = Clock::now() + SOCKET_CLOSE_TIME;
	while (!stopping && sockets.finish_closing() && Clock::now() < deadline) {
		if (!stopping) wake->wait_until(std::min(deadline, Clock::now() + SOCKET_POLL_INTERVAL));
	}
}

void WorkerRuntime::run_due_timers(v8::Local<v8::Context> local) {
	v8::Isolate* current = local->GetIsolate();
	Clock::time_point now = Clock::now();
	std::vector<std::pair<Clock::time_point, int32_t>> due;
	for (const auto& [id, timer] : timers)
		if (timer.due <= now) due.emplace_back(timer.due, id);
	std::sort(due.begin(), due.end());
	for (const auto& [time, id] : due) {
		if (stopping || closing) return;
		auto found = timers.find(id);
		// An earlier callback cleared it.
		if (found == timers.end()) continue;
		v8::HandleScope scope(current);
		v8::Local<v8::Function> callback = found->second.callback.Get(current);
		if (found->second.repeats) found->second.due = Clock::now() + found->second.interval;
		else timers.erase(found);
		v8::TryCatch caught(current);
		v8::Local<v8::Value> ignored;
		(void)callback->Call(local, local->Global(), 0, nullptr).ToLocal(&ignored);
		report_caught(local, caught);
		end_task(local);
	}
}

std::optional<Clock::time_point> WorkerRuntime::next_timer_due() const {
	std::optional<Clock::time_point> next;
	for (const auto& [id, timer] : timers)
		if (!next || timer.due < *next) next = timer.due;
	return next;
}

// Drains microtasks and reports rejections that remained unhandled through the end of this task (allowing synchronous
// .catch() attachment within the same task).
void WorkerRuntime::end_task(v8::Local<v8::Context> local) {
	v8::Isolate* current = local->GetIsolate();
	if (stopping) return;
	current->PerformMicrotaskCheckpoint();
	if (rejections.empty() || stopping) return;
	v8::HandleScope scope(current);
	std::vector<std::pair<v8::Global<v8::Promise>, v8::Global<v8::Value>>> pending;
	pending.swap(rejections);
	for (auto& [promise, reason] : pending) report_error(local, reason.Get(current), v8::Local<v8::Message>(), true);
}

v8::MaybeLocal<v8::Module> WorkerRuntime::module_at(v8::Local<v8::Context> local, const std::string& path, std::string& error) {
	v8::Isolate* current = local->GetIsolate();
	auto found = compiled.find(path);
	if (found != compiled.end()) return found->second.Get(current);
	auto module = modules->find(path);
	if (module == modules->end()) {
		error = path + " doesn't exist";
		return {};
	}
	v8::EscapableHandleScope scope(current);
	v8::TryCatch caught(current);
	v8::ScriptOrigin origin(js_text(current, path), 0, 0, false, -1, v8::Local<v8::Value>(), false, false, true);
	v8::ScriptCompiler::Source source(js_text(current, module->second.javascript), origin);
	v8::Local<v8::Module> compiled_module;
	if (!v8::ScriptCompiler::CompileModule(current, &source).ToLocal(&compiled_module)) {
		v8::Local<v8::Message> message = caught.Message();
		int line = message.IsEmpty() ? 0 : message->GetLineNumber(local).FromMaybe(0);
		int column = message.IsEmpty() ? 0 : message->GetStartColumn(local).FromMaybe(0) + 1;
		error = path + ":" + std::to_string(line) + ":" + std::to_string(column) + ": " + utf8_of(current, caught.Exception());
		return {};
	}
	compiled.emplace(path, v8::Global<v8::Module>(current, compiled_module));
	module_paths.emplace(compiled_module->GetIdentityHash(), std::make_pair(v8::Global<v8::Module>(current, compiled_module), path));
	return scope.Escape(compiled_module);
}

std::string WorkerRuntime::path_of_module(v8::Local<v8::Module> module) const {
	auto range = module_paths.equal_range(module->GetIdentityHash());
	for (auto at = range.first; at != range.second; ++at)
		if (at->second.first == module) return at->second.second;
	return entry;
}

void WorkerRuntime::report_caught(v8::Local<v8::Context> local, v8::TryCatch& caught) {
	if (!caught.HasCaught() || caught.HasTerminated() || stopping) return;
	report_error(local, caught.Exception(), caught.Message(), false);
}

// Dispatches uncaught exceptions to the worker's `onerror` and `'error'` listeners first; suppressing the event there
// prevents forwarding to the main-thread Worker. Unhandled promise rejections bypass worker `'error'` listeners (which
// only receive synchronous errors in browsers) and forward directly to the main thread.
void WorkerRuntime::report_error(v8::Local<v8::Context> local, v8::Local<v8::Value> exception, v8::Local<v8::Message> message, bool rejected) {
	v8::Isolate* current = local->GetIsolate();
	if (stopping) return;
	v8::HandleScope scope(current);
	if (message.IsEmpty()) message = v8::Exception::CreateMessage(current, exception);
	WorkerError error;
	error.message = rejected ? "Uncaught (in promise) " + utf8_of(current, exception) : utf8_of(current, message->Get());
	v8::Local<v8::Value> filename = message->GetScriptResourceName();
	error.filename = !filename.IsEmpty() && filename->IsString() ? utf8_of(current, filename) : std::string();
	error.lineno = message->GetLineNumber(local).FromMaybe(0);
	error.colno = message->GetStartColumn(local).FromMaybe(0) + 1;
	v8::Local<v8::Value> stack = exception->IsObject() ? property(local, exception.As<v8::Object>(), "stack") : v8::Local<v8::Value>();
	error.stack = !stack.IsEmpty() && stack->IsString() ? utf8_of(current, stack) : utf8_of(current, exception);
	v8::Local<v8::StackTrace> trace = message->GetStackTrace();
	for (int at = 0; !trace.IsEmpty() && at < trace->GetFrameCount(); ++at) {
		v8::Local<v8::StackFrame> frame = trace->GetFrame(current, at);
		error.frames.push_back(WorkerStackFrame{utf8_of(current, frame->GetScriptName()), utf8_of(current, frame->GetFunctionName()), frame->GetLineNumber()});
	}
	if (!rejected && !dispatching_error && !dispatch_error.IsEmpty()) {
		v8::Local<v8::Object> init = v8::Object::New(current);
		init->CreateDataProperty(local, v8::String::NewFromUtf8Literal(current, "message"), js_text(current, error.message)).Check();
		init->CreateDataProperty(local, v8::String::NewFromUtf8Literal(current, "filename"), js_text(current, error.filename)).Check();
		init->CreateDataProperty(local, v8::String::NewFromUtf8Literal(current, "lineno"), v8::Integer::New(current, error.lineno)).Check();
		init->CreateDataProperty(local, v8::String::NewFromUtf8Literal(current, "colno"), v8::Integer::New(current, error.colno)).Check();
		init->CreateDataProperty(local, v8::String::NewFromUtf8Literal(current, "error"), exception).Check();
		init->CreateDataProperty(local, v8::String::NewFromUtf8Literal(current, "stack"), js_text(current, error.stack)).Check();
		v8::Local<v8::Value> argument = init;
		v8::Local<v8::Value> prevented;
		dispatching_error = true;
		v8::TryCatch caught(current);
		bool dispatched = dispatch_error.Get(current)->Call(local, local->Global(), 1, &argument).ToLocal(&prevented);
		// Re-entering report_error while `dispatching_error` is true skips worker error handlers so a throwing `onerror`
		// cannot recurse infinitely.
		if (!dispatched && caught.HasCaught() && !caught.HasTerminated()) report_error(local, caught.Exception(), caught.Message(), false);
		dispatching_error = false;
		if (!dispatched || prevented->BooleanValue(current)) return;
	}
	worker_errors.fetch_add(1, std::memory_order_relaxed);
	send(std::move(error));
}

void WorkerRuntime::forget_rejection(v8::Local<v8::Promise> promise) {
	auto found = std::find_if(rejections.begin(), rejections.end(), [&promise](const auto& rejection) { return rejection.first == promise; });
	if (found != rejections.end()) rejections.erase(found);
}

// Reset all v8::Global handles before Isolate::Dispose.
void WorkerRuntime::release_handles() {
	timers.clear();
	rejections.clear();
	compiled.clear();
	module_paths.clear();
	dispatch_message.Reset();
	dispatch_error.Reset();
	dispatch_socket.Reset();
	dispatch_notify.Reset();
}

// Worker module closure loaded on the main thread (stripped via amaro on the main isolate in dev/editor runs, or read
// pre-stripped in exported builds).
struct WorkerSources {
	std::shared_ptr<WorkerModules> modules = std::make_shared<WorkerModules>();
	String error; // a strip error, or the refused import, when not empty
};

WorkerSources worker_sources(Runtime& runtime, const String& entry, const ModuleSettings& settings) {
	WorkerSources sources;
	bool stripped_at_export = godot::scripts_stripped_at_export();
	auto imports_of = [&](const std::string& module) -> std::optional<std::vector<godot::WorkerModuleImport>> {
		String path = String::utf8(module.c_str());
		if (!sources.error.is_empty() || !godot::FileAccess::file_exists(path)) return std::nullopt;
		String javascript = godot::FileAccess::get_file_as_string(path);
		if (!stripped_at_export) {
			String stripped;
			if (!runtime.strip_worker_module(javascript, path, stripped, sources.error)) return std::nullopt;
			javascript = stripped;
		}
		WorkerModule& worker_module = (*sources.modules)[module];
		worker_module.javascript = utf8_std_string(javascript);
		for (const ScannedImport& scanned : scan_static_imports(worker_module.javascript)) {
			ImportResolution resolution = resolve_import(string_from_utf8(scanned.specifier), path, settings);
			// worker_closure refuses "godot" and worker modules before the worker starts.
			if (resolution.outcome == ImportOutcome::Script) worker_module.targets[scanned.specifier] = utf8_std_string(resolution.path);
			else worker_module.refusals[scanned.specifier] = utf8_std_string(import_error_text(resolution));
		}
		return worker_module_imports(worker_module.javascript, path, settings);
	};
	godot::WorkerClosure closure = godot::worker_closure(utf8_std_string(entry), imports_of);
	if (sources.error.is_empty() && closure.refused) sources.error = string_from_utf8(godot::refused_worker_import_text(*closure.refused));
	return sources;
}

v8::Local<v8::String> init_key(v8::Isolate* isolate, const char* name) {
	return v8::String::NewFromUtf8(isolate, name).ToLocalChecked();
}

// Delivers `error` to G.$worker_error(id, init); if not prevented, logs via push_error and breaks in the editor debugger.
void deliver_error(Runtime& runtime, v8::Local<v8::Function> deliver, int64_t id, const std::string& entry, const WorkerError& error) {
	v8::Isolate* isolate = runtime.isolate;
	v8::Local<v8::Context> local = runtime.local_context();
	v8::Local<v8::Object> init = v8::Object::New(isolate);
	init->CreateDataProperty(local, init_key(isolate, "message"), js_text(isolate, error.message)).Check();
	init->CreateDataProperty(local, init_key(isolate, "filename"), js_text(isolate, error.filename)).Check();
	init->CreateDataProperty(local, init_key(isolate, "lineno"), v8::Integer::New(isolate, error.lineno)).Check();
	init->CreateDataProperty(local, init_key(isolate, "colno"), v8::Integer::New(isolate, error.colno)).Check();
	init->CreateDataProperty(local, init_key(isolate, "stack"), js_text(isolate, error.stack)).Check();
	v8::Local<v8::Value> arguments[2] = {v8::Number::New(isolate, static_cast<double>(id)), init};
	v8::TryCatch caught(isolate);
	runtime.mark_engine_boundary(caught);
	v8::Local<v8::Value> prevented;
	if (!deliver->Call(local, v8::Undefined(isolate), 2, arguments).ToLocal(&prevented)) {
		runtime.report(caught, "a Worker's error handler");
		return;
	}
	if (prevented->BooleanValue(isolate)) return;
	// V8's error.stack begins with the summary line already in error.message; append only the "    at ..." frames.
	size_t frames = error.stack.find('\n');
	String text = String::utf8(error.message.c_str());
	if (frames != std::string::npos) text += String::utf8(error.stack.substr(frames).c_str());
	else if (!error.filename.empty()) text += String(" (") + String::utf8(error.filename.c_str()) + ":" + String::num_int64(error.lineno) + ":" + String::num_int64(error.colno) + ")";
	godot::UtilityFunctions::push_error("TypeScript: the worker of ", String::utf8(entry.c_str()), ": ", text);
	godot::TypeScriptLanguage* language = godot::TypeScriptLanguage::get_singleton();
	if (language == nullptr || !language->is_editor_debugger_active()) return;
	std::vector<godot::TypeScriptStackLevel> levels;
	for (const WorkerStackFrame& frame : error.frames) {
		godot::TypeScriptStackLevel level;
		level.source = String::utf8(frame.source.c_str());
		level.line = frame.line;
		level.function = String::utf8(frame.function.c_str());
		levels.push_back(level);
	}
	language->break_in_editor_debugger(String("JavaScript error in the worker of ") + String::utf8(entry.c_str()) + ": " + String::utf8(error.message.c_str()), levels);
}

v8::Local<v8::Function> namespace_function(Runtime& runtime, const char* name) {
	v8::Local<v8::Value> found = property(runtime.local_context(), runtime.namespace_object.Get(runtime.isolate), name);
	return found->IsFunction() ? found.As<v8::Function>() : v8::Local<v8::Function>();
}

int64_t worker_id_of(v8::Local<v8::Value> value) {
	return value->IsNumber() ? static_cast<int64_t>(value.As<v8::Number>()->Value()) : 0;
}

}

std::vector<godot::WorkerModuleImport> worker_module_imports(std::string_view javascript, const String& path, const ModuleSettings& settings) {
	std::vector<godot::WorkerModuleImport> imports;
	for (const ResolvedImport& imported : resolved_imports(javascript, path, settings)) {
		if (imported.type_only) continue;
		const ImportResolution& resolution = imported.resolution;
		bool named = resolution.outcome == ImportOutcome::Script || resolution.outcome == ImportOutcome::WorkerScript;
		imports.push_back(godot::WorkerModuleImport{utf8_std_string(imported.specifier), named ? utf8_std_string(resolution.path) : std::string(), resolution.outcome == ImportOutcome::WorkerScript});
	}
	return imports;
}

void start_worker(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	Runtime* runtime = Runtime::on_owning_thread();
	if (runtime == nullptr) return;
	String url = string_from_js(isolate, info[0]);
	std::shared_ptr<const ModuleSettings> settings = current_module_settings();
	String fail;
	switch (script_file_kind(url, *settings)) {
		case ScriptFileKind::WorkerTypeScript:
			if (!godot::FileAccess::file_exists(url)) fail = url + " doesn't exist";
			break;
		case ScriptFileKind::TypeScript: fail = url + " is a script, which runs on the main thread: a worker's module is named *.worker.ts"; break;
		case ScriptFileKind::ExcludedTypeScript: fail = why_not_a_script(url, *settings); break;
		case ScriptFileKind::TypeDeclaration:
		case ScriptFileKind::Other: fail = "a worker runs a .worker.ts module, named by its res:// path: new Worker(import.meta.resolve('./name.worker.ts'))"; break;
	}
	if (!fail.is_empty()) {
		isolate->ThrowException(v8::Exception::TypeError(string_to_js(isolate, String("new Worker('") + url + "'): " + fail)));
		return;
	}
	Clock::time_point started = Clock::now();
	WorkerSources sources = worker_sources(*runtime, url, *settings);
	if (!sources.error.is_empty()) {
		isolate->ThrowException(v8::Exception::TypeError(string_to_js(isolate, String("new Worker('") + url + "'): " + sources.error)));
		return;
	}
	godot::OS* os = godot::OS::get_singleton();
	// Release builds ignore TYPESCRIPT_WORKER_TEST_CA_PEM and always verify against Godot's default CA bundle.
	std::string test_ca_pem = os->is_debug_build() ? utf8_std_string(os->get_environment(WORKER_TEST_CA_VARIABLE)) : std::string();
	auto worker = std::make_shared<WorkerRuntime>(next_worker_id, utf8_std_string(url), std::move(sources.modules), std::move(test_ca_pem));
	if (worker->wake == nullptr) {
		isolate->ThrowException(v8::Exception::Error(string_to_js(isolate, String("new Worker('") + url + "'): 65,536 workers are running already")));
		return;
	}
	warm_tls_ciphersuites();
	workers_active.fetch_add(1, std::memory_order_relaxed);
	if (int error = worker->start(); error != 0) {
		workers_active.fetch_sub(1, std::memory_order_relaxed);
		isolate->ThrowException(v8::Exception::Error(string_to_js(isolate, String("new Worker('") + url + "'): the worker's thread didn't start (pthread_create error " + String::num_int64(error) + ")")));
		return;
	}
	int64_t id = next_worker_id++;
	workers_started.fetch_add(1, std::memory_order_relaxed);
	running_workers[id] = worker;
	int64_t modules = static_cast<int64_t>(worker->modules->size());
	godot::UtilityFunctions::print_verbose("TypeScript: worker ", id, " started ", url, " (", modules, modules == 1 ? " module" : " modules", " read in ",
			String::num(std::chrono::duration<double, std::milli>(Clock::now() - started).count(), 2), " ms)");
	info.GetReturnValue().Set(static_cast<double>(id));
}

void post_to_worker(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	if (Runtime::on_owning_thread() == nullptr) return;
	std::optional<SerializedMessage> message = serialized_message(isolate, isolate->GetCurrentContext(), info[1], info[2]);
	if (!message) return;
	auto found = running_workers.find(worker_id_of(info[0]));
	if (found != running_workers.end()) found->second->post(std::move(*message));
}

void terminate_worker(const v8::FunctionCallbackInfo<v8::Value>& info) {
	if (Runtime::on_owning_thread() == nullptr) return;
	auto found = running_workers.find(worker_id_of(info[0]));
	if (found == running_workers.end()) return;
	std::shared_ptr<WorkerRuntime> worker = found->second;
	running_workers.erase(found);
	worker->stop();
	godot::UtilityFunctions::print_verbose("TypeScript: worker ", worker->id, " (", String::utf8(worker->entry.c_str()), ") terminated");
}

void deliver_worker_events(Runtime& runtime) {
	if (running_workers.empty()) return;
	v8::Isolate* isolate = runtime.isolate;
	v8::HandleScope scope(isolate);
	v8::Local<v8::Context> local = runtime.local_context();
	v8::Local<v8::Function> deliver_message = namespace_function(runtime, "$worker_message");
	v8::Local<v8::Function> deliver_error_to = namespace_function(runtime, "$worker_error");
	v8::Local<v8::Function> deliver_closed = namespace_function(runtime, "$worker_closed");
	if (deliver_message.IsEmpty() || deliver_error_to.IsEmpty() || deliver_closed.IsEmpty()) return;
	// Snapshot running worker ids and re-lookup before each event because handlers can start or terminate workers.
	std::vector<int64_t> ids;
	for (const auto& [id, worker] : running_workers) ids.push_back(id);
	for (int64_t id : ids) {
		auto found = running_workers.find(id);
		if (found == running_workers.end()) continue;
		std::shared_ptr<WorkerRuntime> worker = found->second;
		auto [events, finished] = worker->take_events();
		for (WorkerEvent& event : events) {
			if (!running_workers.contains(id)) break;
			v8::HandleScope event_scope(isolate);
			if (WorkerError* error = std::get_if<WorkerError>(&event)) {
				deliver_error(runtime, deliver_error_to, id, worker->entry, *error);
				continue;
			}
			v8::TryCatch caught(isolate);
			runtime.mark_engine_boundary(caught);
			v8::Local<v8::Value> data;
			if (!deserialized_message(isolate, local, std::get<SerializedMessage>(event)).ToLocal(&data)) {
				runtime.report(caught, String("a message from the worker of ") + String::utf8(worker->entry.c_str()));
				continue;
			}
			v8::Local<v8::Value> arguments[2] = {v8::Number::New(isolate, static_cast<double>(id)), data};
			if (deliver_message->Call(local, v8::Undefined(isolate), 2, arguments).IsEmpty()) runtime.report(caught, "a Worker's message handler");
		}
		if (!finished || !running_workers.contains(id)) continue;
		running_workers.erase(id);
		worker->stop();
		godot::UtilityFunctions::print_verbose("TypeScript: worker ", id, " (", String::utf8(worker->entry.c_str()), ") closed itself");
		v8::TryCatch caught(isolate);
		v8::Local<v8::Value> argument = v8::Number::New(isolate, static_cast<double>(id));
		if (deliver_closed->Call(local, v8::Undefined(isolate), 1, &argument).IsEmpty()) runtime.report(caught, "a Worker's close");
	}
}

void terminate_all_workers() {
	std::map<int64_t, std::shared_ptr<WorkerRuntime>> stopping;
	stopping.swap(running_workers);
	for (auto& [id, worker] : stopping) worker->stop();
}

godot::Dictionary worker_statistics() {
	godot::Dictionary statistics;
	statistics["active"] = workers_active.load(std::memory_order_relaxed);
	statistics["started"] = workers_started.load(std::memory_order_relaxed);
	statistics["terminated"] = workers_ended.load(std::memory_order_relaxed);
	statistics["errors"] = worker_errors.load(std::memory_order_relaxed);
	statistics["active_sockets"] = active_worker_sockets();
	statistics["socket_polls"] = worker_socket_polls();
	statistics["shared_regions"] = open_shared_regions();
	statistics["open_region_mappings"] = open_region_mappings();
	int64_t pending_events = 0;
	for (const auto& [id, worker] : running_workers) pending_events += worker->pending_events.load(std::memory_order_relaxed);
	statistics["pending_events"] = pending_events;
	return statistics;
}

namespace {

// Callback for import.meta.resolve(specifier) (`info.Data()` holds the referrer module's res:// path). Resolves
// without checking whether the target file exists on disk, matching browser import.meta.resolve.
void resolve_from_module(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	String specifier = string_from_js(isolate, info[0]);
	String referrer = string_from_js(isolate, info.Data());
	if (specifier == "godot") return info.GetReturnValue().Set(info[0]);
	String path = specifier_path(specifier, referrer, *current_module_settings());
	if (path.is_empty()) {
		ImportResolution unmapped;
		isolate->ThrowException(v8::Exception::TypeError(string_to_js(isolate, String("import.meta.resolve('") + specifier + "'): " + import_error_text(unmapped))));
		return;
	}
	info.GetReturnValue().Set(string_to_js(isolate, path));
}

}

void initialize_module_meta(v8::Local<v8::Context> context, v8::Local<v8::Object> meta, const String& path) {
	v8::Isolate* isolate = context->GetIsolate();
	v8::Local<v8::String> url = string_to_js(isolate, path);
	meta->CreateDataProperty(context, v8::String::NewFromUtf8Literal(isolate, "url"), url).Check();
	meta->CreateDataProperty(context, v8::String::NewFromUtf8Literal(isolate, "resolve"), v8::Function::New(context, resolve_from_module, url, 1).ToLocalChecked()).Check();
}

}
