"""Maintainer-only offline world-animation layer verifier, sprite-sheet composer & alpha-WebM encoder."""
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageStat

Image.MAX_IMAGE_PIXELS = 20_000_000

DEFAULT_FFMPEG = Path(r"D:\ffmpeg-2026-03-05-git-74cfcd1c69-full_build\bin\ffmpeg.exe")
DEFAULT_FFPROBE = Path(r"D:\ffmpeg-2026-03-05-git-74cfcd1c69-full_build\bin\ffprobe.exe")


def sha(data: bytes) -> str:
    return sha256(data).hexdigest()


def contained(root: str, relative: str) -> Path:
    base = Path(root).resolve()
    parts = relative.split("/")
    if os.path.isabs(relative) or any(part in ("", ".", "..") for part in parts):
        raise ValueError("path outside root")
    target = (base / Path(*parts)).resolve()
    try:
        target.relative_to(base)
    except ValueError as exc:
        raise ValueError("path outside root") from exc
    if not target.is_file() or target.is_symlink():
        raise ValueError("regular file required")
    return target


def read_ref(root: str, ref: dict) -> tuple[Path, bytes]:
    path = contained(root, ref["path"])
    data = path.read_bytes()
    if sha(data) != ref["sha256"] or ("bytes" in ref and len(data) != ref["bytes"]):
        raise ValueError("input hash mismatch")
    return path, data


def image_ref(root: str, ref: dict) -> Image.Image:
    path, _ = read_ref(root, ref)
    with Image.open(path) as img:
        if max(img.size) > 8192 or img.width * img.height > Image.MAX_IMAGE_PIXELS:
            raise ValueError("image dimensions exceed limit")
        return img.convert("RGBA")


def rect_px(box: dict, size: tuple[int, int]) -> tuple[int, int, int, int]:
    w, h = size
    x0 = max(0, min(w - 1, int(round(box["x"] * w))))
    y0 = max(0, min(h - 1, int(round(box["y"] * h))))
    x1 = max(x0 + 1, min(w, int(round((box["x"] + box["width"]) * w))))
    y1 = max(y0 + 1, min(h, int(round((box["y"] + box["height"]) * h))))
    return x0, y0, x1, y1


def save_png(image: Image.Image, directory: Path, name: str) -> dict:
    target = directory / name
    image.save(target, format="PNG")
    data = target.read_bytes()
    return {
        "file": name,
        "mime": "image/png",
        "sha256": sha(data),
        "bytes": len(data),
        "width": image.width,
        "height": image.height,
    }


def save_binary_info(target: Path, name: str, mime: str, width: int, height: int) -> dict:
    data = target.read_bytes()
    return {
        "file": name,
        "mime": mime,
        "sha256": sha(data),
        "bytes": len(data),
        "width": width,
        "height": height,
    }


def fit_patch(img: Image.Image, full_size: tuple[int, int], box_px: tuple[int, int, int, int], label: str) -> Image.Image:
    x0, y0, x1, y1 = box_px
    rw, rh = x1 - x0, y1 - y0
    if img.size == full_size:
        return img.crop((x0, y0, x1, y1))
    if img.size == (rw, rh):
        return img
    raise ValueError(f"{label} size {img.size} must match canvas {full_size} or region {(rw, rh)}")


def count_alpha_in_rects(alpha_img: Image.Image, rects: list[tuple[int, int, int, int]], threshold: int = 8) -> int:
    total = 0
    for rx0, ry0, rx1, ry1 in rects:
        crop = alpha_img.crop((rx0, ry0, rx1, ry1))
        total += sum(1 for v in crop.getdata() if v > threshold)
    return total


