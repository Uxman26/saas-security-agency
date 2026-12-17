from __future__ import annotations

import io
import os
from pathlib import Path
from typing import BinaryIO, Union

from fastapi import HTTPException
from fastapi.responses import FileResponse, Response
from PIL import Image, UnidentifiedImageError

AVIF_EXT = ".avif"
AVIF_MIME = "image/avif"
IMAGE_INPUT_EXT = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".avif"}


def is_image_filename(filename: str) -> bool:
    ext = os.path.splitext(filename or "")[1].lower()
    return ext in IMAGE_INPUT_EXT


def _load_image(raw: bytes) -> Image.Image:
    try:
        img = Image.open(io.BytesIO(raw))
        img.load()
    except (UnidentifiedImageError, OSError) as e:
        raise HTTPException(status_code=400, detail="Invalid image file") from e
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        return img.convert("RGBA")
    if img.mode != "RGB":
        return img.convert("RGB")
    return img


def encode_avif_bytes(raw: bytes, quality: int = 80) -> bytes:
    img = _load_image(raw)
    out = io.BytesIO()
    img.save(out, format="AVIF", quality=quality)
    return out.getvalue()


def save_bytes_as_avif(raw: bytes, dest_path: str, quality: int = 80) -> str:
    avif_path = os.path.splitext(dest_path)[0] + AVIF_EXT
    data = encode_avif_bytes(raw, quality=quality)
    with open(avif_path, "wb") as out:
        out.write(data)
    return avif_path


def save_upload_as_avif(file_obj: BinaryIO, dest_path_without_ext: str, quality: int = 80) -> tuple[str, str]:
    raw = file_obj.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Empty file")
    avif_path = save_bytes_as_avif(raw, dest_path_without_ext, quality=quality)
    return avif_path, AVIF_MIME


def avif_filename(original: str) -> str:
    base = os.path.splitext(os.path.basename(original or "image"))[0] or "image"
    return f"{base}{AVIF_EXT}"


def image_file_response(
    path: str,
    *,
    cache_control: str = "private, max-age=0, must-revalidate",
) -> Union[Response, FileResponse]:
    """Serve a stored image in a form every client can decode.

    Uploads are kept as AVIF on disk, but Flutter (especially Android) and many
    native image widgets cannot decode AVIF. Convert to JPEG on the way out so
    mobile avatars and web ``<img>`` tags both work without client-side codecs.
    """
    ext = Path(path).suffix.lower()
    headers = {"Cache-Control": cache_control}
    if ext != AVIF_EXT:
        media = {
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".webp": "image/webp",
            ".gif": "image/gif",
        }.get(ext)
        return FileResponse(path, media_type=media, headers=headers)
    try:
        img = Image.open(path)
        img.load()
        if img.mode in ("RGBA", "LA", "P"):
            # Flatten transparency onto white so JPEG stays valid.
            rgba = img.convert("RGBA")
            background = Image.new("RGB", rgba.size, (255, 255, 255))
            background.paste(rgba, mask=rgba.split()[-1])
            img = background
        elif img.mode != "RGB":
            img = img.convert("RGB")
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=85, optimize=True)
        return Response(content=buf.getvalue(), media_type="image/jpeg", headers=headers)
    except Exception as e:
        raise HTTPException(status_code=500, detail="Could not read photo") from e
