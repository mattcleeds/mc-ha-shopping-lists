"""Validation tests ensuring Home Assistant Marketplace, HACS, and Hassfest compliance."""

from __future__ import annotations

import ast
import json
from pathlib import Path
import struct
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
COMP_DIR = REPO_ROOT / "custom_components" / "mc_shopping_lists"


class TestMarketplaceValidation(unittest.TestCase):
    """Verify repository structure, manifest rules, translations, and brand assets."""

    def test_single_integration_under_custom_components(self) -> None:
        custom_root = REPO_ROOT / "custom_components"
        subdirs = [p for p in custom_root.iterdir() if p.is_dir() and not p.name.startswith("__")]
        self.assertEqual([p.name for p in subdirs], ["mc_shopping_lists"])

    def test_hacs_json(self) -> None:
        hacs_path = REPO_ROOT / "hacs.json"
        self.assertTrue(hacs_path.is_file(), "hacs.json missing at repository root")
        data = json.loads(hacs_path.read_text(encoding="utf-8"))
        self.assertIn("name", data)
        self.assertTrue(data["name"].strip())

    def test_manifest_json_keys_and_hassfest_ordering(self) -> None:
        manifest_path = COMP_DIR / "manifest.json"
        self.assertTrue(manifest_path.is_file())
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

        keys = list(manifest.keys())
        self.assertEqual(keys[:2], ["domain", "name"], "Hassfest requires domain then name first")
        self.assertEqual(keys[2:], sorted(keys[2:]), "Remaining manifest keys must be strictly alphabetical")

        self.assertEqual(manifest["domain"], "mc_shopping_lists")
        for req_key in ("codeowners", "documentation", "issue_tracker", "version", "iot_class"):
            self.assertIn(req_key, manifest)
            self.assertTrue(manifest[req_key])

        # Verify version matches const.py VERSION
        const_text = (COMP_DIR / "const.py").read_text(encoding="utf-8")
        self.assertIn(f'VERSION = "{manifest["version"]}"', const_text)

    def test_strings_and_english_translations_match(self) -> None:
        strings = json.loads((COMP_DIR / "strings.json").read_text(encoding="utf-8"))
        en = json.loads((COMP_DIR / "translations" / "en.json").read_text(encoding="utf-8"))

        # Resolve [%key:component::mc_shopping_lists::...%] references in strings.json
        def _resolve(obj):
            if isinstance(obj, dict):
                return {k: _resolve(v) for k, v in obj.items()}
            if isinstance(obj, str) and obj.startswith("[%key:component::mc_shopping_lists::") and obj.endswith("%]"):
                path = obj[len("[%key:component::mc_shopping_lists::"):-len("%]")].split("::")
                target = strings
                for part in path:
                    target = target[part]
                return target
            return obj

        self.assertEqual(_resolve(strings), en)
        # Ensure translations/en.json never contains unresolved [%key:...] references
        self.assertNotIn("[%key:", json.dumps(en))

    def test_brand_assets_exist_and_match_ha_dimensions(self) -> None:
        expected = {
            "icon.png": (256, 256),
            "icon@2x.png": (512, 512),
            "logo.png": (512, 192),
            "logo@2x.png": (1024, 384),
        }
        brand_dir = COMP_DIR / "brand"
        for filename, (exp_w, exp_h) in expected.items():
            path = brand_dir / filename
            self.assertTrue(path.is_file(), f"Missing brand asset: {filename}")
            raw = path.read_bytes()
            self.assertEqual(raw[:8], b"\x89PNG\r\n\x1a\n", f"{filename} is not a valid PNG")
            width, height, bit_depth, color_type = struct.unpack(">IIBB", raw[16:26])
            self.assertEqual((width, height), (exp_w, exp_h), f"Unexpected size for {filename}")
            self.assertEqual(bit_depth, 8)
            self.assertEqual(color_type, 6, f"{filename} must be RGBA (transparent PNG)")

    def test_all_python_files_compile_cleanly(self) -> None:
        py_files = list(COMP_DIR.rglob("*.py"))
        self.assertGreaterEqual(len(py_files), 6)
        for py_file in py_files:
            source = py_file.read_text(encoding="utf-8")
            ast.parse(source, filename=str(py_file))

    def test_frontend_panel_file_exists(self) -> None:
        panel_js = COMP_DIR / "frontend" / "mc-shopping-lists-panel.js"
        self.assertTrue(panel_js.is_file())
        content = panel_js.read_text(encoding="utf-8")
        self.assertIn("mc-shopping-lists-panel", content)

    def test_init_defines_config_schema_for_hassfest(self) -> None:
        init_text = (COMP_DIR / "__init__.py").read_text(encoding="utf-8")
        self.assertIn("CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)", init_text)

    def test_single_manifest_json_in_entire_repo(self) -> None:
        manifests = list(REPO_ROOT.rglob("manifest.json"))
        self.assertEqual(manifests, [COMP_DIR / "manifest.json"])

    def test_offline_pwa_assets_and_version_sync(self) -> None:
        frontend_dir = COMP_DIR / "frontend"
        manifest = json.loads((COMP_DIR / "manifest.json").read_text(encoding="utf-8"))
        version = manifest["version"]

        for name in ("offline.html", "offline-app.js", "sw.js", "pwa-manifest.json"):
            self.assertTrue((frontend_dir / name).is_file(), f"Missing PWA asset: {name}")

        pwa_manifest = json.loads((frontend_dir / "pwa-manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(pwa_manifest["start_url"], "./offline.html")
        self.assertEqual(pwa_manifest["display"], "standalone")

        sw_text = (frontend_dir / "sw.js").read_text(encoding="utf-8")
        self.assertIn(f'CACHE_VERSION = "{version}"', sw_text)

        app_text = (frontend_dir / "offline-app.js").read_text(encoding="utf-8")
        self.assertIn(f'APP_VERSION = "{version}"', app_text)

        for icon_name, exp_size in (("icon-192.png", 192), ("icon-512.png", 512)):
            raw = (frontend_dir / icon_name).read_bytes()
            self.assertEqual(raw[:8], b"\x89PNG\r\n\x1a\n")
            w, h, _, color_type = struct.unpack(">IIBB", raw[16:26])
            self.assertEqual((w, h), (exp_size, exp_size))
            self.assertEqual(color_type, 6)


if __name__ == "__main__":
    unittest.main()
