// type-stripping-tests.ts pins the line and column of the Error below (line 3, column 102): the types before it on its
// line are blanked to spaces, so the stack names this file's own position. Moving the throw means changing that check.
export function thrown(first: number, second: ReadonlyArray<string>, third?: boolean): never { throw new Error(`positions ${first} ${second.length} ${third}`); }
