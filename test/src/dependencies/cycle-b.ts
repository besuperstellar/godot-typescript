import { cycleA } from './cycle-a.ts';

export const cycleB = 'b';
export function otherHalf(): string {
	return cycleA;
}
