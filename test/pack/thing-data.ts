import { inspect, int, Resource, script } from 'godot';

// A resource of the pack, which thing.tscn holds: a background load of the scene makes it on its loader thread, where
// a declarations entry says which values the scene sets are the script's. The export check's mounted pack renames
// pieces in this file and in the scene, so only that pack's entry declares the name its scene sets, and the main
// build's, exported from the checkout, doesn't.
export default class PackThingData extends script(Resource, {
	pieces: inspect(int(1)),
	label: inspect('declared'),
}) {}
