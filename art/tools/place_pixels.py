"""Offline pixel QA only. Explicit alignment, bounded masks, immutable outputs; no model calls."""
import hashlib
import json
import math
import os
from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageOps

Image.MAX_IMAGE_PIXELS = 8 * 1024 * 1024


def sha(data):
    return hashlib.sha256(data).hexdigest()


def contained(root, name):
    root = Path(root).absolute()
    parts = name.split("/")
    if not parts or any(p in ("", ".", "..") or any(c in p for c in "\\:") for p in parts):
        raise ValueError("unsafe path")
    path = root.joinpath(*parts)
    if root.resolve() != root or any(p.is_symlink() or (hasattr(p, "is_junction") and p.is_junction()) for p in [root, path, *path.parents] if p.exists()):
        raise ValueError("linked path")
    if not path.is_relative_to(root) or not path.is_file() or path.stat().st_nlink != 1:
        raise ValueError("unsafe input")
    return path


def read_ref(root, ref):
    path = contained(root, ref["path"])
    if not 0 < path.stat().st_size <= 64 * 1024 * 1024:
        raise ValueError("input size")
    data = path.read_bytes()
    if sha(data) != ref["sha256"] or len(data) != ref["bytes"]:
        raise ValueError("input hash")
    return path, data


def image_ref(root, ref):
    path, _ = read_ref(root, ref)
    with Image.open(path) as image:
        if image.format != "PNG" or getattr(image, "n_frames", 1) != 1 or max(image.size) > 8192 or image.width * image.height > Image.MAX_IMAGE_PIXELS:
            raise ValueError("single bounded PNG required")
        image.load()
        return image.convert("RGBA")


def rect(region, size):
    x, y, w, h = (region[k] for k in ("x", "y", "width", "height"))
    if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in (x, y, w, h)) or min(x, y) < 0 or min(w, h) <= 0 or x + w > 1 + 1e-9 or y + h > 1 + 1e-9:
        raise ValueError("invalid normalized rect")
    # Outward rounding protects all touched pixels, including a fractional edge.
    return (math.floor(x * size[0]), math.floor(y * size[1]), math.ceil((x + w) * size[0]), math.ceil((y + h) * size[1]))


def region_mask(region, size, inside=False):
    result = np.zeros((size[1], size[0]), dtype=bool)
    x0, y0, x1, y1 = rect(region, size)
    if inside:
        x0, y0 = math.ceil(region["x"] * size[0]), math.ceil(region["y"] * size[1])
        x1, y1 = math.floor((region["x"] + region["width"]) * size[0]), math.floor((region["y"] + region["height"]) * size[1])
    result[y0:y1, x0:x1] = True
    return result


def save(image, directory, name):
    path = directory / name
    with path.open("xb") as stream:
        image.save(stream, format="PNG")
        stream.flush()
        os.fsync(stream.fileno())
    return {"path": name, "sha256": sha(path.read_bytes()), "bytes": path.stat().st_size, "width": image.width, "height": image.height}


def stats(a, b, selected, tolerance=0):
    diff = np.abs(np.asarray(a, dtype=np.int16) - np.asarray(b, dtype=np.int16))
    values = diff[selected]
    if not len(values):
        raise ValueError("no comparison pixels")
    return {"pixels": int(len(values)), "changedPixels": int(np.count_nonzero(np.max(values, axis=1) > tolerance)),
            "maxChannelDifference": int(values.max()), "meanChannelDifference": float(values.mean())}


