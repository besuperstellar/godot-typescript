/**
 * Marks an operational failure intended for the user, such as an unset environment variable or a
 * failed subprocess. Command entrypoints print a ToolFailure's message without a stack trace and
 * rethrow unexpected errors.
 */
export class ToolFailure extends Error {}
