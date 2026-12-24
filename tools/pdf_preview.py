"""Bound preview work by pixel count, independently of PDF paper dimensions."""
import pymupdf

VERSION = 2
SOURCE_EDGE = 1600
THUMBNAIL_EDGE = SOURCE_EDGE // 4
PLACED_EDGE = 2200


def render_page(page, *, edge=SOURCE_EDGE, alpha=False):
    scale = edge / max(page.rect.width, page.rect.height)
    return page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=alpha)


def filename(page, *, thumbnail=False):
    size = '-thumb' if thumbnail else ''
    return f'page-{page}{size}-v{VERSION}.png'


def save_previews(page, directory):
    # Downsample the source preview in place. Avoid interpreting a complex
    # page a second time just to display it in the multi-page chooser.
    pix = render_page(page)
    pix.save(directory / filename(page.number))
    if page.parent.page_count > 1:
        pix.shrink(2)
        pix.save(directory / filename(page.number, thumbnail=True))