def compose(root, job, layout, directory):
    base, edited, mask_image = (image_ref(root, job[name]) for name in ("base", "edited", "mask"))
    if base.size != (layout["canvas"]["width"], layout["canvas"]["height"]) or edited.size != base.size or mask_image.size != base.size:
        raise ValueError("canvas mismatch; no implicit resize")
    slots = [row for row in layout["detailSlots"] if row["id"] == job["slotId"]]
    if len(slots) != 1:
        raise ValueError("unknown slot")
    rgba = np.asarray(mask_image)
    if not np.all(rgba[:, :, 3] == 255) or not np.array_equal(rgba[:, :, 0], rgba[:, :, 1]) or not np.array_equal(rgba[:, :, 0], rgba[:, :, 2]):
        raise ValueError("opaque grayscale mask required")
    mask = rgba[:, :, 0]
    selected = mask > 0
    if not selected.any() or selected.all() or np.any(selected & ~region_mask(slots[0]["region"], base.size, inside=True)):
        raise ValueError("mask outside authorized slot")
    for row in layout["protectedRegions"]:
        if np.any(selected & region_mask(row["region"], base.size)):
            raise ValueError("mask touches protected region")
    alignment = job["alignment"]
    scale, dx, dy = (alignment[k] for k in ("scale", "dx", "dy"))
    if alignment["method"] != "explicit" or not all(math.isfinite(v) for v in (scale, dx, dy)) or not .9 <= scale <= 1.1 or max(abs(dx), abs(dy)) > 64:
        raise ValueError("alignment outside bound")
    transform = (1 / scale, 0, -dx / scale, 0, 1 / scale, -dy / scale)
    aligned = edited.transform(base.size, Image.Transform.AFFINE, transform, Image.Resampling.BICUBIC)
    coverage = Image.new("L", edited.size, 255).transform(base.size, Image.Transform.AFFINE, transform, Image.Resampling.NEAREST)
    valid = np.asarray(coverage) == 255
    if np.any(selected & ~valid) or float(valid.mean()) < .8:
        raise ValueError("insufficient alignment coverage")
    result = Image.composite(aligned, base, Image.fromarray(mask))
    outside = ~selected
    raw = stats(base, edited, outside, 8)
    aligned_diff = stats(base, aligned, outside & valid, 8)
    final_diff = stats(base, result, outside)
    target_diff = stats(base, result, selected)
    if final_diff["changedPixels"]:
        raise ValueError("outside-mask invariant failed")
    heat = np.max(np.abs(np.asarray(base, dtype=np.int16) - np.asarray(aligned, dtype=np.int16)), axis=2).astype(np.uint8)
    heat_image = Image.fromarray(np.stack([heat, np.zeros_like(heat), np.zeros_like(heat), np.full_like(heat, 255)], axis=2))
    comparison = Image.new("RGBA", (base.width * 3, base.height), "#f0e9df")
    for i, image in enumerate([base, result, heat_image]):
        comparison.paste(image, (base.width * i, 0))
    outputs = [save(aligned, directory, "aligned.png"), save(result, directory, "composite.png"), save(comparison, directory, "comparison.png")]
    # A local comparison is needed to judge the requested edit; zero outside drift alone is insufficient.
    ys, xs = np.nonzero(selected)
    target = (max(0, int(xs.min()) - 24), max(0, int(ys.min()) - 24), min(base.width, int(xs.max()) + 25), min(base.height, int(ys.max()) + 25))
    crop_width, crop_height = target[2] - target[0], target[3] - target[1]
    closeup = Image.new("RGBA", (crop_width * 3, crop_height + 22), "#f0e9df")
    draw = ImageDraw.Draw(closeup)
    for i, (label, image) in enumerate([("before", base), ("provider aligned", aligned), ("composite", result)]):
        closeup.paste(image.crop(target), (i * crop_width, 22))
        draw.text((i * crop_width + 4, 4), label, fill="#332c26")
    outputs.append(save(closeup, directory, "target-review.png"))
    return {"kind": "compose", "alignment": alignment, "rawOutside": raw, "alignedOutside": aligned_diff, "compositeOutside": final_diff,
            "targetDifference": target_diff, "targetReviewBoundsPx": list(target),
            "outsideDriftDetected": aligned_diff["changedPixels"] > 0, "alignmentCoverage": float(valid.mean()),
            "reviewState": "needs-human", "outputs": outputs}


