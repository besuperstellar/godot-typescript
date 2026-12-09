"""Checks the page part of a web export of the test project. test/web/run.sh runs it after the export.

It checks the layout beside index.html, and that the import map comes before every other <script. The import map holds
one entry per packed module, each typescript/imports bare name, and godot, and nothing else. The packed modules equal
the files under scripts/, hold no .js, and include every .ts of the project outside the folders the check skips. Among
those folders are res://pack/ and res://addons/ts_plugin/, which the main presets leave out. Each module ends with the
line that registers it with the page. The loader's manifest equals the packed modules. Its start manifest is the prelude
and the modules under typescript/modules/evaluate_at_start, each preloaded by a link before the loader. The start hook
comes directly after index.js. It also checks scripts/.gdignore, and that typescript/csp-hashes.txt equals the SHA-256
of each inline <script> and <style>, computed here over the page.

With --pack, it checks instead a web pack of res://pack/ exported into the same folder after the main export: index.html
is as the main export wrote it (a copy of it taken before the pack's export), and <pack>.scripts/ holds every module of
the pack and no main module, each with its imports edited as plan_pack_import_edits (src/shared/import_rewrites.h)
says and ending with the line that registers it by its own file name, and a .gdignore.

    python3 check_export.py <export folder> <project folder>
    python3 check_export.py <export folder> <project folder> --pack <pack> <index.html before the pack's export>

Standard library only. Exits 1 at the first failure, printing "FAIL web export: …"."""

import base64
import hashlib
import json
import re
import sys
from pathlib import Path

INDEX_SCRIPT = '<script src="index.js"></script>'
# The test project's TypeScript editor plugin, under res://.
TS_PLUGIN = "addons/ts_plugin/"
# The static imports of each module the "Web pack" preset exports (res://pack/thing.tscn and what its scripts import),
# in source order, as the page imports them: a module of the pack relatively, a main module by its res:// path or its
# typescript/imports name, and godot as written.
PACK_IMPORTS = {
    "res://pack/sibling.ts": ["res://src/packs/shared.ts"],
    "res://pack/thing-data.ts": ["godot"],
    "res://pack/thing.ts": ["#test/imported-statically", "godot", "res://src/packs/relative.ts", "./thing-data.ts",
                            "res://src/packs/shared.ts", "./sibling.ts"],
}


def expect(name: str, condition: bool, detail: str = "") -> None:
    print(f"{'ok' if condition else 'FAIL'} web export: {name}")
    if not condition:
        if detail:
            print(detail)
        sys.exit(1)


def project_setting(project: Path, key: str) -> str:
    found = re.search(rf"^{re.escape(key)}=(.*)$", (project / "project.godot").read_text(), re.MULTILINE)
    return found.group(1) if found else ""


def packed_strings(value: str) -> list[str]:
    return re.findall(r'"([^"]*)"', value)


def project_imports(project: Path) -> dict[str, str]:
    found = re.search(r"^imports=\{\n(.*?)^\}", (project / "project.godot").read_text(), re.MULTILINE | re.DOTALL)
    return dict(re.findall(r'^"([^"]+)": "([^"]+)"', found.group(1), re.MULTILINE)) if found else {}


def inline_texts(html: str, tag: str) -> list[str]:
    texts = []
    for found in re.finditer(rf"<{tag}(\s[^>]*)?>(.*?)</{tag}>", html, re.DOTALL):
        attributes = found.group(1) or ""
        if " src=" not in attributes:
            texts.append(found.group(2))
    return texts


def sha256(text: str) -> str:
    return "'sha256-" + base64.b64encode(hashlib.sha256(text.encode()).digest()).decode() + "'"


