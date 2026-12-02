// A script's declarations entry: declarationOf(class) (src/js/script.js) with every default encoded as JSON with
// tags, and its methods. src/shared/language.cpp decodes the same text whether it comes from the main thread's compile or
// from the declarations file (declarations_from_entry, src/shared/declarations.cpp), so the two can't disagree. Any engine's
// JSON.stringify writes it: a number keeps jsb::to_variant's rule (integral within ±2^53 an int, else a float), and
// what JSON can't hold is tagged ({ $: tag, v: … }).
const declarationEntry = (() => {
	const NON_FINITE = (number) => ({ $: 'float', v: Number.isNaN(number) ? 'nan' : number > 0 ? 'inf' : '-inf' });
	const encodeNumber = (number) => (Number.isFinite(number) ? number : NON_FINITE(number));
	const SAFE = 2n ** 53n;
	const encodeBigInt = (number) => (number < SAFE && number > -SAFE ? Number(number) : { $: 'int', v: String(number) });
	// Each value class's fields, in the order jsb::to_variant reads them (src/v8/conversions.cpp).
	const VALUE_FIELDS = new Map([
		[G.Vector2, ['Vector2', ['x', 'y']]],
		[G.Vector2i, ['Vector2i', ['x', 'y']]],
		[G.Rect2, ['Rect2', ['x', 'y', 'width', 'height']]],
		[G.Rect2i, ['Rect2i', ['x', 'y', 'width', 'height']]],
		[G.Vector3, ['Vector3', ['x', 'y', 'z']]],
		[G.Vector3i, ['Vector3i', ['x', 'y', 'z']]],
		[G.Transform2D, ['Transform2D', ['xx', 'xy', 'yx', 'yy', 'ox', 'oy']]],
		[G.Vector4, ['Vector4', ['x', 'y', 'z', 'w']]],
		[G.Vector4i, ['Vector4i', ['x', 'y', 'z', 'w']]],
		[G.Plane, ['Plane', ['x', 'y', 'z', 'd']]],
		[G.Quaternion, ['Quaternion', ['x', 'y', 'z', 'w']]],
		[G.AABB, ['AABB', ['x', 'y', 'z', 'width', 'height', 'depth']]],
		[G.Basis, ['Basis', ['xx', 'xy', 'xz', 'yx', 'yy', 'yz', 'zx', 'zy', 'zz']]],
		[G.Transform3D, ['Transform3D', ['xx', 'xy', 'xz', 'yx', 'yy', 'yz', 'zx', 'zy', 'zz', 'ox', 'oy', 'oz']]],
		[G.Projection, ['Projection', ['c0x', 'c0y', 'c0z', 'c0w', 'c1x', 'c1y', 'c1z', 'c1w', 'c2x', 'c2y', 'c2z', 'c2w', 'c3x', 'c3y', 'c3z', 'c3w']]],
		[G.Color, ['Color', ['r', 'g', 'b', 'a']]],
	]);
	const PACKED = [
		[Uint8Array, 'PackedByteArray'],
		[Int32Array, 'PackedInt32Array'],
		[BigInt64Array, 'PackedInt64Array'],
		[Float32Array, 'PackedFloat32Array'],
		[Float64Array, 'PackedFloat64Array'],
	];
	const encode = (value) => {
		switch (typeof value) {
			case 'number': return encodeNumber(value);
			case 'bigint': return encodeBigInt(value);
			case 'string':
			case 'boolean': return value;
			case 'undefined': return null;
		}
		if (value === null || typeof value !== 'object') return null;
		if (Array.isArray(value)) return value.map(encode);
		if (ArrayBuffer.isView(value)) {
			for (const [type, tag] of PACKED) if (value instanceof type) return { $: tag, v: Array.from(value, (item) => (typeof item === 'bigint' ? String(item) : encodeNumber(item))) };
			return null;
		}
		if (value instanceof Map) return { $: 'Dictionary', v: Array.from(value, ([key, item]) => [encode(key), encode(item)]) };
		const valueType = VALUE_FIELDS.get(value.constructor);
		if (valueType !== undefined) return { $: valueType[0], v: valueType[1].map((field) => encodeNumber(value[field])) };
		return { $: 'Dictionary', v: Object.entries(value).map(([key, item]) => [key, encode(item)]) };
	};
	const isIndex = (key) => /^(0|[1-9][0-9]*)$/.test(key) && Number(key) < 4294967295;
	const isEnginePrototype = (prototype) => typeof prototype.constructor === 'function' && G.classes[prototype.constructor.name]?.prototype === prototype;
	// [name, length] for each own, non-symbol, non-index, function-valued property but constructor, of each prototype
	// from the class down to its engine class's: the script's methods, the nearest first.
	const methodsOf = (type) => {
		const methods = [];
		const seen = new Set();
		for (let prototype = type.prototype; prototype !== null && typeof prototype === 'object' && !isEnginePrototype(prototype); prototype = Object.getPrototypeOf(prototype)) {
			for (const key of Object.getOwnPropertyNames(prototype)) {
				if (key === 'constructor' || isIndex(key) || seen.has(key)) continue;
				const descriptor = Object.getOwnPropertyDescriptor(prototype, key);
				if (typeof descriptor?.value !== 'function') continue;
				seen.add(key);
				methods.push([key, descriptor.value.length]);
			}
		}
		return methods;
	};
	return (declaration, type) => ({
		declaration: { ...declaration, properties: declaration.properties.map((property) => (Object.hasOwn(property, 'default') ? { ...property, default: encode(property.default) } : property)) },
		methods: methodsOf(type),
	});
})();