def verify_exterior_layers(root: str, job: dict, directory: Path) -> dict:
    base = image_ref(root, job["baseScene"])
    clean_raw = image_ref(root, job["cleanPlate"])
    layer_raw = image_ref(root, job["layerAsset"])
    rx0, ry0, rx1, ry1 = rect_px(job["region"], base.size)
    clean_patch = fit_patch(clean_raw, base.size, (rx0, ry0, rx1, ry1), "cleanPlate")
    layer_patch = fit_patch(layer_raw, base.size, (rx0, ry0, rx1, ry1), "layerAsset")

    char_rects = [
        rect_px(row["region"], base.size)
        for row in job.get("protectedRegions", [])
        if row.get("reason") != "structure"
    ]

    pivot_x = job["pivot"]["x"] * base.width
    pivot_y = job["pivot"]["y"] * base.height
    amplitude = float(job["amplitudeDeg"])

    def compose_at(angle_deg: float) -> tuple[Image.Image, Image.Image]:
        canvas = base.copy()
        canvas.paste(clean_patch, (rx0, ry0))
        layer_full = Image.new("RGBA", base.size, (0, 0, 0, 0))
        layer_full.paste(layer_patch, (rx0, ry0))
        if abs(angle_deg) > 1e-6:
            rotated = layer_full.rotate(
                -angle_deg,
                resample=Image.Resampling.BICUBIC,
                center=(pivot_x, pivot_y),
            )
            # Clip swing to region like the browser canvas player.
            clipped = Image.new("RGBA", base.size, (0, 0, 0, 0))
            clipped.paste(rotated.crop((rx0, ry0, rx1, ry1)), (rx0, ry0))
            layer_full = clipped
        canvas = Image.alpha_composite(canvas, layer_full)
        return canvas, layer_full

    neutral_img, neutral_layer = compose_at(0.0)
    min_img, min_layer = compose_at(-amplitude)
    max_img, max_layer = compose_at(+amplitude)

    neutral_intrusion = count_alpha_in_rects(neutral_layer.getchannel("A"), char_rects)
    min_intrusion = count_alpha_in_rects(min_layer.getchannel("A"), char_rects)
    max_intrusion = count_alpha_in_rects(max_layer.getchannel("A"), char_rects)
    total_intrusion = neutral_intrusion + min_intrusion + max_intrusion
    if total_intrusion > 0:
        raise ValueError(f"protected region intrusion pixels detected: {total_intrusion}")

    diff = ImageChops.difference(base, neutral_img)
    outside_mask = Image.new("L", base.size, 255)
    draw_mask = ImageDraw.Draw(outside_mask)
    draw_mask.rectangle((rx0, ry0, rx1 - 1, ry1 - 1), fill=0)
    outside_diff_pixels = sum(
        1 for px in ImageChops.composite(diff.convert("L"), Image.new("L", base.size, 0), outside_mask).getdata() if px > 0
    )
    if outside_diff_pixels > 0:
        raise ValueError(f"pixels changed outside target region: {outside_diff_pixels}")

    region_diff = diff.crop((rx0, ry0, rx1, ry1))
    region_mad = sum(ImageStat.Stat(region_diff).mean[:3]) / 3.0

    # Side-by-side preview sheet (-amplitude, 0, +amplitude)
    thumb_w, thumb_h = 380, 260
    sheet = Image.new("RGBA", (thumb_w * 3 + 40, thumb_h + 44), "#eee6db")
    draw = ImageDraw.Draw(sheet)
    for idx, (label, frame) in enumerate([
        (f"-{amplitude:.1f} deg", min_img),
        ("0.0 deg (neutral)", neutral_img),
        (f"+{amplitude:.1f} deg", max_img),
    ]):
        thumb = frame.crop((rx0, ry0, rx1, ry1))
        thumb.thumbnail((thumb_w, thumb_h), Image.Resampling.LANCZOS)
        ox = 10 + idx * (thumb_w + 10) + (thumb_w - thumb.width) // 2
        oy = 30 + (thumb_h - thumb.height) // 2
        sheet.paste(thumb, (ox, oy), thumb)
        draw.text((14 + idx * (thumb_w + 10), 8), label, fill="#332c26")

    outputs = [
        save_png(neutral_img, directory, "neutral-composite.png"),
        save_png(sheet, directory, "swing-preview-sheet.png"),
    ]
    return {
        "kind": job["kind"],
        "protectedRegionIntrusionPixels": total_intrusion,
        "outsideRegionDiffPixels": outside_diff_pixels,
        "neutralMadInsideRegion": round(region_mad, 4),
        "outputs": outputs,
    }


