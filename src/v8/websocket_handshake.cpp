#include "websocket_handshake.h"

#include <algorithm>
#include <map>

namespace jsb {

namespace {

char lower(char character) {
	return character >= 'A' && character <= 'Z' ? static_cast<char>(character - 'A' + 'a') : character;
}

std::string lowercased(std::string_view text) {
	std::string result(text);
	std::transform(result.begin(), result.end(), result.begin(), lower);
	return result;
}

bool starts_with_ignoring_case(std::string_view text, std::string_view prefix) {
	return text.size() >= prefix.size() && lowercased(text.substr(0, prefix.size())) == prefix;
}

std::string_view trimmed(std::string_view text) {
	size_t start = text.find_first_not_of(" \t");
	if (start == std::string_view::npos) return {};
	size_t end = text.find_last_not_of(" \t");
	return text.substr(start, end - start + 1);
}

bool is_url_host_character(char character) {
	unsigned char byte = static_cast<unsigned char>(character);
	return byte > 0x20 && byte < 0x7f && std::string_view("<>\"\\^`{|}%/?#[]@").find(character) == std::string_view::npos;
}

std::optional<uint16_t> port_number(std::string_view text) {
	if (text.empty() || text.size() > 5) return std::nullopt;
	uint32_t value = 0;
	for (char digit : text) {
		if (digit < '0' || digit > '9') return std::nullopt;
		value = value * 10 + static_cast<uint32_t>(digit - '0');
	}
	if (value < 1 || value > 65535) return std::nullopt;
	return static_cast<uint16_t>(value);
}

// Percent-encodes control bytes, spaces, and non-ASCII bytes in the HTTP request-target, matching WHATWG URL parsing.
std::string percent_encoded(std::string_view target) {
	static constexpr char HEX[] = "0123456789ABCDEF";
	std::string encoded;
	for (char character : target) {
		unsigned char byte = static_cast<unsigned char>(character);
		if (byte > 0x20 && byte < 0x7f) {
			encoded += character;
			continue;
		}
		encoded += '%';
		encoded += HEX[byte >> 4];
		encoded += HEX[byte & 15];
	}
	return encoded;
}

bool has_token(std::string_view list, std::string_view token) {
	while (!list.empty()) {
		size_t comma = list.find(',');
		if (lowercased(trimmed(list.substr(0, comma))) == token) return true;
		if (comma == std::string_view::npos) break;
		list.remove_prefix(comma + 1);
	}
	return false;
}

HandshakeVerdict refused(std::string failure) {
	HandshakeVerdict verdict;
	verdict.outcome = HandshakeOutcome::Refused;
	verdict.failure = std::move(failure);
	return verdict;
}

}

std::optional<SocketUrl> parse_socket_url(std::string_view url) {
	SocketUrl parsed;
	std::string_view rest;
	if (starts_with_ignoring_case(url, "wss://")) {
		parsed.secure = true;
		rest = url.substr(6);
	} else if (starts_with_ignoring_case(url, "ws://")) {
		rest = url.substr(5);
	} else {
		return std::nullopt;
	}
	if (rest.find('#') != std::string_view::npos) return std::nullopt;
	size_t authority_end = rest.find_first_of("/?");
	std::string_view authority = rest.substr(0, authority_end);
	std::string_view target = authority_end == std::string_view::npos ? std::string_view() : rest.substr(authority_end);
	std::string_view port_text;
	bool port_named = false;
	if (!authority.empty() && authority.front() == '[') {
		size_t bracket = authority.find(']');
		if (bracket == std::string_view::npos) return std::nullopt;
		std::string_view address = authority.substr(1, bracket - 1);
		if (address.empty() || address.find_first_not_of("0123456789abcdefABCDEF:.") != std::string_view::npos) return std::nullopt;
		parsed.host = std::string(address);
		parsed.host_is_ipv6 = true;
		std::string_view after = authority.substr(bracket + 1);
		if (!after.empty()) {
			if (after.front() != ':') return std::nullopt;
			port_named = true;
			port_text = after.substr(1);
		}
	} else {
		size_t colon = authority.find(':');
		parsed.host = std::string(authority.substr(0, colon));
		if (colon != std::string_view::npos) {
			port_named = true;
			port_text = authority.substr(colon + 1);
		}
		if (parsed.host.empty() || !std::all_of(parsed.host.begin(), parsed.host.end(), is_url_host_character)) return std::nullopt;
	}
	parsed.port = parsed.secure ? 443 : 80;
	// An empty port after ':' (e.g. "ws://host:/") uses the scheme's default port, matching WHATWG URL parsing.
	if (port_named && !port_text.empty()) {
		std::optional<uint16_t> port = port_number(port_text);
		if (!port) return std::nullopt;
		parsed.port = *port;
	}
	if (target.empty()) parsed.path = "/";
	else if (target.front() == '?') parsed.path = "/" + percent_encoded(target);
	else parsed.path = percent_encoded(target);
	return parsed;
}

std::string host_header(const SocketUrl& url) {
	std::string host = url.host_is_ipv6 ? "[" + url.host + "]" : url.host;
	if (url.port != (url.secure ? 443 : 80)) host += ":" + std::to_string(url.port);
	return host;
}

std::string upgrade_request(const SocketUrl& url, std::string_view key, const std::vector<std::string>& protocols) {
	std::string request = "GET " + url.path + " HTTP/1.1\r\n";
	request += "Host: " + host_header(url) + "\r\n";
	request += "Upgrade: websocket\r\n";
	request += "Connection: Upgrade\r\n";
	request += "Sec-WebSocket-Key: " + std::string(key) + "\r\n";
	request += "Sec-WebSocket-Version: 13\r\n";
	if (!protocols.empty()) {
		request += "Sec-WebSocket-Protocol: ";
		for (size_t at = 0; at < protocols.size(); ++at) request += (at == 0 ? "" : ", ") + protocols[at];
		request += "\r\n";
	}
	request += "\r\n";
	return request;
}

HandshakeVerdict check_upgrade_response(std::string_view received, std::string_view expected_accept, const std::vector<std::string>& protocols) {
	size_t end = received.substr(0, UPGRADE_RESPONSE_LIMIT).find("\r\n\r\n");
	if (end == std::string_view::npos || end + 4 > UPGRADE_RESPONSE_LIMIT) {
		if (received.size() >= UPGRADE_RESPONSE_LIMIT) return refused("the response's head is longer than 16 KiB");
		return {};
	}
	std::string_view head = received.substr(0, end);
	size_t status_end = head.find("\r\n");
	std::string_view status_line = head.substr(0, status_end);
	size_t space = status_line.find(' ');
	std::string_view version = status_line.substr(0, space);
	std::string_view status = space == std::string_view::npos ? std::string_view() : status_line.substr(space + 1);
	status = status.substr(0, status.find(' '));
	if (version != "HTTP/1.1" || status != "101") return refused("the server answered '" + std::string(status_line) + "', not 101 Switching Protocols");
	std::map<std::string, std::string> headers;
	std::string_view lines = status_end == std::string_view::npos ? std::string_view() : head.substr(status_end + 2);
	while (!lines.empty()) {
		size_t line_end = lines.find("\r\n");
		std::string_view line = lines.substr(0, line_end);
		size_t colon = line.find(':');
		if (colon == std::string_view::npos || colon == 0) return refused("the header line '" + std::string(line) + "' has no name");
		std::string name = lowercased(trimmed(line.substr(0, colon)));
		std::string value(trimmed(line.substr(colon + 1)));
		auto [found, added] = headers.emplace(name, value);
		if (!added) found->second += ", " + value;
		if (line_end == std::string_view::npos) break;
		lines.remove_prefix(line_end + 2);
	}
	auto header = [&](const std::string& name) {
		auto found = headers.find(name);
		return found == headers.end() ? std::string() : found->second;
	};
	if (lowercased(header("upgrade")) != "websocket") return refused("the Upgrade header is '" + header("upgrade") + "', not websocket");
	if (!has_token(header("connection"), "upgrade")) return refused("the Connection header is '" + header("connection") + "', without Upgrade");
	if (header("sec-websocket-accept") != expected_accept) {
		return refused("Sec-WebSocket-Accept is '" + header("sec-websocket-accept") + "', not '" + std::string(expected_accept) + "'");
	}
	if (!header("sec-websocket-extensions").empty()) return refused("the server chose the extension '" + header("sec-websocket-extensions") + "', which the client didn't offer");
	std::string selected = header("sec-websocket-protocol");
	if (!selected.empty() && std::find(protocols.begin(), protocols.end(), selected) == protocols.end()) {
		return refused("the server chose the subprotocol '" + selected + "', which the client didn't offer");
	}
	HandshakeVerdict verdict;
	verdict.outcome = HandshakeOutcome::Upgraded;
	verdict.selected_protocol = selected;
	verdict.head_length = end + 4;
	return verdict;
}

CloseOutcome close_outcome(const CloseFacts& facts) {
	CloseOutcome outcome;
	if (!facts.opened) return outcome;
	if (facts.close_received) {
		outcome.code = facts.received_code == 0 ? 1005 : facts.received_code;
		outcome.reason = facts.received_reason;
		outcome.was_clean = true;
		return outcome;
	}
	if (facts.failed_with != 0) outcome.code = facts.failed_with;
	return outcome;
}

}
