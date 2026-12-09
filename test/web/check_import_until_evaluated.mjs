// node test/web/check_import_until_evaluated.mjs: checks the page's rule for when an import has evaluated its module
// (importUntilEvaluated, src/page/js/page.js) against each browser's sequence of outcomes, with fakes for the import,
// the registry and the frame. No headless browser reaches Safari's branch: Playwright's WebKit rejects a second import
// of a module that threw, as Chrome and Firefox do, and Safari resolves it. Exits 1 when a sequence fails.

// page.js reads document.baseURI as it loads.
globalThis.document = { baseURI: 'http://localhost/index.html' }
const { importUntilEvaluated } = await import('../../src/page/js/page.js')

const ATTEMPTS = 5
const NAMESPACE = { default: class {} }
const aborted = () => new TypeError('Failed to fetch dynamically imported module: http://localhost/scripts/ahead/a.ts')
const thrown = () => new Error('thrown at load')

// Each step is one import's outcome, the last repeating: 'abort' or 'throw' rejects, 'register' resolves after the
// module registered, and 'resolve' resolves with an empty namespace and no registration, as Safari does. Resolves with
// what importUntilEvaluated returned or threw, and the imports and frames it took.
async function run(steps) {
	let loads = 0
	let frames = 0
	let registered = false
	const errors = []
	const load = async () => {
		const step = steps[Math.min(loads, steps.length - 1)]
		loads += 1
		if (step === 'abort' || step === 'throw') {
			const error = step === 'abort' ? aborted() : thrown()
			errors.push(error)
			throw error
		}
		if (step === 'resolve') return {}
		registered = true
		return NAMESPACE
	}
	const evaluated = () => (registered ? NAMESPACE : undefined)
	const nextFrame = async () => {
		frames += 1
	}
	try {
		return { returned: await importUntilEvaluated(load, evaluated, nextFrame, ATTEMPTS), loads, frames, errors }
	} catch (error) {
		return { threw: error, loads, frames, errors }
	}
}

const CASES = [
	{
		name: "an aborted fetch, then success (Chrome's first frames)",
		steps: ['abort', 'register'],
		check: ({ returned, loads, frames }) => returned === NAMESPACE && loads === 2 && frames === 1,
	},
	{
		name: 'an evaluation error every time (Chrome and Firefox)',
		steps: ['throw'],
		check: ({ threw, loads, frames, errors }) => threw === errors.at(-1) && loads === ATTEMPTS && frames === ATTEMPTS - 1,
	},
	{
		name: 'an evaluation error, then a resolution with no registration (Safari)',
		steps: ['throw', 'resolve'],
		check: ({ threw, loads, errors }) => threw === errors[0] && loads === 2,
	},
	{
		name: 'an aborted fetch, an evaluation error, then a resolution with no registration: the evaluation error',
		steps: ['abort', 'throw', 'resolve'],
		check: ({ threw, loads, errors }) => threw === errors[1] && threw.message === 'thrown at load' && loads === 3,
	},
	{
		name: 'a resolution with no registration and no rejection before it (Safari, a second import in the same frame)',
		steps: ['resolve'],
		check: ({ threw, loads }) => threw instanceof Error && /never registered itself/.test(threw.message) && loads === 1,
	},
	{
		name: 'success at once',
		steps: ['register'],
		check: ({ returned, loads, frames }) => returned === NAMESPACE && loads === 1 && frames === 0,
	},
]

let passed = 0
let failed = 0
for (const { name, steps, check } of CASES) {
	const outcome = await run(steps)
	if (check(outcome)) {
		passed += 1
		continue
	}
	failed += 1
	const result = 'threw' in outcome ? `threw ${outcome.threw?.message ?? outcome.threw}` : `returned ${outcome.returned === NAMESPACE ? 'the namespace' : JSON.stringify(outcome.returned)}`
	console.log(`[import-until-evaluated] FAIL ${name}: ${result}, after ${outcome.loads} imports and ${outcome.frames} frames`)
}
console.log(`[import-until-evaluated] end passed=${passed} failed=${failed}`)
process.exit(failed === 0 ? 0 : 1)
