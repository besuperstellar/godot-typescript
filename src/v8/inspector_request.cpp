#include "inspector_request.h"

using godot::String;

namespace jsb {

namespace {

constexpr int default_port = 9229;
constexpr const char* default_host = "127.0.0.1";

struct RequestedAddress {
	String host;
	String port_text;
};

bool is_inspect_flag(const String& argument) {
	return argument == "--inspect" || argument == "--inspect-brk" || argument.begins_with("--inspect=") || argument.begins_with("--inspect-brk=");
}

RequestedAddress requested_address_from(const String& value) {
	if (value.is_empty()) return {default_host, String()};
	if (value.begins_with("[")) {
		int64_t close = value.find("]");
		if (close < 0) return {value, String()};
		String after_host = value.substr(close + 1);
		return {value.substr(1, close - 1), after_host.begins_with(":") ? after_host.substr(1) : after_host};
	}
	if (value.is_valid_int()) return {default_host, value};
	int64_t colon = value.rfind(":");
	if (colon < 0 || value.find(":") != colon) return {value, String()};
	return {value.substr(0, colon), value.substr(colon + 1)};
}

}

std::optional<LoopbackEndpoint> LoopbackEndpoint::from_address(const String& host, int port) {
	if (!is_loopback_address(host) || port < 0 || port > 65535) return std::nullopt;
	return LoopbackEndpoint(host == "localhost" ? String(default_host) : host, port);
}

bool is_loopback_address(const String& host) {
	if (host == "localhost" || host == "::1") return true;
	return host.is_valid_ip_address() && host.begins_with("127.");
}

InspectorRequest inspector_request_from(const godot::PackedStringArray& user_arguments, bool is_debug_build, bool is_allowed_in_release) {
	String flag;
	for (int64_t at = 0; at < user_arguments.size(); ++at)
		if (is_inspect_flag(user_arguments[at])) flag = user_arguments[at];
	if (flag.is_empty()) return InspectorNotRequested{};
	if (!is_debug_build && !is_allowed_in_release)
		return InspectorRefused{String("TypeScript: ") + flag + " is ignored in a release build; the project setting typescript/v8/debugger/allow_in_release allows it"};
	int64_t equals = flag.find("=");
	RequestedAddress address = requested_address_from(equals < 0 ? String() : flag.substr(equals + 1));
	int port = default_port;
	if (!address.port_text.is_empty()) {
		int64_t requested_port = address.port_text.is_valid_int() ? address.port_text.to_int() : -1;
		if (requested_port < 0 || requested_port > 65535) return InspectorRefused{String("TypeScript: ") + flag + ": " + address.port_text + " is not a port"};
		port = static_cast<int>(requested_port);
	}
	std::optional<LoopbackEndpoint> endpoint = LoopbackEndpoint::from_address(address.host, port);
	if (!endpoint.has_value())
		return InspectorRefused{String("TypeScript: ") + flag + " was refused: the debugger listens only on a loopback address (127.0.0.1, ::1 or localhost), because anyone who reaches its port can run code in the game. Forward the port instead (adb forward, ssh -L)"};
	return InspectorListen{*endpoint, flag.begins_with("--inspect-brk")};
}

}
