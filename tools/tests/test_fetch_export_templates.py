"""fetch_export_templates.py's range reading: a zip read through a RangeFile over its bytes, as the release's
templates archive is read over HTTP range requests (whose end is inclusive). No network: the HTTP shell runs in every
CI job that exports. Run: python3 -m unittest discover -s tools/tests (part of make test)."""
import io
import os
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import fetch_export_templates as fetch  # noqa: E402

SMALL = b"4.7.2.stable\n"
# zipfile reads a member 4096 bytes at a time: a larger block makes the buffer join several of those reads.
BLOCK = 8192
LARGE = os.urandom(3 * BLOCK + 1000)


def archive_bytes() -> bytes:
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w", zipfile.ZIP_STORED) as archive:
        archive.writestr("templates/version.txt", SMALL)
        archive.writestr("templates/web_dlink_nothreads_release.zip", LARGE)
    return data.getvalue()


class RangesOf:
    """read_range over `data`, keeping each range asked for; the end is inclusive, as HTTP's."""

    def __init__(self, data: bytes) -> None:
        self.data = data
        self.asked: list[tuple[int, int]] = []

    def __call__(self, start: int, end: int) -> bytes:
        self.asked.append((start, end))
        return self.data[start:end + 1]


class RangeFileTest(unittest.TestCase):
    def setUp(self):
        self.data = archive_bytes()
        self.ranges = RangesOf(self.data)
        self.remote = io.BufferedReader(fetch.RangeFile(len(self.data), self.ranges), BLOCK)

    def tearDown(self):
        self.remote.close()

    def test_a_member_read_whole_equals_its_bytes(self):
        with zipfile.ZipFile(self.remote) as archive:
            self.assertEqual(archive.read("templates/version.txt"), SMALL)

    def test_a_member_spanning_the_block_size_equals_its_bytes(self):
        with zipfile.ZipFile(self.remote) as archive, archive.open("templates/web_dlink_nothreads_release.zip") as member:
            pieces = iter(lambda: member.read(1000), b"")
            self.assertEqual(b"".join(pieces), LARGE)
        self.assertGreaterEqual(len([r for r in self.ranges.asked if r[1] - r[0] + 1 == BLOCK]), 3)
        self.assertTrue(all(start <= end < len(self.data) for start, end in self.ranges.asked))

    def test_a_seek_from_the_end_reads_the_last_bytes(self):
        raw = fetch.RangeFile(len(self.data), self.ranges)
        self.assertEqual(raw.seek(-22, io.SEEK_END), len(self.data) - 22)
        self.assertEqual(raw.read(22), self.data[-22:])
        self.assertEqual(self.ranges.asked[-1], (len(self.data) - 22, len(self.data) - 1))
        self.assertEqual(raw.read(5), b"")

    def test_fetching_copies_the_named_members_and_skips_one_already_there(self):
        with tempfile.TemporaryDirectory() as folder, zipfile.ZipFile(self.remote) as archive:
            destination = Path(folder)
            self.assertEqual(fetch.fetch_from(archive, ["version.txt"], destination), ["version.txt"])
            self.assertEqual((destination / "version.txt").read_bytes(), SMALL)
            self.assertEqual(fetch.fetch_from(archive, ["version.txt"], destination), [])

    def test_the_archive_url_is_the_stable_releases(self):
        self.assertEqual(fetch.templates_archive_url("4.7.2"),
                         "https://github.com/godotengine/godot/releases/download/4.7.2-stable/"
                         "Godot_v4.7.2-stable_export_templates.tpz")


if __name__ == "__main__":
    unittest.main()
