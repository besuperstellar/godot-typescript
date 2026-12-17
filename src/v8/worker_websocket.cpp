#include "worker_websocket.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <limits>
#include <memory>
#include <optional>
#include <utility>
#include <vector>

#include <wslay/wslay.h>

#include <godot_cpp/classes/ip.hpp>
#include <godot_cpp/classes/marshalls.hpp>
#include <godot_cpp/classes/stream_peer_buffer.hpp>
#include <godot_cpp/classes/stream_peer_tcp.hpp>
#include <godot_cpp/classes/stream_peer_tls.hpp>
#include <godot_cpp/classes/x509_certificate.hpp>
#include <godot_cpp/variant/utility_functions.hpp>

#include "runtime.h"
#include "script_files.h"
#include "websocket_handshake.h"

using godot::String;
using Clock = std::chrono::steady_clock;

namespace jsb {

namespace {

// StreamPeer::put_partial_data copies its PackedByteArray argument on every call, so slice large sends into 64 KiB
// chunks rather than copying a multi-megabyte buffer at once.
constexpr size_t SEND_PIECE_BYTES = 64 * 1024;
// Cap bytes read per socket per poll so a fast sender cannot starve worker messages and timers.
constexpr size_t READ_BYTES_PER_POLL = 1024 * 1024;
// Maximum wait for the peer's close frame once either side initiates a close handshake.
constexpr std::chrono::seconds CLOSE_TIMEOUT{5};

std::atomic<int64_t> sockets_active{0};
std::atomic<int64_t> socket_polls{0};

// Growable receive buffer backed by std::realloc so out-of-memory closes the socket with 1009 instead of aborting.
class MessageBytes {
public:
	MessageBytes() = default;
	MessageBytes(MessageBytes&& other) noexcept :
			bytes(std::exchange(other.bytes, nullptr)), length(std::exchange(other.length, 0)), capacity(std::exchange(other.capacity, 0)) {}
	MessageBytes& operator=(MessageBytes&& other) noexcept {
		if (this == &other) return *this;
		std::free(bytes);
		bytes = std::exchange(other.bytes, nullptr);
		length = std::exchange(other.length, 0);
		capacity = std::exchange(other.capacity, 0);
		return *this;
	}
	MessageBytes(const MessageBytes&) = delete;
	MessageBytes& operator=(const MessageBytes&) = delete;
	~MessageBytes() { std::free(bytes); }

	const uint8_t* data() const { return bytes; }
	size_t size() const { return length; }

	bool reserve(size_t wanted) {
		if (wanted <= capacity) return true;
		void* grown = std::realloc(bytes, wanted);
		if (grown == nullptr) return false;
		bytes = static_cast<uint8_t*>(grown);
		capacity = wanted;
		return true;
	}

	bool append(const uint8_t* data, size_t count) {
		if (count == 0) return true;
		if (count > std::numeric_limits<size_t>::max() - length) return false;
		size_t needed = length + count;
		size_t doubled = capacity > std::numeric_limits<size_t>::max() / 2 ? needed : capacity * 2;
		if (needed > capacity && !reserve(std::max(needed, doubled))) return false;
		std::memcpy(bytes + length, data, count);
		length = needed;
		return true;
	}

private:
	uint8_t* bytes = nullptr;
	size_t length = 0;
	size_t capacity = 0;
};

struct ReceivedMessage {
	bool text = false;
	MessageBytes bytes;
};

}

enum class SocketPhase { Resolving, Connecting, Securing, Handshaking, Open, Closing, Closed };

struct WorkerSocket {
	WorkerSockets& sockets;
	const int32_t id;
	const SocketUrl url;
	const std::vector<std::string> protocols;
	SocketPhase phase = SocketPhase::Resolving;

	int32_t resolve_item = godot::IP::RESOLVER_INVALID_ID;
	std::vector<String> addresses;
	size_t next_address = 0;
	godot::Ref<godot::StreamPeerTCP> tcp;
	godot::Ref<godot::StreamPeerTLS> tls; // wss: only
	std::string expected_accept;

	std::vector<uint8_t> input;  // unread bytes from the stream, consumed from `input_taken`
	size_t input_taken = 0;
	size_t read_this_poll = 0;
	std::vector<uint8_t> output; // framed wslay output awaiting stream write
	bool stream_ended = false;   // peer EOF or read/write error

	wslay_event_context_ptr frames = nullptr;
	bool receiving_data_frame = false;
	bool receiving_text = false;
	MessageBytes receiving;
	bool message_too_large = false;
	std::deque<ReceivedMessage> received;

	std::string selected_protocol;
	bool open_dispatched = false;
	CloseFacts facts;
	std::optional<Clock::time_point> close_deadline;
	std::string failure; // unclean close reason logged under --verbose

