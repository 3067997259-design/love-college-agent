"""Offline pixel QA only. Explicit alignment, bounded masks, preflight checks, review packs, immutable outputs; no model calls."""
import hashlib
import json
import math
import os
from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageOps

Image.MAX_IMAGE_PIXELS = 8 * 1024 * 1024

# Colorblind-safe Okabe-Ito + high-value-contrast palette (always paired with distinct line styles + text labels).
PALETTE = {
    "slot": (0, 114, 178, 255),        # Okabe-Ito blue (solid)
    "mask_stroke": (230, 159, 0, 255), # Okabe-Ito amber/orange (dashed + dark backing)
    "mask_fill": (230, 159, 0, 64),
    "protected": (20, 24, 34, 255),    # Near-black + white double outline (hatched)
    "protected_hi": (255, 255, 255, 255),
    "forbidden": (86, 180, 233, 255),  # Sky cyan (dotted + dark backing)
    "ink": (34, 28, 24, 255),
    "paper": (242, 236, 226, 255),
    "badge_bg": (28, 26, 24, 225),
    "badge_fg": (250, 246, 238, 255),
}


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


def value_ramp_heatmap(heat):
    """Luminance-monotonic colorblind-safe diff LUT (black-indigo -> steel blue -> amber -> cream white)."""
    stops_x = np.array([0.0, 24.0, 96.0, 180.0, 255.0], dtype=np.float32)
    stops_r = np.array([12.0, 32.0, 120.0, 234.0, 255.0], dtype=np.float32)
    stops_g = np.array([16.0, 74.0, 146.0, 174.0, 251.0], dtype=np.float32)
    stops_b = np.array([30.0, 138.0, 198.0, 42.0, 232.0], dtype=np.float32)
    lut_x = np.arange(256, dtype=np.float32)
    lut = np.stack([
        np.interp(lut_x, stops_x, stops_r).astype(np.uint8),
        np.interp(lut_x, stops_x, stops_g).astype(np.uint8),
        np.interp(lut_x, stops_x, stops_b).astype(np.uint8),
        np.full(256, 255, dtype=np.uint8),
    ], axis=1)
    return Image.fromarray(lut[heat], mode="RGBA")


def inward_cosine_feather(mask_u8, feather_px):
    """Apply smooth inward cosine feather strictly inside mask > 0; mask == 0 stays strictly 0."""
    if feather_px <= 0:
        return mask_u8
    selected = mask_u8 > 0
    # Compute bounded Chebyshev inward distance up to feather_px via iterative 3x3 erosion (pure NumPy, exact 0 outside).
    dist = np.zeros(mask_u8.shape, dtype=np.float32)
    cur = selected.copy()
    for step in range(1, feather_px + 1):
        if not cur.any():
            break
        dist[cur] = float(step)
        padded = np.pad(cur, 1, mode="constant", constant_values=False)
        cur = (
            padded[:-2, :-2] & padded[:-2, 1:-1] & padded[:-2, 2:]
            & padded[1:-1, :-2] & padded[1:-1, 1:-1] & padded[1:-1, 2:]
            & padded[2:, :-2] & padded[2:, 1:-1] & padded[2:, 2:]
        )
    t = np.clip(dist / float(feather_px), 0.0, 1.0)
    ramp = 0.5 * (1.0 - np.cos(math.pi * t))
    feathered = np.round(mask_u8.astype(np.float32) * ramp).astype(np.uint8)
    # Guarantee every pixel with mask == 0 stays strictly 0, and interior mask pixels > 0 keep at least 1 if ramp > 0.
    feathered[~selected] = 0
    return feathered


def draw_dashed_rect(draw, box, color, backing=None, dash=8, gap=6, width=2):
    x0, y0, x1, y1 = box
    edges = [((x0, y0), (x1, y0)), ((x1, y0), (x1, y1)), ((x1, y1), (x0, y1)), ((x0, y1), (x0, y0))]
    for (ax, ay), (bx, by) in edges:
        length = math.hypot(bx - ax, by - ay)
        if length < 1:
            continue
        dx, dy = (bx - ax) / length, (by - ay) / length
        pos = 0.0
        while pos < length:
            end = min(length, pos + dash)
            p0 = (ax + dx * pos, ay + dy * pos)
            p1 = (ax + dx * end, ay + dy * end)
            if backing is not None:
                draw.line([p0, p1], fill=backing, width=width + 2)
            draw.line([p0, p1], fill=color, width=width)
            pos += dash + gap