def main(folder: Path, project: Path) -> None:
    for path in ["index.html", "typescript/page.js", "typescript/godot.js", "typescript/loader.js", "typescript/csp-hashes.txt"]:
        expect(f"{path} is there", (folder / path).is_file())
    html = (folder / "index.html").read_text()
    first_script = html.find("<script")
    expect("the import map is the page's first script", html.startswith('<script type="importmap">', first_script))
    import_map = json.loads(html[first_script:].split(">", 1)[1].split("</script>", 1)[0])["imports"]
    expect("scripts/.gdignore keeps Godot from scanning the modules", (folder / "scripts/.gdignore").is_file())
    on_disk = sorted("res://" + path.relative_to(folder / "scripts").as_posix() for path in (folder / "scripts").rglob("*") if path.is_file() and path.name != ".gdignore")
    modules = sorted(key for key in import_map if key.startswith("res://"))
    expect("one import map entry per packed module, each a file of scripts/", modules == on_disk, f"map {modules}\ndisk {on_disk}")
    expect("each entry maps to its scripts/ URL", all(import_map[key] == "./scripts/" + key.removeprefix("res://") for key in modules))
    unregistered = [key for key in modules if not (folder / "scripts" / key.removeprefix("res://")).read_text().endswith(
        f'\nimport * as $typescriptModule from "{key}"; globalThis.typescriptPage.registerModule("{key}", $typescriptModule);\n')]
    expect("each module ends with the line that registers it with the page", not unregistered, f"{unregistered}")
    sources = sorted("res://" + path.relative_to(project).as_posix() for path in project.rglob("*")
                     if path.suffix == ".ts" and not path.name.endswith(".d.ts") and path.is_file()
                     and path.relative_to(project).parts[0] not in (".godot", "web", "android", "debugger", "code_cache", "threads", "export", "native", "types", "pack")
                     and "node_modules" not in path.parts and not path.relative_to(project).as_posix().startswith(("src/excluded/", TS_PLUGIN)))
    missing = [path for path in sources if path not in modules]
    expect("every module of the project is packed", not missing, f"missing {missing}")
    plugin = [path for path in modules if path.startswith("res://" + TS_PLUGIN)]
    expect(f"no module of {TS_PLUGIN}, which the Web preset's exclude filter leaves out, is packed", not plugin, f"{plugin}")
    # test/src/excluded/ holds only files typescript/modules/exclude leaves out.
    excluded = [path for path in modules if path.startswith("res://src/excluded/")]
    expect("no .ts typescript/modules/exclude leaves out is packed", not excluded, f"{excluded}")
    expect("every packed module is a .ts, and no .js is", all(key.endswith(".ts") for key in modules), f"{modules}")
    bare = project_imports(project)
    expect("the project has a typescript/imports bare name to check", bool(bare))
    expect("each typescript/imports bare name maps to its module's scripts/ URL",
           all(import_map.get(name) == "./scripts/" + path.removeprefix("res://") for name, path in bare.items()), f"{bare}")
    expect("the godot module is mapped", import_map.get("godot") == "./typescript/godot.js")
    others = sorted(set(import_map) - set(modules) - set(bare) - {"godot"})
    expect("the import map holds nothing else", not others, f"{others}")
    expect("the loader follows the import map", html.find('<script type="module" src="typescript/loader.js"') > first_script)
    index_at = html.find(INDEX_SCRIPT)
    expect("the start hook directly follows index.js", index_at >= 0 and html[index_at + len(INDEX_SCRIPT):].lstrip().startswith("<script>") and "typescriptReady" in html[index_at:index_at + 2000])
    loader = (folder / "typescript/loader.js").read_text()
    manifest = json.loads(re.search(r"^const manifest = (.*);$", loader, re.MULTILINE).group(1))
    expect("the loader's manifest is the packed modules", manifest["modules"] == modules, f"{manifest['modules']}")
    prefixes = packed_strings(project_setting(project, "modules/evaluate_at_start"))
    prelude = project_setting(project, "prelude").strip('"')
    start = ([prelude] if prelude in modules else []) + [path for path in modules if path != prelude and any(path.startswith(prefix) if prefix.endswith("/") else path == prefix for prefix in prefixes)]
    expect("the start manifest is the prelude, then the modules under evaluate_at_start", manifest["start"] == start, f"{manifest['start']}\n{start}")
    loader_at = html.find('<script type="module" src="typescript/loader.js"')
    preloaded = re.findall(r'<link rel="modulepreload" href="([^"]*)">', html[first_script:loader_at])
    expect("a modulepreload link per start module, in order, between the import map and the loader",
           preloaded == ["./scripts/" + path.removeprefix("res://") for path in start] and html.count('rel="modulepreload"') == len(start), f"{preloaded}")
    expect("the loader lists typescript/modules/expected_to_fail", manifest["expected_to_fail"] == packed_strings(project_setting(project, "modules/expected_to_fail")))
    expected_hashes = "script-src " + " ".join(sha256(text) for text in inline_texts(html, "script")) + "\nstyle-src " + " ".join(sha256(text) for text in inline_texts(html, "style")) + "\n"
    expect("csp-hashes.txt holds each inline script's and style's SHA-256", (folder / "typescript/csp-hashes.txt").read_text() == expected_hashes,
           (folder / "typescript/csp-hashes.txt").read_text() + "\n" + expected_hashes)


def check_pack(folder: Path, pack: str, index_before: Path) -> None:
    expect("the pack's export leaves index.html as the main export wrote it", (folder / "index.html").read_bytes() == index_before.read_bytes())
    expect(f"{pack}.pck is there", (folder / f"{pack}.pck").is_file())
    scripts = folder / f"{pack}.scripts"
    expect(f"{pack}.scripts/.gdignore keeps Godot from scanning the pack's modules", (scripts / ".gdignore").is_file())
    on_disk = sorted("res://" + path.relative_to(scripts).as_posix() for path in scripts.rglob("*") if path.is_file() and path.name != ".gdignore")
    expect(f"{pack}.scripts/ holds every module of the pack and no main module", on_disk == sorted(PACK_IMPORTS), f"{on_disk}")
    for module, imports in PACK_IMPORTS.items():
        text = (scripts / module.removeprefix("res://")).read_text()
        line = (f'\nimport * as $typescriptModule from "./{module.rsplit("/", 1)[1]}"; '
                f'globalThis.typescriptPage.registerModule("{module}", $typescriptModule);\n')
        expect(f"{module} ends with the line that registers it by its own file name", text.endswith(line), text[-300:])
        found = re.findall(r"""^(?:import|export)\b[^;]*?\bfrom\s*['"]([^'"]+)['"]""", text.removesuffix(line), re.MULTILINE)
        expect(f"{module} imports its pack's modules relatively, and main modules as the main build's import map names them",
               found == imports, f"{found}\n{imports}")


if __name__ == "__main__":
    if len(sys.argv) == 6 and sys.argv[3] == "--pack":
        check_pack(Path(sys.argv[1]), sys.argv[4], Path(sys.argv[5]))
    elif len(sys.argv) == 3:
        main(Path(sys.argv[1]), Path(sys.argv[2]))
    else:
        sys.exit("usage: check_export.py <export folder> <project folder> [--pack <pack> <index.html before the pack's export>]")