	WorkerSocket(WorkerSockets& sockets, int32_t id, SocketUrl url, std::vector<std::string> protocols) :
			sockets(sockets), id(id), url(std::move(url)), protocols(std::move(protocols)) {
		sockets_active.fetch_add(1, std::memory_order_relaxed);
	}
	~WorkerSocket();
	WorkerSocket(const WorkerSocket&) = delete;
	WorkerSocket& operator=(const WorkerSocket&) = delete;
};

namespace {

WorkerSockets& sockets_of(const v8::FunctionCallbackInfo<v8::Value>& info) {
	return *static_cast<WorkerSockets*>(info.Data().As<v8::External>()->Value());
}

WorkerSocket* socket_at(WorkerSockets& sockets, v8::Local<v8::Value> id) {
	if (!id->IsInt32()) return nullptr;
	auto found = sockets.sockets.find(id.As<v8::Int32>()->Value());
	return found == sockets.sockets.end() ? nullptr : found->second.get();
}

String godot_text(const std::string& text) {
	return String::utf8(text.data(), static_cast<int64_t>(text.size()));
}

std::string utf8_text(v8::Isolate* isolate, v8::Local<v8::Value> value) {
	v8::String::Utf8Value text(isolate, value);
	return *text == nullptr ? std::string() : std::string(*text, static_cast<size_t>(text.length()));
}

void trace(const WorkerSockets& sockets, int32_t id, const String& text) {
	godot::UtilityFunctions::print_verbose("TypeScript: worker ", sockets.worker, " WebSocket ", id, " ", text);
}

void trace(const WorkerSocket& socket, const String& text) {
	trace(socket.sockets, socket.id, text);
}

void throw_error(v8::Isolate* isolate, const char* name, const String& message) {
	v8::Local<v8::Value> error = v8::Exception::Error(string_to_js(isolate, message));
	error.As<v8::Object>()->CreateDataProperty(isolate->GetCurrentContext(), v8::String::NewFromUtf8Literal(isolate, "name"), v8::String::NewFromUtf8(isolate, name).ToLocalChecked()).Check();
	isolate->ThrowException(error);
}

godot::Ref<godot::TLSOptions> client_tls_options(WorkerSockets& sockets) {
	if (sockets.tls_options.is_valid()) return sockets.tls_options;
	if (sockets.test_ca_pem.empty()) {
		sockets.tls_options = godot::TLSOptions::client();
		return sockets.tls_options;
	}
	godot::Ref<godot::X509Certificate> authority;
	authority.instantiate();
	if (authority->load_from_string(String::utf8(sockets.test_ca_pem.c_str())) != godot::OK) return {};
	sockets.tls_options = godot::TLSOptions::client(authority);
	return sockets.tls_options;
}

godot::StreamPeer& stream_of(WorkerSocket& socket) {
	if (socket.tls.is_valid()) return *socket.tls.ptr();
	return *socket.tcp.ptr();
}

// Check connection status before calling StreamPeerTLS read/write methods, which log engine errors when disconnected.
bool stream_connected(const WorkerSocket& socket) {
	if (socket.tls.is_valid()) return socket.tls->get_status() == godot::StreamPeerTLS::STATUS_CONNECTED;
	return socket.tcp.is_valid() && socket.tcp->get_status() == godot::StreamPeerTCP::STATUS_CONNECTED;
}

void release_connection(WorkerSocket& socket) {
	if (socket.frames != nullptr) {
		wslay_event_context_free(socket.frames);
		socket.frames = nullptr;
	}
	if (socket.resolve_item != godot::IP::RESOLVER_INVALID_ID) {
		godot::IP::get_singleton()->erase_resolve_item(socket.resolve_item);
		socket.resolve_item = godot::IP::RESOLVER_INVALID_ID;
	}
	if (socket.tls.is_valid()) {
		socket.tls->disconnect_from_stream();
		socket.tls.unref();
	}
	if (socket.tcp.is_valid()) {
		socket.tcp->disconnect_from_host();
		socket.tcp.unref();
	}
}

// Transitions `socket` to Closed and releases transport resources; `failure` is logged under --verbose on unclean closes.
void end(WorkerSocket& socket, std::string failure = std::string()) {
	socket.phase = SocketPhase::Closed;
	socket.failure = std::move(failure);
	release_connection(socket);
}

// Appends up to READ_BYTES_PER_POLL bytes from the peer into `socket.input`. StreamPeerMbedTLS::get_partial_data loops
// across TLS records and discards already-read bytes if it hits close_notify (ERR_FILE_EOF), so wss: sockets call
// poll() to decrypt one TLS record and read only get_available_bytes().
void read_stream(WorkerSocket& socket) {
	if (socket.input_taken > 0) {
		socket.input.erase(socket.input.begin(), socket.input.begin() + static_cast<ptrdiff_t>(socket.input_taken));
		socket.input_taken = 0;
	}
	while (!socket.stream_ended && socket.read_this_poll < READ_BYTES_PER_POLL) {
		int64_t room = static_cast<int64_t>(READ_BYTES_PER_POLL - socket.read_this_poll);
		int64_t wanted = 0;
		if (socket.tls.is_valid()) {
			if (stream_connected(socket) && socket.tls->get_available_bytes() == 0) socket.tls->poll();
			if (!stream_connected(socket)) {
				socket.stream_ended = true;
				return;
			}
			wanted = std::min<int64_t>(socket.tls->get_available_bytes(), room);
			if (wanted <= 0) return;
		} else {
			if (!stream_connected(socket)) {
				socket.stream_ended = true;
				return;
			}
			// Request at least 1 byte on TCP when get_available_bytes() is 0 so EOF transitions StreamPeerTCP out of CONNECTED.
			wanted = std::clamp<int64_t>(socket.tcp->get_available_bytes(), 1, room);
		}
		godot::Array result = stream_of(socket).get_partial_data(static_cast<int32_t>(wanted));
		godot::PackedByteArray bytes = result[1];
		if (static_cast<int64_t>(result[0]) != godot::OK) {
			socket.stream_ended = true;
			return;
		}
		if (bytes.is_empty()) return;
		socket.input.insert(socket.input.end(), bytes.ptr(), bytes.ptr() + bytes.size());
		socket.read_this_poll += static_cast<size_t>(bytes.size());
	}
	if (socket.read_this_poll >= READ_BYTES_PER_POLL) socket.sockets.reading = true;
}

size_t write_stream(WorkerSocket& socket) {
	size_t written = 0;
	while (!socket.output.empty() && !socket.stream_ended) {
		if (!stream_connected(socket)) {
			socket.stream_ended = true;
			break;
		}
		size_t piece = std::min(socket.output.size(), SEND_PIECE_BYTES);
		godot::PackedByteArray bytes;
		bytes.resize(static_cast<int64_t>(piece));
		std::memcpy(bytes.ptrw(), socket.output.data(), piece);
		godot::Array result = stream_of(socket).put_partial_data(bytes);
		if (static_cast<int64_t>(result[0]) != godot::OK) {
			socket.stream_ended = true;
			break;
		}
		int64_t accepted = result[1];
		size_t sent = static_cast<size_t>(std::clamp<int64_t>(accepted, 0, static_cast<int64_t>(piece)));
		socket.output.erase(socket.output.begin(), socket.output.begin() + static_cast<ptrdiff_t>(sent));
		written += sent;
		if (sent < piece) break;
	}
	return written;
}

WorkerSocket& socket_of(void* user_data) {
	return *static_cast<WorkerSocket*>(user_data);
}

ssize_t receive_frame_bytes(wslay_event_context_ptr frames, uint8_t* buffer, size_t length, int, void* user_data) {
	WorkerSocket& socket = socket_of(user_data);
	size_t available = socket.input.size() - socket.input_taken;
	if (available == 0) {
		wslay_event_set_error(frames, socket.stream_ended ? WSLAY_ERR_CALLBACK_FAILURE : WSLAY_ERR_WOULDBLOCK);
		return -1;
	}
	size_t taken = std::min(length, available);
	std::memcpy(buffer, socket.input.data() + socket.input_taken, taken);
	socket.input_taken += taken;
	return static_cast<ssize_t>(taken);
}

ssize_t send_frame_bytes(wslay_event_context_ptr frames, const uint8_t* data, size_t length, int, void* user_data) {
	WorkerSocket& socket = socket_of(user_data);
	if (socket.stream_ended || socket.output.size() >= SEND_PIECE_BYTES) {
		wslay_event_set_error(frames, socket.stream_ended ? WSLAY_ERR_CALLBACK_FAILURE : WSLAY_ERR_WOULDBLOCK);
		return -1;
	}
	size_t taken = std::min(length, SEND_PIECE_BYTES - socket.output.size());
	socket.output.insert(socket.output.end(), data, data + taken);
	return static_cast<ssize_t>(taken);
}

int generate_mask(wslay_event_context_ptr, uint8_t* buffer, size_t length, void* user_data) {
	godot::PackedByteArray random = socket_of(user_data).sockets.crypto->generate_random_bytes(static_cast<int32_t>(length));
	if (static_cast<size_t>(random.size()) != length) return WSLAY_ERR_CALLBACK_FAILURE;
	std::memcpy(buffer, random.ptr(), length);
	return 0;
}

// Stops wslay reads on oversize/OOM payloads; exchange() sends close code 1009 once wslay_event_recv returns.
void refuse_message(WorkerSocket& socket, wslay_event_context_ptr frames) {
	socket.message_too_large = true;
	socket.receiving = MessageBytes();
	wslay_event_shutdown_read(frames);
}

void start_frame(wslay_event_context_ptr frames, const wslay_event_on_frame_recv_start_arg* frame, void* user_data) {
	WorkerSocket& socket = socket_of(user_data);
	socket.receiving_data_frame = !wslay_is_ctrl_frame(frame->opcode);
	if (frame->opcode == WSLAY_TEXT_FRAME || frame->opcode == WSLAY_BINARY_FRAME) {
		socket.receiving_text = frame->opcode == WSLAY_TEXT_FRAME;
		socket.receiving = MessageBytes();
	}
	if (!socket.receiving_data_frame || socket.message_too_large || frame->payload_length == 0) return;
	// Reserve the frame's declared payload up front so impossible 64-bit lengths fail before reading payload chunks.
	size_t held = socket.receiving.size();
	if (frame->payload_length > std::numeric_limits<size_t>::max() - held || !socket.receiving.reserve(held + static_cast<size_t>(frame->payload_length))) refuse_message(socket, frames);
}

// In no-buffering mode wslay streams data frames through receive_chunk while still buffering control frames internally.
void receive_chunk(wslay_event_context_ptr frames, const wslay_event_on_frame_recv_chunk_arg* chunk, void* user_data) {
	WorkerSocket& socket = socket_of(user_data);
	if (!socket.receiving_data_frame || socket.message_too_large) return;
	if (!socket.receiving.append(chunk->data, chunk->data_length)) refuse_message(socket, frames);
}

void receive_message(wslay_event_context_ptr, const wslay_event_on_msg_recv_arg* message, void* user_data) {
	WorkerSocket& socket = socket_of(user_data);
	if (message->opcode == WSLAY_CONNECTION_CLOSE) {
		socket.facts.close_received = true;
		socket.facts.received_code = message->status_code;
		if (message->msg_length > 2) socket.facts.received_reason.assign(reinterpret_cast<const char*>(message->msg) + 2, message->msg_length - 2);
		return;
	}
	if ((message->opcode != WSLAY_TEXT_FRAME && message->opcode != WSLAY_BINARY_FRAME) || socket.message_too_large) return;
	socket.received.push_back(ReceivedMessage{socket.receiving_text, std::move(socket.receiving)});
}

const wslay_event_callbacks FRAME_CALLBACKS = {receive_frame_bytes, send_frame_bytes, generate_mask, start_frame, receive_chunk, nullptr, receive_message};

// Flushes wslay frames to the stream until blocked; sets `sockets.writing` if partial progress left more queued.
void send_frames(WorkerSocket& socket) {
	size_t written = 0;
	for (;;) {
		if (socket.frames != nullptr && wslay_event_want_write(socket.frames)) wslay_event_send(socket.frames);
		size_t wrote = write_stream(socket);
		written += wrote;
		if (wrote == 0) break;
	}
	bool more = !socket.output.empty() || (socket.frames != nullptr && wslay_event_want_write(socket.frames));
	if (written > 0 && more && !socket.stream_ended) socket.sockets.writing = true;
}

// Queues and flushes a close frame with `code` for a locally detected error, then marks the close unclean.
void fail_connection(WorkerSocket& socket, uint16_t code, std::string why) {
	if (socket.frames != nullptr) {
		wslay_event_shutdown_read(socket.frames);
		wslay_event_queue_close(socket.frames, code, nullptr, 0);
		send_frames(socket);
	}
	socket.facts.close_received = false;
	socket.facts.failed_with = code;
	end(socket, std::move(why));
}

void begin_closing(WorkerSocket& socket, const String& why) {
	socket.phase = SocketPhase::Closing;
	socket.close_deadline = Clock::now() + CLOSE_TIMEOUT;
	trace(socket, why);
}

void begin_handshake(WorkerSocket& socket) {
	socket.phase = SocketPhase::Handshaking;
	String key = godot::Marshalls::get_singleton()->raw_to_base64(socket.sockets.crypto->generate_random_bytes(16));
	std::string key_text = utf8_std_string(key);
	socket.expected_accept = websocket_accept_key(key_text);
	std::string request = upgrade_request(socket.url, key_text, socket.protocols);
	socket.output.assign(request.begin(), request.end());
	trace(socket, godot_text("asking " + host_header(socket.url) + " to upgrade " + socket.url.path));
}

void begin_securing(WorkerSocket& socket) {
	socket.phase = SocketPhase::Securing;
	trace(socket, godot_text("securing the connection to " + socket.url.host));
	socket.tls.instantiate();
	if (socket.tls->connect_to_stream(socket.tcp, godot_text(socket.url.host), socket.sockets.tls_options) != godot::OK) end(socket, "the TLS handshake failed");
}

void resolve(WorkerSocket& socket) {
	if (socket.resolve_item == godot::IP::RESOLVER_INVALID_ID) return end(socket, "Godot's resolver had no room for another query");
	godot::IP* ip = godot::IP::get_singleton();
	godot::IP::ResolverStatus status = ip->get_resolve_item_status(socket.resolve_item);
	if (status == godot::IP::RESOLVER_STATUS_WAITING) return;
	if (status == godot::IP::RESOLVER_STATUS_DONE) {
		godot::Array found = ip->get_resolve_item_addresses(socket.resolve_item);
		for (int64_t at = 0; at < found.size(); ++at) {
			String address = found[at];
			if (!address.is_empty()) socket.addresses.push_back(address);
		}
	}
	ip->erase_resolve_item(socket.resolve_item);
	socket.resolve_item = godot::IP::RESOLVER_INVALID_ID;
	if (socket.addresses.empty()) return end(socket, "Godot couldn't resolve " + socket.url.host);
	socket.phase = SocketPhase::Connecting;
}

// Try resolved addresses sequentially so e.g. an IPv4-only localhost listener succeeds after ::1 refuses.
void connect(WorkerSocket& socket) {
	for (;;) {
		if (socket.tcp.is_valid()) {
			socket.tcp->poll();
			godot::StreamPeerTCP::Status status = socket.tcp->get_status();
			if (status == godot::StreamPeerTCP::STATUS_CONNECTING) return;
			if (status == godot::StreamPeerTCP::STATUS_CONNECTED) {
				socket.tcp->set_no_delay(true);
				if (socket.url.secure) begin_securing(socket);
				else begin_handshake(socket);
				return;
			}
			socket.tcp->disconnect_from_host();
			socket.tcp.unref();
		}
		if (socket.next_address == socket.addresses.size()) return end(socket, "no address of " + socket.url.host + " took the connection");
		const String& address = socket.addresses[socket.next_address++];
		trace(socket, String("connecting to ") + address + " port " + String::num_int64(socket.url.port));
		socket.tcp.instantiate();
		if (socket.tcp->connect_to_host(address, socket.url.port) != godot::OK) socket.tcp.unref();
	}
}

void secure(WorkerSocket& socket) {
	if (socket.tls->get_status() == godot::StreamPeerTLS::STATUS_HANDSHAKING) socket.tls->poll();
	godot::StreamPeerTLS::Status status = socket.tls->get_status();
	if (status == godot::StreamPeerTLS::STATUS_HANDSHAKING) return;
	if (status == godot::StreamPeerTLS::STATUS_CONNECTED) return begin_handshake(socket);
	end(socket, status == godot::StreamPeerTLS::STATUS_ERROR_HOSTNAME_MISMATCH ? "the TLS handshake failed: the certificate doesn't name " + socket.url.host : "the TLS handshake failed");
}

void handshake(WorkerSocket& socket) {
	write_stream(socket);
	read_stream(socket);
	std::string_view received(reinterpret_cast<const char*>(socket.input.data()), socket.input.size());
	HandshakeVerdict verdict = check_upgrade_response(received, socket.expected_accept, socket.protocols);
	if (verdict.outcome == HandshakeOutcome::Incomplete) {
		if (socket.stream_ended) end(socket, "the connection ended before the server's answer");
		return;
	}
	if (verdict.outcome == HandshakeOutcome::Refused) return end(socket, "the server's answer refused the upgrade: " + verdict.failure);
	socket.input_taken = verdict.head_length;
	socket.selected_protocol = verdict.selected_protocol;
	if (wslay_event_context_client_init(&socket.frames, &FRAME_CALLBACKS, &socket) != 0) return end(socket, "wslay couldn't allocate its context");
	wslay_event_config_set_no_buffering(socket.frames, 1);
	// Match browsers by imposing no fixed message-size cap; allocation failure closes with 1009.
	wslay_event_config_set_max_recv_msg_length(socket.frames, std::numeric_limits<uint64_t>::max());
	socket.facts.opened = true;
	socket.phase = SocketPhase::Open;
	trace(socket, socket.selected_protocol.empty() ? String("open") : godot_text("open, with protocol " + socket.selected_protocol));
}

void exchange(WorkerSocket& socket) {
	read_stream(socket);
	bool protocol_error = false;
	if (wslay_event_want_read(socket.frames)) {
		int received = wslay_event_recv(socket.frames);
		if (socket.message_too_large || received == WSLAY_ERR_NOMEM) return fail_connection(socket, WSLAY_CODE_MESSAGE_TOO_BIG, "a message was too large to hold");
		// wslay disables reads and returns 0 without close_received only when it queued a protocol-error close frame; stream
		// EOF returns WSLAY_ERR_CALLBACK_FAILURE instead.
		protocol_error = received == 0 && !wslay_event_get_read_enabled(socket.frames) && !wslay_event_get_close_received(socket.frames);
	}
	if (socket.facts.close_received && socket.phase == SocketPhase::Open) {
		begin_closing(socket, String("closing: the server sent ") + String::num_int64(socket.facts.received_code == 0 ? 1005 : socket.facts.received_code));
	}
	send_frames(socket);
	// RFC 6455 section 7.1.1: the close handshake completes once a close frame has been both sent and received.
	bool close_sent = wslay_event_get_close_sent(socket.frames) != 0;
	if (socket.facts.close_received && (close_sent || socket.stream_ended)) return end(socket);
	if (protocol_error) {
		socket.facts.failed_with = close_sent ? wslay_event_get_status_code_sent(socket.frames) : WSLAY_CODE_ABNORMAL_CLOSURE;
		return end(socket, "wslay found a protocol error");
	}
	if (socket.stream_ended) return end(socket, "the connection ended with no close frame");
	if (socket.close_deadline && Clock::now() >= *socket.close_deadline) return end(socket, "no close frame within 5 s");
}

void advance(WorkerSocket& socket) {
	socket.read_this_poll = 0;
	for (;;) {
		SocketPhase before = socket.phase;
		switch (socket.phase) {
			case SocketPhase::Resolving:
				resolve(socket);
				break;
			case SocketPhase::Connecting:
				connect(socket);
				break;
			case SocketPhase::Securing:
				secure(socket);
				break;
			case SocketPhase::Handshaking:
				handshake(socket);
				break;
			case SocketPhase::Open:
			case SocketPhase::Closing:
				exchange(socket);
				return;
			case SocketPhase::Closed:
				return;
		}
		if (socket.phase == before) return;
	}
}

v8::MaybeLocal<v8::Value> message_value(v8::Isolate* isolate, const ReceivedMessage& message) {
	size_t length = message.bytes.size();
	const uint8_t* data = message.bytes.data();
	if (message.text) {
		if (length > static_cast<size_t>(std::numeric_limits<int>::max())) return {};
		v8::Local<v8::String> text;
		if (!v8::String::NewFromUtf8(isolate, data == nullptr ? "" : reinterpret_cast<const char*>(data), v8::NewStringType::kNormal, static_cast<int>(length)).ToLocal(&text)) return {};
		return text;
	}
	v8::Local<v8::ArrayBuffer> buffer;
	if (!v8::ArrayBuffer::MaybeNew(isolate, length).ToLocal(&buffer)) return {};
	if (length > 0) std::memcpy(buffer->Data(), data, length);
	return buffer;
}

// Native `N.socketOpen(url, protocols) -> id`; JS WebSocket already validated scheme, fragment, and protocol tokens.
void open_socket(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	v8::Local<v8::Context> local = isolate->GetCurrentContext();
	WorkerSockets& sockets = sockets_of(info);
	std::string url_text = utf8_text(isolate, info[0]);
	std::vector<std::string> protocols;
	if (info[1]->IsArray()) {
		v8::Local<v8::Array> list = info[1].As<v8::Array>();
		for (uint32_t at = 0; at < list->Length(); ++at) {
			v8::Local<v8::Value> protocol;
			if (!list->Get(local, at).ToLocal(&protocol)) return;
			protocols.push_back(utf8_text(isolate, protocol));
		}
	}
	std::optional<SocketUrl> url = parse_socket_url(url_text);
	if (!url) {
		throw_error(isolate, "SyntaxError", godot_text("new WebSocket('" + url_text + "'): the URL needs a host, no user name, and a port from 1 to 65535"));
		return;
	}
	if (url->secure && client_tls_options(sockets).is_null()) {
		throw_error(isolate, "Error", godot_text("new WebSocket('" + url_text + "'): ") + WORKER_TEST_CA_VARIABLE + " holds no PEM certificate");
		return;
	}
	if (sockets.crypto.is_null()) sockets.crypto.instantiate();
	int32_t id = sockets.next_id++;
	auto socket = std::make_unique<WorkerSocket>(sockets, id, *url, std::move(protocols));
	trace(*socket, godot_text("connecting to " + url_text));
	String host = godot_text(url->host);
	if (host.is_valid_ip_address()) {
		socket->addresses.push_back(host);
		socket->phase = SocketPhase::Connecting;
	} else {
		socket->resolve_item = godot::IP::get_singleton()->resolve_hostname_queue_item(host);
	}
	sockets.sockets.emplace(id, std::move(socket));
	sockets.flush_requested = true;
	info.GetReturnValue().Set(id);
}

// Native `N.socketSend(id, data)`; JS WebSocket already checked readyState and unwrapped Blobs.
void send_on_socket(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	WorkerSockets& sockets = sockets_of(info);
	WorkerSocket* socket = socket_at(sockets, info[0]);
	if (socket == nullptr || socket->phase != SocketPhase::Open) return;
	wslay_event_msg message{};
	std::unique_ptr<char, decltype(&std::free)> text_bytes(nullptr, &std::free);
	std::vector<uint8_t> on_heap;
	if (info[1]->IsString()) {
		v8::Local<v8::String> text = info[1].As<v8::String>();
		size_t length = text->Utf8LengthV2(isolate);
		text_bytes.reset(static_cast<char*>(std::malloc(std::max<size_t>(length, 1))));
		if (text_bytes == nullptr) {
			throw_error(isolate, "RangeError", String("WebSocket.send: no memory for the ") + String::num_uint64(length) + "-byte message");
			return;
		}
		text->WriteUtf8V2(isolate, text_bytes.get(), length, v8::String::WriteFlags::kReplaceInvalidUtf8);
		message.opcode = WSLAY_TEXT_FRAME;
		message.msg = reinterpret_cast<const uint8_t*>(text_bytes.get());
		message.msg_length = length;
	} else if (info[1]->IsArrayBuffer()) {
		v8::Local<v8::ArrayBuffer> buffer = info[1].As<v8::ArrayBuffer>();
		message.opcode = WSLAY_BINARY_FRAME;
		message.msg = static_cast<const uint8_t*>(buffer->Data());
		message.msg_length = buffer->ByteLength();
	} else if (info[1]->IsArrayBufferView()) {
		v8::Local<v8::ArrayBufferView> view = info[1].As<v8::ArrayBufferView>();
		message.opcode = WSLAY_BINARY_FRAME;
		message.msg_length = view->ByteLength();
		// Small typed arrays live on V8's heap without an underlying ArrayBuffer until materialized; copy them directly.
		if (view->HasBuffer()) {
			message.msg = static_cast<const uint8_t*>(view->Buffer()->Data()) + view->ByteOffset();
		} else {
			on_heap.resize(message.msg_length);
			view->CopyContents(on_heap.data(), on_heap.size());
			message.msg = on_heap.data();
		}
	} else {
		isolate->ThrowException(v8::Exception::TypeError(v8::String::NewFromUtf8Literal(isolate, "WebSocket.send needs a string, an ArrayBuffer, an ArrayBufferView or a Blob")));
		return;
	}
	int queued = wslay_event_queue_msg(socket->frames, &message);
	sockets.flush_requested = true;
	if (queued == WSLAY_ERR_NOMEM) throw_error(isolate, "RangeError", String("WebSocket.send: no memory for the ") + String::num_uint64(message.msg_length) + "-byte message");
}

void close_socket(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	WorkerSockets& sockets = sockets_of(info);
	WorkerSocket* socket = socket_at(sockets, info[0]);
	if (socket == nullptr || socket->phase == SocketPhase::Closed) return;
	sockets.flush_requested = true;
	if (socket->phase < SocketPhase::Open) return end(*socket, "close() before it opened");
	if (socket->phase != SocketPhase::Open) return;
	int32_t code = info[1]->IsInt32() ? info[1].As<v8::Int32>()->Value() : 1000;
	std::string reason = utf8_text(isolate, info[2]);
	wslay_event_queue_close(socket->frames, static_cast<uint16_t>(code), reinterpret_cast<const uint8_t*>(reason.data()), reason.size());
	begin_closing(*socket, String("closing with ") + String::num_int64(code));
}

void socket_buffered(const v8::FunctionCallbackInfo<v8::Value>& info) {
	WorkerSocket* socket = socket_at(sockets_of(info), info[0]);
	if (socket == nullptr || socket->frames == nullptr) {
		info.GetReturnValue().Set(0);
		return;
	}
	info.GetReturnValue().Set(static_cast<double>(wslay_event_get_queued_msg_length(socket->frames) + socket->output.size()));
}

}

WorkerSocket::~WorkerSocket() {
	release_connection(*this);
	sockets_active.fetch_sub(1, std::memory_order_relaxed);
}

void warm_tls_ciphersuites() {
	static bool warmed = false;
	if (warmed) return;
	warmed = true;
	godot::Ref<godot::StreamPeerBuffer> empty;
	empty.instantiate();
	godot::Ref<godot::StreamPeerTLS> tls;
	tls.instantiate();
	tls->connect_to_stream(empty, "localhost", godot::TLSOptions::client());
	tls->disconnect_from_stream();
	godot::IP::get_singleton();
	godot::Marshalls::get_singleton();
}

std::string websocket_accept_key(std::string_view key) {
	String source = String::utf8(key.data(), static_cast<int64_t>(key.size())) + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
	return utf8_std_string(godot::Marshalls::get_singleton()->raw_to_base64(source.sha1_buffer()));
}

WorkerSockets::WorkerSockets(int64_t worker, std::string test_ca_pem) : worker(worker), test_ca_pem(std::move(test_ca_pem)) {}

WorkerSockets::~WorkerSockets() = default;

void WorkerSockets::add_natives(v8::Local<v8::Context> local, v8::Local<v8::Object> natives) {
	v8::Isolate* isolate = local->GetIsolate();
	v8::Local<v8::External> data = v8::External::New(isolate, this);
	auto add = [&](const char* name, v8::FunctionCallback callback) {
		natives->Set(local, v8::String::NewFromUtf8(isolate, name).ToLocalChecked(), v8::Function::New(local, callback, data).ToLocalChecked()).Check();
	};
	add("socketOpen", open_socket);
	add("socketSend", send_on_socket);
	add("socketClose", close_socket);
	add("socketBuffered", socket_buffered);
}

void WorkerSockets::poll(v8::Local<v8::Context> local, const SocketEventDispatch& dispatch) {
	if (sockets.empty()) return;
	v8::Isolate* isolate = local->GetIsolate();
	socket_polls.fetch_add(1, std::memory_order_relaxed);
	flush_requested = false;
	writing = false;
	reading = false;
	// Snapshot current socket ids so sockets opened inside event handlers wait until the next poll and closed ones skip cleanly.
	std::vector<int32_t> ids;
	for (const auto& [id, socket] : sockets) ids.push_back(id);
	for (int32_t id : ids) {
		auto found = sockets.find(id);
		if (found == sockets.end()) continue;
		WorkerSocket& socket = *found->second;
		advance(socket);
		if (socket.facts.opened && !socket.open_dispatched) {
			socket.open_dispatched = true;
			v8::HandleScope scope(isolate);
			v8::Local<v8::Value> arguments[3] = {v8::Integer::New(isolate, id), v8::String::NewFromUtf8Literal(isolate, "open"), string_to_js(isolate, godot_text(socket.selected_protocol))};
			if (!dispatch(arguments)) return;
		}
		// Deliver queued data frames before a received close frame so final server messages arrive before `onclose`.
		while (!socket.received.empty()) {
			ReceivedMessage message = std::move(socket.received.front());
			socket.received.pop_front();
			v8::HandleScope scope(isolate);
			v8::Local<v8::Value> data;
			if (!message_value(isolate, message).ToLocal(&data)) {
				socket.received.clear();
				fail_connection(socket, WSLAY_CODE_MESSAGE_TOO_BIG, "a message was too large for V8 to hold");
				break;
			}
			v8::Local<v8::Value> arguments[3] = {v8::Integer::New(isolate, id), v8::String::NewFromUtf8Literal(isolate, "message"), data};
			if (!dispatch(arguments)) return;
		}
		if (socket.phase != SocketPhase::Closed) continue;
		CloseOutcome close = close_outcome(socket.facts);
		String text = String("closed with ") + String::num_int64(close.code) + (close.reason.empty() ? String() : String(" '") + godot_text(close.reason) + "'");
		if (!close.was_clean) text += godot_text(", failed: " + socket.failure);
		trace(socket, text);
		// Erase before dispatching `onclose` so re-entrant `socket.close()` inside the handler is a no-op.
		sockets.erase(found);
		v8::HandleScope scope(isolate);
		v8::Local<v8::Value> arguments[5] = {v8::Integer::New(isolate, id), v8::String::NewFromUtf8Literal(isolate, "close"), v8::Integer::New(isolate, close.code), string_to_js(isolate, godot_text(close.reason)),
			v8::Boolean::New(isolate, close.was_clean)};
		if (!dispatch(arguments)) return;
	}
}

void WorkerSockets::close_all() {
	for (auto& [id, socket] : sockets) {
		if (socket->phase < SocketPhase::Open) {
			end(*socket, "closed with its worker before it opened");
		} else if (socket->phase == SocketPhase::Open) {
			wslay_event_queue_close(socket->frames, WSLAY_CODE_GOING_AWAY, nullptr, 0);
			begin_closing(*socket, "closing with 1001, with its worker");
		}
	}
}

bool WorkerSockets::finish_closing() {
	for (auto at = sockets.begin(); at != sockets.end();) {
		WorkerSocket& socket = *at->second;
		advance(socket);
		if (socket.phase != SocketPhase::Closed) {
			++at;
			continue;
		}
		trace(*this, at->first, "closed with its worker");
		at = sockets.erase(at);
	}
	return !sockets.empty();
}

void WorkerSockets::drop_all() {
	for (const auto& [id, socket] : sockets) trace(*this, id, "dropped unclosed with its worker");
	sockets.clear();
	tls_options.unref();
	crypto.unref();
}

int64_t active_worker_sockets() {
	return sockets_active.load(std::memory_order_relaxed);
}

int64_t worker_socket_polls() {
	return socket_polls.load(std::memory_order_relaxed);
}

}