def _protected_rects_inside_target(job: dict, frame_size: tuple[int, int]) -> list[tuple[int, int, int, int]]:
    target = job["targetRegion"]
    canvas = job.get("canvas")
    if not canvas:
        return []
    tx0 = target["x"] * canvas["width"]
    ty0 = target["y"] * canvas["height"]
    tw = max(1.0, target["width"] * canvas["width"])
    th = max(1.0, target["height"] * canvas["height"])
    fw, fh = frame_size
    rects = []
    for row in job.get("protectedRegions", []):
        if row.get("reason") == "structure":
            continue
        r = row["region"]
        px0 = ((r["x"] * canvas["width"] - tx0) / tw) * fw
        py0 = ((r["y"] * canvas["height"] - ty0) / th) * fh
        px1 = (((r["x"] + r["width"]) * canvas["width"] - tx0) / tw) * fw
        py1 = (((r["y"] + r["height"]) * canvas["height"] - ty0) / th) * fh
        ix0 = max(0, min(fw, int(math.floor(px0))))
        iy0 = max(0, min(fh, int(math.floor(py0))))
        ix1 = max(0, min(fw, int(math.ceil(px1))))
        iy1 = max(0, min(fh, int(math.ceil(py1))))
        if ix1 > ix0 and iy1 > iy0:
            rects.append((ix0, iy0, ix1, iy1))
    return rects


