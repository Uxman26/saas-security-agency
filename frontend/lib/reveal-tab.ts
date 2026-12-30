/**
 * Ref for the active tab of a row that scrolls sideways: brings it into view, so a phone never
 * opens on a page whose own tab is off the edge. Scrolls the row only, never the page.
 */
export function revealTab(tab: HTMLElement | null) {
  const row = tab?.parentElement;
  if (!tab || !row || row.scrollWidth <= row.clientWidth) return;
  const t = tab.getBoundingClientRect();
  const r = row.getBoundingClientRect();
  if (t.left >= r.left && t.right <= r.right) return;
  row.scrollLeft += t.left - r.left - (r.width - t.width) / 2;
}
