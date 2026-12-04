// node run_chrome.mjs <page url> <log file>: opens the page in headless Chrome, driven over the DevTools protocol with
// Node's own WebSocket (no packages), and writes every console message's text, bare, and every uncaught exception as
// "Uncaught: <text>", one per line, to the log and to stdout. Waits for an end line ("[typescript-test] end …", or the
// hello game's "[hello] end") or TIMEOUT seconds (default 300), and exits 0 only on a passing one: "end passed=<n>
// failed=0", "end bench", "end bunnymark" or the hello game's, whose events the caller checks. A
// "[typescript loader] failed:" line ends the run at once. CHROME= names the browser (default:
// Google Chrome's macOS path, else google-chrome); EVALUATE= an expression printed at the end, for debugging.
//
// --remote-debugging-port=0 with a fresh profile: Chrome picks a free port and writes it to the profile's
// DevToolsActivePort, so a run never attaches to another run's browser. --enable-unsafe-swiftshader lets Chrome render
// WebGL 2 in software where there is no GPU (a CI runner). --js-flags=--expose-gc gives the page the collector that
// TypeScript.collect_garbage() calls.
//
// A CI runner's Chrome has taken over 10 s to write DevToolsActivePort, hence the 30 s wait. Chrome's stderr is kept
// and printed only when it never opens the endpoint, as headless Chrome writes to it on every run.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [url, logFile] = process.argv.slice(2)
if (!url || !logFile) {
	console.error('usage: node run_chrome.mjs <page url> <log file>')
	process.exit(2)
}
const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const chromePath = process.env.CHROME ?? (existsSync(MAC_CHROME) ? MAC_CHROME : 'google-chrome')
const timeoutMs = Number(process.env.TIMEOUT ?? 300) * 1000
const END = /^\[(?:typescript-test\] end (passed=(\d+) failed=(\d+)|bench|bunnymark)|hello\] end)$/
const LOADER_FAILED = '[typescript loader] failed:'

const profile = mkdtempSync(join(tmpdir(), 'typescript-web-chrome-'))
// No extensions: an extension a managed Chrome installs by policy can block the page's module and worklet fetches.
const chrome = spawn(chromePath, ['--headless=new', '--mute-audio', '--enable-unsafe-swiftshader', '--js-flags=--expose-gc',
	'--disable-extensions', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'],
	{ stdio: ['ignore', 'ignore', 'pipe'] })
const STDERR_KEPT = 8192
let chromeStderr = ''
chrome.stderr.setEncoding('utf8')
chrome.stderr.on('data', text => { chromeStderr = (chromeStderr + text).slice(-STDERR_KEPT) })
let chromeExit = null
const chromeExited = new Promise(resolve => {
	chrome.on('exit', (code, signal) => {
		chromeExit = signal ? `signal ${signal}` : `code ${code}`
		resolve()
	})
	// Without a listener, a failed spawn (no such browser) throws before the finally block can clean up.
	chrome.on('error', error => {
		chromeExit ??= `error ${error.message}`
		resolve()
	})
})
const DEVTOOLS_WAIT_MS = 30_000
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
const remoteText = value => value.value !== undefined ? String(value.value) : value.description ?? value.unserializableValue ?? value.type

let socket
let passed = false
try {
	let browserUrl
	const waitStarted = Date.now()
	while (!browserUrl && chromeExit === null && Date.now() - waitStarted < DEVTOOLS_WAIT_MS) {
		await sleep(100)
		try {
			const [port, path] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')
			if (path) browserUrl = `ws://127.0.0.1:${port}${path}`
		} catch {}
	}
	if (!browserUrl) {
		const why = chromeExit === null ? `within ${DEVTOOLS_WAIT_MS / 1000} s` : `and exited (${chromeExit})`
		const stderr = chromeStderr.trim() ? `; its stderr:\n${chromeStderr.trimEnd()}` : '; its stderr was empty'
		throw new Error(`Chrome (${chromePath}) did not open its DevTools endpoint ${why}${stderr}`)
	}
	socket = new WebSocket(browserUrl)
	await new Promise((resolve, reject) => {
		socket.onopen = resolve
		socket.onerror = reject
	})
	let nextId = 1
	const pending = new Map()
	const send = (method, params = {}, sessionId) => {
		const id = nextId++
		socket.send(JSON.stringify({ id, method, params, sessionId }))
		return new Promise(resolve => pending.set(id, resolve))
	}
	socket.onmessage = event => {
		const message = JSON.parse(event.data)
		if (message.id && pending.has(message.id)) {
			pending.get(message.id)(message)
			pending.delete(message.id)
		} else if (message.method === 'Runtime.consoleAPICalled') {
			record(message.params.args.map(remoteText).join(' '))
		} else if (message.method === 'Runtime.exceptionThrown') {
			const details = message.params.exceptionDetails
			record(`Uncaught: ${details.exception?.description ?? details.text}`)
		}
	}
	const targets = await send('Target.getTargets')
	const pageTarget = targets.result.targetInfos.find(target => target.type === 'page')
	const session = (await send('Target.attachToTarget', { targetId: pageTarget.targetId, flatten: true })).result.sessionId
	await send('Runtime.enable', {}, session)
	await send('Page.enable', {}, session)
	const started = Date.now()
	await send('Page.navigate', { url }, session)
	while (Date.now() - started < timeoutMs && ended === null && !loaderFailed) await sleep(100)
	const seconds = ((Date.now() - started) / 1000).toFixed(1)
	if (process.env.EVALUATE) {
		const evaluated = await send('Runtime.evaluate', { expression: process.env.EVALUATE, awaitPromise: true, returnByValue: true }, session)
		console.error(`run_chrome: EVALUATE gave ${JSON.stringify(evaluated.result?.result?.value ?? evaluated)}`)
	}
	if (ended === null) {
		console.error(`run_chrome: ${loaderFailed ? 'the page failed to load its scripts' : `no end line within ${timeoutMs / 1000} s`} (${seconds} s)`)
	} else {
		passed = ended[1] === undefined || ended[1] === 'bench' || ended[1] === 'bunnymark' || ended[3] === '0'
		console.error(`run_chrome: ${passed ? 'passed' : 'FAILED'} after ${seconds} s`)
	}
} catch (error) {
	console.error(`run_chrome: ${error.stack ?? error}`)
} finally {
	writeFileSync(logFile, lines.join('\n') + '\n')
	socket?.close()
	// Chrome's helpers write into the profile until Chrome has exited: removing it earlier failed with ENOTEMPTY.
	chrome.kill()
	await Promise.race([chromeExited, sleep(5000)])
	if (chromeExit === null) chrome.kill('SIGKILL')
	try {
		rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
	} catch (error) {
		console.error(`run_chrome: left ${profile}: ${error.message}`)
	}
}
process.exit(passed ? 0 : 1)
