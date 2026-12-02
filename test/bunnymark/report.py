"""BunnyMark's report: reads the <language>-<mode>.json files harness.gd writes into a folder and prints Markdown
tables, then the parity lines, and exits 1 when a language differs from GDScript.

    python3 test/bunnymark/report.py [<folder>]
"""
import bisect
import json
import math
import statistics
import sys
from pathlib import Path

LANGUAGES = ["gdscript", "typescript"]
MODES = ["per-node", "manager"]
OPERATIONS = ["get_position", "set_position", "get_child_count", "create_tween", "inbound_call"]


def load_runs(directory):
    runs = {}
    for path in sorted(Path(directory).glob("*.json")):
        run = json.loads(path.read_text())
        runs[(run["language"], run["mode"])] = run
    return runs


def ordered(runs):
    for mode in MODES:
        for language in LANGUAGES:
            if (language, mode) in runs:
                yield language, mode, runs[(language, mode)]


def percentile(values, fraction):
    if not values:
        return 0.0
    ordered_values = sorted(values)
    rank = max(1, math.ceil(fraction * len(ordered_values)))
    return ordered_values[rank - 1]


def mean_of(seconds, key):
    values = [second[key] for second in seconds if key in second]
    return statistics.fmean(values) if values else 0.0


def slope(values):
    if len(values) < 2:
        return 0.0
    count = len(values)
    mean_x = (count - 1) / 2
    mean_y = statistics.fmean(values)
    numerator = sum((index - mean_x) * (value - mean_y) for index, value in enumerate(values))
    denominator = sum((index - mean_x) ** 2 for index in range(count))
    return numerator / denominator


