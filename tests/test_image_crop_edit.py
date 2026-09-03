from PIL import Image

from nodes.crop_math import (
    apply_crop,
    dest_to_src_affine,
    fit_scale_to_canvas,
    min_cover_scale,
    parse_crop_data,
    sanitize_state,
)


def test_identity_affine():
    a, b, c, d, e, f = dest_to_src_affine(4, 4, 4, 4, 1, 0, 0, 0)
    assert (a, b, d, e) == (1, 0, 0, 1)
    assert abs(c) < 1e-9 and abs(f) < 1e-9
    # dest (0,0) -> src (0,0); dest (3,3) -> src (3,3)
    assert abs(a * 0 + b * 0 + c) < 1e-9
    assert abs(a * 3 + b * 3 + c - 3) < 1e-9


def test_identity_pixels():
    image = Image.new("RGBA", (8, 8))
    for y in range(8):
        for x in range(8):
            image.putpixel((x, y), (x * 30, y * 30, 80, 255))
    out = apply_crop(image, {"cropW": 8, "cropH": 8, "scale": 1})
    assert out.size == (8, 8)
    assert out.getpixel((3, 3))[:3] == image.getpixel((3, 3))[:3]
    assert out.getpixel((4, 4))[:3] == image.getpixel((4, 4))[:3]


def test_center_crop():
    image = Image.new("RGBA", (8, 8), (0, 0, 0, 255))
    for y in range(2, 6):
        for x in range(2, 6):
            image.putpixel((x, y), (255, 0, 0, 255))
    out = apply_crop(image, {"cropW": 4, "cropH": 4, "scale": 1, "panX": 0, "panY": 0})
    assert out.size == (4, 4)
    assert out.getpixel((0, 0))[:3] == (255, 0, 0)
    assert out.getpixel((3, 3))[:3] == (255, 0, 0)


def test_pan_selects_left_side():
    image = Image.new("RGBA", (8, 4), (0, 0, 255, 255))
    for y in range(4):
        for x in range(4):
            image.putpixel((x, y), (255, 0, 0, 255))
    # Image center at src x=4. panX=-2 moves image left, crop sees the right (blue) half.
    out = apply_crop(image, {"cropW": 4, "cropH": 4, "scale": 1, "panX": -2, "panY": 0})
    assert out.getpixel((2, 2))[:3] == (0, 0, 255)


def test_rotation_90_swaps_a_bar():
    image = Image.new("RGBA", (8, 8), (0, 0, 0, 255))
    for x in range(8):
        image.putpixel((x, 3), (255, 255, 0, 255))
        image.putpixel((x, 4), (255, 255, 0, 255))
    out = apply_crop(
        image,
        {"cropW": 8, "cropH": 8, "scale": 1, "rotation90": 90, "rotation": 0},
    )
    # Horizontal bar becomes vertical after 90° clockwise.
    assert out.getpixel((4, 4))[:3] == (255, 255, 0)
    yellow = sum(1 for y in range(8) if out.getpixel((4, y))[:3] == (255, 255, 0))
    assert yellow >= 4
    assert out.getpixel((0, 0))[:3] == (0, 0, 0)


def test_min_cover_scale_grows_with_rotation():
    base = min_cover_scale(100, 100, 100, 100, 0)
    tilted = min_cover_scale(100, 100, 100, 100, 45)
    assert abs(base - 1.0) < 1e-9
    assert tilted > 1.3


def test_fit_scale_to_canvas_on_90():
    assert abs(fit_scale_to_canvas(8, 4, 0) - 1.0) < 1e-9
    assert abs(fit_scale_to_canvas(8, 4, 90) - 0.5) < 1e-9


def test_sanitize_keeps_scale_and_allows_black_fill():
    state = sanitize_state(
        {"cropW": 100, "cropH": 100, "scale": 1, "rotation": 30, "panX": 12, "panY": -8},
        100,
        100,
    )
    assert abs(state["scale"] - 1) < 1e-9
    assert abs(state["panX"] - 12) < 1e-9
    assert abs(state["panY"] + 8) < 1e-9


def test_rotated_crop_outside_image_is_black():
    image = Image.new("RGBA", (8, 8), (255, 0, 0, 255))
    out = apply_crop(image, {"cropW": 8, "cropH": 8, "scale": 1, "rotation": 45})
    assert out.size == (8, 8)
    assert out.getpixel((0, 0))[:3] == (0, 0, 0)
    assert out.getpixel((4, 4))[:3] == (255, 0, 0)


def test_parse_bad_json():
    data = parse_crop_data("not-json")
    assert data["rotation"] == 0
    assert data["aspect"] == "free"


if __name__ == "__main__":
    test_identity_affine()
    test_identity_pixels()
    test_center_crop()
    test_pan_selects_left_side()
    test_rotation_90_swaps_a_bar()
    test_min_cover_scale_grows_with_rotation()
    test_fit_scale_to_canvas_on_90()
    test_sanitize_keeps_scale_and_allows_black_fill()
    test_rotated_crop_outside_image_is_black()
    test_parse_bad_json()
    print("ok")
