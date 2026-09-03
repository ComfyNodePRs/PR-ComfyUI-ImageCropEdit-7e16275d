"""Crop / rotate math for Image Crop Edit (no ComfyUI or torch imports)."""

from __future__ import annotations

import json
import math
from typing import Any

from PIL import Image

MIN_CROP = 1
MAX_CROP = 8192
MIN_SCALE = 0.05
MAX_SCALE = 32.0
MIN_ROTATION = -45.0
MAX_ROTATION = 45.0

ASPECT_PRESETS = {
    "free": None,
    "original": None,
    "1:1": 1.0,
    "4:3": 4 / 3,
    "3:4": 3 / 4,
    "16:9": 16 / 9,
    "9:16": 9 / 16,
}


def parse_crop_data(raw: str | dict | None) -> dict[str, Any]:
    if isinstance(raw, dict):
        data = dict(raw)
    else:
        try:
            data = json.loads(raw or "{}")
        except (TypeError, json.JSONDecodeError):
            data = {}
    if not isinstance(data, dict):
        data = {}
    return {
        "version": 1,
        "rotation": _clamp(data.get("rotation", 0.0), MIN_ROTATION, MAX_ROTATION),
        "rotation90": _normalize_90(data.get("rotation90", 0)),
        "scale": _clamp(data.get("scale", 1.0), MIN_SCALE, MAX_SCALE),
        "panX": _as_float(data.get("panX", 0.0), 0.0),
        "panY": _as_float(data.get("panY", 0.0), 0.0),
        "cropW": _as_int(data.get("cropW", 0), 0),
        "cropH": _as_int(data.get("cropH", 0), 0),
        "offsetX": _as_float(data.get("offsetX", 0.0), 0.0),
        "offsetY": _as_float(data.get("offsetY", 0.0), 0.0),
        "anchorX": data.get("anchorX", None),
        "anchorY": data.get("anchorY", None),
        "aspect": data.get("aspect") if data.get("aspect") in ASPECT_PRESETS else "free",
        "userModified": bool(data.get("userModified", False)),
    }


def _as_float(value: Any, fallback: float) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return fallback


def _as_int(value: Any, fallback: int) -> int:
    try:
        return int(round(float(value)))
    except (TypeError, ValueError):
        return fallback


def _clamp(value: Any, low: float, high: float) -> float:
    return max(low, min(high, _as_float(value, low)))


def _normalize_90(value: Any) -> int:
    try:
        return int(round(float(value) / 90.0) * 90) % 360
    except (TypeError, ValueError):
        return 0


def total_rotation(data: dict[str, Any]) -> float:
    return float(data["rotation"]) + float(data["rotation90"])


def resolve_crop_size(data: dict[str, Any], img_w: int, img_h: int) -> tuple[int, int]:
    crop_w = data["cropW"] or img_w
    crop_h = data["cropH"] or img_h
    return (
        max(MIN_CROP, min(MAX_CROP, int(crop_w))),
        max(MIN_CROP, min(MAX_CROP, int(crop_h))),
    )


def min_cover_scale(img_w: int, img_h: int, crop_w: int, crop_h: int, rotation_deg: float) -> float:
    """Smallest scale that can cover the crop rectangle after rotation."""
    if img_w <= 0 or img_h <= 0 or crop_w <= 0 or crop_h <= 0:
        return 1.0
    theta = math.radians(rotation_deg)
    cos_a = abs(math.cos(theta))
    sin_a = abs(math.sin(theta))
    aabb_w = crop_w * cos_a + crop_h * sin_a
    aabb_h = crop_w * sin_a + crop_h * cos_a
    return max(aabb_w / img_w, aabb_h / img_h, MIN_SCALE)


def fit_scale_to_canvas(img_w: int, img_h: int, rotation_deg: float) -> float:
    """Scale so the rotated image AABB fits inside the original canvas."""
    if img_w <= 0 or img_h <= 0:
        return 1.0
    theta = math.radians(rotation_deg)
    cos_a = abs(math.cos(theta))
    sin_a = abs(math.sin(theta))
    aabb_w = img_w * cos_a + img_h * sin_a
    aabb_h = img_w * sin_a + img_h * cos_a
    if aabb_w <= 0 or aabb_h <= 0:
        return 1.0
    return max(MIN_SCALE, min(MAX_SCALE, img_w / aabb_w, img_h / aabb_h))


def _rotated_crop_corners(crop_w: float, crop_h: float, rotation_deg: float) -> list[tuple[float, float]]:
    theta = math.radians(rotation_deg)
    cos_t = math.cos(theta)
    sin_t = math.sin(theta)
    corners = (
        (crop_w / 2, crop_h / 2),
        (crop_w / 2, -crop_h / 2),
        (-crop_w / 2, crop_h / 2),
        (-crop_w / 2, -crop_h / 2),
    )
    # R_ccw(θ) * corner  (inverse of clockwise image rotation)
    return [(x * cos_t + y * sin_t, -x * sin_t + y * cos_t) for x, y in corners]


