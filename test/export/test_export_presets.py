"""export_presets.py: the test project's one presets file for every target, and the exporting editor's library.
Run: python3 -m unittest discover -s test/export (part of make test)."""
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import export_presets  # noqa: E402


def preset_section(name: str) -> str:
    """The preset named `name`, with its options, from export_presets()."""
    presets = export_presets.export_presets()
    sections = re.split(r"(?=^\[preset\.\d+\]$)", presets, flags=re.MULTILINE)
    for section in sections:
        if f'name="{name}"' in section:
            return section
    raise AssertionError(f"no preset {name}")


class ExportPresetsTest(unittest.TestCase):
    def test_the_committed_file_is_export_presets(self):
        presets_file = export_presets.PROJECT / export_presets.PRESETS_FILE
        rewrite = "python3 test/export/export_presets.py write"
        self.assertTrue(presets_file.exists(), f"test/export_presets.cfg is missing: {rewrite} writes it")
        self.assertEqual(presets_file.read_text(), export_presets.export_presets(),
                         f"test/export_presets.cfg differs from export_presets(): {rewrite} rewrites it")

    def test_the_file_holds_every_preset_in_order(self):
        names = re.findall(r'^name="([^"]+)"$', export_presets.export_presets(), re.MULTILINE)
        self.assertEqual(names, ["Android", "macOS", "Linux", "Web", "Selected scene", "Missing import", "Pack",
                                 "Pack missing import", "Pack excluding a module", "Pack naming its main build twice",
                                 "Web pack", "Web, Thread Support on", "Web, Extensions Support off",
                                 "Web, extension excluded"])
        indexes = re.findall(r"^\[preset\.(\d+)\]$", export_presets.export_presets(), re.MULTILINE)
        self.assertEqual(indexes, [str(index) for index in range(14)])

    def test_every_target_leaves_the_pack_and_the_editor_plugin_out_and_each_pack_names_the_android_main_build(self):
        for name in export_presets.PRESET_NAMES.values():
            exclude_filter = re.search(r'^exclude_filter="([^"]*)"$', preset_section(name), re.MULTILINE).group(1)
            self.assertIn("pack/*", exclude_filter)
            self.assertIn("addons/ts_plugin/*", exclude_filter)
        for name in export_presets.PACKS:
            self.assertIn('typescript/pack/main_preset="Android"', preset_section(name))
        self.assertIn('export_files=PackedStringArray("res://pack/thing.tscn")', preset_section("Pack"))
        self.assertNotIn("typescript/pack/", preset_section("Android"))
        self.assertIn("typescript/pack/main_fingerprints=", preset_section("Pack naming its main build twice"))

    def test_each_refused_web_preset_is_the_web_preset_with_one_change(self):
        web_filter = export_presets.EXCLUDE_FILTERS["web"]
        changes = {
            "Web, Thread Support on": ("variant/thread_support=false", "variant/thread_support=true"),
            "Web, Extensions Support off": ("variant/extensions_support=true", "variant/extensions_support=false"),
            "Web, extension excluded": (f'exclude_filter="{web_filter}"',
                                        f'exclude_filter="{web_filter}, addons/typescript/typescript.gdextension"'),
        }
        # Their indexes and names differ too, and only the Web preset itself is runnable.
        identity = re.compile(r"^(\[preset\.\d+(\.options)?\]|name=.*|runnable=.*)$")
        web = [line for line in preset_section("Web").rstrip("\n").splitlines() if not identity.match(line)]
        for name, change in changes.items():
            self.assertIn("runnable=false", preset_section(name))
            refused = [line for line in preset_section(name).rstrip("\n").splitlines() if not identity.match(line)]
            self.assertEqual(len(refused), len(web), name)
            self.assertEqual([(a, b) for a, b in zip(web, refused) if a != b], [change], name)

    def test_the_web_pack_is_a_web_preset_of_the_pack_naming_the_web_main_build(self):
        preset = preset_section("Web pack")
        self.assertIn('platform="Web"', preset)
        self.assertIn('export_files=PackedStringArray("res://pack/thing.tscn")', preset)
        self.assertIn('typescript/pack/main_preset="Web"', preset)
        self.assertIn("variant/extensions_support=true", preset)

    def test_a_scene_pack_exports_its_scene_and_what_it_needs(self):
        preset = preset_section("Selected scene")
        self.assertIn('export_filter="resources"', preset)
        self.assertIn('export_files=PackedStringArray("res://src/dependencies/lists-its-imports.tscn")', preset)
        self.assertIn('exclude_filter="src/dependencies/by-path.ts"', preset)
        self.assertIn("runnable=false", preset)

    def test_android_is_arm64_only_without_gradle(self):
        preset = preset_section("Android")
        self.assertIn('platform="Android"', preset)
        self.assertIn("architectures/arm64-v8a=true", preset)
        for other in ("armeabi-v7a", "x86", "x86_64"):
            self.assertIn(f"architectures/{other}=false", preset)
        self.assertIn("gradle_build/use_gradle_build=false", preset)

    def test_android_has_its_own_package_and_the_inspectors_permission(self):
        preset = preset_section("Android")
        self.assertIn('package/unique_name="com.adaptivelearninglabs.typescript.test"', preset)
        self.assertIn("permissions/internet=true", preset)

    def test_macos_is_universal_and_may_load_the_library_and_compile_code(self):
        preset = preset_section("macOS")
        self.assertIn('binary_format/architecture="universal"', preset)
        self.assertIn("codesign/entitlements/allow_jit_code_execution=true", preset)
        self.assertIn("codesign/entitlements/disable_library_validation=true", preset)
        self.assertIn('application/bundle_identifier="com.adaptivelearninglabs.typescript.test"', preset)

    def test_linux_is_x86_64_with_its_pack_beside_it(self):
        preset = preset_section("Linux")
        self.assertIn('binary_format/architecture="x86_64"', preset)
        self.assertIn("binary_format/embed_pck=false", preset)

    def test_the_web_has_extensions_and_no_threads(self):
        preset = preset_section("Web")
        self.assertIn("variant/extensions_support=true", preset)
        self.assertIn("variant/thread_support=false", preset)

    def test_every_preset_leaves_the_other_targets_libraries_out(self):
        libraries = {"Android": "x.android.arm64.so", "macOS": "x.macos.arm64.dylib", "Linux": "x.linux.x64.so",
                     "Web": "x.web.wasm32.wasm"}
        for name in libraries:
            exclude = re.search(r'^exclude_filter="([^"]*)"$', preset_section(name), re.MULTILINE).group(1)
            patterns = [pattern.strip() for pattern in exclude.split(",")]
            for other, library in libraries.items():
                excluded = any(Path(f"addons/typescript/bin/{library}").match(pattern) for pattern in patterns)
                self.assertEqual(excluded, other != name, f"{name} preset and the {other} library")

    def test_the_host_library_is_this_systems(self):
        self.assertEqual(export_presets.host_library("Darwin").name, "libtypescript.macos.arm64.dylib")
        self.assertEqual(export_presets.host_library("Linux").name, "libtypescript.linux.x64.so")
        with self.assertRaises(SystemExit) as refused:
            export_presets.host_library("Windows")
        self.assertIn("Windows", str(refused.exception))

    def test_an_equal_file_is_left_untouched(self):
        with tempfile.TemporaryDirectory() as folder:
            project = Path(folder)
            export_presets.write_export_presets(project)
            presets_file = project / "export_presets.cfg"
            self.assertEqual(presets_file.read_text(), export_presets.export_presets())
            os.utime(presets_file, (1_000_000, 1_000_000))
            export_presets.write_export_presets(project)
            self.assertEqual(presets_file.stat().st_mtime, 1_000_000)
            presets_file.write_text("[preset.0]\n")
            export_presets.write_export_presets(project)
            self.assertEqual(presets_file.read_text(), export_presets.export_presets())


if __name__ == "__main__":
    unittest.main()
