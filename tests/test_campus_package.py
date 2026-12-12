"""Offline campus game packaging checks. No network, GPU or student profile required."""
import base64
import hashlib
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from desktop import build
from mobile import build_assets
from tools.sync_campus_game import PUBLIC

ROOT = Path(__file__).resolve().parents[1]
GAME = ROOT / "web/campus-game"


class CampusPackageTests(unittest.TestCase):
    def test_approved_game_files_and_dependency_graph(self):
        packaged = {file.relative_to(GAME).as_posix() for file in build.sources(ROOT)
                    if GAME in file.parents}
        self.assertEqual(packaged, set(build.CAMPUS))
        self.assertEqual(len(packaged), len(build.CAMPUS))
        self.assertTrue({"index.html", "manifest.json", "game.js", "assets/wenkai-OFL.txt",
                         "assets/pets/campus-pets.json", "assets/pets/petting-hand.glb",
                         "assets/winter/campus-santa.webp", "src/campus/campusHelicopterRoute.js",
                         "vendor/gltf-loader.module.min.js"} <= packaged)
        for name in packaged - {"index.html"}:
            self.assertTrue(PUBLIC.fullmatch(name), name)
        for blocked in ("assets/checkins/sample.jpg", "server.mjs", "src/store.js",
                        "assets/pets/private.json", "game.js.gz", ".env.local"):
            self.assertFalse(PUBLIC.fullmatch(blocked), blocked)
        plan = json.loads((GAME / "manifest.json").read_bytes())
        for row in plan["files"]:
            self.assertIn(row["path"], packaged)
            self.assertEqual(row["bytes"], (GAME / row["path"]).stat().st_size)
        for name in packaged:
            if not name.endswith((".js", ".css")):
                continue
            src = GAME / name
            paths = re.findall(r'(?:from\s+|import\(|new URL\(|url\()"(\.[^"]+)"', src.read_text())
            for path in paths:
                relative = (src.parent / path).resolve().relative_to(GAME)
                if path.endswith("/"):
                    self.assertTrue(any(relative in Path(file).parents for file in packaged), path)
                else:
                    self.assertIn(relative.as_posix(), packaged, name)
            if name.endswith("campusCoatTexture.js"):
                for texture in re.findall(r'"([\w-]+\.webp)"', src.read_text()):
                    self.assertIn("assets/pets/" + texture, packaged)

    def test_mobile_bundle_packs_the_same_game_and_hashes_the_import_map(self):
        # Send only the output to a temporary folder, leaving real build products intact.
        with TemporaryDirectory() as tmp:
            dest = Path(tmp).resolve()
            with patch.object(build_assets, "cached_download", return_value=None), \
                    patch.object(build_assets, "install_pdfjs"):
                build_assets.bundle(offline=True, dest=dest / "mobile-web")
            web = dest / "mobile-web"
            self.assertTrue((web / "vendor/three.module.min.js").is_file())
            for path in build.CAMPUS:
                self.assertEqual((GAME / path).read_bytes(), (web / "campus-game" / path).read_bytes(), path)
            shell = (web / "index.html").read_text()
            self.assertIn("frame-src polyflow://workspace/campus-game/index.html https://polyflow.invalid/campus-game/index.html;", shell)
            game = (web / "campus-game/index.html").read_text()
            self.assertNotIn("onclick=", game)
            self.assertIn('src="./loader.js"', game)
            self.assertIn('"three":"../vendor/three.module.min.js"', game)
            imports = re.search(r'<script type="importmap">(.*?)</script>', game, re.S)[1]
            digest = base64.b64encode(hashlib.sha256(imports.encode()).digest()).decode()
            self.assertIn(f"script-src 'self' 'sha256-{digest}'", game)
