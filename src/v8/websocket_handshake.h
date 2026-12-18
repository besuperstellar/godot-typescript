#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

// Pure RFC 6455 client URL parsing, opening-handshake formatting/validation (section 4.1), and close-event resolution.
// Uses std types only so test/native/ exercises it directly; worker_websocket.cpp handles transport I/O.
namespace jsb {

struct SocketUrl {
	bool secure = false; // true for wss:, false for ws:
	std::string host;    // IPv6 literals stored without enclosing brackets
	bool host_is_ipv6 = false;
	uint16_t port = 0;  // explicit port, or 80 (ws:) / 443 (wss:)
	std::string path;   // percent-encoded path + query, defaulting to "/"
};

// Parses a ws: or wss: URL, returning nullopt on unsupported schemes, missing hosts, userinfo, fragments, or ports
// outside 1..65535.
std::optional<SocketUrl> parse_socket_url(std::string_view url);
// Formats the HTTP Host header, omitting `:port` when `url.port` matches the scheme default.
std::string host_header(const SocketUrl& url);
// Formats the HTTP/1.1 WebSocket upgrade request, including Sec-WebSocket-Protocol when `protocols` is non-empty.
std::string upgrade_request(const SocketUrl& url, std::string_view key, const std::vector<std::string>& protocols);

// Maximum byte length accepted for the server's HTTP response header block (including "\r\n\r\n").
constexpr size_t UPGRADE_RESPONSE_LIMIT = 16 * 1024;

enum class HandshakeOutcome { Incomplete, Upgraded, Refused };
struct HandshakeVerdict {
	HandshakeOutcome outcome = HandshakeOutcome::Incomplete;
	std::string selected_protocol; // empty when the server selected no subprotocol
	std::string failure;           // refusal reason when `outcome == Refused`
	size_t head_length = 0;        // offset past "\r\n\r\n" where WebSocket frame bytes begin
};
// Validates `received` against `expected_accept` and offered `protocols` (no extensions are offered); returns
// Incomplete until "\r\n\r\n" arrives or UPGRADE_RESPONSE_LIMIT is exceeded.
HandshakeVerdict check_upgrade_response(std::string_view received, std::string_view expected_accept, const std::vector<std::string>& protocols);

struct CloseFacts {
	bool opened = false;         // true once the HTTP 101 upgrade succeeded
	bool close_received = false; // true if a peer CLOSE frame was parsed
	uint16_t received_code = 0;  // status code from the peer CLOSE frame, or 0 if the body was empty
	std::string received_reason;
	uint16_t failed_with = 0; // local failure close code (such as 1002 protocol error or 1009 message too big)
};
// Resolved CloseEvent fields; `was_clean == false` triggers a preceding `error` event per WHATWG WebSocket spec.
struct CloseOutcome {
	int32_t code = 1006;
	std::string reason;
	bool was_clean = false;
};
// Maps `facts` to CloseEvent values: a received close frame yields a clean close (code 1005 if empty), local protocol/
// size failures yield an unclean `failed_with` code, and pre-open failures, EOF without close, or close timeout yield
// an unclean 1006.
CloseOutcome close_outcome(const CloseFacts& facts);

}
