"""Refresh the student game's offline files from a clean PolyFlow static export.

In clpBlog/polyflow run: python3 tools/campus_game.py --export /tmp/new-campus
Then in this checkout: python3 tools/sync_campus_game.py /tmp/new-campus
Review the generated allowlist and run the tests before packaging.
"""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / "web/campus-game"
LIST = ROOT / "desktop/campus-files.json"
# The app already bundles exactly this Three.js build, its notice and the icon.
SHARED = {"vendor/three.module.min.js", "vendor/THREE-LICENSE", "assets/app-icon.svg"}
# No deployment metadata, compression variants, check-ins or workspace sources.
PUBLIC = re.compile(
    r"LICENSE|manifest\.json|(?:loader|game|welcome-sound|flight-instruments|helicopter)\.js|game\.css|"
    r"src/(?:utils|campus/campus[A-Za-z]+)\.js|styles/campus-sky\.css|vendor/gltf-loader\.module\.min\.js|"
    r"assets/(?:polyu-campus\.json|(?:sky-clouds|welcome-(?:wide|portrait))\.webp|"
    r"(?:tour-prints|flight-title)\.svg|wenkai-(?:ui\.woff2|OFL\.txt)|"
    r"pets/(?:campus-pets\.json|petting-hand\.glb|(?:resident-coats|coat-short|coat-double|saddle-cat|saddle-dog)\.webp)|"
    r"winter/(?:fir-sprays\.png|campus-santa\.webp))"
)


def assemble(export):
    info = json.loads((export / "build-info.json").read_bytes())
    version = info["release"]
    if not re.fullmatch(r"r/[a-f0-9]{20}", version):
        raise ValueError("Invalid campus export version")
    folder = export / version
    for path in SHARED:
        if (folder / path).read_bytes() != (ROOT / "web" / path).read_bytes():
            raise ValueError(f"Review shared dependency before updating: {path}")
    files = {}
    for file in folder.rglob("*"):
        name = file.relative_to(folder).as_posix()
        if file.is_file() and file.resolve() == file and PUBLIC.fullmatch(name):
            files[name] = file.read_bytes()
    if len(files) + len(SHARED) != info["files"] + 1:  # manifest is generated after counting
        raise ValueError("File list changed. Review the upstream export and the public allowlist.")

    html = (export / "index.html").read_text(encoding="utf-8").replace(f"./{version}/", "./")
    html = html.replace("./vendor/three.module.min.js", "../vendor/three.module.min.js")
    html = html.replace("./assets/app-icon.svg", "../assets/app-icon.svg")
    html = html.replace(' onclick="location.reload()"', "")
    importmap = re.search(r'<script type="importmap">(.*?)</script>', html, re.S)[1]
    digest = base64.b64encode(hashlib.sha256(importmap.encode()).digest()).decode()
    csp = (f"default-src 'none'; script-src 'self' 'sha256-{digest}'; style-src 'self' 'unsafe-inline'; "
           "img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self' blob: data:; "
           "base-uri 'none'; form-action 'none'")
    files["index.html"] = html.replace("<head>", f'<head>\n  <meta http-equiv="Content-Security-Policy" content="{csp}">').encode()
    loader = files["loader.js"].decode().replace("网络较慢，正在加载…", "正在准备本机资源…").replace(
        "请检查网络后重试。如果仍无法进入，可用新版 Chrome、Edge 或 Safari 打开，并检查浏览器的图形加速设置。",
        "请重试，或返回工作台。此游戏需要支持 WebGL 2 的设备和浏览器组件。")
    files["loader.js"] = ('document.getElementById("retry").addEventListener("click", () => location.reload());\n' + loader).encode()
    # The game only consumes these date helpers. Avoid importing any account or API code.
    utils = files["src/utils.js"].decode()
    helpers = [re.search(r"export function " + name + r"\(.*?\n\}", utils, re.S)[0] for name in ("hkParts", "dayKey")]
    files["src/utils.js"] = ('const TZ = "Asia/Hong_Kong";\n\n' + "\n\n".join(helpers) + "\n").encode()
    plan = json.loads(files["manifest.json"])
    # Startup progress measures local reads, not network compression or the already loaded engine.
    plan["files"] = [{"path": row["path"], "bytes": len(files[row["path"]])}
                     for row in plan["files"] if row["path"] not in SHARED]
    files["manifest.json"] = (json.dumps(plan, indent=2) + "\n").encode()
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("export", type=Path)
    files = assemble(parser.parse_args().export.resolve())
    for name, body in files.items():
        path = DEST / name
        if path.resolve() != path:
            raise ValueError(f"Refusing to overwrite a symlink: {name}")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
    LIST.write_text(json.dumps(sorted(files), indent=2) + "\n", encoding="utf-8")
    print(f"Imported {len(files)} files for the offline campus.")


if __name__ == "__main__":
    main()
