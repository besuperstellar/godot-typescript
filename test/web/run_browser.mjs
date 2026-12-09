// node run_browser.mjs <chromium|firefox|webkit> <page url> <log file>: opens the page in a headless browser through
// Playwright, and writes every console message's text, bare, and every uncaught exception as "Uncaught: <text>", one
// per line, to the log and to stdout. Waits for an end line ("[typescript-test] end …", or the hello game's
// "[hello] end") or TIMEOUT seconds (default 300), and exits 0 only on a passing one: "end passed=<n> failed=0",
// "end bench", "end bunnymark" or the hello game's, whose events the caller checks. A "[typescript loader] failed:"
// line ends the run at once. EVALUATE= names an expression printed at the end, for debugging.
//
// chromium is Google Chrome, named by CHROME= (default: its macOS path on a Mac, /usr/bin/google-chrome elsewhere).
// firefox and webkit are Playwright's own builds, which `make test-export` installs into PLAYWRIGHT_BROWSERS_PATH.
import { writeFileSync } from 'node:fs'
import { platform } from 'node:os'
import { chromium, firefox, webkit } from 'playwright'

const BROWSERS = { chromium, firefox, webkit }
const [browserName, url, logFile] = process.argv.slice(2)
if (!Object.hasOwn(BROWSERS, browserName) || !url || !logFile) {
	console.error('usage: node run_browser.mjs <chromium|firefox|webkit> <page url> <log file>')
	process.exit(2)
}
const chromePath = process.env.CHROME
	?? (platform() === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome')
// --enable-unsafe-swiftshader lets Chrome draw WebGL 2 in software where there is no GPU (a CI runner).
// --js-flags=--expose-gc gives the page the collector that TypeScript.collect_garbage() calls: only Chrome has one, so
// only its runs expect the checks test/web/expected-skips.txt tags [needs gc] to run. No extensions: an extension a
// managed Chrome installs by policy can block the page's module and worklet fetches.
const CHROME_OPTIONS = {
	executablePath: chromePath,
	args: ['--enable-unsafe-swiftshader', '--js-flags=--expose-gc', '--disable-extensions', '--mute-audio'],
}
// webgl.force-enabled overrides Firefox's GPU blocklist, which refuses WebGL 2 on a Linux CI runner with no GPU
// ("AllowWebgl2:false restricts context creation on this system"), so Firefox draws it in software.
const FIREFOX_OPTIONS = { firefoxUserPrefs: { 'webgl.force-enabled': true } }
const LAUNCH_OPTIONS = { chromium: CHROME_OPTIONS, firefox: FIREFOX_OPTIONS, webkit: {} }
const timeoutMs = Number(process.env.TIMEOUT ?? 300) * 1000
const END = /^\[(?:typescript-test\] end (passed=(\d+) failed=(\d+)|bench|bunnymark)|hello\] end)$/
const LOADER_FAILED = '[typescript loader] failed:'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const lines = []
let ended = null
let loaderFailed = false
const record = text => {
	for (const line of String(text).split('\n')) {
		lines.push(line)
		console.log(line)
		const end = END.exec(line.trim())
		if (end && ended === null) ended = end
		if (line.includes(LOADER_FAILED)) loaderFailed = true
	}
}

let browser
let passed = false
try {
	browser = await BROWSERS[browserName].launch({ headless: true, ...LAUNCH_OPTIONS[browserName] })
	console.error(`run_browser: ${browserName} ${browser.version()}`)
	// The browser's own window size, not Playwright's emulated 1280 × 720 viewport: in that, Godot's web build prints
	// "ERROR: Pages in use exist at exit in PagedAllocator" as the hello game quits, which fails its log's check.
	const page = await browser.newPage({ viewport: null })
	page.on('console', message => record(message.text()))
	page.on('pageerror', error => record(`Uncaught: ${error.stack ?? error.message}`))
	const started = Date.now()
	await page.goto(url, { waitUntil: 'commit', timeout: timeoutMs })
	while (Date.now() - started < timeoutMs && ended === null && !loaderFailed) await sleep(100)
	const seconds = ((Date.now() - started) / 1000).toFixed(1)
	if (process.env.EVALUATE) {
		const evaluated = await page.evaluate(process.env.EVALUATE).catch(error => `threw ${error.message}`)
		console.error(`run_browser: EVALUATE gave ${JSON.stringify(evaluated)}`)
	}
	if (ended === null) {
		console.error(`run_browser: ${loaderFailed ? 'the page failed to load its scripts' : `no end line within ${timeoutMs / 1000} s`} (${seconds} s)`)
	} else {
		passed = ended[1] === undefined || ended[1] === 'bench' || ended[1] === 'bunnymark' || ended[3] === '0'
		console.error(`run_browser: ${passed ? 'passed' : 'FAILED'} after ${seconds} s`)
	}
} catch (error) {
	console.error(`run_browser: ${error.stack ?? error}`)
} finally {
	writeFileSync(logFile, lines.join('\n') + '\n')
	await browser?.close()
}
process.exit(passed ? 0 : 1)
