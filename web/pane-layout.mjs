// Presentation only. Ratios never enter restore options or MOD pairing state.
export const DEFAULT_BATCH_RATIO = 0.36;
export const validBatchRatio = value => Number.isFinite(value) && value >= 0.1 && value <= 0.9;

export function paneLayout(total, ratio, upperChrome, lowerChrome) {
  if (![total, upperChrome, lowerChrome].every(Number.isFinite) || total <= 0) return null;
  const viewport = Math.max(0, total - upperChrome - lowerChrome);
  const min = Math.min(total, lowerChrome + Math.min(32, viewport / 3));
  const max = Math.max(min, total - upperChrome - Math.min(64, viewport * 2 / 3));
  const lower = Math.max(min, Math.min(max, total * (validBatchRatio(ratio) ? ratio : DEFAULT_BATCH_RATIO)));
  return { total, lower, upper: total - lower, min, max };
}

export function createBatchSplitter({ view, upper, panel, handle, lists, refreshRows, save, onStart = () => {}, env = window }) {
  let active = false, ratio = DEFAULT_BATCH_RATIO, touched = false, drag = null, frame = null, saved = Promise.resolve();
  const rectHeight = el => el.getBoundingClientRect().height;
  function measure() {
    const total = rectHeight(upper) + rectHeight(panel);
    const upperChrome = Math.max(0, rectHeight(upper) - Math.min(...lists.slice(0, 2).map(rectHeight)));
    const lowerChrome = Math.max(0, rectHeight(panel) - rectHeight(lists[2]));
    return paneLayout(total, ratio, upperChrome, lowerChrome);
  }
  function refresh() {
    if (!active || !view.getClientRects().length) return;
    const layout = measure(); if (!layout) return;
    panel.style.height = `${layout.lower}px`;
    handle.setAttribute('aria-valuemin', String(Math.round(layout.min / layout.total * 100)));
    handle.setAttribute('aria-valuemax', String(Math.round(layout.max / layout.total * 100)));
    handle.setAttribute('aria-valuenow', String(Math.round(layout.lower / layout.total * 100)));
    handle.setAttribute('aria-valuetext', `上方列表 ${Math.round(layout.upper / layout.total * 100)}%，配对列表 ${Math.round(layout.lower / layout.total * 100)}%`);
    refreshRows();
  }
  function queue() { if (frame === null) frame = env.requestAnimationFrame(() => { frame = null; refresh(); }); }
  function commit() {
    touched = true; const value = ratio;
    // Serialize only these tiny preference writes; never use the business configuration broadcast.
    saved = saved.catch(() => {}).then(() => save({ batchRatio: value }));
    saved.catch(() => {}); return saved;
  }
  function move(y) {
    if (!drag) return;
    const layout = measure(); if (!layout) return;
    const lower = Math.max(layout.min, Math.min(layout.max, drag.lower - (y - drag.y)));
    // A plain click (or dragging back to the start) must not save a temporary
    // small-window constraint over the user's preferred ratio.
    ratio = y === drag.y ? drag.ratio : Math.max(0.1, Math.min(0.9, lower / layout.total)); refresh();
  }
  function finish(event, cancel = false) {
    if (!drag || (event.pointerId !== undefined && event.pointerId !== drag.id)) return;
    if (cancel) ratio = drag.ratio; else if (Number.isFinite(event.clientY)) move(event.clientY);
    const id = drag.id, changed = ratio !== drag.ratio;
    drag = null; handle.classList.remove('dragging');
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    refresh(); if (changed && !cancel) commit();
  }
  handle.addEventListener('pointerdown', event => {
    if (!active || event.button !== 0 || drag) return;
    const layout = measure(); if (!layout) return;
    event.preventDefault(); touched = true; onStart(); handle.focus({ preventScroll: true });
    drag = { id: event.pointerId, y: event.clientY, lower: layout.lower, ratio };
    handle.setPointerCapture(event.pointerId); handle.classList.add('dragging');
  });
  handle.addEventListener('pointermove', event => { if (drag?.id === event.pointerId) move(event.clientY); });
  handle.addEventListener('pointerup', event => finish(event));
  handle.addEventListener('pointercancel', event => finish(event, true));
  handle.addEventListener('lostpointercapture', event => finish(event, true));
  handle.addEventListener('keydown', event => {
    if (!active || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const layout = measure(); if (!layout) return;
    event.preventDefault(); touched = true; onStart();
    const lower = event.key === 'Home' ? layout.min : event.key === 'End' ? layout.max :
      layout.lower + (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 32 : 8);
    ratio = Math.max(0.1, Math.min(0.9, Math.max(layout.min, Math.min(layout.max, lower)) / layout.total));
    refresh(); commit();
  });
  const observer = new env.ResizeObserver(queue);
  [view, ...lists].forEach(el => observer.observe(el));
  return {
    refresh: queue,
    setActive(value) {
      if (drag) finish({ pointerId: drag.id }, true);
      active = value; handle.classList.toggle('hidden', !value);
      if (!value) panel.style.height = ''; else refresh();
    },
    restore(value) { if (!touched && validBatchRatio(value?.batchRatio)) { ratio = value.batchRatio; queue(); } },
    get ratio() { return ratio; }
  };
}
