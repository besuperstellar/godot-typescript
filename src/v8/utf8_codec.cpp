#include "utf8_codec.h"

#include <memory>

namespace jsb {

namespace {

char* view_data(v8::Local<v8::ArrayBufferView> view) {
	return static_cast<char*>(view->Buffer()->Data()) + view->ByteOffset();
}

}

void utf8_decode(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	const char* data = nullptr;
	size_t length = 0;
	if (info[0]->IsArrayBufferView()) {
		v8::Local<v8::ArrayBufferView> view = info[0].As<v8::ArrayBufferView>();
		data = view_data(view);
		length = view->ByteLength();
	} else if (info[0]->IsArrayBuffer()) {
		v8::Local<v8::ArrayBuffer> buffer = info[0].As<v8::ArrayBuffer>();
		data = static_cast<const char*>(buffer->Data());
		length = buffer->ByteLength();
	}
	if (length == 0) return info.GetReturnValue().Set(v8::String::Empty(isolate));
	v8::Local<v8::String> text;
	if (!v8::String::NewFromUtf8(isolate, data, v8::NewStringType::kNormal, static_cast<int>(length)).ToLocal(&text)) return;
	info.GetReturnValue().Set(text);
}

void utf8_encode(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	v8::Local<v8::String> text;
	if (!info[0]->ToString(isolate->GetCurrentContext()).ToLocal(&text)) return;
	size_t length = text->Utf8LengthV2(isolate);
	std::unique_ptr<v8::BackingStore> store = v8::ArrayBuffer::NewBackingStore(isolate, length);
	text->WriteUtf8V2(isolate, static_cast<char*>(store->Data()), length, v8::String::WriteFlags::kReplaceInvalidUtf8);
	v8::Local<v8::ArrayBuffer> buffer = v8::ArrayBuffer::New(isolate, std::move(store));
	info.GetReturnValue().Set(v8::Uint8Array::New(buffer, 0, length));
}

void utf8_encode_into(const v8::FunctionCallbackInfo<v8::Value>& info) {
	v8::Isolate* isolate = info.GetIsolate();
	v8::Local<v8::Context> context = isolate->GetCurrentContext();
	v8::Local<v8::String> text;
	if (!info[0]->ToString(context).ToLocal(&text)) return;
	if (!info[1]->IsArrayBufferView()) {
		isolate->ThrowException(v8::Exception::TypeError(v8::String::NewFromUtf8Literal(isolate, "encodeInto needs a Uint8Array")));
		return;
	}
	v8::Local<v8::ArrayBufferView> view = info[1].As<v8::ArrayBufferView>();
	size_t read = 0;
	size_t written = text->WriteUtf8V2(isolate, view_data(view), view->ByteLength(), v8::String::WriteFlags::kReplaceInvalidUtf8, &read);
	v8::Local<v8::Object> result = v8::Object::New(isolate);
	result->Set(context, v8::String::NewFromUtf8Literal(isolate, "read"), v8::Number::New(isolate, static_cast<double>(read))).Check();
	result->Set(context, v8::String::NewFromUtf8Literal(isolate, "written"), v8::Number::New(isolate, static_cast<double>(written))).Check();
	info.GetReturnValue().Set(result);
}

}
