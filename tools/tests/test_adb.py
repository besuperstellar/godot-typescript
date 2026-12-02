"""tools/adb.py: how each kind of device is addressed.
Run: python3 -m unittest discover -s tools/tests (part of `make test`)."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import adb  # noqa: E402


class AdbTest(unittest.TestCase):
    def test_each_kind_of_device_has_its_own_address(self):
        self.assertEqual(adb.adb_arguments_for_device(adb.UsbDevice()), ["-d"])
        self.assertEqual(adb.adb_arguments_for_device(adb.EmulatorDevice()), ["-e"])
        self.assertEqual(adb.adb_arguments_for_device(adb.SerialDevice("R52X")), ["-s", "R52X"])

    def test_the_device_argument_names_usb_the_emulator_or_a_serial(self):
        self.assertEqual(adb.device_target_from_argument("usb"), adb.UsbDevice())
        self.assertEqual(adb.device_target_from_argument("emulator"), adb.EmulatorDevice())
        self.assertEqual(adb.device_target_from_argument("emulator-5554"), adb.SerialDevice("emulator-5554"))


if __name__ == "__main__":
    unittest.main()
