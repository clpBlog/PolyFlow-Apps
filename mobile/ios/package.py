"""Build a portable iPhone Xcode project on macOS. No signing or publishing."""
import argparse
import json
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import xml.etree.ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

IOS = Path(__file__).resolve().parent
ROOT = IOS.parents[1]
sys.path.insert(0, str(ROOT))
from desktop.build import cached_download, digest
from mobile.build_assets import bundle

# Pinned to the official GitHub release asset SHA-256.
GENERATOR = "https://github.com/yonaskolb/XcodeGen/releases/download/2.49.0/xcodegen.zip"
SHA256 = "ae5598b33a19ad1e23e775d6648f97375c3529c970905f489358a21055b65e53"


def check(condition, message):
    if not condition:
        raise ValueError(message)


def verify(folder):
    project = folder / "PolyFlow.xcodeproj"
    pbx = json.loads(subprocess.check_output(["plutil", "-convert", "json", "-o", "-", project / "project.pbxproj"]))
    objects = pbx["objects"]
    root = objects[pbx["rootObject"]]
    check(not root.get("packageReferences") and len(root["targets"]) == 1, "Unexpected project dependencies")
    target_id = root["targets"][0]
    target = objects[target_id]
    paths = {}

    def visit(key, base):
        obj = objects[key]
        tree = obj.get("sourceTree")
        if tree == "BUILT_PRODUCTS_DIR":
            return
        check(tree in ("<group>", "SOURCE_ROOT"), "External source tree")
        path = Path(obj.get("path", ""))
        check(not path.is_absolute() and ".." not in path.parts, "Non-portable file reference")
        source = (folder if tree == "SOURCE_ROOT" else base) / path
        check(source.exists(), f"Missing project input: {source}")
        paths[key] = source
        for child in obj.get("children", []):
            visit(child, source)

    visit(root["mainGroup"], folder)
    expected = {
        "PBXSourcesBuildPhase": set((folder / "Sources").glob("*.swift")),
        "PBXResourcesBuildPhase": {folder / "Assets.xcassets", folder / "mobile-web"},
    }
    for key in target["buildPhases"]:
        phase = objects[key]
        if phase["isa"] == "PBXFrameworksBuildPhase" and not phase["files"]:
            continue
        refs = {paths[objects[item]["fileRef"]] for item in phase["files"]}
        check(expected.pop(phase["isa"], None) == refs, "Unexpected project build phase or missing files")
    check(not expected, "Missing build phase")
    check(any(obj.get("path") == "mobile-web" and obj.get("lastKnownFileType") == "folder"
              for obj in objects.values()), "Resources must preserve their subfolders")
    for name in ["index.html", "mobile/start.js", "vendor/pdfjs/pdf.min.mjs", "vendor/pdfjs/pdf.worker.min.mjs"]:
        check((folder / "mobile-web" / name).is_file(), f"Missing web asset: {name}")
    check((folder / "Assets.xcassets/AppIcon.appiconset/Icon.png").is_file(), "Missing icon")
    info = plistlib.loads((folder / "Info.plist").read_bytes())
    check(info["CFBundleIdentifier"] == "$(PRODUCT_BUNDLE_IDENTIFIER)", "Bundle ID must be editable")

    def configs(owner):
        return {objects[i]["name"]: objects[i]["buildSettings"]
                for i in objects[owner["buildConfigurationList"]]["buildConfigurations"]}

    versions = set()
    for name in ["Debug", "Release"]:
        settings = {**configs(root)[name], **configs(target)[name]}
        required = {"INFOPLIST_FILE": "Info.plist", "IPHONEOS_DEPLOYMENT_TARGET": "17.0",
                    "CODE_SIGN_STYLE": "Automatic", "ASSETCATALOG_COMPILER_APPICON_NAME": "AppIcon",
                    "PRODUCT_BUNDLE_IDENTIFIER": "org.polyflow.student", "TARGETED_DEVICE_FAMILY": "1"}
        check(all(settings.get(k) == v for k, v in required.items()), f"Unexpected {name} settings")
        check(not settings.get("DEVELOPMENT_TEAM") and not settings.get("PROVISIONING_PROFILE_SPECIFIER"),
              "Project must not include personal signing information")
        versions.add((settings["MARKETING_VERSION"], settings["CURRENT_PROJECT_VERSION"]))
    check(len(versions) == 1, "Inconsistent release settings")
    scheme = ET.parse(project / "xcshareddata/xcschemes/PolyFlow.xcscheme")
    check(scheme.find("ArchiveAction").get("buildConfiguration") == "Release", "Missing archive action")
    for ref in scheme.iter("BuildableReference"):
        check(ref.get("ReferencedContainer") == "container:PolyFlow.xcodeproj" and
              ref.get("BlueprintIdentifier") == target_id, "Broken scheme reference")
    return versions.pop()


def package(args):
    archive = cached_download(args.generator_cache, "xcodegen.zip", GENERATOR, SHA256, args.offline)
    bundle(args.cache, args.offline)
    args.out.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.out) as tmp:
        temp = Path(tmp).resolve()
        with ZipFile(archive) as source:
            source.extractall(temp)
        generator = temp / "xcodegen/bin/xcodegen"
        generator.chmod(0o755)
        folder = temp / "PolyFlow"
        folder.mkdir()
        for name in ["Sources", "Assets.xcassets"]:
            shutil.copytree(IOS / name, folder / name, ignore=shutil.ignore_patterns(".*"))
        shutil.copytree(ROOT / ".runtime/mobile-web", folder / "mobile-web")
        shutil.copyfile(ROOT / "LICENSE", folder / "LICENSE")
        shutil.copyfile(IOS / "INSTALL.zh-CN.txt", folder / "INSTALL.zh-CN.txt")
        spec = folder / "project.yml"
        spec.write_text((IOS / "project.yml").read_text().replace("../../.runtime/mobile-web", "mobile-web"))
        subprocess.run([generator, "generate", "--no-env"], cwd=folder, check=True)
        spec.unlink()
        version, build = verify(folder)
        output = temp / f"PolyFlow-{version}-iPhone-Xcode.zip"
        # Stable ordering, file modes and timestamps for reproducible archives.
        with ZipFile(output, "w") as zipfile:
            for path in sorted(folder.rglob("*")):
                if path.is_file():
                    check(not any(part.startswith(".") or part == "xcuserdata" for part in path.relative_to(folder).parts),
                          "Unexpected local settings in project")
                    check(not path.is_symlink(), "Unexpected symlink")
                    item = ZipInfo(path.relative_to(temp).as_posix())
                    item.external_attr = 0o100644 << 16
                    zipfile.writestr(item, path.read_bytes(), compress_type=ZIP_DEFLATED)
        result = args.out / output.name
        output.replace(result)
    checksum = digest(result)
    result.with_name(result.name + ".sha256").write_text(f"{checksum}  {result.name}\n")
    print(f"PolyFlow {version} ({build}) · {result}\nSHA-256 {checksum}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=ROOT / ".runtime/electron", help="Verified PDF.js archive cache")
    parser.add_argument("--generator-cache", type=Path, default=ROOT / ".runtime/ios-tools")
    parser.add_argument("--out", type=Path, default=ROOT / "dist")
    parser.add_argument("--offline", action="store_true")
    package(parser.parse_args())
