#pragma once

#include <v8.h>

#include "inspector_request.h"

#if TYPESCRIPT_V8_INSPECTOR

#include <memory>
#include <string>
#include <vector>

#include <godot_cpp/classes/stream_peer_tcp.hpp>
#include <godot_cpp/classes/tcp_server.hpp>
#include <v8-inspector.h>

namespace jsb {

class Inspector : public v8_inspector::V8InspectorClient, public v8_inspector::V8Inspector::Channel {
public:
	static Inspector* start(v8::Isolate* isolate, v8::Local<v8::Context> context, const InspectorListen& listen);
	~Inspector() override;

	void poll();
	void poll_between_frames();
	void wait_for_debugger();
	void break_on_start();
	// Around every call into the type stripper's context (src/v8/type_stripper.cpp): break_on_start's pause would fire there.
	void suspend_scheduled_pause();
	void resume_scheduled_pause();
	void forward_console();
	void report_exception(v8::Local<v8::Context> context, v8::Local<v8::Message> message, v8::Local<v8::Value> exception, const godot::String& text);

	void runMessageLoopOnPause(int context_group_id) override;
	void quitMessageLoopOnPause() override;
	void runIfWaitingForDebugger(int context_group_id) override;
	v8::Local<v8::Context> ensureDefaultContextInGroup(int context_group_id) override;
	double currentTimeMS() override;
	std::unique_ptr<v8_inspector::StringBuffer> resourceNameToUrl(const v8_inspector::StringView& resource_name) override;

	void sendResponse(int call_id, std::unique_ptr<v8_inspector::StringBuffer> message) override;
	void sendNotification(std::unique_ptr<v8_inspector::StringBuffer> message) override;
	void flushProtocolNotifications() override {}

private:
	struct Connection {
		godot::Ref<godot::StreamPeerTCP> peer;
		std::string received;
		std::string fragments;
		bool upgraded = false;
		bool closed = false;
	};

	Inspector(v8::Isolate* isolate, v8::Local<v8::Context> context, const InspectorListen& listen);

	v8::Isolate* isolate;
	v8::Global<v8::Context> context;
	v8::Global<v8::Value> inspected_console;
	LoopbackEndpoint endpoint;
	bool waits_for_debugger;
	int listening_port = 0;
	std::string target_id;
	std::string project_root_url;
	godot::Ref<godot::TCPServer> server;
	std::vector<std::unique_ptr<Connection>> connections;
	Connection* session_connection = nullptr;
	std::unique_ptr<v8_inspector::V8Inspector> inspector;
	std::unique_ptr<v8_inspector::V8InspectorSession> session;
	bool session_ending = false;
	bool paused = false;
	bool start_pause_scheduled = false; // break_on_start's pause, until a pause happens
	bool start_pause_suspended = false;
	bool waiting_for_debugger = false;
	int nested_poll_depth = 0;
	uint64_t last_frame_poll_usec = 0;

	bool is_listening() const;
	void accept_connections();
	void read_connection(Connection& connection);
	void answer_http(Connection& connection);
	void read_frames(Connection& connection);
	void dispatch(const std::string& message);
	void send_text(Connection& connection, const std::string& text);
	void send_frame(Connection& connection, int opcode, const std::string& payload);
	void end_session();
	std::string target_list_for_host(const std::string& host) const;
	godot::String resource_name_text(v8::Local<v8::Message> message) const;
};

}

#else

#include <godot_cpp/variant/utility_functions.hpp>

namespace jsb {

class Inspector {
public:
	static Inspector* start(v8::Isolate*, v8::Local<v8::Context>, const InspectorListen&) {
		godot::UtilityFunctions::push_error("TypeScript: this build has no debugger (built with TYPESCRIPT_V8_INSPECTOR=OFF)");
		return nullptr;
	}
	void poll_between_frames() {}
	void wait_for_debugger() {}
	void break_on_start() {}
	void suspend_scheduled_pause() {}
	void resume_scheduled_pause() {}
	void forward_console() {}
	void report_exception(v8::Local<v8::Context>, v8::Local<v8::Message>, v8::Local<v8::Value>, const godot::String&) {}
};

}

#endif
