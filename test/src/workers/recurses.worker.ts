// Unbounded recursion fixture: verifies V8's stack guard throws RangeError before overflowing the pthread stack.
function deeper(depth: number): number {
	return deeper(depth + 1) + 1;
}

deeper(0);

export {};
