import { MultiMesh, Node, Node2D, OggPacketSequence, ShaderMaterial, Time, Transform2D, Vector2 } from 'godot';

export default class OperationsBench extends Node {
	processed = 0;

	bump(x: number): number {
		return x + 1;
	}

	override _process(_delta: number): void {
		this.processed++;
	}

	run(node: Node2D, n: number): Record<string, number> {
		const now = (): number => Time.get_ticks_usec();
		const result: Record<string, number> = {};
		let started = now();
		for (let i = 0; i < n; i++) Time.get_ticks_usec();
		result.static_call_no_args = now() - started;
		started = now();
		for (let i = 0; i < n; i++) node.get_child_count();
		result.instance_call_returns_int = now() - started;
		started = now();
		for (let i = 0; i < n; i++) node.set_rotation(i * 0.001);
		result.instance_call_float_arg = now() - started;
		started = now();
		for (let i = 0; i < n; i++) node.rotation = i * 0.001;
		result.property_set_float = now() - started;
		started = now();
		for (let i = 0; i < n; i++) node.set_position(new Vector2(i, 0));
		result.instance_call_vector2_arg = now() - started;
		started = now();
		for (let i = 0; i < n; i++) node.position = new Vector2(i, 0);
		result.property_set_vector2 = now() - started;
		started = now();
		let sum = 0;
		for (let i = 0; i < n; i++) sum += node.get_position().x;
		result.instance_call_returns_vector2 = now() - started;
		started = now();
		for (let i = 0; i < n; i++) sum += node.position.x;
		result.property_get_vector2 = now() - started;
		started = now();
		let v = new Vector2(0, 0);
		const step = new Vector2(1, 2);
		for (let i = 0; i < n; i++) v = v.add(step.multiply(0.5));
		result.vector_math = now() - started;
		started = now();
		let total = 0;
		for (let i = 0; i < n * 10; i++) total += i * 0.5;
		result.pure_loop_x10 = now() - started;
		if (sum < 0 || v.x < 0 || total < 0) result.never = 1;
		return result;
	}

	namedCalls(node: Node2D, n: number): Record<string, number> {
		const now = (): number => Time.get_ticks_usec();
		const result: Record<string, number> = {};
		const material = new ShaderMaterial();
		if (!node.has_user_signal('landed')) node.add_user_signal('landed');
		let found = 0;
		let started = now();
		for (let i = 0; i < n; i++) material.set_shader_parameter('landed_at', i);
		result.name_set_shader_parameter = now() - started;
		started = now();
		for (let i = 0; i < n; i++) node.emit_signal('landed', node);
		result.name_emit_signal = now() - started;
		started = now();
		for (let i = 0; i < n; i++) node.call('get_child_count');
		result.name_call = now() - started;
		started = now();
		for (let i = 0; i < n; i++) if (node.has_method('get_child_count')) found++;
		result.name_has_method = now() - started;
		started = now();
		for (let i = 0; i < n; i++) node.set('rotation', i * 0.001);
		result.name_set = now() - started;
		started = now();
		for (let i = 0; i < n; i++) if (node.get('rotation') !== null) found++;
		result.name_get = now() - started;
		started = now();
		for (let i = 0; i < n; i++) if (node.get_node_or_null('.') !== null) found++;
		result.name_get_node = now() - started;
		if (found < 0) result.never = 1;
		return result;
	}

	packedInt64RoundTrip(n: number): number {
		const sequence = new OggPacketSequence();
		const positions = new BigInt64Array(1024);
		for (let i = 0; i < positions.length; i++) positions[i] = BigInt(i);
		let kept = 0;
		const started = Time.get_ticks_usec();
		for (let i = 0; i < n; i++) {
			sequence.set_packet_granule_positions(positions);
			kept += sequence.get_packet_granule_positions().length;
		}
		return kept < 0 ? -1 : Time.get_ticks_usec() - started;
	}

	multimesh(mesh: MultiMesh, count: number, frames: number): Record<string, number> {
		mesh.instance_count = 0;
		mesh.transform_format = MultiMesh.TRANSFORM_2D;
		mesh.instance_count = count;
		const result: Record<string, number> = {};
		let started = Time.get_ticks_usec();
		for (let frame = 0; frame < frames; frame++) for (let i = 0; i < count; i++) mesh.set_instance_transform_2d(i, Transform2D.from_rotation(0, new Vector2(i, frame)));
		result.per_instance_calls = (Time.get_ticks_usec() - started) / frames;
		const buffer = new Float32Array(count * 8);
		started = Time.get_ticks_usec();
		for (let frame = 0; frame < frames; frame++) {
			for (let i = 0; i < count; i++) {
				const at = i * 8;
				buffer[at] = 1;
				buffer[at + 1] = 0;
				buffer[at + 3] = i;
				buffer[at + 4] = 0;
				buffer[at + 5] = 1;
				buffer[at + 7] = frame;
			}
			mesh.set_buffer(buffer);
		}
		result.one_bulk_write = (Time.get_ticks_usec() - started) / frames;
		return result;
	}
}
