"""Package the same local PolyFlow UI for Android and iOS."""
import argparse
import base64
import hashlib
from pathlib import Path
import re
import shutil
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from desktop.build import PDFJS, PDFJS_URL, PDFJS_SHA256, cached_download, install_pdfjs, sources

def bundle(cache=ROOT / ".runtime/electron", offline=False, *, dest=None):
    pdfjs = cached_download(cache, PDFJS, PDFJS_URL, PDFJS_SHA256, offline)
    if dest is None:
        dest = ROOT / ".runtime/mobile-web"
    elif dest.exists():
        raise FileExistsError(dest)
    if dest.exists():
        shutil.rmtree(dest)
    (dest / "mobile").mkdir(parents=True)
    for file in sources(ROOT):
        rel = file.relative_to(ROOT).parts
        if rel[0] != "web" or file.name == "sw.js":
            continue
        target = dest.joinpath(*rel[1:])
        target.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(file, target)
    install_pdfjs(pdfjs, dest / "vendor/pdfjs", legacy=True)
    for name in ("parse-doc.mjs", "extract.mjs"):
        shutil.copyfile(ROOT / "desktop" / name, dest / "mobile" / name)
    for asset in ("materials.js", "study.js", "ai.js", "start.js", "pair.js", "planner.js", "backend.js", "pair.css"):
        shutil.copyfile(ROOT / "mobile/web" / asset, dest / "mobile" / asset)
    for src, name in [("desktop/vendor/nacl-fast.min.cjs","nacl.js"), ("desktop/vendor/nacl-LICENSE","nacl-LICENSE"), ("LICENSE","LICENSE")]:
        shutil.copyfile(ROOT / src, dest / "mobile" / name)
    index = dest / "index.html"
    html = index.read_text().replace('data-deployment="local"', 'data-deployment="private" data-desktop="true" data-phone="true"')
    html = html.replace('./src/main.js','./mobile/start.js').replace('</head>','<link rel="stylesheet" href="./mobile/pair.css" /></head>')
    imports = re.search(r'<script type="importmap">(.*?)</script>', html, re.S)[1]
    digest = base64.b64encode(hashlib.sha256(imports.encode()).digest()).decode()
    csp = f"default-src 'none'; script-src 'self' 'unsafe-eval' 'sha256-{digest}'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; manifest-src 'self'; frame-src polyflow://workspace/campus-game/index.html https://polyflow.invalid/campus-game/index.html; base-uri 'none'; form-action 'none'"
    index.write_text(html.replace("<head>", f'<head>\n    <meta http-equiv="Content-Security-Policy" content="{csp}">'))
    print(dest)

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--offline", action="store_true")
    parser.add_argument("--cache", type=Path, default=ROOT / ".runtime/electron")
    opts = parser.parse_args()
    bundle(opts.cache, opts.offline)
