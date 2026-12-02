"""Medians of bench.sh's runs: reads the probe's "[threads] bench key=value ..." lines on stdin."""

import statistics
import sys

mode = sys.argv[1]
runs = [dict(field.split("=") for field in line.split()[2:]) for line in sys.stdin if line.strip()]


def median(key: str) -> float:
    return statistics.median(int(run[key]) for run in runs)


count = int(runs[0]["count"])
walk, set_up, again = median("walk_usec"), median("set_up_usec"), median("walk_again_usec")
if mode == "warm":
    print(f"{count} placeholders, warm: walk with set-ups {walk / 1000:.2f} ms (set-ups {set_up / 1000:.2f} ms, "
          f"{set_up / count:.2f} us each; the walk alone {(walk - set_up) / 1000:.2f} ms); the walk again over "
          f"{median('walk_again_objects'):.0f} objects set up already {again / 1000:.2f} ms")
    if count == 2000 and walk - set_up > 1000:
        print(f"warning: the walk alone for 2,000 took {(walk - set_up) / 1000:.2f} ms, over 1 ms")
else:
    scripts = median("declarations_scripts")
    read = median("declarations_read_usec")
    print(f"{count} placeholders, cold: the declarations file read in {read / 1000:.2f} ms "
          f"({median('declarations_bytes'):.0f} bytes, {scripts:.0f} scripts, {read / max(scripts, 1):.1f} us a script)")
