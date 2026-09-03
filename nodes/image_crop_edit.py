from __future__ import annotations

import os
from typing import Any

import numpy as np
import torch
from PIL import Image

from .crop_math import apply_crop, is_identity_crop, parse_crop_data


def _tensor_frame_to_pil(frame: torch.Tensor) -> Image.Image:
    array = frame.detach().cpu().numpy()
    array = np.clip(array * 255.0, 0, 255).astype(np.uint8)
    if array.ndim == 2:
        return Image.fromarray(array, mode="L").convert("RGBA")
    channels = array.shape[2]
    if channels == 1:
        return Image.fromarray(array[:, :, 0], mode="L").convert("RGBA")
    if channels == 3:
        return Image.fromarray(array, mode="RGB").convert("RGBA")
    return Image.fromarray(array[:, :, :4], mode="RGBA")


def _pil_rgb_to_tensor(image: Image.Image) -> torch.Tensor:
    rgb = np.asarray(image.convert("RGB"), dtype=np.float32) / 255.0
    return torch.from_numpy(rgb).unsqueeze(0)


def _pil_alpha_to_mask(image: Image.Image) -> torch.Tensor:
    alpha = np.asarray(image.getchannel("A"), dtype=np.float32) / 255.0
    return torch.from_numpy(alpha).unsqueeze(0)


class ImageCropEdit:
    """Visual free crop with pan, zoom, and horizontal straighten rotate."""

    CATEGORY = "image/crop"
    FUNCTION = "crop"
    OUTPUT_NODE = True
    RETURN_TYPES = ("IMAGE", "MASK")
    RETURN_NAMES = ("cropped", "mask")
    DESCRIPTION = (
        "Freely crop an image and straighten it with a horizontal rotate slider."
    )
    SEARCH_ALIASES = [
        "image crop edit",
        "crop rotate",
        "straighten",
        "free crop",
    ]

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
                "fill_color": ("STRING", {"default": "#000000"}),
                "crop_data": (
                    "STRING",
                    {"default": "{}", "multiline": True, "dynamicPrompts": False},
                ),
            },
            "hidden": {"unique_id": "UNIQUE_ID"},
        }

    @classmethod
    def VALIDATE_INPUTS(cls, input_types=None, **kwargs):
        return True

    def crop(
        self,
        image: torch.Tensor,
        fill_color: str = "#000000",
        crop_data: str = "{}",
        unique_id: str | None = None,
        **kwargs: Any,
    ):
        parsed = parse_crop_data(crop_data)
        _, img_h, img_w, _ = image.shape
        if is_identity_crop(parsed, int(img_w), int(img_h)):
            mask_out = torch.ones((image.shape[0], img_h, img_w), dtype=image.dtype, device=image.device)
            ui = _source_ui(_tensor_frame_to_pil(image[0]), unique_id)
            return {"ui": ui, "result": (image, mask_out)}

        rgb_frames = []
        mask_frames = []
        source_preview = None
        for batch_index in range(image.shape[0]):
            source = _tensor_frame_to_pil(image[batch_index])
            if source_preview is None:
                source_preview = source
            cropped = apply_crop(source, parsed, fill_color)
            rgb_frames.append(_pil_rgb_to_tensor(cropped))
            mask_frames.append(_pil_alpha_to_mask(cropped))

        image_out = torch.cat(rgb_frames, dim=0)
        mask_out = torch.cat(mask_frames, dim=0)
        ui = _source_ui(source_preview, unique_id)
        return {"ui": ui, "result": (image_out, mask_out)}


def _save_temp(image: Image.Image, filename: str) -> dict:
    import folder_paths

    temp_dir = folder_paths.get_temp_directory()
    os.makedirs(temp_dir, exist_ok=True)
    path = os.path.join(temp_dir, filename)
    if filename.lower().endswith((".jpg", ".jpeg")):
        image.convert("RGB").save(path, format="JPEG", quality=86, optimize=False)
    else:
        image.save(path, compress_level=1)
    return {"filename": filename, "subfolder": "", "type": "temp"}


def _source_ui(source: Image.Image | None, unique_id: str | None) -> dict:
    if source is None:
        return {}
    try:
        uid = unique_id or "preview"
        ref = _save_temp(source, f"image_crop_edit_src_{uid}.jpg")
        return {"source": [ref], "images": [ref]}
    except Exception:
        return {}


NODE_CLASS_MAPPINGS = {
    "ImageCropEdit": ImageCropEdit,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "ImageCropEdit": "Image Crop Edit",
}
