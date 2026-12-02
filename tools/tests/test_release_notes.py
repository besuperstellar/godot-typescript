"""tools/release_notes.py: a release's notes, from its tag, the previous tag, the commit titles and SHA256SUMS.
Run: python3 -m unittest discover -s tools/tests (part of `make test`)."""
import io
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import release_notes  # noqa: E402

REPOSITORY = "besuperstellar/godot-typescript"
SUMS = "0123abcd  godot-typescript.zip\n"


class ReleaseNotesTest(unittest.TestCase):
    def test_the_install_downloads_this_releases_zip_by_its_tag(self):
        notes = release_notes.release_notes(REPOSITORY, "v4", "v3", ["Fix a thing"], SUMS)
        self.assertIn("curl -fLO https://github.com/besuperstellar/godot-typescript/releases/download/v4/"
                      "godot-typescript.zip\n", notes)
        self.assertNotIn("latest", notes)

    def test_the_readme_link_is_this_tags(self):
        notes = release_notes.release_notes(REPOSITORY, "v4", "v3", [], SUMS)
        self.assertIn("https://github.com/besuperstellar/godot-typescript/blob/v4/README.md", notes)

    def test_the_changes_list_each_title_in_order_since_the_previous_tag(self):
        notes = release_notes.release_notes(REPOSITORY, "v4", "v3", ["Second", "First"], SUMS)
        self.assertIn("## Changes since v3\n\n- Second\n- First\n\n", notes)

    def test_a_first_release_says_so_and_lists_no_changes(self):
        notes = release_notes.release_notes(REPOSITORY, "v1", None, [], SUMS)
        self.assertIn("## Changes\n\nThe first release.\n", notes)
        self.assertNotIn("since", notes)

    def test_no_commits_since_the_previous_tag_says_none(self):
        notes = release_notes.release_notes(REPOSITORY, "v4", "v3", [], SUMS)
        self.assertIn("## Changes since v3\n\nNone.\n", notes)

    def test_the_checksums_come_last_in_a_collapsed_block(self):
        notes = release_notes.release_notes(REPOSITORY, "v4", "v3", ["A"], SUMS)
        self.assertTrue(notes.endswith("<details>\n<summary>SHA-256 checksums</summary>\n\n```\n"
                                       "0123abcd  godot-typescript.zip\n```\n\n</details>\n"))


class MainTest(unittest.TestCase):
    def test_an_empty_previous_tag_is_a_first_release_and_blank_titles_are_skipped(self):
        with tempfile.TemporaryDirectory() as tmp:
            titles = Path(tmp) / "titles"
            titles.write_text("Second\n\nFirst\n")
            sums = Path(tmp) / "SHA256SUMS"
            sums.write_text(SUMS)
            with redirect_stdout(io.StringIO()) as out:
                self.assertEqual(release_notes.main([REPOSITORY, "v4", "v3", str(titles), str(sums)]), 0)
            self.assertIn("- Second\n- First\n\n", out.getvalue())
            with redirect_stdout(io.StringIO()) as out:
                self.assertEqual(release_notes.main([REPOSITORY, "v1", "", str(titles), str(sums)]), 0)
            self.assertIn("The first release.", out.getvalue())


if __name__ == "__main__":
    unittest.main()
