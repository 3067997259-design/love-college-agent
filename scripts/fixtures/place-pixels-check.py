"""Deterministic geometric fixtures, not character art or orientation-recognition evidence."""
import copy
import importlib.util
import json
from pathlib import Path
import sys
import unittest

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance

REPO, ROOT = map(lambda x: Path(x).absolute(), sys.argv[1:3])
spec = importlib.util.spec_from_file_location("place_pixels", REPO / "art/tools/place_pixels.py")
pixels = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pixels)


def ref(path):
    data = (ROOT / path).read_bytes()
    return {"path": path, "sha256": pixels.sha(data), "bytes": len(data)}


def put_json(name, data):
    (ROOT / name).write_text(json.dumps(data, indent=2), encoding="utf8")
    return ref(name)


def fixtures():
    ROOT.mkdir(exist_ok=True)
    image = Image.new("RGBA", (320, 180), "#dbc69e")
    draw = ImageDraw.Draw(image)
    for x in range(0, 320, 16):
        draw.line((x, 0, x, 180), fill=(100 + x % 100, 90, 65, 255))
    draw.rectangle((12, 12, 100, 80), fill="#abcbd8")
    draw.rectangle((145, 28, 174, 98), fill="#e192a5")
    draw.ellipse((148, 30, 170, 52), fill="#f9e7d8")
    draw.rectangle((40, 112, 69, 131), fill="#eee3c3")
    draw.rectangle((290, 158, 319, 179), fill=(50, 80, 90, 0))
    draw.text((12, 86), "GEOMETRY FIXTURE", fill="#261d14")
    image.save(ROOT / "day.png")
    ImageEnhance.Brightness(image).enhance(.75).save(ROOT / "evening.png")
    ImageEnhance.Brightness(image).enhance(.35).save(ROOT / "night.png")
    edited = np.array(image); edited[:, :, 1] = np.clip(edited[:, :, 1].astype(np.int16) + 17, 0, 255)
    edited[112:132, 40:70] = [220, 75, 50, 255]
    Image.fromarray(edited).save(ROOT / "edited.png")
    mask = Image.new("L", image.size, 0); ImageDraw.Draw(mask).rectangle((40, 112, 69, 131), fill=255); mask.save(ROOT / "mask.png")
    location = {"worldId": "local", "placeId": "lca.place.bookstore", "packId": "lca.place.bookstore", "packVersion": "1.1.0", "layoutId": "fixture", "layoutVersion": "1.0.0"}
    full = {"x": 0, "y": 0, "width": 1, "height": 1}
    person = {"x": .45, "y": .15, "width": .1, "height": .4}
    table = {"x": .1, "y": .6, "width": .15, "height": .15}
    layout = {"schemaVersion": 1, "location": location, "canvas": {"width": 320, "height": 180},
              "camera": {"id": "fixture", "frame": "wide", "angle": "front", "elevation": "eye-level"},
              "anchors": [{"id": "figure", "role": "character", "region": person}, {"id": "table", "role": "detail", "region": table}],
              "protectedRegions": [{"id": "face-ribbon", "region": person, "reason": "face"}],
              "layers": [{"id": "base", "order": 0, "occludes": []}],
              "views": [{"id": name, "crop": full, "width": w, "height": h, "fit": "contain", "safeAnchorIds": ["figure", "table"]} for name, w, h in [("book", 480, 540), ("mini", 180, 180), ("history", 256, 144)]],
              "backgrounds": [{"id": name, "daypart": name, "asset": {"kind": "builtin", "id": f"lca.fixture.{name}", "sha256": ref(name + '.png')["sha256"]}, "lighting": "baked-night" if name == "night" else "ambient", "depictsCharacter": True} for name in ["day", "evening", "night"]],
              "detailSlots": [{"id": "paper", "anchorId": "table", "region": table, "layerId": "base", "variants": [{"id": "paper-red", "detailTemplateId": "lca.place.bookstore.detail.2", "asset": {"kind": "builtin", "id": "lca.fixture.paper", "sha256": ref('edited.png')["sha256"]}}]}]}
    layout_ref = put_json("layout.json", layout)
    icon = Image.new("RGBA", (120, 80), (0, 0, 0, 0))
    ImageDraw.Draw(icon).rectangle((0, 10, 110, 65), fill=(210, 140, 90, 180))
    icon.save(ROOT / "icon.png")
    icon_layout = copy.deepcopy(layout)
    for background in icon_layout["backgrounds"]:
        background["depictsCharacter"] = False
    icon_layout_ref = put_json("icon-layout.json", icon_layout)
    put_json("normalize-icon.json", {"kind": "normalize-icon", "layout": icon_layout_ref, "image": ref("icon.png"), "width": 80, "height": 80, "paddingFraction": .15})
    brief = {"schemaVersion": 1, "kind": "place-board", "location": location, "layoutHash": layout_ref["sha256"], "promptVersion": "1.0.0", "backgroundId": "day", "daypart": "day", "worldEffect": "none", "variants": []}
    put_json("brief.json", brief)
    put_json("icon-brief.json", {**brief, "layoutHash": icon_layout_ref["sha256"]})
    (ROOT / "prompt.txt").write_text("Local deterministic fixture. No model request.", encoding="utf8")
    compose = {"kind": "compose", "layout": layout_ref, "base": ref("day.png"), "edited": ref("edited.png"), "mask": ref("mask.png"), "slotId": "paper", "alignment": {"method": "explicit", "scale": 1, "dx": 0, "dy": 0}}
    put_json("compose.json", compose)
    put_json("preflight-mask.json", {"kind": "preflight-mask", "layout": layout_ref, "base": ref("day.png"), "mask": ref("mask.png"), "slotId": "paper", "minProtectedMarginPx": 16})
    put_json("review-pack.json", {"kind": "review-pack", "layout": layout_ref, "title": "WB10-R5 fixture review pack", "columns": 2, "panelWidth": 280,
                                  "panels": [{"label": "day", "image": ref("day.png")}, {"label": "icon", "image": ref("icon.png"), "checkerboard": True, "note": "alpha check"}]})
    put_json("previews.json", {"kind": "previews", "layout": layout_ref, "dayparts": {name: ref(name + '.png') for name in ["day", "evening", "night"]}})
    put_json("preview.json", {"kind": "preview", "layout": layout_ref, "daypart": "day", "image": ref("day.png")})
    return layout, compose


