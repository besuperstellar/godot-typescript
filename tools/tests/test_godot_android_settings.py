"""tools/godot_android_settings.py: the variables a build names when missing, Godot's editor settings, and the Godot
home's layout. Run: python3 -m unittest discover -s tools/tests (part of `make test`)."""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import godot_android_settings as settings  # noqa: E402


class VariablesTest(unittest.TestCase):
    def test_an_unset_variable_is_named_with_what_it_should_hold(self):
        self.assertEqual(settings.missing_variables(["ANDROID_NDK_ROOT"], {}),
                         ["ANDROID_NDK_ROOT is not set: set it to the Android NDK (27.1 or later)"])

    def test_a_variable_that_names_no_folder_is_named_with_its_value(self):
        problems = settings.missing_variables(["JAVA_HOME"], {"JAVA_HOME": "/no/such/jdk"})
        self.assertEqual(problems, ["JAVA_HOME is /no/such/jdk, which is not a folder: set it to a JDK 17"])

    def test_variables_that_name_folders_are_enough(self):
        with tempfile.TemporaryDirectory() as folder:
            environment = {name: folder for name in settings.VARIABLES}
            self.assertEqual(settings.missing_variables(list(settings.VARIABLES), environment), [])

    def test_the_check_command_exits_1_on_a_missing_variable_and_2_on_an_unknown_one(self):
        with mock.patch.dict(os.environ, {}, clear=True), mock.patch("sys.stderr"):
            self.assertEqual(settings.main(["check", "ANDROID_HOME"]), 1)
            self.assertEqual(settings.main(["check", "ANDROID_SDK"]), 2)


class EditorSettingsTest(unittest.TestCase):
    def test_godots_editor_settings_hold_the_android_paths_and_keystore_quoted(self):
        text = settings.godot_editor_settings_text(
            Path("/jdk"), Path("/sdk"), settings.Keystore('/keys/a "b" \\c.keystore', "androiddebugkey", "android"))
        self.assertTrue(text.startswith('[gd_resource type="EditorSettings" format=3]\n\n[resource]\n'))
        self.assertIn('export/android/java_sdk_path = "/jdk"\n', text)
        self.assertIn('export/android/android_sdk_path = "/sdk"\n', text)
        self.assertIn('export/android/debug_keystore = "/keys/a \\"b\\" \\\\c.keystore"\n', text)
        self.assertIn('export/android/debug_keystore_user = "androiddebugkey"\n', text)
        self.assertIn('export/android/debug_keystore_pass = "android"\n', text)
        self.assertEqual(text.count(" = "), 5)

    def test_the_godot_home_is_home_on_macos_and_the_xdg_folders_on_linux(self):
        home = Path("/repo/build/godot-home")
        mac = settings.godot_home_layout(home, "Darwin")
        self.assertEqual(mac.environment, {"HOME": str(home)})
        self.assertEqual(mac.settings_folder, home / "Library/Application Support/Godot")
        self.assertEqual(mac.templates_link, home / "Library/Application Support/Godot/export_templates")
        linux = settings.godot_home_layout(home, "Linux")
        self.assertEqual(linux.environment, {"XDG_CONFIG_HOME": str(home / "config"),
                                             "XDG_DATA_HOME": str(home / "data")})
        self.assertEqual(linux.settings_folder, home / "config/godot")
        self.assertEqual(linux.templates_link, home / "data/godot/export_templates")

    def test_the_templates_are_the_developers_own(self):
        home = Path("/home/someone")
        self.assertEqual(settings.templates_root("Darwin", {}, home),
                         home / "Library/Application Support/Godot/export_templates")
        self.assertEqual(settings.templates_root("Linux", {}, home), home / ".local/share/godot/export_templates")
        self.assertEqual(settings.templates_root("Linux", {"XDG_DATA_HOME": "/data"}, home),
                         Path("/data/godot/export_templates"))

    def test_a_tools_environment_has_the_sdk_and_the_jdk_first_on_path(self):
        environment = settings.tool_environment_from({"PATH": "/usr/bin", "OTHER": "1"}, Path("/sdk"), Path("/jdk"))
        self.assertEqual(environment, {"PATH": f"/jdk/bin{os.pathsep}/usr/bin", "OTHER": "1",
                                       "ANDROID_HOME": "/sdk", "JAVA_HOME": "/jdk"})

    def test_the_debug_keystore_prefers_godots_environment_variables(self):
        environment = {"GODOT_ANDROID_KEYSTORE_DEBUG_PATH": "/env.keystore",
                       "GODOT_ANDROID_KEYSTORE_DEBUG_USER": "someone",
                       "GODOT_ANDROID_KEYSTORE_DEBUG_PASSWORD": "secret"}
        with mock.patch.dict(os.environ, environment):
            self.assertEqual(settings.debug_keystore(), settings.Keystore("/env.keystore", "someone", "secret"))

    def test_the_debug_keystore_is_androids_standard_one_otherwise(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertEqual(settings.debug_keystore(), settings.Keystore(
                str(Path.home() / ".android" / "debug.keystore"), "androiddebugkey", "android"))


if __name__ == "__main__":
    unittest.main()
