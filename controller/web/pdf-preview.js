// The fitted page stays in place through every gesture. For a dense page we
// can replace the pixels under the viewport without replacing that geometry.
const $ = id => document.getElementById(id);
const unit = 1_000_000;

function visibleRegion(image, viewport) {
  const box = image.getBoundingClientRect(), frame = viewport.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  if (!box.width || !box.height || box.width * ratio <= image.naturalWidth &&
      box.height * ratio <= image.naturalHeight) return null;
  const left = Math.max(0, (frame.left - box.left) / box.width);
  const top = Math.max(0, (frame.top - box.top) / box.height);
  const right = Math.min(1, (frame.right - box.left) / box.width);
  const bottom = Math.min(1, (frame.bottom - box.top) / box.height);
  if (left >= right || top >= bottom) return null;
  return [left, top, right, bottom].map(v => Math.round(v * unit));
}

function withMargin([left, top, right, bottom]) {
  // A little extra on each side avoids fetching again on every small pan.
  // Keep at least 0.5% on each axis, including when almost off-screen.
  const dx = Math.round((right - left) / 10), dy = Math.round((bottom - top) / 10);
  const x = Math.max(0, Math.min(unit - 5000, left - dx));
  const y = Math.max(0, Math.min(unit - 5000, top - dy));
  return [x, y, Math.min(unit, Math.max(x + 5000, right + dx)),
    Math.min(unit, Math.max(y + 5000, bottom + dy))];
}

export function pdfPreview(onError) {
  const review = $('review'), link = $('preview-link');
  const loading = $('preview-loading'), retry = $('preview-retry'), refining = $('preview-refining');
  let image = $('preview'), current, recent, pending, detail, timer, scale = 1;
  loading.onpointerdown = event => event.stopPropagation();

  function status(state, message = '') {
    review.dataset.previewState = state;
    review.setAttribute('aria-busy', String(state === 'loading'));
    link.hidden = image.hidden = state !== 'ready';
    loading.hidden = !message;
    $('preview-message').textContent = message;
    retry.hidden = state !== 'error' || !current?.url;
  }

  function stopRefining() {
    clearTimeout(timer);
    pending?.removeAttribute('src');
    pending = null;
    refining.hidden = true;
  }

  function resetDetail() {
    stopRefining();
    detail?.image.remove();
    detail = null;
  }

  async function refine() {
    const area = visibleRegion(image, review);
    if (!area) return resetDetail();
    const [left, top, right, bottom] = area;
    if (detail && detail.left <= left && detail.top <= top &&
        detail.right >= right && detail.bottom >= bottom && scale <= detail.scale * 1.12) return;
    const [x, y, r, b] = withMargin(area);
    if (x === 0 && y === 0 && r === unit && b === unit) return resetDetail();
    const next = pending = new Image();
    next.alt = '';
    next.id = 'preview-detail';
    const percent = v => (v * 100 / unit) + '%';
    // Lay the crop out at screen resolution on its own layer. Otherwise
    // Chromium can rasterize it into the small fitted page and magnify that
    // blurry result. Cancel the current zoom while retaining future gestures.
    Object.assign(next.style, {left:percent(x), top:percent(y), width:percent((r-x)*scale),
      height:percent((b-y)*scale), transform:`scale(${1/scale})`});
    refining.hidden = false;
    next.src = current.raster + '?crop=' + [x,y,r,b].join(',');
    try {
      await next.decode();
      if (pending !== next) return;
      detail?.image.remove();
      image.after(next);
      detail = {image:next, left:x, top:y, right:r, bottom:b, scale};
    } catch {
      // Keep the matching overview usable even if a detail request fails.
    } finally {
      if (pending === next) {
        pending = null;
        refining.hidden = true;
      }
    }
  }

  function moved(zoom = scale) {
    scale = zoom;
    if (!current?.raster || link.hidden) return;
    if (scale <= 1) return resetDetail();
    stopRefining();
    timer = setTimeout(refine, 160);
  }

  function fit() {
    if (link.hidden || !image.naturalHeight) return;
    const aspect = current.aspect || image.naturalWidth / image.naturalHeight;
    const width = Math.min(review.clientWidth - 2, (review.clientHeight - 2) * aspect);
    link.style.width = Math.max(1, width) + 'px';
    moved();
  }
  new ResizeObserver(fit).observe(review);

  function show({url, raster, label, conversion, aspect, unavailable} = {}, force = false) {
    if (url && !force && current?.url === url && current.raster === raster) return;
    // Document responses are no-store. Keep one previous dense view in
    // memory, including the aligned detail if the user left it zoomed in.
    const saved = raster && recent?.raster === raster ? recent : null;
    if (saved) recent = null;
    if (current?.raster && !link.hidden) recent = {raster:current.raster, image, detail};
    image.onload = image.onerror = null;
    if (saved || recent?.image === image) {
      const next = saved?.image || new Image();
      next.id = image.id;
      next.alt = image.alt;
      next.decoding = 'async';
      image.replaceWith(next);
      image = next;
    }
    const request = current = {url, raster, label, conversion, aspect};
    resetDetail();
    if (!url) {
      if (!label) recent = null;
      image.removeAttribute('src');
      link.removeAttribute('href');
      $('preview-open').removeAttribute('href');
      status(unavailable ? 'error' : label ? 'loading' : 'empty', label);
      return;
    }
    // A browser may keep painting the old src until the new one decodes.
    // Hide both image and overlay synchronously. Identity also guards A→B→A.
    status('loading', label);
    image.style.aspectRatio = aspect || '';
    link.href = $('preview-open').href = url;
    function failed() {
      if (current !== request) return;
      status('error', 'Couldn’t load this preview.');
      if (conversion) onError(conversion, () => current === request);
    }
    async function loaded() {
      // In Firefox decode() alone can resolve for the previous currentSrc
      // while the new src is still in flight. Wait for the matching load.
      if (current !== request || !image.complete || image.currentSrc !== image.src) return;
      try { await image.decode(); } catch { failed(); return; }
      if (current !== request) return;
      image.onload = image.onerror = null;
      if (saved?.detail && scale > 1) {
        detail = saved.detail;
        image.after(detail.image);
      }
      status('ready');
      fit();
    }
    if (saved && image.complete && image.currentSrc === image.src) loaded();
    else {
      image.onload = loaded;
      image.onerror = failed;
      image.src = raster || url;
    }
  }

  retry.onclick = () => show(current, true);
  return {show, moved, forget:() => { recent = null; }};
}
