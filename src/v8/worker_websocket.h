#pragma once

#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <span>
#include <string>
#include <string_view>

#include <godot_cpp/classes/crypto.hpp>
#include <godot_cpp/classes/tls_options.hpp>
#include <v8.h>

// Native backing for the worker `WebSocket` global (`WORKER_GLOBALS` in worker_runtime.cpp). Implements an RFC 6455
// client using wslay over godot-cpp's StreamPeerTCP and StreamPeerTLS on the worker thread rather than Godot's
// WebSocketPeer, because Godot's WSLPeer clears queued incoming messages as soon as it processes a close frame.
namespace jsb {

// Env var supplying a PEM CA certificate trusted by debug builds in place of Godot's CA bundle (used by test/websocket/).
constexpr const char* WORKER_TEST_CA_VARIABLE = "TYPESCRIPT_WORKER_TEST_CA_PEM";

// Runs once on the main thread before spawning the first worker thread:
// - MbedTLS initializes its static ciphersuite list without locking on the first TLS handshake
//   (mbedtls_ssl_list_ciphersuites in thirdparty/mbedtls/library/ssl_ciphersuites.c); starting a dummy handshake over
//   an empty StreamPeerBuffer populates that table without opening a socket.
// - godot-cpp caches generated IP::get_singleton() and Marshalls::get_singleton() pointers lazily without locking.
void warm_tls_ciphersuites();

// Computes RFC 6455 section 4.2.2's Sec-WebSocket-Accept header for `key`.
std::string websocket_accept_key(std::string_view key);

// Dispatches one socket event to JS; returns false when the worker is stopping or closing.
using SocketEventDispatch = std::function<bool(std::span<v8::Local<v8::Value>> arguments)>;

struct WorkerSocket;

// Per-worker WebSocket manager, accessed exclusively on that worker's thread.
struct WorkerSockets {
	const int64_t worker;
	// Debug-only PEM CA override. Each worker instantiates a distinct X509Certificate because X509CertificateMbedTLS
	// tracks active users with a non-atomic `int locks` counter.
	const std::string test_ca_pem;
	godot::Ref<godot::TLSOptions> tls_options; // lazily initialized on first wss: socket
	godot::Ref<godot::Crypto> crypto;          // lazily initialized on first socket for keys and frame masks
	std::map<int32_t, std::unique_ptr<WorkerSocket>> sockets;
	int32_t next_id = 1;
	bool flush_requested = false; // JS queued an open, send, or close since the last poll
	bool writing = false;         // last poll wrote partial outgoing bytes and more remain
	bool reading = false;         // last poll hit READ_BYTES_PER_POLL and more bytes may be waiting

	WorkerSockets(int64_t worker, std::string test_ca_pem);
	~WorkerSockets();

	void add_natives(v8::Local<v8::Context> local, v8::Local<v8::Object> natives);
	bool active() const { return !sockets.empty(); }
	bool draining() const { return flush_requested || writing || reading; }
	// Advances I/O on all sockets and dispatches `open`, queued `message`s, and `close` (erasing closed sockets first).
	void poll(v8::Local<v8::Context> local, const SocketEventDispatch& dispatch);
	// Initiates a 1001 (going away) close handshake on open sockets and aborts connecting sockets on self.close().
	void close_all();
	// Advances closing handshakes without firing JS events; returns true while any socket remains unclosed.
	bool finish_closing();
	void drop_all();
};

// Current count of unclosed sockets across all workers for runtime_statistics().workers.active_sockets.
int64_t active_worker_sockets();
// Cumulative poll count across all workers for runtime_statistics().workers.socket_polls.
int64_t worker_socket_polls();

}
