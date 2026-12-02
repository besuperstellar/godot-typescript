const Signal = G.Signal = class Signal {
	constructor(object, name) { this.object = object; this.name = name; }
	connect(callable, flags = 0) { return this.object.connect(this.name, callable, flags); }
	disconnect(callable) { this.object.disconnect(this.name, callable); }
	is_connected(callable) { return this.object.is_connected(this.name, callable); }
	emit(...values) { this.object.emit_signal(this.name, ...values); }
	get_connections() { return this.object.get_signal_connection_list(this.name); }
	has_connections() { return this.object.has_connections(this.name); }
	get_name() { return this.name; }
	get_object() { return this.object; }
};
{
	const resolveWithArguments = (resolve) => (...values) => resolve(values);
	G.to_signal = function to_signal(source, signal) {
		if (source instanceof Signal) return to_signal(source.object, source.name);
		const { promise, resolve, reject } = Promise.withResolvers();
		const error = source.connect(signal, resolveWithArguments(resolve), G.GodotObject.CONNECT_ONE_SHOT);
		if (error !== 0) reject(new Error(`to_signal could not connect to '${signal}' (error ${error})`));
		return promise;
	};
}
