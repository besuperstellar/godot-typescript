#include "inspector.h"

#if TYPESCRIPT_V8_INSPECTOR

#include <chrono>
#include <map>
#include <optional>

#include <godot_cpp/classes/crypto.hpp>
#include <godot_cpp/classes/display_server.hpp>
#include <godot_cpp/classes/json.hpp>
#include <godot_cpp/classes/marshalls.hpp>
#include <godot_cpp/classes/os.hpp>
#include <godot_cpp/classes/project_settings.hpp>
#include <godot_cpp/classes/time.hpp>
#include <godot_cpp/variant/utility_functions.hpp>

using godot::String;

namespace jsb {

namespace {

constexpr int context_group_id = 1;

v8_inspector::StringView view_from_ascii(const std::string& text) {
	return v8_inspector::StringView(reinterpret_cast<const uint8_t*>(text.data()), text.size());
}

std::string utf8_from_view(const v8_inspector::StringView& view) {
	if (!view.is8Bit()) {
		godot::CharString text = String::utf16(reinterpret_cast<const char16_t*>(view.characters16()), static_cast<int64_t>(view.length())).utf8();
		return std::string(text.get_data(), static_cast<size_t>(text.length()));
	}
	std::string text;
	text.reserve(view.length());
	for (size_t at = 0; at < view.length(); ++at) {
		uint8_t character = view.characters8()[at];
		if (character < 0x80) {
			text.push_back(static_cast<char>(character));
		} else {
			text.push_back(static_cast<char>(0xC0 | (character >> 6)));
			text.push_back(static_cast<char>(0x80 | (character & 0x3F)));
		}
	}
	return text;
}

std::string utf8_std_string(const String& text) {
	godot::CharString utf8 = text.utf8();
	return std::string(utf8.get_data(), static_cast<size_t>(utf8.length()));
}

std::string percent_encoded_path(const std::string& path) {
	static const char hex[] = "0123456789ABCDEF";
	std::string encoded;
	for (unsigned char character : path) {
		bool kept = (character >= 'a' && character <= 'z') || (character >= 'A' && character <= 'Z') || (character >= '0' && character <= '9') || std::string("/-._~:@!$&'()*+,;=").find(static_cast<char>(character)) != std::string::npos;
		if (kept) {
			encoded.push_back(static_cast<char>(character));
		} else {
			encoded.push_back('%');
			encoded.push_back(hex[character >> 4]);
			encoded.push_back(hex[character & 0x0F]);
		}
	}
	return encoded;
}

std::string file_url_of_project() {
	std::string root = utf8_std_string(godot::ProjectSettings::get_singleton()->globalize_path("res://"));
	if (root.rfind("/", 0) == 0) return "file://" + percent_encoded_path(root);
	if (root.size() > 2 && root[1] == ':' && root[2] == '/') return "file:///" + percent_encoded_path(root);
	return "file:///res/";
}

std::string random_target_id() {
	godot::Ref<godot::Crypto> crypto;
	crypto.instantiate();
	godot::PackedByteArray bytes = crypto->generate_random_bytes(16);
	static const char hex[] = "0123456789abcdef";
	std::string id;
	for (int64_t at = 0; at < bytes.size(); ++at) {
		if (at == 4 || at == 6 || at == 8 || at == 10) id.push_back('-');
		id.push_back(hex[bytes[at] >> 4]);
		id.push_back(hex[bytes[at] & 0x0F]);
	}
	return id;
}

bool is_host_header_without_dns_name(const std::string& host) {
	if (host.empty()) return true;
	if (host[0] == '[') return true;
	std::string name = host.substr(0, host.find(':'));
	if (name == "localhost") return true;
	for (char character : name)
		if (!(character == '.' || (character >= '0' && character <= '9'))) return false;
	return true;
}

std::string lowercased(std::string text) {
	for (char& character : text)
		if (character >= 'A' && character <= 'Z') character = static_cast<char>(character - 'A' + 'a');
	return text;
}

std::string trimmed(const std::string& text) {
	size_t start = text.find_first_not_of(" \t");
	size_t end = text.find_last_not_of(" \t\r");
	return start == std::string::npos ? std::string() : text.substr(start, end - start + 1);
}

void send_bytes(godot::StreamPeerTCP& peer, const std::string& bytes) {
	godot::PackedByteArray packed;
	packed.resize(static_cast<int64_t>(bytes.size()));
	if (!bytes.empty()) memcpy(packed.ptrw(), bytes.data(), bytes.size());
	peer.put_data(packed);
}

struct HttpRequestHead {
	std::string method;
	std::string path;
	std::map<std::string, std::string> headers;
	size_t length_in_buffer = 0;
};

std::optional<HttpRequestHead> http_request_head_from(const std::string& buffer) {
	size_t header_end = buffer.find("\r\n\r\n");
	if (header_end == std::string::npos) return std::nullopt;
	HttpRequestHead head;
	head.length_in_buffer = header_end + 4;
	std::string text = buffer.substr(0, header_end);
	size_t line_end = text.find("\r\n");
	std::string request_line = text.substr(0, line_end);
	size_t at = line_end == std::string::npos ? text.size() : line_end + 2;
	while (at < text.size()) {
		size_t next = text.find("\r\n", at);
		if (next == std::string::npos) next = text.size();
		std::string line = text.substr(at, next - at);
		size_t colon = line.find(':');
		if (colon != std::string::npos) head.headers[lowercased(trimmed(line.substr(0, colon)))] = trimmed(line.substr(colon + 1));
		at = next + 2;
	}
	size_t path_start = request_line.find(' ');
	size_t path_end = path_start == std::string::npos ? std::string::npos : request_line.find(' ', path_start + 1);
	head.method = request_line.substr(0, path_start);
	head.path = path_start == std::string::npos ? std::string() : request_line.substr(path_start + 1, path_end - path_start - 1);
	return head;
}

struct WebSocketFrame {
	bool is_final = false;
	int opcode = 0;
	std::string payload;
	size_t length_in_buffer = 0;
};

std::optional<WebSocketFrame> websocket_frame_from(const std::string& buffer) {
	if (buffer.size() < 2) return std::nullopt;
	uint8_t first = static_cast<uint8_t>(buffer[0]);
	uint8_t second = static_cast<uint8_t>(buffer[1]);
	bool is_masked = (second & 0x80) != 0;
	uint64_t length = second & 0x7F;
	size_t at = 2;
	if (length == 126) {
		if (buffer.size() < 4) return std::nullopt;
		length = (static_cast<uint64_t>(static_cast<uint8_t>(buffer[2])) << 8) | static_cast<uint8_t>(buffer[3]);
		at = 4;
	} else if (length == 127) {
		if (buffer.size() < 10) return std::nullopt;
		length = 0;
		for (size_t byte = 0; byte < 8; ++byte) length = (length << 8) | static_cast<uint8_t>(buffer[2 + byte]);
		at = 10;
	}
	uint8_t mask[4] = {0, 0, 0, 0};
	if (is_masked) {
		if (buffer.size() < at + 4) return std::nullopt;
		for (size_t byte = 0; byte < 4; ++byte) mask[byte] = static_cast<uint8_t>(buffer[at + byte]);
		at += 4;
	}
	if (buffer.size() < at + length) return std::nullopt;
	WebSocketFrame frame;
	frame.is_final = (first & 0x80) != 0;
	frame.opcode = first & 0x0F;
	frame.payload = buffer.substr(at, static_cast<size_t>(length));
	if (is_masked)
		for (size_t byte = 0; byte < frame.payload.size(); ++byte) frame.payload[byte] = static_cast<char>(frame.payload[byte] ^ mask[byte % 4]);
	frame.length_in_buffer = at + static_cast<size_t>(length);
	return frame;
}

void ignore_reported_message(v8::Local<v8::Message>, v8::Local<v8::Value>) {}

void stay_responsive_while_blocked() {
	godot::DisplayServer* display = godot::DisplayServer::get_singleton();
	if (display != nullptr) display->force_process_and_drop_events();
	godot::OS::get_singleton()->delay_usec(2000);
}

}

Inspector* Inspector::start(v8::Isolate* isolate, v8::Local<v8::Context> context, const InspectorListen& listen) {
	Inspector* started = new Inspector(isolate, context, listen);
	if (started->is_listening()) return started;
	delete started;
	return nullptr;
}

Inspector::Inspector(v8::Isolate* isolate, v8::Local<v8::Context> context, const InspectorListen& listen) : isolate(isolate), context(isolate, context), endpoint(listen.endpoint), waits_for_debugger(listen.waits_for_debugger) {
	target_id = random_target_id();
	project_root_url = file_url_of_project();
	isolate->AddMessageListener(ignore_reported_message);
	v8::Local<v8::Value> console;
	if (context->Global()->Get(context, v8::String::NewFromUtf8Literal(isolate, "console")).ToLocal(&console)) inspected_console.Reset(isolate, console);
	inspector = v8_inspector::V8Inspector::create(isolate, this);
	std::string name = "Godot";
	std::string auxiliary = "{\"isDefault\":true}";
	v8_inspector::V8ContextInfo info(context, context_group_id, view_from_ascii(name));
	info.auxData = view_from_ascii(auxiliary);
	inspector->contextCreated(info);
	server.instantiate();
	godot::Error listened = server->listen(static_cast<uint16_t>(endpoint.port()), endpoint.host());
	if (listened != godot::OK) {
		godot::UtilityFunctions::push_error("TypeScript: the debugger could not listen on ", endpoint.host(), ":", endpoint.port(), " (error ", listened, ")");
		return;
	}
	listening_port = server->get_local_port();
	String shown_host = endpoint.host().contains(":") ? String("[") + endpoint.host() + "]" : endpoint.host();
	godot::UtilityFunctions::print("Debugger listening on ws://", shown_host, ":", listening_port, "/", target_id.c_str());
}

bool Inspector::is_listening() const {
	return server.is_valid() && server->is_listening();
}

Inspector::~Inspector() {
	session.reset();
	inspector.reset();
	inspected_console.Reset();
	context.Reset();
	for (auto& connection : connections) connection->peer->disconnect_from_host();
	connections.clear();
	if (server.is_valid()) server->stop();
}

void Inspector::poll() {
	if (!is_listening()) return;
	nested_poll_depth += 1;
	if (nested_poll_depth == 1 && session_ending && !paused) {
		session.reset();
		session_ending = false;
	}
	accept_connections();
	for (size_t at = 0; at < connections.size(); ++at) read_connection(*connections[at]);
	if (nested_poll_depth == 1) {
		for (size_t at = connections.size(); at > 0; --at) {
			if (!connections[at - 1]->closed) continue;
			connections[at - 1]->peer->disconnect_from_host();
			connections.erase(connections.begin() + static_cast<std::ptrdiff_t>(at - 1));
		}
	}
	nested_poll_depth -= 1;
}

void Inspector::poll_between_frames() {
	uint64_t now = godot::Time::get_singleton()->get_ticks_usec();
	if (now - last_frame_poll_usec < 10000) return;
	last_frame_poll_usec = now;
	poll();
}

void Inspector::wait_for_debugger() {
	if (!waits_for_debugger || !is_listening()) return;
	godot::UtilityFunctions::print("TypeScript: waiting for a debugger to attach (--inspect-brk)");
	waiting_for_debugger = true;
	while (waiting_for_debugger) {
		poll();
		stay_responsive_while_blocked();
	}
}

void Inspector::break_on_start() {
	if (!waits_for_debugger || session == nullptr) return;
	std::string reason = "Break on start";
	std::string details = "{}";
	session->schedulePauseOnNextStatement(view_from_ascii(reason), view_from_ascii(details));
	start_pause_scheduled = true;
}

void Inspector::suspend_scheduled_pause() {
	if (!start_pause_scheduled || session == nullptr) return;
	session->cancelPauseOnNextStatement();
	start_pause_suspended = true;
}

void Inspector::resume_scheduled_pause() {
	if (!start_pause_suspended) return;
	start_pause_suspended = false;
	if (session == nullptr) return;
	std::string reason = "Break on start";
	std::string details = "{}";
	session->schedulePauseOnNextStatement(view_from_ascii(reason), view_from_ascii(details));
}

void Inspector::forward_console() {
	v8::HandleScope scope(isolate);
	v8::Local<v8::Context> local = context.Get(isolate);
	v8::Local<v8::Value> ours;
	if (inspected_console.IsEmpty() || !local->Global()->Get(local, v8::String::NewFromUtf8Literal(isolate, "console")).ToLocal(&ours) || !ours->IsObject()) return;
	v8::TryCatch caught(isolate);
	v8::Local<v8::String> source = v8::String::NewFromUtf8Literal(isolate,
		"(inspected, ours) => {\n"
		"  for (const name of Object.keys(ours)) {\n"
		"    const own = ours[name];\n"
		"    const reported = inspected[name];\n"
		"    if (typeof own !== 'function' || typeof reported !== 'function') continue;\n"
		"    ours[name] = function (...values) { reported.apply(inspected, values); return own.apply(this, values); };\n"
		"  }\n"
		"}\n"
		"//# sourceURL=godot-inspector-console.js\n");
	v8::Local<v8::Script> script;
	v8::Local<v8::Value> installer;
	if (!v8::Script::Compile(local, source).ToLocal(&script) || !script->Run(local).ToLocal(&installer) || !installer->IsFunction()) return;
	v8::Local<v8::Value> arguments[2] = {inspected_console.Get(isolate), ours};
	if (installer.As<v8::Function>()->Call(local, v8::Undefined(isolate), 2, arguments).IsEmpty()) godot::UtilityFunctions::push_warning("TypeScript: console messages will not reach the debugger");
}

void Inspector::report_exception(v8::Local<v8::Context> context_local, v8::Local<v8::Message> message, v8::Local<v8::Value> exception, const String& text) {
	if (session == nullptr || message.IsEmpty()) return;
	std::string detail = utf8_std_string(text);
	godot::Char16String detail_wide = text.utf16();
	std::string headline = "Uncaught";
	std::string url = utf8_std_string(resource_name_text(message));
	std::unique_ptr<v8_inspector::V8StackTrace> stack;
	if (!message->GetStackTrace().IsEmpty()) stack = inspector->createStackTrace(message->GetStackTrace());
	inspector->exceptionThrown(context_local, view_from_ascii(headline), exception, v8_inspector::StringView(reinterpret_cast<const uint16_t*>(detail_wide.get_data()), static_cast<size_t>(detail_wide.length())), view_from_ascii(url), static_cast<unsigned>(message->GetLineNumber(context_local).FromMaybe(0)), static_cast<unsigned>(message->GetStartColumn(context_local).FromMaybe(0) + 1), std::move(stack), message->GetScriptOrigin().ScriptId());
}

String Inspector::resource_name_text(v8::Local<v8::Message> message) const {
	v8::Local<v8::Value> name = message->GetScriptResourceName();
	if (!name->IsString()) return String();
	v8::String::Utf8Value text(isolate, name);
	return String::utf8(*text, text.length());
}

void Inspector::runMessageLoopOnPause(int) {
	start_pause_scheduled = false;
	if (paused) return;
	paused = true;
	while (paused && session_connection != nullptr) {
		poll();
		stay_responsive_while_blocked();
	}
	paused = false;
}

void Inspector::quitMessageLoopOnPause() {
	paused = false;
}

void Inspector::runIfWaitingForDebugger(int) {
	waiting_for_debugger = false;
}

v8::Local<v8::Context> Inspector::ensureDefaultContextInGroup(int) {
	return context.Get(isolate);
}

double Inspector::currentTimeMS() {
	return std::chrono::duration<double, std::milli>(std::chrono::system_clock::now().time_since_epoch()).count();
}

std::unique_ptr<v8_inspector::StringBuffer> Inspector::resourceNameToUrl(const v8_inspector::StringView& resource_name) {
	if (project_root_url.empty()) return nullptr;
	std::string name = utf8_from_view(resource_name);
	if (name.rfind("res://", 0) != 0) return nullptr;
	std::string url = project_root_url + percent_encoded_path(name.substr(6));
	return v8_inspector::StringBuffer::create(view_from_ascii(url));
}

void Inspector::sendResponse(int, std::unique_ptr<v8_inspector::StringBuffer> message) {
	if (session_connection != nullptr && !session_connection->closed) send_text(*session_connection, utf8_from_view(message->string()));
}

void Inspector::sendNotification(std::unique_ptr<v8_inspector::StringBuffer> message) {
	if (session_connection != nullptr && !session_connection->closed) send_text(*session_connection, utf8_from_view(message->string()));
}

void Inspector::accept_connections() {
	while (server->is_connection_available()) {
		auto connection = std::make_unique<Connection>();
		connection->peer = server->take_connection();
		if (connection->peer.is_null()) return;
		connection->peer->set_no_delay(true);
		connections.push_back(std::move(connection));
	}
}

void Inspector::read_connection(Connection& connection) {
	if (connection.closed) return;
	connection.peer->poll();
	if (connection.peer->get_status() != godot::StreamPeerTCP::STATUS_CONNECTED) {
		connection.closed = true;
		if (&connection == session_connection) end_session();
		return;
	}
	int32_t available = connection.peer->get_available_bytes();
	if (available > 0) {
		godot::Array result = connection.peer->get_partial_data(available);
		godot::PackedByteArray bytes = result[1];
		connection.received.append(reinterpret_cast<const char*>(bytes.ptr()), static_cast<size_t>(bytes.size()));
	}
	if (connection.upgraded)
		read_frames(connection);
	else
		answer_http(connection);
}

void Inspector::answer_http(Connection& connection) {
	std::optional<HttpRequestHead> head = http_request_head_from(connection.received);
	if (!head.has_value()) {
		if (connection.received.size() > 16384) connection.closed = true;
		return;
	}
	connection.received.erase(0, head->length_in_buffer);
	std::map<std::string, std::string>& headers = head->headers;
	const std::string& method = head->method;
	const std::string& path = head->path;
	std::string host = headers.count("host") ? headers["host"] : utf8_std_string(endpoint.host()) + ":" + std::to_string(listening_port);
	auto respond = [&](const std::string& status, const std::string& type, const std::string& body) {
		send_bytes(**connection.peer, "HTTP/1.1 " + status + "\r\nContent-Type: " + type + "\r\nContent-Length: " + std::to_string(body.size()) + "\r\nConnection: close\r\n\r\n" + body);
		connection.closed = true;
	};
	if (!is_host_header_without_dns_name(host)) return respond("400 Bad Request", "text/plain", "Host header is not localhost or an IP address");
	if (lowercased(headers["upgrade"]) == "websocket") {
		if (path != "/" + target_id) return respond("404 Not Found", "text/plain", "Unknown target");
		if (session != nullptr || session_ending) return respond("400 Bad Request", "text/plain", "A debugger is already attached");
		String accept_source = String(headers["sec-websocket-key"].c_str()) + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
		std::string accept = utf8_std_string(godot::Marshalls::get_singleton()->raw_to_base64(accept_source.sha1_buffer()));
		send_bytes(**connection.peer, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
		connection.upgraded = true;
		session_connection = &connection;
		session = inspector->connect(context_group_id, this, v8_inspector::StringView(), v8_inspector::V8Inspector::kFullyTrusted, v8_inspector::V8Inspector::kNotWaitingForDebugger);
		godot::UtilityFunctions::print("TypeScript: debugger attached");
		read_frames(connection);
		return;
	}
	if (method != "GET") return respond("405 Method Not Allowed", "text/plain", "");
	std::string route = path.substr(0, path.find('?'));
	if (route == "/json" || route == "/json/list") return respond("200 OK", "application/json; charset=UTF-8", target_list_for_host(host));
	if (route == "/json/version") {
		godot::Dictionary version;
		version["Browser"] = "Godot/V8 " + String(v8::V8::GetVersion());
		version["Protocol-Version"] = "1.1";
		return respond("200 OK", "application/json; charset=UTF-8", utf8_std_string(godot::JSON::stringify(version, "  ")));
	}
	respond("404 Not Found", "text/plain", "");
}

std::string Inspector::target_list_for_host(const std::string& host) const {
	String socket = String(host.c_str()) + "/" + String(target_id.c_str());
	godot::Dictionary target;
	target["description"] = "Godot TypeScript (V8)";
	target["devtoolsFrontendUrl"] = "devtools://devtools/bundled/js_app.html?experiments=true&v8only=true&ws=" + socket;
	target["devtoolsFrontendUrlCompat"] = "devtools://devtools/bundled/inspector.html?experiments=true&v8only=true&ws=" + socket;
	target["faviconUrl"] = "https://godotengine.org/favicon.ico";
	target["id"] = String(target_id.c_str());
	target["title"] = godot::ProjectSettings::get_singleton()->get_setting("application/config/name", "Godot");
	target["type"] = "node";
	target["url"] = project_root_url.empty() ? String("res://") : String(project_root_url.c_str());
	target["webSocketDebuggerUrl"] = "ws://" + socket;
	godot::Array list;
	list.push_back(target);
	return utf8_std_string(godot::JSON::stringify(list, "  "));
}

void Inspector::read_frames(Connection& connection) {
	while (!connection.closed) {
		std::optional<WebSocketFrame> frame = websocket_frame_from(connection.received);
		if (!frame.has_value()) return;
		connection.received.erase(0, frame->length_in_buffer);
		if (frame->opcode == 0x1 || frame->opcode == 0x0) {
			connection.fragments += frame->payload;
			if (!frame->is_final) continue;
			std::string message = std::move(connection.fragments);
			connection.fragments.clear();
			dispatch(message);
		} else if (frame->opcode == 0x8) {
			send_frame(connection, 0x8, frame->payload.substr(0, 2));
			connection.closed = true;
			end_session();
		} else if (frame->opcode == 0x9) {
			send_frame(connection, 0xA, frame->payload);
		}
	}
}

void Inspector::dispatch(const std::string& message) {
	if (session == nullptr || session_ending) return;
	v8::HandleScope scope(isolate);
	bool ascii = true;
	for (char character : message)
		if (static_cast<unsigned char>(character) >= 0x80) {
			ascii = false;
			break;
		}
	if (ascii) {
		session->dispatchProtocolMessage(view_from_ascii(message));
		return;
	}
	godot::Char16String wide = String::utf8(message.data(), static_cast<int64_t>(message.size())).utf16();
	session->dispatchProtocolMessage(v8_inspector::StringView(reinterpret_cast<const uint16_t*>(wide.get_data()), static_cast<size_t>(wide.length())));
}

void Inspector::send_text(Connection& connection, const std::string& text) {
	send_frame(connection, 0x1, text);
}

void Inspector::send_frame(Connection& connection, int opcode, const std::string& payload) {
	std::string frame;
	frame.push_back(static_cast<char>(0x80 | opcode));
	if (payload.size() < 126) {
		frame.push_back(static_cast<char>(payload.size()));
	} else if (payload.size() <= 0xFFFF) {
		frame.push_back(static_cast<char>(126));
		frame.push_back(static_cast<char>((payload.size() >> 8) & 0xFF));
		frame.push_back(static_cast<char>(payload.size() & 0xFF));
	} else {
		frame.push_back(static_cast<char>(127));
		for (int shift = 56; shift >= 0; shift -= 8) frame.push_back(static_cast<char>((static_cast<uint64_t>(payload.size()) >> shift) & 0xFF));
	}
	frame += payload;
	send_bytes(**connection.peer, frame);
}

void Inspector::end_session() {
	if (session_connection == nullptr) return;
	session_connection = nullptr;
	session_ending = true;
	godot::UtilityFunctions::print("TypeScript: debugger detached");
	if (paused && session != nullptr) session->resume();
	paused = false;
}

}

#endif