def pan_limits(
    img_w: int,
    img_h: int,
    crop_w: int,
    crop_h: int,
    rotation_deg: float,
    scale: float,
) -> tuple[float, float, float, float] | None:
    """Feasible local-u range so the crop stays covered. None if scale is too small."""
    half_w = scale * img_w / 2
    half_h = scale * img_h / 2
    u_min_x = -math.inf
    u_max_x = math.inf
    u_min_y = -math.inf
    u_max_y = math.inf
    for rx, ry in _rotated_crop_corners(crop_w, crop_h, rotation_deg):
        u_min_x = max(u_min_x, rx - half_w)
        u_max_x = min(u_max_x, rx + half_w)
        u_min_y = max(u_min_y, ry - half_h)
        u_max_y = min(u_max_y, ry + half_h)
    if u_min_x > u_max_x or u_min_y > u_max_y:
        return None
    return (u_min_x, u_max_x, u_min_y, u_max_y)


def clamp_pan(
    img_w: int,
    img_h: int,
    crop_w: int,
    crop_h: int,
    rotation_deg: float,
    scale: float,
    pan_x: float,
    pan_y: float,
) -> tuple[float, float]:
    limits = pan_limits(img_w, img_h, crop_w, crop_h, rotation_deg, scale)
    if limits is None:
        return 0.0, 0.0
    u_min_x, u_max_x, u_min_y, u_max_y = limits
    theta = math.radians(rotation_deg)
    cos_t = math.cos(theta)
    sin_t = math.sin(theta)
    # u = R_ccw(θ) * pan
    u_x = pan_x * cos_t + pan_y * sin_t
    u_y = -pan_x * sin_t + pan_y * cos_t
    u_x = max(u_min_x, min(u_max_x, u_x))
    u_y = max(u_min_y, min(u_max_y, u_y))
    # pan = R_cw(θ) * u
    return u_x * cos_t - u_y * sin_t, u_x * sin_t + u_y * cos_t


def dest_to_src_affine(
    img_w: int,
    img_h: int,
    crop_w: int,
    crop_h: int,
    scale: float,
    pan_x: float,
    pan_y: float,
    rotation_deg: float,
) -> tuple[float, float, float, float, float, float]:
    """PIL AFFINE: source = A * dest + b for clockwise image rotation."""
    theta = math.radians(rotation_deg)
    cos_t = math.cos(theta)
    sin_t = math.sin(theta)
    cx = crop_w / 2 + pan_x
    cy = crop_h / 2 + pan_y
    a = cos_t / scale
    b = sin_t / scale
    d = -sin_t / scale
    e = cos_t / scale
    c = img_w / 2 - a * cx - b * cy
    f = img_h / 2 - d * cx - e * cy
    return (a, b, c, d, e, f)


def parse_color(value: str | None) -> tuple[int, int, int, int]:
    text = (value or "").strip()
    if text.startswith("#"):
        hex_color = text[1:]
        if len(hex_color) == 3:
            hex_color = "".join(ch * 2 for ch in hex_color)
        if len(hex_color) == 6:
            rgb = tuple(int(hex_color[i : i + 2], 16) for i in (0, 2, 4))
            return (*rgb, 255)
        if len(hex_color) == 8:
            return tuple(int(hex_color[i : i + 2], 16) for i in (0, 2, 4, 6))
    return (0, 0, 0, 255)


def sanitize_state(data: dict[str, Any], img_w: int, img_h: int) -> dict[str, Any]:
    out = parse_crop_data(data)
    crop_w, crop_h = resolve_crop_size(out, img_w, img_h)
    if img_w > 0:
        crop_w = min(crop_w, img_w)
    if img_h > 0:
        crop_h = min(crop_h, img_h)
    out["cropW"] = max(MIN_CROP, crop_w)
    out["cropH"] = max(MIN_CROP, crop_h)
    out["scale"] = _clamp(out["scale"], MIN_SCALE, MAX_SCALE)
    out["panX"] = _as_float(out["panX"], 0.0)
    out["panY"] = _as_float(out["panY"], 0.0)
    return out


def is_identity_crop(crop_data: str | dict | None, img_w: int, img_h: int) -> bool:
    state = sanitize_state(parse_crop_data(crop_data), img_w, img_h)
    if abs(total_rotation(state)) > 1e-4:
        return False
    if abs(float(state["scale"]) - 1.0) > 1e-4:
        return False
    if abs(float(state["panX"])) > 0.5 or abs(float(state["panY"])) > 0.5:
        return False
    return int(state["cropW"]) == img_w and int(state["cropH"]) == img_h


def apply_crop(
    image: Image.Image,
    crop_data: str | dict | None,
    fill_color: str = "#000000",
) -> Image.Image:
    source = image.convert("RGBA")
    img_w, img_h = source.size
    state = sanitize_state(parse_crop_data(crop_data), img_w, img_h)
    crop_w, crop_h = state["cropW"], state["cropH"]
    affine = dest_to_src_affine(
        img_w,
        img_h,
        crop_w,
        crop_h,
        state["scale"],
        state["panX"],
        state["panY"],
        total_rotation(state),
    )
    return source.transform(
        (crop_w, crop_h),
        Image.Transform.AFFINE,
        affine,
        resample=Image.Resampling.BICUBIC,
        fillcolor=parse_color(fill_color),
    )
