"""Writes engine/licenses/liteparse-rust.txt: the Rust parts of LiteParse, each with its licence and the text of it.

    python3 scripts/rust-licences.py 2.26.0

Run it when @llamaindex/liteparse-wasm gets a new version (Python 3.11 or newer, about ten minutes: crates.io asks for one
question a second). Everything is read as data; nothing of it is built or run. The list comes from LiteParse's Cargo.lock,
so it also names parts for other systems. That is more than the file holds, never less.
"""
import concurrent.futures
import hashlib
import io
import json
import os
import re
import sys
import tarfile
import time
import tomllib
import urllib.request

# A part may be passed on when one of its choices (OR, /) has only these (AND).
FREE = {"MIT", "MIT-0", "Apache-2.0", "Apache-2.0 WITH LLVM-exception", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "ISC", "Zlib", "Unlicense",
        "CC0-1.0", "BSL-1.0", "BlueOak-1.0.0", "NCSA", "Unicode-3.0", "CDLA-Permissive-2.0",
        "MPL-2.0"}  # free to pass on, the source of the part has to be findable: its address is in the list
LICENCE_FILE = re.compile(r"(^|[-_.])(licen[cs]e|copying|copyright|notice|unlicense)", re.I)


def fetch(url):
    return urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "licence-list/1.0"}), timeout=60).read()


def allowed(expression):
    expression = expression.replace("/", " OR ")
    tokens = re.findall(r"\(|\)|\bAND\b|\bOR\b|[\w.-]+(?: WITH [\w.-]+)?", expression)
    words = [{"AND": "and", "OR": "or", "(": "(", ")": ")"}.get(t, str(t in FREE)) for t in tokens]
    return eval(" ".join(words), {"__builtins__": {}})  # only True, False, and, or and brackets can be in it


def parts(version):
    """Everything LiteParse for WebAssembly asks for, directly or through another part."""
    lock = tomllib.loads(fetch(f"https://raw.githubusercontent.com/run-llama/liteparse/wasm-v{version}/Cargo.lock").decode())["package"]
    by_name = {}
    for package in lock:
        by_name.setdefault(package["name"], []).append(package)

    def find(wanted):
        name, *rest = wanted.split(" ")
        return next(p for p in by_name[name] if not rest or p["version"] == rest[0])
    seen, todo = {}, [find("liteparse-wasm")]
    while todo:
        package = todo.pop()
        if (package["name"], package["version"]) not in seen:
            seen[package["name"], package["version"]] = package
            todo += [find(d) for d in package.get("dependencies", [])]
    return [p for _, p in sorted(seen.items()) if p.get("source", "").startswith("registry+")]


def texts(package):
    data = fetch(f"https://static.crates.io/crates/{package['name']}/{package['name']}-{package['version']}.crate")
    if hashlib.sha256(data).hexdigest() != package["checksum"]:
        raise SystemExit(f"{package['name']}: not the file LiteParse was built with")
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as crate:
        return [crate.extractfile(m).read().decode("utf-8", "replace").strip() for m in crate
                if m.isfile() and m.name.count("/") <= 2 and m.size < 200000 and not m.name.endswith(".rs")
                and LICENCE_FILE.search(m.name.rsplit("/", 1)[-1])]


def main(version):
    packages = parts(version)
    for package in packages:
        package["license"] = json.loads(fetch(f"https://crates.io/api/v1/crates/{package['name']}/{package['version']}"))["version"]["license"] or ""
        time.sleep(1.05)
    bad = [f"{p['name']} {p['version']}: {p['license'] or 'no licence named'}" for p in packages if not p["license"] or not allowed(p["license"])]
    if bad:
        raise SystemExit("These may not be passed on, or someone has to read them first:\n" + "\n".join(bad))
    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        found = list(pool.map(texts, packages))
    write(version, packages, found)


def write(version, packages, found):
    by_text = {}
    for package, its in zip(packages, found):
        for text in its:
            by_text.setdefault(re.sub(r"\s+", " ", text), (text, []))[1].append(f"{package['name']} {package['version']}")
    lines = [f"The Rust parts of LiteParse {version}, from its Cargo.lock. Some are for other systems and not in the file we ship.",
             "The source of each is at https://crates.io/crates/<name>/<version>.", ""]
    lines += [f"{p['name']} {p['version']}: {p['license']}{'' if its else ' (its package has no licence text)'}" for p, its in zip(packages, found)]
    for text, names in by_text.values():
        lines += ["", "-" * 78, ", ".join(dict.fromkeys(names)), "-" * 78, "", text]
    target = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "engine", "licenses", "liteparse-rust.txt")
    with open(target, "w", encoding="utf-8", newline="\n") as file:
        file.write("\n".join(lines) + "\n")
    print(f"{len(packages)} parts, {len(by_text)} texts, {os.path.getsize(target) // 1000} KB")


if __name__ == "__main__":
    main(sys.argv[1])