LAYOUT, COMPOSE = fixtures()


class PixelChecks(unittest.TestCase):
    def run_job(self, job, suffix=""):
        name = self._testMethodName + suffix
        put_json(name + ".json", job)
        return pixels.run(ROOT, name + ".json", ROOT / name)

    def test_outside_drift_and_exact_composite(self):
        result = self.run_job(COMPOSE)
        self.assertTrue(result["outsideDriftDetected"])
        self.assertGreater(result["alignedOutside"]["changedPixels"], 10000)
        self.assertEqual(result["compositeOutside"]["changedPixels"], 0)
        self.assertEqual(result["targetDifference"]["changedPixels"], 600)
        self.assertTrue((ROOT / self._testMethodName / "target-review.png").is_file())
        self.assertEqual(result["reviewState"], "needs-human")
        image = Image.open(ROOT / self._testMethodName / "composite.png")
        self.assertEqual(image.getpixel((50, 120)), (220, 75, 50, 255))
        self.assertEqual(image.getpixel((310, 170)), (50, 80, 90, 0))

    def test_mask_cannot_touch_other_region_or_protected_figure(self):
        mask = Image.new("L", (320, 180), 0); mask.putpixel((160, 45), 255); mask.save(ROOT / "bad-mask.png")
        job = {**COMPOSE, "mask": ref("bad-mask.png")}
        with self.assertRaisesRegex(ValueError, "outside authorized slot"):
            self.run_job(job)
        layout = copy.deepcopy(LAYOUT); layout["detailSlots"][0]["region"] = {"x": 0, "y": 0, "width": 1, "height": 1}
        job["layout"] = put_json("overlapping-layout.json", layout)
        with self.assertRaisesRegex(ValueError, "protected"):
            self.run_job(job, "-protected")

    def test_known_translation_aligns_without_mirroring(self):
        base = Image.open(ROOT / "day.png")
        # Spatial alignment is measured on opaque pixels; RGBA resampling may discard hidden RGB.
        # Transparent outside-mask bytes are independently checked by the composite invariant test.
        base.putalpha(255); base.save(ROOT / "opaque.png")
        shifted = base.transform(base.size, Image.Transform.AFFINE, (1, 0, -3, 0, 1, -2), Image.Resampling.NEAREST)
        shifted.save(ROOT / "shifted.png")
        result = self.run_job({**COMPOSE, "base": ref("opaque.png"), "edited": ref("shifted.png"), "alignment": {"method": "explicit", "scale": 1, "dx": -3, "dy": -2}})
        self.assertGreater(result["rawOutside"]["changedPixels"], 1000)
        self.assertEqual(result["alignedOutside"]["changedPixels"], 0)
        self.assertGreater(result["alignmentCoverage"], .95)

    def test_known_scale_reduces_error_and_out_of_bound_rejected(self):
        base = Image.open(ROOT / "day.png")
        zoom = base.transform(base.size, Image.Transform.AFFINE, (1 / 1.04, 0, 0, 0, 1 / 1.04, 0), Image.Resampling.BICUBIC); zoom.save(ROOT / "scaled.png")
        result = self.run_job({**COMPOSE, "edited": ref("scaled.png"), "alignment": {"method": "explicit", "scale": 1 / 1.04, "dx": 0, "dy": 0}})
        self.assertLess(result["alignedOutside"]["meanChannelDifference"], result["rawOutside"]["meanChannelDifference"])
        with self.assertRaisesRegex(ValueError, "alignment outside bound"):
            self.run_job({**COMPOSE, "alignment": {"method": "explicit", "scale": -1, "dx": 0, "dy": 0}}, "-mirror")

    def test_icon_normalization_preserves_aspect_alpha_and_entire_source(self):
        job = json.loads((ROOT / "normalize-icon.json").read_text())
        result = self.run_job(job)
        self.assertEqual(result["sourceSize"], [120, 80])
        self.assertEqual(result["resizedSize"], [56, 37])
        self.assertFalse(result["cropped"])
        with Image.open(ROOT / self._testMethodName / "normalized.png") as image:
            self.assertEqual(image.size, (80, 80))
            alpha = np.asarray(image)[:, :, 3]
            self.assertTrue(np.all(alpha[:12] == 0) and np.all(alpha[-12:] == 0))
            self.assertTrue(np.all(alpha[:, :12] == 0) and np.all(alpha[:, -12:] == 0))
            self.assertTrue(np.any((alpha > 0) & (alpha < 255)))
            # Source starts at its left edge, which must survive contain rather than being cropped.
            self.assertTrue(np.any(alpha[:, 12] > 0))
        with self.assertRaisesRegex(ValueError, "invalid icon canvas"):
            self.run_job({**job, "width": 8192, "height": 8192}, "-huge")
        Image.new("RGBA", (80, 80), "white").save(ROOT / "opaque-icon.png")
        with self.assertRaisesRegex(ValueError, "transparent icon"):
            self.run_job({**job, "image": ref("opaque-icon.png")}, "-opaque")
        with self.assertRaisesRegex(ValueError, "hash"):
            self.run_job({**job, "image": {**job["image"], "sha256": "0" * 64}}, "-hash")

    def test_nine_previews_preserve_alpha_dimensions_and_safe_crop(self):
        job = json.loads((ROOT / "previews.json").read_text())
        result = self.run_job(job)
        self.assertEqual(len(result["outputs"]), 10)
        self.assertTrue(result["completeDaypartSet"])
        for item in result["outputs"]:
            self.assertEqual(pixels.sha((ROOT / self._testMethodName / item["path"]).read_bytes()), item["sha256"])
        preview = Image.open(ROOT / self._testMethodName / "day-book.png")
        self.assertEqual(preview.size, (480, 540)); self.assertEqual(preview.getpixel((0, 0))[3], 0)
        bad = copy.deepcopy(LAYOUT); bad["views"][0]["crop"] = {"x": 0, "y": 0, "width": .2, "height": .2}
        job["layout"] = put_json("bad-crop.json", bad)
        with self.assertRaisesRegex(ValueError, "safe anchor"):
            self.run_job(job, "-bad")

    def test_single_daypart_does_not_claim_or_render_missing_dayparts(self):
        job = json.loads((ROOT / "preview.json").read_text())
        result = self.run_job(job)
        self.assertEqual(result["availableDayparts"], ["day"])
        self.assertFalse(result["completeDaypartSet"])
        self.assertEqual({row["path"] for row in result["outputs"]}, {"day-book.png", "day-mini.png", "day-history.png", "review-sheet.png"})
        with Image.open(ROOT / self._testMethodName / "day-book.png") as preview:
            self.assertEqual(preview.size, (480, 540))
            self.assertEqual(preview.getpixel((0, 0))[3], 0)
            self.assertEqual(preview.getpixel((240, 270)), (225, 146, 165, 255))
        with self.assertRaisesRegex(ValueError, "unknown daypart"):
            self.run_job({**job, "daypart": "morning"}, "-unknown")
        with self.assertRaisesRegex(ValueError, "three dayparts"):
            self.run_job({"kind": "previews", "layout": job["layout"], "dayparts": {"day": job["image"]}}, "-incomplete")

    def test_hash_missing_or_mutated_stops_processing(self):
        job = copy.deepcopy(COMPOSE); job["edited"]["sha256"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "hash"):
            self.run_job(job)

    def test_traversal_and_multi_link_inputs_rejected(self):
        with self.assertRaisesRegex(ValueError, "unsafe path"):
            pixels.read_ref(ROOT, {"path": "../day.png"})
        linked = ROOT / "linked.png"; linked.hardlink_to(ROOT / "day.png")
        try:
            with self.assertRaisesRegex(ValueError, "unsafe input"):
                pixels.read_ref(ROOT, ref("linked.png"))
        finally:
            linked.unlink()  # only the exact fixture link created above

    def test_previous_outputs_never_overwritten(self):
        self.run_job(COMPOSE)
        with self.assertRaisesRegex(ValueError, "new owned output"):
            self.run_job(COMPOSE)

    def test_compose_inward_feather_preserves_zero_outside_drift(self):
        result = self.run_job({**COMPOSE, "featherPx": 4})
        self.assertEqual(result["featherPx"], 4)
        self.assertEqual(result["compositeOutside"]["changedPixels"], 0)
        self.assertEqual(result["compositeOutside"]["maxChannelDifference"], 0)
        self.assertGreater(result["targetDifference"]["changedPixels"], 0)
        with Image.open(ROOT / self._testMethodName / "composite.png") as comp, Image.open(ROOT / "day.png") as base:
            # Center inside mask gets full edited color; pixel on mask boundary blends smoothly; pixel outside mask stays exact base.
            self.assertEqual(comp.getpixel((55, 121)), (220, 75, 50, 255))
            self.assertEqual(comp.getpixel((39, 121)), base.getpixel((39, 121)))
            self.assertNotEqual(comp.getpixel((41, 121)), (220, 75, 50, 255))

    def test_preflight_mask_gates_slot_protected_forbidden_and_margin(self):
        ok_res = self.run_job({"kind": "preflight-mask", "layout": COMPOSE["layout"], "base": ref("day.png"), "mask": ref("mask.png"), "slotId": "paper", "minProtectedMarginPx": 20})
        self.assertTrue(ok_res["ok"])
        self.assertEqual(ok_res["violations"], [])
        self.assertGreaterEqual(ok_res["minMarginToProtectedPx"], 20)
        self.assertTrue((ROOT / self._testMethodName / "preflight-overlay.png").is_file())
        self.assertTrue((ROOT / self._testMethodName / "preflight-crop.png").is_file())

        # Forbidden rect overlapping the mask must report ok=False while still emitting overlay PNGs.
        forb_res = self.run_job({"kind": "preflight-mask", "layout": COMPOSE["layout"], "base": ref("day.png"), "mask": ref("mask.png"), "slotId": "paper", "forbiddenRectsPx": [[42, 114, 52, 124]]}, "-forbidden")
        self.assertFalse(forb_res["ok"])
        self.assertTrue(any("forbidden" in v for v in forb_res["violations"]))
        self.assertTrue((ROOT / (self._testMethodName + "-forbidden") / "preflight-crop.png").is_file())

        # Excessive margin requirement fails deterministically.
        margin_res = self.run_job({"kind": "preflight-mask", "layout": COMPOSE["layout"], "base": ref("day.png"), "mask": ref("mask.png"), "slotId": "paper", "minProtectedMarginPx": 200}, "-margin")
        self.assertFalse(margin_res["ok"])
        self.assertTrue(any("margin" in v for v in margin_res["violations"]))

    def test_review_pack_renders_accessible_sheet_with_checkerboard(self):
        job = json.loads((ROOT / "review-pack.json").read_text())
        res = self.run_job(job)
        self.assertEqual(res["panelCount"], 2)
        self.assertEqual(res["outputs"][0]["path"], "review-pack.png")
        with Image.open(ROOT / self._testMethodName / "review-pack.png") as sheet:
            self.assertGreater(sheet.width, 560)
            self.assertGreater(sheet.height, 150)


suite = unittest.defaultTestLoader.loadTestsFromTestCase(PixelChecks)
result = unittest.TextTestRunner(verbosity=2).run(suite)
(ROOT / "pixel-checks.json").write_text(json.dumps({"tests": result.testsRun, "failures": len(result.failures), "errors": len(result.errors), "externalCalls": 0}), encoding="utf8")
raise SystemExit(0 if result.wasSuccessful() else 1)
