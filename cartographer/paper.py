"""Paper sizes and offline HP7585 margin snapshots, independent of orientation.

HP 5953-9724, p. 11 gives the sheet and roller limits.
Margin conventions match Plotline Studios's controller/src/media.rs. Live advertised
profiles take precedence in the UI; nominal fallbacks never claim calibration.
"""
import copy
import json

from . import ROOT


_CATALOG = json.loads((ROOT/'shared/web/hp7585b-sheets.json').read_text())


def paper_sizes():
    return copy.deepcopy(_CATALOG['sheets'])


def _base_angle(size):
    """Prefer the short edge across the platen, keeping the drawing upright."""
    short, long = sorted(size)
    low, high = _CATALOG['feed_range_mm']
    short_across = low <= long <= high and any(
        lo <= short <= hi for lo, hi in _CATALOG['platen_ranges_mm'])
    across = short if short_across else long
    return 0 if size[1] == across else 90


def orient_profile(media, orientation):
    """Turn a complete snapshot, including calibration, without changing scale."""
    result = copy.deepcopy(media)
    w, h = result['sheet_size_mm']
    base = result.get('orientation_deg', 0 if w >= h else 90)
    if orientation not in (base, (base+180)%360):
        raise ValueError('Orientation must match the sheet dimensions')
    result['orientation_deg'] = orientation
    if orientation != base:
        x, y, rw, rh = result['printable_rect_mm']
        result['printable_rect_mm'] = [round(w-x-rw,6),round(h-y-rh,6),rw,rh]
        result['id'] = result['id'][:56]+f'-r{orientation}'
        if 'calibration' in result:
            a,b,c,d,e,f = result['calibration']['sheet_to_device_units']
            result['calibration']['sheet_to_device_units'] = [-a,-b,-c,-d,a*w+c*h+e,b*w+d*h+f]
    return result


def plotter_profile(size, orientation=None):
    base = _plotter_profile(size)
    return orient_profile(base, orientation) if orientation is not None else base


def _plotter_profile(size):
    w, h = size
    if size == [431.8, 279.4]:
        return json.loads((ROOT/'contracts/v1/examples/hp7585-tabloid-landscape.json').read_text())
    sides = sorted(size)
    if sides == [215.9, 279.4]:
        back, front, left, right = 39, 15, 15, 15
    elif sides == [279.4, 431.8]:
        back, front, left, right = 39.425, 15.425, 14.8, 11
    else:
        back, front, left, right = 39, 15, 14.8, 11
    angle = _base_angle(size)
    l, t, r, b = (back, right, front, left) if angle == 0 else (left, back, right, front)
    return dict(schema='plotline.media-profile/1', id=f'hp7585-{round(w*100)}-{round(h*100)}', revision=1,
                label='HP7585 · '+('recorded margins' if sides in ([215.9,279.4],[279.4,431.8]) else 'nominal margins'),
                orientation_deg=angle, sheet_size_mm=copy.deepcopy(size), printable_rect_mm=[l,t,round(w-l-r,6),round(h-t-b,6)],
                content_inset_mm=1)


def plotter_profiles():
    return [plotter_profile(size, _base_angle(size) + turn)
            for paper in paper_sizes()
            for size in (paper['size_mm'][::-1], paper['size_mm'])
            for turn in (0, 180)]
