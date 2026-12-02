import { Node, print } from 'godot';

// Its _exit_tree queues a promise callback as the tree is deleted at quit: the language's last checkpoint runs it.
export default class QuitCallback extends Node {
	override _exit_tree(): void {
		void Promise.resolve().then(() => print('[threads] quit callback ran'));
	}
}
