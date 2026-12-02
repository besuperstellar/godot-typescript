#pragma once

#include <optional>
#include <variant>

#include <godot_cpp/variant/packed_string_array.hpp>
#include <godot_cpp/variant/string.hpp>

namespace jsb {

class LoopbackEndpoint {
public:
	static std::optional<LoopbackEndpoint> from_address(const godot::String& host, int port);
	const godot::String& host() const { return bound_host; }
	int port() const { return bound_port; }

private:
	LoopbackEndpoint(const godot::String& host, int port) : bound_host(host), bound_port(port) {}
	godot::String bound_host;
	int bound_port;
};

struct InspectorNotRequested {};

struct InspectorRefused {
	godot::String reason;
};

struct InspectorListen {
	LoopbackEndpoint endpoint;
	bool waits_for_debugger;
};

using InspectorRequest = std::variant<InspectorNotRequested, InspectorRefused, InspectorListen>;

InspectorRequest inspector_request_from(const godot::PackedStringArray& user_arguments, bool is_debug_build, bool is_allowed_in_release);
bool is_loopback_address(const godot::String& host);

}