def draw_label_badge(draw, xy, text, bg=PALETTE["badge_bg"], fg=PALETTE["badge_fg"]):
    x, y = int(xy[0]), int(xy[1])
    bbox = draw.textbbox((x, y), text)
    pad = 3
    draw.rectangle((bbox[0] - pad, bbox[1] - pad, bbox[2] + pad, bbox[3] + pad), fill=bg)
    draw.text((x, y), text, fill=fg)


def checkerboard_bg(size, tile=16):
    w, h = size
    yy, xx = np.indices((h, w))
    grid = ((xx // tile) + (yy // tile)) % 2
    rgb = np.where(grid[:, :, None] == 0, 232, 198).astype(np.uint8)
    alpha = np.full((h, w, 1), 255, dtype=np.uint8)
    return Image.fromarray(np.concatenate([np.repeat(rgb, 3, axis=2), alpha], axis=2), mode="RGBA")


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
    feather_px = job.get("featherPx", 0)
    if type(feather_px) is not int or not 0 <= feather_px <= 48:
        raise ValueError("invalid featherPx")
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
    effective_mask = inward_cosine_feather(mask, feather_px)
    result = Image.composite(aligned, base, Image.fromarray(effective_mask))
    outside = ~selected
    raw = stats(base, edited, outside, 8)
    aligned_diff = stats(base, aligned, outside & valid, 8)
    final_diff = stats(base, result, outside)
    target_diff = stats(base, result, selected)
    if final_diff["changedPixels"]:
        raise ValueError("outside-mask invariant failed")
    heat = np.max(np.abs(np.asarray(base, dtype=np.int16) - np.asarray(aligned, dtype=np.int16)), axis=2).astype(np.uint8)
    heat_image = value_ramp_heatmap(heat)
    comparison = Image.new("RGBA", (base.width * 3, base.height), PALETTE["paper"])
    for i, image in enumerate([base, result, heat_image]):
        comparison.paste(image, (base.width * i, 0))
    comp_draw = ImageDraw.Draw(comparison)
    draw_label_badge(comp_draw, (8, 8), "BEFORE")
    draw_label_badge(comp_draw, (base.width + 8, 8), f"COMPOSITE (feather={feather_px}px)")
    draw_label_badge(comp_draw, (base.width * 2 + 8, 8), "DIFF VALUE RAMP (dark=0, amber=180, white=255)")
    outputs = [save(aligned, directory, "aligned.png"), save(result, directory, "composite.png"), save(comparison, directory, "comparison.png")]
    # A local comparison is needed to judge the requested edit; zero outside drift alone is insufficient.
    ys, xs = np.nonzero(selected)
    target = (max(0, int(xs.min()) - 24), max(0, int(ys.min()) - 24), min(base.width, int(xs.max()) + 25), min(base.height, int(ys.max()) + 25))
    crop_width, crop_height = target[2] - target[0], target[3] - target[1]
    closeup = Image.new("RGBA", (crop_width * 3, crop_height + 22), PALETTE["paper"])
    draw = ImageDraw.Draw(closeup)
    for i, (label, image) in enumerate([("before", base), ("provider aligned", aligned), ("composite", result)]):
        closeup.paste(image.crop(target), (i * crop_width, 22))
        draw.text((i * crop_width + 4, 4), label, fill=PALETTE["ink"])
    outputs.append(save(closeup, directory, "target-review.png"))
    return {"kind": "compose", "alignment": alignment, "featherPx": feather_px, "rawOutside": raw, "alignedOutside": aligned_diff, "compositeOutside": final_diff,
            "targetDifference": target_diff, "targetReviewBoundsPx": list(target),
            "outsideDriftDetected": aligned_diff["changedPixels"] > 0, "alignmentCoverage": float(valid.mean()),
            "reviewState": "needs-human", "outputs": outputs}


def preflight_mask(root, job, layout, directory):
    """Pre-API hard mask geometry gate with colorblind-safe coordinate overlay & edge contrast diagnostics."""
    base, mask_image = image_ref(root, job["base"]), image_ref(root, job["mask"])
    if base.size != (layout["canvas"]["width"], layout["canvas"]["height"]) or mask_image.size != base.size:
        raise ValueError("canvas mismatch; no implicit resize")
    slots = [row for row in layout["detailSlots"] if row["id"] == job["slotId"]]
    if len(slots) != 1:
        raise ValueError("unknown slot")
    rgba = np.asarray(mask_image)
    if not np.all(rgba[:, :, 3] == 255) or not np.array_equal(rgba[:, :, 0], rgba[:, :, 1]) or not np.array_equal(rgba[:, :, 0], rgba[:, :, 2]):
        raise ValueError("opaque grayscale mask required")
    mask = rgba[:, :, 0]
    selected = mask > 0
    if not selected.any() or selected.all():
        raise ValueError("mask must select a strict non-empty subset")

    slot = slots[0]
    slot_inside = region_mask(slot["region"], base.size, inside=True)
    outside_slot_pixels = int(np.count_nonzero(selected & ~slot_inside))
    slot_pixel_count = int(np.count_nonzero(slot_inside))
    mask_pixel_count = int(np.count_nonzero(selected))
    ys, xs = np.nonzero(selected)
    mask_bounds = [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1]

    protected_overlaps = []
    min_margin_px = None
    for row in layout["protectedRegions"]:
        pmask = region_mask(row["region"], base.size)
        overlap = int(np.count_nonzero(selected & pmask))
        pr = rect(row["region"], base.size)
        # Axis-aligned box gap between mask bounding box and protected rect (exact lower bound = 0 when overlapping).
        dx_gap = max(0, pr[0] - mask_bounds[2], mask_bounds[0] - pr[2])
        dy_gap = max(0, pr[1] - mask_bounds[3], mask_bounds[1] - pr[3])
        gap = float(math.hypot(dx_gap, dy_gap)) if overlap == 0 else 0.0
        min_margin_px = gap if min_margin_px is None else min(min_margin_px, gap)
        if overlap > 0:
            protected_overlaps.append({"id": row["id"], "pixels": overlap})

    forbidden_rects = job.get("forbiddenRectsPx") or []
    forbidden_overlaps = []
    for idx, frect in enumerate(forbidden_rects):
        if len(frect) != 4 or not all(type(v) is int for v in frect):
            raise ValueError("invalid forbiddenRectsPx")
        fx0, fy0, fx1, fy1 = frect
        if not (0 <= fx0 < fx1 <= base.width and 0 <= fy0 < fy1 <= base.height):
            raise ValueError("forbiddenRectsPx outside canvas")
        fmask = np.zeros((base.height, base.width), dtype=bool)
        fmask[fy0:fy1, fx0:fx1] = True
        overlap = int(np.count_nonzero(selected & fmask))
        if overlap > 0:
            forbidden_overlaps.append({"index": idx, "rectPx": frect, "pixels": overlap})

    min_required_margin = job.get("minProtectedMarginPx", 0)
    if type(min_required_margin) not in (int, float) or not math.isfinite(min_required_margin) or min_required_margin < 0:
        raise ValueError("invalid minProtectedMarginPx")

    # Perimeter edge luminance gradient diagnostic (warns if mask cuts directly across sharp structural edges).
    padded = np.pad(selected, 1, mode="constant", constant_values=False)
    interior = padded[:-2, 1:-1] & padded[2:, 1:-1] & padded[1:-1, :-2] & padded[1:-1, 2:]
    perimeter = selected & ~interior
    base_rgb = np.asarray(base, dtype=np.float32)[:, :, :3]
    luma = 0.2126 * base_rgb[:, :, 0] + 0.7152 * base_rgb[:, :, 1] + 0.0722 * base_rgb[:, :, 2]
    gx = np.abs(np.diff(luma, axis=1, prepend=luma[:, :1]))
    gy = np.abs(np.diff(luma, axis=0, prepend=luma[:1, :]))
    grad = np.hypot(gx, gy)
    perim_vals = grad[perimeter]
    perim_mean = float(perim_vals.mean()) if len(perim_vals) else 0.0
    perim_max = float(perim_vals.max()) if len(perim_vals) else 0.0
    perim_p90 = float(np.percentile(perim_vals, 90)) if len(perim_vals) else 0.0

    violations = []
    if outside_slot_pixels > 0:
        violations.append(f"mask escapes slot '{slot['id']}' by {outside_slot_pixels} px")
    for item in protected_overlaps:
        violations.append(f"mask overlaps protected region '{item['id']}' by {item['pixels']} px")
    for item in forbidden_overlaps:
        violations.append(f"mask overlaps forbidden rect #{item['index']} {item['rectPx']} by {item['pixels']} px")
    if min_margin_px is not None and min_margin_px < min_required_margin:
        violations.append(f"mask margin to protected region is {min_margin_px:.1f} px (< required {min_required_margin} px)")

    warnings = []
    if perim_p90 >= 45.0:
        warnings.append(f"high luminance contrast along mask perimeter (p90={perim_p90:.1f}, max={perim_max:.1f}); consider inward featherPx or nudging edge off hard contour")

    # Render colorblind-safe overlay with distinct strokes & direct labels.
    overlay = base.copy()
    tint = Image.new("RGBA", base.size, (0, 0, 0, 0))
    tint_arr = np.asarray(tint).copy()
    tint_arr[selected] = PALETTE["mask_fill"]
    overlay = Image.alpha_composite(overlay, Image.fromarray(tint_arr, mode="RGBA"))
    draw = ImageDraw.Draw(overlay)

    # Protected regions: double black/white outline + diagonal hatch ticks.
    for row in layout["protectedRegions"]:
        pr = rect(row["region"], base.size)
        draw.rectangle(pr, outline=PALETTE["protected"], width=4)
        draw.rectangle((pr[0] + 2, pr[1] + 2, pr[2] - 2, pr[3] - 2), outline=PALETTE["protected_hi"], width=1)
        draw_label_badge(draw, (pr[0] + 4, max(4, pr[1] + 4)), f"PROTECTED:{row['id']}")

    # Slot region: solid Okabe-Ito blue outline.
    sr = rect(slot["region"], base.size)
    draw.rectangle(sr, outline=PALETTE["slot"], width=3)
    draw_label_badge(draw, (sr[0] + 4, max(4, sr[1] - 18)), f"SLOT:{slot['id']}")

    # Forbidden rects: dotted sky-cyan + dark backing.
    for idx, frect in enumerate(forbidden_rects):
        draw_dashed_rect(draw, frect, PALETTE["forbidden"], backing=PALETTE["protected"], dash=3, gap=4, width=2)
        draw_label_badge(draw, (frect[0] + 4, min(base.height - 18, frect[3] + 2)), f"FORBIDDEN#{idx}")

    # Mask bounding box: dashed amber + dark backing.
    draw_dashed_rect(draw, mask_bounds, PALETTE["mask_stroke"], backing=PALETTE["protected"], dash=10, gap=6, width=2)
    draw_label_badge(
        draw,
        (mask_bounds[0], min(base.height - 18, mask_bounds[3] + 4)),
        f"MASK [{mask_bounds[0]}..{mask_bounds[2]}, {mask_bounds[1]}..{mask_bounds[3]}] ({'PASS' if not violations else 'FAIL'})",
    )

    # Zoomed crop with coordinate ruler border.
    pad_px = 48
    crop_box = (
        max(0, min(sr[0], mask_bounds[0]) - pad_px),
        max(0, min(sr[1], mask_bounds[1]) - pad_px),
        min(base.width, max(sr[2], mask_bounds[2]) + pad_px),
        min(base.height, max(sr[3], mask_bounds[3]) + pad_px),
    )
    cropped = overlay.crop(crop_box)
    ruler_left, ruler_top = 48, 28
    framed = Image.new("RGBA", (cropped.width + ruler_left + 12, cropped.height + ruler_top + 12), PALETTE["paper"])
    framed.paste(cropped, (ruler_left, ruler_top))
    fdraw = ImageDraw.Draw(framed)
    step = 64 if max(cropped.width, cropped.height) >= 240 else 32
    for gx_pos in range(((crop_box[0] + step - 1) // step) * step, crop_box[2] + 1, step):
        lx = ruler_left + (gx_pos - crop_box[0])
        fdraw.line([(lx, ruler_top - 6), (lx, ruler_top)], fill=PALETTE["ink"], width=1)
        fdraw.text((lx - 10, 6), str(gx_pos), fill=PALETTE["ink"])
    for gy_pos in range(((crop_box[1] + step - 1) // step) * step, crop_box[3] + 1, step):
        ly = ruler_top + (gy_pos - crop_box[1])
        fdraw.line([(ruler_left - 6, ly), (ruler_left, ly)], fill=PALETTE["ink"], width=1)
        fdraw.text((4, ly - 5), str(gy_pos), fill=PALETTE["ink"])

    outputs = [save(overlay, directory, "preflight-overlay.png"), save(framed, directory, "preflight-crop.png")]
    return {
        "kind": "preflight-mask",
        "ok": len(violations) == 0,
        "slotId": slot["id"],
        "maskBoundsPx": mask_bounds,
        "maskPixelCount": mask_pixel_count,
        "maskCoverageOfSlot": round(mask_pixel_count / max(1, slot_pixel_count), 6),
        "outsideSlotPixels": outside_slot_pixels,
        "protectedOverlaps": protected_overlaps,
        "forbiddenOverlaps": forbidden_overlaps,
        "minMarginToProtectedPx": round(min_margin_px, 2) if min_margin_px is not None else None,
        "perimeterEdgeContrast": {"mean": round(perim_mean, 2), "p90": round(perim_p90, 2), "max": round(perim_max, 2)},
        "violations": violations,
        "warnings": warnings,
        "reviewState": "needs-human",
        "outputs": outputs,
    }


def review_pack(root, job, directory):
    """Assemble an accessible, high-contrast contact sheet for fast human visual review."""
    panels = job["panels"]
    if not 1 <= len(panels) <= 24:
        raise ValueError("review-pack requires 1..24 panels")
    columns = job.get("columns", min(3, len(panels)))
    panel_width = job.get("panelWidth", 420)
    if type(columns) is not int or not 1 <= columns <= 4:
        raise ValueError("invalid columns")
    if type(panel_width) is not int or not 240 <= panel_width <= 720:
        raise ValueError("invalid panelWidth")

    rendered = []
    max_img_h = 0
    for item in panels:
        img = image_ref(root, item["image"])
        src_size = img.size
        if item.get("cropPx"):
            c = item["cropPx"]
            if len(c) != 4 or not all(type(v) is int for v in c) or not (0 <= c[0] < c[2] <= img.width and 0 <= c[1] < c[3] <= img.height):
                raise ValueError("invalid cropPx")
            img = img.crop(tuple(c))
        if item.get("checkerboard"):
            bg = checkerboard_bg(img.size)
            img = Image.alpha_composite(bg, img)
        scale_h = max(1, round(img.height * (panel_width / img.width)))
        thumb = img.resize((panel_width, scale_h), Image.Resampling.LANCZOS)
        max_img_h = max(max_img_h, thumb.height)
        rendered.append({
            "label": item["label"],
            "note": item.get("note") or "",
            "meta": f"{src_size[0]}x{src_size[1]} | sha:{item['image']['sha256'][:10]}",
            "thumb": thumb,
        })

    rows = math.ceil(len(rendered) / columns)
    header_h = 40
    caption_h = 44
    gap = 16
    cell_w = panel_width
    cell_h = max_img_h + caption_h
    sheet_w = gap + columns * (cell_w + gap)
    sheet_h = header_h + gap + rows * (cell_h + gap)
    if max(sheet_w, sheet_h) > 8192 or sheet_w * sheet_h > Image.MAX_IMAGE_PIXELS:
        raise ValueError("review-pack sheet exceeds image bounds")

    sheet = Image.new("RGBA", (sheet_w, sheet_h), PALETTE["paper"])
    draw = ImageDraw.Draw(sheet)
    draw.rectangle((0, 0, sheet_w, header_h), fill=PALETTE["badge_bg"])
    draw.text((14, 12), f"{job['title']}  ({len(rendered)} panels)", fill=PALETTE["badge_fg"])

    for idx, entry in enumerate(rendered):
        r, c = divmod(idx, columns)
        x = gap + c * (cell_w + gap)
        y = header_h + gap + r * (cell_h + gap)
        draw.rectangle((x - 1, y - 1, x + cell_w + 1, y + cell_h + 1), outline=PALETTE["ink"], width=1)
        draw.rectangle((x, y, x + cell_w, y + caption_h), fill=(228, 220, 208, 255))
        draw.text((x + 6, y + 5), entry["label"][:58], fill=PALETTE["ink"])
        sub = f"{entry['meta']}" + (f"  |  {entry['note']}" if entry["note"] else "")
        draw.text((x + 6, y + 23), sub[:68], fill=(78, 68, 60, 255))
        img_y = y + caption_h + (max_img_h - entry["thumb"].height) // 2
        sheet.paste(entry["thumb"], (x, img_y), entry["thumb"])

    return {
        "kind": "review-pack",
        "title": job["title"],
        "panelCount": len(rendered),
        "reviewState": "needs-human",
        "outputs": [save(sheet, directory, "review-pack.png")],
    }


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
    elif job["kind"] == "preflight-mask":
        report = preflight_mask(root, job, layout, directory)
    elif job["kind"] == "review-pack":
        report = review_pack(root, job, directory)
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
    summary = {"kind": report["kind"], "outputs": len(report["outputs"]), "reviewState": report["reviewState"]}
    if "ok" in report:
        summary["ok"] = report["ok"]
        summary["violations"] = report.get("violations", [])
    print(json.dumps(summary))
    if report.get("ok") is False:
        raise SystemExit(2)