def frames_table(runs):
    lines = [
        "| Mode | Language | FPS | Mean ms | p50 | p99 | p99.9 | Max | >16.7 ms | >33.3 ms | >50 ms | Process ms | Step ms | Render CPU ms | GPU ms | Draw calls |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for language, mode, run in ordered(runs):
        summary = run["summary"]
        frame = summary["frame_ms"]
        gpu = summary["render_gpu_ms"]
        draw_calls = mean_of(run["seconds"], "draw_calls")
        intervals = run["frame_interval_usec"]
        p99_9 = percentile(intervals, 0.999) / 1000.0
        over_50 = sum(1 for interval in intervals if interval > 50000)
        lines.append(
            f"| {mode} | {language} | {summary['fps']:.1f} | {frame['mean']:.2f} | {frame['p50']:.2f} | {frame['p99']:.2f} | "
            f"{p99_9:.1f} | {frame['max']:.1f} | {summary['frames_over_16_7_ms']} | {summary['frames_over_33_3_ms']} | {over_50} | "
            f"{summary['process_ms']:.2f} | {summary['step_ms']:.2f} | {summary['render_cpu_ms']:.2f} | "
            f"{gpu:.2f}{'' if gpu > 0 else ' (n/a)'} | {draw_calls:.0f} |"
        )
    return lines


def animation_table(runs):
    lines = [
        "| Mode | Language | Bounces/frame | Tweens/s | Timers/s | Signals/s | Objects (first → max → last) | Static memory MB (first → max → last) |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for language, mode, run in ordered(runs):
        seconds = run["seconds"]
        if not seconds:
            continue
        first, last = seconds[0], seconds[-1]
        most_objects = max(second["objects"] for second in seconds)
        most_memory = max(second["memory_static"] for second in seconds)
        lines.append(
            f"| {mode} | {language} | {mean_of(seconds, 'bounces_per_frame'):.1f} | {mean_of(seconds, 'tweens_created'):.0f} | "
            f"{mean_of(seconds, 'timers_fired'):.0f} | {mean_of(seconds, 'signals_received'):.0f} | "
            f"{first['objects']:.0f} → {most_objects:.0f} → {last['objects']:.0f} | "
            f"{first['memory_static'] / 1e6:.1f} → {most_memory / 1e6:.1f} → {last['memory_static'] / 1e6:.1f} |"
        )
    return lines


def frames_split_by_collection(run):
    starts = sorted(collection[1] for collection in run["collections"])
    with_collection = []
    without_collection = []
    for frame_end, interval in zip(run["frame_end_usec"], run["frame_interval_usec"]):
        index = bisect.bisect_right(starts, frame_end - interval)
        bucket = with_collection if index < len(starts) and starts[index] <= frame_end else without_collection
        bucket.append(interval / 1000.0)
    return with_collection, without_collection


def spikes_with_collection(run):
    intervals = run["frame_interval_usec"]
    threshold = 2 * statistics.median(intervals) if intervals else 0
    starts = sorted(collection[1] for collection in run["collections"])
    spikes = 0
    caused = 0
    for frame_end, interval in zip(run["frame_end_usec"], intervals):
        if interval <= threshold:
            continue
        spikes += 1
        index = bisect.bisect_right(starts, frame_end - interval)
        if index < len(starts) and starts[index] <= frame_end:
            caused += 1
    return caused, spikes


def garbage_table(runs):
    lines = [
        "| Mode | GC pauses | Total ms | Share of run | p99 pause ms | Max pause ms | Frames with a GC: count, mean ms | Frames without: mean ms | Spikes (>2× median) with a GC | Heap used MB (min–max) | Heap growth KB/s |",
        "|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    by_type_lines = ["| Mode | Type | Count | Total ms | Max ms |", "|---|---|---|---|---|"]
    for language, mode, run in ordered(runs):
        if language != "typescript":
            continue
        collections = run["collections"]
        durations = [collection[2] / 1000.0 for collection in collections]
        total = sum(durations)
        heap = [second["heap_used"] for second in run["seconds"] if "heap_used" in second]
        measured_ms = run["summary"]["frames"] * run["summary"]["frame_ms"]["mean"]
        with_collection, without_collection = frames_split_by_collection(run)
        caused, spikes = spikes_with_collection(run)
        lines.append(
            f"| {mode} | {len(collections)} | {total:.1f} | {100 * total / max(measured_ms, 1):.2f}% | "
            f"{percentile(durations, 0.99):.2f} | {max(durations, default=0):.2f} | "
            f"{len(with_collection)}, {statistics.fmean(with_collection) if with_collection else 0:.2f} | "
            f"{statistics.fmean(without_collection) if without_collection else 0:.2f} | "
            f"{caused} of {spikes} | "
            f"{min(heap, default=0) / 1e6:.1f}–{max(heap, default=0) / 1e6:.1f} | {slope(heap) / 1e3:.1f} |"
        )
        by_type = {}
        for kind, _, duration in collections:
            entry = by_type.setdefault(kind, [0, 0.0, 0.0])
            entry[0] += 1
            entry[1] += duration / 1000.0
            entry[2] = max(entry[2], duration / 1000.0)
        for kind, (count, total_ms, longest) in sorted(by_type.items()):
            by_type_lines.append(f"| {mode} | {kind} | {count} | {total_ms:.1f} | {longest:.2f} |")
    return lines + [""] + by_type_lines


def latency_table(runs):
    lines = ["| Operation (ns per call, median / p99 of per-second samples) | Mode | " + " | ".join(LANGUAGES) + " |", "|---|---|" + "---|" * len(LANGUAGES)]
    for operation in OPERATIONS:
        for mode in MODES:
            cells = []
            for language in LANGUAGES:
                run = runs.get((language, mode))
                samples = [second["probe"][operation] for second in run["seconds"]] if run else []
                cells.append(f"{statistics.median(samples):.1f} / {percentile(samples, 0.99):.1f}" if samples else "–")
            lines.append(f"| {operation} | {mode} | " + " | ".join(cells) + " |")
    return lines


def parity_lines(runs):
    lines = []
    failed = False
    for mode in MODES:
        reference = runs.get(("gdscript", mode))
        for language in LANGUAGES:
            run = runs.get((language, mode))
            if run is None or reference is None:
                continue
            same = (
                run["checksum"] == reference["checksum"]
                and run["count"] == reference["count"]
                and run["bounces_at_checksum"] == reference["bounces_at_checksum"]
            )
            failed = failed or not same
            lines.append(f"- {mode} {language}: checksum {run['checksum']!r} and {run['bounces_at_checksum']} bounces at frame {run['checksum_frame']} {'matches' if same else 'DIFFERS FROM'} GDScript")
    return lines, failed


def main():
    runs = load_runs(sys.argv[1] if len(sys.argv) > 1 else "build/test-results/bunnymark")
    if not runs:
        print("bunnymark: no runs found", file=sys.stderr)
        sys.exit(1)
    any_run = next(iter(runs.values()))
    print(f"# BunnyMark: {any_run['count']} bunnies, {any_run['duration_s']:.0f} s measured after {any_run['warmup_s']:.0f} s warm-up, animations={any_run['animations']}")
    print()
    print(f"Renderer {any_run['renderer']} on {any_run['driver']}, {any_run['video_adapter']}, window {any_run['window']}.")
    print()
    sections = [
        ("Frames", frames_table(runs)),
        ("Animation load and memory drift", animation_table(runs)),
        ("V8 garbage collection (TypeScript)", garbage_table(runs)),
        ("Native interface latency", latency_table(runs)),
    ]
    for title, lines in sections:
        print(f"## {title}")
        print()
        print("\n".join(lines))
        print()
    lines, failed = parity_lines(runs)
    print("## Parity")
    print()
    print("\n".join(lines))
    if failed:
        sys.exit(1)


main()
