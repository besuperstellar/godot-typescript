"""tools/serve_web.py (test/web/run.sh): `.ts` scripts go out as text/javascript, which a
browser needs to run them as modules, and port 0 serves on a free port, printed.
Run: python3 -m unittest discover -s tools/tests (part of `make test`)."""
import re
import subprocess
import sys
import tempfile
import unittest
import urllib.request
from pathlib import Path

SERVER = Path(__file__).resolve().parents[1] / "serve_web.py"
sys.path.insert(0, str(SERVER.parent))
import serve_web  # noqa: E402


class ServeWebTest(unittest.TestCase):
    def test_ts_is_javascript(self):
        self.assertEqual(serve_web.Handler.extensions_map[".ts"], "text/javascript")

    def test_port_zero_serves_on_the_port_it_prints(self):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "ship.ts").write_text("export default 1;\n")
            server = subprocess.Popen([sys.executable, str(SERVER), folder, "0"], stdout=subprocess.PIPE,
                                      stderr=subprocess.DEVNULL, text=True)
            try:
                line = server.stdout.readline()
                found = re.search(r"http://127\.0\.0\.1:(\d+)", line)
                self.assertIsNotNone(found, line)
                port = int(found.group(1))
                self.assertNotEqual(port, 0)
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/ship.ts", timeout=10) as response:
                    self.assertEqual(response.headers["Content-Type"], "text/javascript")
                    self.assertEqual(response.read(), b"export default 1;\n")
            finally:
                server.kill()
                server.wait()
                server.stdout.close()


if __name__ == "__main__":
    unittest.main()
