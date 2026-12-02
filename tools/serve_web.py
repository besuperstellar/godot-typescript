#!/usr/bin/env python3
"""Static server for a Godot web export, with the headers a web export needs (test/web/run.sh serves the test
project's with it).

A threaded web export needs SharedArrayBuffer, which browsers only hand out to a cross-origin-isolated document:
the server sends Cross-Origin-Opener-Policy and Cross-Origin-Embedder-Policy, which a plain `python3 -m http.server`
does not.

TypeScript scripts in a web export are ES modules named `.ts`: they go out as text/javascript (Python's own type
for `.ts` is video/mp2t, and a browser refuses a module script of a non-JavaScript type). Port 0 asks the system
for a free port; the first line printed names the port bound.

    python3 tools/serve_web.py build/hello/web 8060
"""
import functools
import http.server
import sys


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".wasm": "application/wasm",
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".ts": "text/javascript",
    }

    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        sys.stderr.write("%s\n" % (fmt % args))


def main() -> int:
    directory = sys.argv[1] if len(sys.argv) > 1 else "."
    port = int(sys.argv[2]) if len(sys.argv) > 2 else 8060
    handler = functools.partial(Handler, directory=directory)
    # Threaded: a browser streams a large file (a video) slowly, reading only as it needs to, and a single-threaded
    # server would sit on that one response while every other request waits behind it.
    http.server.ThreadingHTTPServer.allow_reuse_address = True
    with http.server.ThreadingHTTPServer(("127.0.0.1", port), handler) as httpd:
        print("serving %s at http://127.0.0.1:%d (COOP/COEP on)" % (directory, httpd.server_address[1]), flush=True)
        httpd.serve_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
