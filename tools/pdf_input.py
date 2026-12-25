"""Wrap a retained still image in a one-page PDF at its native pixel size."""
import io
import math
from numbers import Real
from pathlib import Path

from PIL import Image, ImageOps
import pymupdf


IMAGE_FORMATS = ('JPEG', 'PNG', 'WEBP', 'TIFF', 'GIF', 'BMP', 'AVIF')
SIZE_ERROR = 'Image exceeds the 40 megapixel import limit. Original retained.'


def prepare_image(raw):
    with Image.open(io.BytesIO(raw), formats=IMAGE_FORMATS) as original:
        if original.width * original.height > 40_000_000:
            raise ValueError(SIZE_ERROR)
        # Detect a second frame without traversing an entire animation or scan.
        if getattr(original, 'is_animated', False):
            if original.format == 'TIFF':
                raise ValueError('This TIFF has multiple pages. Export a single page or upload a multipage PDF.')
            raise ValueError(f'This {original.format} has multiple frames. Export a single frame to import it.')
        dpi = original.info.get('dpi', (300, 300))
        if not isinstance(dpi, (list, tuple)) or len(dpi) != 2:
            dpi = (300, 300)
        # TIFF density tags may be rational numbers.
        dpi = [float(v) if isinstance(v, Real) and math.isfinite(v) and 10 <= v <= 2400 else 300.
               for v in dpi]
        orientation = original.getexif().get(274, 1)
        image = ImageOps.exif_transpose(original)
        if orientation in (5, 6, 7, 8): dpi.reverse()
        transparent = image.has_transparency_data
        if transparent:
            rgba = image.convert('RGBA')
            image = Image.alpha_composite(Image.new('RGBA', rgba.size, 'white'), rgba).convert('RGB')
        # Keep ordinary JPEG streams byte-for-byte. Use lossless PNG for
        # adjusted pixels and formats the PDF engine can't embed directly.
        payload = raw
        if original.format not in ('JPEG', 'PNG') or orientation not in (None, 1) or transparent:
            if image.mode not in ('1', 'L', 'P', 'RGB', 'I;16', 'I;16B'):
                image = image.convert('RGB')
            stream = io.BytesIO()
            image.save(stream, format='PNG')
            payload = stream.getvalue()
        return payload, dict(pixels=list(image.size), resolution_ppi=dpi,
                             exif_orientation=orientation, transparency_on_white=transparent)


def image_pdf(source, destination):
    raw = Path(source).read_bytes()
    try:
        payload, metadata = prepare_image(raw)
    except Image.DecompressionBombError as error:
        raise ValueError(SIZE_ERROR) from error
    except (OSError, SyntaxError) as error:
        raise ValueError('Unable to decode this image. Try exporting it as a JPEG or PNG.') from error
    width, height = metadata['pixels']
    dpi = metadata['resolution_ppi']
    with pymupdf.open() as doc:
        page = doc.new_page(width=width*72/dpi[0], height=height*72/dpi[1])
        page.insert_image(page.rect, stream=payload, keep_proportion=False)
        temporary = Path(destination).with_suffix('.tmp')
        temporary.write_bytes(doc.tobytes(garbage=4, deflate=True, no_new_id=True))
        temporary.replace(destination)
    return metadata
