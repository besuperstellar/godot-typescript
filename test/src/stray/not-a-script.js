// Only .ts files are scripts: Godot's scan skips this file, no loader takes it and no export packs it. Evaluated, it
// would fail the run that evaluated it.
throw new Error('res://src/stray/not-a-script.js was evaluated: a .js file is not a script');