def compose_sprite_sheet(root: str, job: dict, directory: Path) -> dict:
    frame_refs = job["frames"]
    if not (2 <= len(frame_refs) <= 32):
        raise ValueError("frames count must be 2..32")
    columns = int(job["columns"])
    rows = int(job["rows"])
    if not (1 <= columns <= 8 and 1 <= rows <= 8) or len(frame_refs) > columns * rows:
        raise ValueError("invalid sprite grid")

    frames = [image_ref(root, ref) for ref in frame_refs]
    fw, fh = frames[0].size
    if any(frame.size != (fw, fh) for frame in frames):
        raise ValueError("all sprite frames must share identical dimensions")
    if columns * fw > 4096 or rows * fh > 4096:
        raise ValueError("sprite sheet exceeds 4096x4096 cap")

    band_px = int(job.get("allowedBandPx", 12))
    max_violations = int(job.get("maxContourViolations", 0))
    max_protected_mad = float(job.get("maxProtectedMad", 2.0))

    if "contourMask" in job and job["contourMask"] is not None:
        mask_img = image_ref(root, job["contourMask"])
        if mask_img.size != (fw, fh):
            raise ValueError("contourMask dimensions must match frame dimensions")
        allowed_mask = mask_img.getchannel("A").point(lambda p: 255 if p > 12 else 0)
    else:
        base_alpha = frames[0].getchannel("A").point(lambda p: 255 if p > 16 else 0)
        filter_size = max(3, band_px * 2 + 1)
        allowed_mask = base_alpha.filter(ImageFilter.MaxFilter(size=filter_size))

    disallowed_mask = ImageChops.invert(allowed_mask)
    protected_rects = _protected_rects_inside_target(job, (fw, fh))

    total_contour_violations = 0
    max_observed_protected_mad = 0.0
    frame0_rgb = frames[0]

    for idx, frame in enumerate(frames):
        frame_alpha = frame.getchannel("A").point(lambda p: 255 if p > 16 else 0)
        outside_alpha = ImageChops.darker(frame_alpha, disallowed_mask)
        violations = sum(1 for v in outside_alpha.getdata() if v > 0)
        total_contour_violations += violations

        if idx > 0 and protected_rects:
            diff_rgba = ImageChops.difference(frame0_rgb, frame)
            for rx0, ry0, rx1, ry1 in protected_rects:
                stat = ImageStat.Stat(diff_rgba.crop((rx0, ry0, rx1, ry1)))
                rect_mad = sum(stat.mean) / 4.0
                if rect_mad > max_observed_protected_mad:
                    max_observed_protected_mad = rect_mad

    if total_contour_violations > max_violations:
        raise ValueError(f"character contour mask violated: {total_contour_violations} > {max_violations}")
    if max_observed_protected_mad > max_protected_mad:
        raise ValueError(f"protected region drifted across frames: {max_observed_protected_mad:.3f} > {max_protected_mad}")

    seam_diff = ImageChops.difference(frames[0], frames[-1])
    seam_mad = sum(ImageStat.Stat(seam_diff).mean) / 4.0

    sheet = Image.new("RGBA", (columns * fw, rows * fh), (0, 0, 0, 0))
    for idx, frame in enumerate(frames):
        col = idx % columns
        row = idx // columns
        sheet.paste(frame, (col * fw, row * fh))

    # Build visual contour diff sheet for review.
    thumb_w, thumb_h = 220, 220
    diff_sheet = Image.new("RGBA", (min(len(frames), 4) * thumb_w + 20, ((len(frames) + 3) // 4) * (thumb_h + 26) + 10), "#eee6db")
    draw = ImageDraw.Draw(diff_sheet)
    for idx, frame in enumerate(frames):
        col = idx % 4
        row = idx // 4
        thumb = frame.copy()
        thumb.thumbnail((thumb_w - 16, thumb_h - 16), Image.Resampling.LANCZOS)
        ox = 10 + col * thumb_w + (thumb_w - thumb.width) // 2
        oy = 26 + row * (thumb_h + 26) + (thumb_h - thumb.height) // 2
        diff_sheet.paste(thumb, (ox, oy), thumb)
        draw.text((14 + col * thumb_w, 6 + row * (thumb_h + 26)), f"frame {idx}", fill="#332c26")

    outputs = [
        save_png(sheet, directory, "sprite-sheet.png"),
        save_png(diff_sheet, directory, "contour-diff-sheet.png"),
    ]
    return {
        "kind": job["kind"],
        "frameCount": len(frames),
        "frameSize": {"width": fw, "height": fh},
        "columns": columns,
        "rows": rows,
        "characterContourMask": job["characterContourMask"],
        "contourViolationPixels": total_contour_violations,
        "maxProtectedRegionMad": round(max_observed_protected_mad, 4),
        "seamMadFirstLast": round(seam_mad, 4),
        "outputs": outputs,
    }


def resolve_ffmpeg_binaries() -> tuple[str, str]:
    ffmpeg_env = os.environ.get("FFMPEG_BIN")
    ffmpeg_path = ffmpeg_env or shutil.which("ffmpeg") or (str(DEFAULT_FFMPEG) if DEFAULT_FFMPEG.is_file() else None)
    if not ffmpeg_path:
        raise ValueError("ffmpeg binary not found")
    ffmpeg_resolved = Path(ffmpeg_path)
    sibling_probe = ffmpeg_resolved.with_name("ffprobe.exe" if ffmpeg_resolved.suffix.lower() == ".exe" else "ffprobe")
    ffprobe_path = (
        os.environ.get("FFPROBE_BIN")
        or (str(sibling_probe) if sibling_probe.is_file() else None)
        or shutil.which("ffprobe")
        or (str(DEFAULT_FFPROBE) if DEFAULT_FFPROBE.is_file() else None)
    )
    if not ffprobe_path:
        raise ValueError("ffprobe binary not found")
    return str(ffmpeg_resolved), str(ffprobe_path)


def encode_webm(root: str, job: dict, directory: Path) -> dict:
    frame_refs = job["frames"]
    if not (2 <= len(frame_refs) <= 64):
        raise ValueError("frames count must be 2..64")
    fps = int(job["fps"])
    if not (4 <= fps <= 30):
        raise ValueError("fps must be 4..30")
    crf = int(job.get("crf", 28))

    frames = [image_ref(root, ref) for ref in frame_refs]
    fw, fh = frames[0].size
    if any(frame.size != (fw, fh) for frame in frames):
        raise ValueError("all webm frames must share identical dimensions")
    if fw < 2 or fh < 2 or fw % 2 != 0 or fh % 2 != 0:
        raise ValueError("webm dimensions must be even")

    ffmpeg_bin, ffprobe_bin = resolve_ffmpeg_binaries()
    out_webm = directory / "clip.webm"
    protected_rects = _protected_rects_inside_target(job, (fw, fh))

    with tempfile.TemporaryDirectory(prefix="lca-webm-") as tmp_str:
        tmp = Path(tmp_str)
        for idx, frame in enumerate(frames):
            frame.save(tmp / f"in-{idx:04d}.png", format="PNG")

        enc = subprocess.run(
            [
                ffmpeg_bin, "-y",
                "-framerate", str(fps),
                "-i", str(tmp / "in-%04d.png"),
                "-c:v", "libvpx-vp9",
                "-pix_fmt", "yuva420p",
                "-auto-alt-ref", "0",
                "-b:v", "0",
                "-crf", str(crf),
                "-an",
                str(out_webm),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if enc.returncode != 0 or not out_webm.is_file():
            raise ValueError(f"ffmpeg encode failed: {enc.stderr[-400:]}")

        probe = subprocess.run(
            [
                ffprobe_bin, "-v", "error",
                "-show_entries", "stream=codec_name,codec_type,pix_fmt,width,height",
                "-of", "json",
                str(out_webm),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if probe.returncode != 0:
            raise ValueError(f"ffprobe failed: {probe.stderr[-300:]}")
        streams = json.loads(probe.stdout).get("streams", [])
        video_streams = [s for s in streams if s.get("codec_type") == "video"]
        audio_streams = [s for s in streams if s.get("codec_type") == "audio"]
        if len(video_streams) != 1 or len(audio_streams) != 0:
            raise ValueError("webm must contain exactly one video stream and zero audio streams")
        vstream = video_streams[0]
        if vstream.get("codec_name") != "vp9" or int(vstream.get("width", 0)) != fw or int(vstream.get("height", 0)) != fh:
            raise ValueError("webm stream codec or size mismatch")

        # Decode with libvpx-vp9 explicitly to verify real VP9 alpha channel survival.
        dec = subprocess.run(
            [
                ffmpeg_bin, "-y",
                "-c:v", "libvpx-vp9",
                "-i", str(out_webm),
                "-pix_fmt", "rgba",
                str(tmp / "out-%04d.png"),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if dec.returncode != 0:
            raise ValueError(f"ffmpeg alpha decode failed: {dec.stderr[-400:]}")
        decoded_paths = sorted(tmp.glob("out-*.png"))
        if len(decoded_paths) != len(frames):
            raise ValueError(f"decoded frame count {len(decoded_paths)} != {len(frames)}")

        with Image.open(decoded_paths[0]) as decoded_img:
            decoded0 = decoded_img.convert("RGBA")
        if decoded0.size != (fw, fh):
            raise ValueError("decoded frame dimensions mismatch")

        in_alpha = list(frames[0].getchannel("A").getdata())
        out_alpha = list(decoded0.getchannel("A").getdata())
        trans_vals = [out_v for in_v, out_v in zip(in_alpha, out_alpha) if in_v == 0]
        opaque_vals = [out_v for in_v, out_v in zip(in_alpha, out_alpha) if in_v >= 240]
        if not trans_vals or not opaque_vals:
            raise ValueError("source frame must contain both transparent and opaque alpha regions")
        trans_mean = sum(trans_vals) / len(trans_vals)
        opaque_mean = sum(opaque_vals) / len(opaque_vals)
        if trans_mean > 4.0 or opaque_mean < 230.0:
            raise ValueError(f"vp9 alpha channel degraded: transparent={trans_mean:.2f}, opaque={opaque_mean:.2f}")

        # Verify zero alpha regression in empty protected regions if present.
        if protected_rects:
            in_prot = count_alpha_in_rects(frames[0].getchannel("A"), protected_rects)
            out_prot = count_alpha_in_rects(decoded0.getchannel("A"), protected_rects)
            if in_prot == 0 and out_prot > 0:
                raise ValueError(f"vp9 leaked alpha into protected region: {out_prot}")

    duration_ms = int(round((len(frames) / fps) * 1000))
    return {
        "kind": job["kind"],
        "frameCount": len(frames),
        "fps": fps,
        "durationMs": duration_ms,
        "audioStreams": 0,
        "vp9AlphaPreserved": True,
        "transparentMeanAlpha": round(trans_mean, 3),
        "opaqueMeanAlpha": round(opaque_mean, 3),
        "outputs": [save_binary_info(out_webm, "clip.webm", "video/webm", fw, fh)],
    }


def run(root: str, job_path: str, output: str) -> dict:
    path = contained(root, job_path)
    job_bytes = path.read_bytes()
    if len(job_bytes) > 1024 * 1024:
        raise ValueError("job too large")
    job = json.loads(job_bytes)
    directory = Path(output).absolute()
    if directory.parent.resolve() != directory.parent or directory.exists():
        raise ValueError("new owned output directory required")
    directory.mkdir()

    kind = job.get("kind")
    if kind == "verify-exterior-layers":
        report = verify_exterior_layers(root, job, directory)
    elif kind == "compose-sprite-sheet":
        report = compose_sprite_sheet(root, job, directory)
    elif kind == "encode-webm":
        report = encode_webm(root, job, directory)
    else:
        raise ValueError("unknown world animation tool operation")

    report.update({
        "version": 1,
        "recipeHash": sha(job_bytes),
        "candidateOnly": True,
        "identityOrOrientationVerified": False,
    })
    with (directory / "report.json").open("x", encoding="utf8") as stream:
        json.dump(report, stream, ensure_ascii=False, indent=2)
        stream.flush()
        os.fsync(stream.fileno())
    return report


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit("usage: world_animation_tools.py INPUT_ROOT JOB_RELATIVE_PATH NEW_OUTPUT_DIRECTORY")
    result = run(*sys.argv[1:])
    print(json.dumps({"kind": result["kind"], "outputs": len(result["outputs"]), "candidateOnly": result["candidateOnly"]}))
