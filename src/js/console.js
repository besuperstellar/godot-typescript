{
	const valueClasses = new Set(Object.values(V));
	const describe = (value, depth) => {
		if (typeof value === 'string') return depth === 0 ? value : JSON.stringify(value);
		if (typeof value === 'bigint') return `${value}n`;
		if (typeof value === 'function') return `[Function ${value.name || 'anonymous'}]`;
		if (typeof value !== 'object' || value === null) return String(value);
		const standIn = STAND_IN_MESSAGES.get(value);
		if (standIn !== undefined) return `<${standIn}>`;
		if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
		if (valueClasses.has(value.constructor)) return `${value.constructor.name}(${Object.values(value).join(', ')})`;
		if (value instanceof G.GodotObject) return G.is_instance_valid(value) ? value.to_string() : `<freed ${value.constructor.name}>`;
		if (depth > 2) return Array.isArray(value) ? '[…]' : '{…}';
		if (Array.isArray(value)) return `[${value.map((item) => describe(item, depth + 1)).join(', ')}]`;
		if (value instanceof Map) return `Map(${[...value].map(([key, item]) => `${describe(key, depth + 1)} => ${describe(item, depth + 1)}`).join(', ')})`;
		if (ArrayBuffer.isView(value)) return `${value.constructor.name}(${value.length ?? value.byteLength})`;
		const entries = Object.entries(value).map(([key, item]) => `${key}: ${describe(item, depth + 1)}`);
		const name = value.constructor && value.constructor !== Object ? `${value.constructor.name} ` : '';
		return `${name}{ ${entries.join(', ')} }`;
	};
	const line = (values) => values.map((value) => describe(value, 0)).join(' ');
	const timers = new Map();
	const counts = new Map();
	const consoleObject = {
		log: (...values) => G.print(line(values)),
		info: (...values) => G.print(line(values)),
		debug: (...values) => G.print(line(values)),
		warn: (...values) => G.push_warning(line(values)),
		error: (...values) => G.push_error(line(values)),
		trace: (...values) => G.print(`${line(['Trace:', ...values])}\n${new Error().stack?.split('\n').slice(2).join('\n') ?? ''}`),
		assert: (condition, ...values) => {
			if (!condition) G.push_error(line(['Assertion failed:', ...values]));
		},
		time: (label = 'default') => void timers.set(label, G.Time.get_ticks_usec()),
		timeEnd: (label = 'default') => {
			const started = timers.get(label);
			if (started === undefined) return;
			timers.delete(label);
			G.print(`${label}: ${((G.Time.get_ticks_usec() - started) / 1000).toFixed(3)} ms`);
		},
		count: (label = 'default') => {
			const count = (counts.get(label) ?? 0) + 1;
			counts.set(label, count);
			G.print(`${label}: ${count}`);
		},
	};
	Object.defineProperty(globalThis, 'console', { value: consoleObject, writable: true, configurable: true, enumerable: false });
}
