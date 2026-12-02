// Throws at its top level, on purpose: listed in typescript/modules/expected_to_fail (project.godot), so the
// declarations writers and evaluate_ahead report it quietly.
throw new Error('thrown at load, on purpose');