def normalize_icon(root, job, directory):
    image = image_ref(root, job["image"])
    width, height, padding = job["width"], job["height"], job["paddingFraction"]
    if type(width) is not int or type(height) is not int or min(width, height) < 1 or max(width, height) > 8192 or width * height > Image.MAX_IMAGE_PIXELS or not math.isfinite(padding) or not 0 <= padding <= .25:
        raise ValueError("invalid icon canvas")
    alpha = image.getchannel("A").getextrema()
    if alpha[0] != 0 or alpha[1] == 0:
        raise ValueError("nonempty transparent icon required")
    # Contain the entire returned canvas: no cropping, segmentation, alpha thresholding or repainting.
    pad_x, pad_y = math.ceil(width * padding), math.ceil(height * padding)
    inner = (width - 2 * pad_x, height - 2 * pad_y)
    if min(inner) < 1:
        raise ValueError("empty icon interior")
    scaled = ImageOps.contain(image, inner, Image.Resampling.LANCZOS)
    result = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    offset = ((width - scaled.width) // 2, (height - scaled.height) // 2)
    result.paste(scaled, offset)
    return {"kind": "normalize-icon", "sourceSize": list(image.size), "sourceAlphaExtrema": list(alpha),
            "resizedSize": list(scaled.size), "offset": list(offset), "paddingFraction": padding,
            "resampling": "lanczos", "cropped": False, "alphaBounds": result.getchannel("A").getbbox(),
            "reviewState": "needs-human", "outputs": [save(result, directory, "normalized.png")]}


def previews(root, job, layout, directory):
    if job["kind"] == "preview":
        if job["daypart"] not in ("day", "evening", "night"):
            raise ValueError("unknown daypart")
        images = {job["daypart"]: image_ref(root, job["image"])}
    else:
        if set(job["dayparts"]) != {"day", "evening", "night"}:
            raise ValueError("three dayparts required")
        images = {key: image_ref(root, job["dayparts"][key]) for key in ("day", "evening", "night")}
    if any(image.size != (layout["canvas"]["width"], layout["canvas"]["height"]) for image in images.values()):
        raise ValueError("canvas mismatch")
    if sorted(row["id"] for row in layout["views"]) != ["book", "history", "mini"]:
        raise ValueError("three distinct views required")
    anchors = {row["id"]: row["region"] for row in layout["anchors"]}
    sheet = Image.new("RGBA", (900, len(images) * 230), "#eee6db")
    draw = ImageDraw.Draw(sheet)
    outputs = []
    for y, (daypart, image) in enumerate(images.items()):
        for x, view in enumerate(layout["views"]):
            if view["fit"] != "contain" or not view["safeAnchorIds"] or min(view["width"], view["height"]) < 1 or max(view["width"], view["height"]) > 8192 or view["width"] * view["height"] > Image.MAX_IMAGE_PIXELS:
                raise ValueError("preview size or fit")
            crop = rect(view["crop"], image.size)
            for name in view["safeAnchorIds"]:
                anchor = rect(anchors[name], image.size)
                if anchor[0] < crop[0] or anchor[1] < crop[1] or anchor[2] > crop[2] or anchor[3] > crop[3]:
                    raise ValueError("crop cuts safe anchor")
            preview = ImageOps.contain(image.crop(crop), (view["width"], view["height"]), Image.Resampling.LANCZOS)
            canvas = Image.new("RGBA", (view["width"], view["height"]), (0, 0, 0, 0))
            canvas.paste(preview, ((canvas.width - preview.width) // 2, (canvas.height - preview.height) // 2))
            outputs.append(save(canvas, directory, f"{daypart}-{view['id']}.png"))
            thumb = ImageOps.contain(canvas, (280, 195))
            sheet.paste(thumb, (x * 300 + (300 - thumb.width) // 2, y * 230 + 25), thumb)
            draw.text((x * 300 + 10, y * 230 + 6), f"{daypart} / {view['id']}", fill="#332c26")
    outputs.append(save(sheet, directory, "review-sheet.png"))
    return {"kind": job["kind"], "availableDayparts": list(images), "completeDaypartSet": len(images) == 3,
            "reviewState": "needs-human", "outputs": outputs}


def run(root, job_path, output):
    # Caller validates the complete WB09 schema; this worker independently bounds all pixel operations.
    path = contained(root, job_path)
    job_bytes = path.read_bytes()
    if len(job_bytes) > 1024 * 1024:
        raise ValueError("job too large")
    job = json.loads(job_bytes)
    _, layout_bytes = read_ref(root, job["layout"])
    layout = json.loads(layout_bytes)
    directory = Path(output).absolute()
    if directory.parent.resolve() != directory.parent or directory.exists():
        raise ValueError("new owned output directory required")
    directory.mkdir()  # never overwrites a previous result, including a failed run
    if job["kind"] == "compose":
        report = compose(root, job, layout, directory)
    elif job["kind"] == "normalize-icon":
        report = normalize_icon(root, job, directory)
    elif job["kind"] in ("preview", "previews"):
        report = previews(root, job, layout, directory)
    else:
        raise ValueError("unknown operation")
    report.update({"version": 1, "recipeHash": sha(job_bytes), "layoutHash": sha(layout_bytes), "inputs": job,
                   "candidateOnly": True, "identityOrOrientationVerified": False})
    with (directory / "report.json").open("x", encoding="utf8") as stream:
        json.dump(report, stream, ensure_ascii=False, indent=2)
        stream.flush()
        os.fsync(stream.fileno())
    return report


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit("usage: place_pixels.py INPUT_ROOT JOB_RELATIVE_PATH NEW_OUTPUT_DIRECTORY")
    report = run(*sys.argv[1:])
    print(json.dumps({"kind": report["kind"], "outputs": len(report["outputs"]), "reviewState": report["reviewState"]}))
