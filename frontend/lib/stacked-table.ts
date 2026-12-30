/** Keep in step with the "Stacked tables" rules in globals.css. `screen` keeps print layouts as tables. */
const SMALL = 'screen and (max-width: 1023px)';
const CONTROL = 'a, button, input, select, textarea, [role="button"], [role="combobox"], [role="switch"], img, svg, canvas';

const setAttr = (el: Element, name: string, value: string | null) => {
  if (value === null) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
};

const textOf = (el: Element) => (el.textContent || '').replace(/[↑↓]/g, '').replace(/\s+/g, ' ').trim();

/** One icon button and nothing else, such as a row's "…" menu: it fits beside the title. */
const isLoneIcon = (td: Element) => !textOf(td).length && td.querySelectorAll('a, button').length === 1;

/** Column names read from the last header row, one entry per column. */
function columnLabels(table: HTMLTableElement): string[] {
  const rows = table.tHead?.rows;
  const labels: string[] = [];
  if (!rows?.length) return labels;
  for (const th of Array.from(rows[rows.length - 1].cells)) {
    const label = th.dataset.label ?? textOf(th);
    for (let i = 0; i < (th.colSpan || 1); i += 1) labels.push(label);
  }
  return labels;
}

/** "Select all" has no words of its own in a table header; on its own in a strip it needs them. */
function markSelectAll(table: HTMLTableElement) {
  for (const th of Array.from(table.tHead?.querySelectorAll('th') ?? [])) {
    const box = th.querySelector('input[type="checkbox"], [role="checkbox"]');
    setAttr(th, 'data-select-all', box && !textOf(th) ? 'Select all' : null);
  }
}

/** Marks what each cell is, so the stylesheet can lay a row out as a labelled card. */
function markCells(table: HTMLTableElement) {
  const labels = columnLabels(table);
  const rows = [...Array.from(table.tBodies).flatMap((b) => Array.from(b.rows)), ...Array.from(table.tFoot?.rows ?? [])];
  for (const tr of rows) {
    let col = 0;
    let titled = false;
    let hasCheck = false;
    const cells = Array.from(tr.cells);
    for (const td of cells) {
      const span = td.colSpan || 1;
      const label = labels[col] ?? '';
      const text = textOf(td);
      const control = td.querySelector(CONTROL);
      let role: string | null = null;
      if (span > 1 && span >= labels.length - 1) role = 'full';
      else if (!text && td.querySelector('input[type="checkbox"], [role="checkbox"]') && !titled) role = 'check';
      else if (!control && (!text || /^[—–-]$/.test(text))) role = 'empty';
      else if (!titled) role = 'title';
      else if (/^actions?$/i.test(label) || (!label && control)) role = isLoneIcon(td) ? 'menu' : 'actions';
      if (role === 'title' || role === 'full') titled = true;
      if (role === 'check') hasCheck = true;
      setAttr(td, 'data-stack', role ?? 'field');
      setAttr(td, 'data-label', role ? null : label);
      setAttr(td, 'data-stack-wide', !role && /\S{16,}/.test(text) ? '' : null);
      col += span;
    }
    setAttr(tr, 'data-stack-check', hasCheck ? '' : null);
    setAttr(tr, 'data-stack-menu', cells.some((td) => td.dataset.stack === 'menu') ? '' : null);
  }
}

/**
 * Below desktop width, a table too wide for its container is shown as one labelled card per row
 * instead of a strip that scrolls sideways. Tables that already fit are left alone.
 *
 * Pass it straight to a table: `<table ref={stackTable}>`. A header cell whose text is not
 * plain (an input, say) can name its column with `data-label`.
 */
export function stackTable(table: HTMLTableElement | null) {
  const box = table?.parentElement;
  if (!table || !box || typeof ResizeObserver === 'undefined') return;
  const small = window.matchMedia(SMALL);
  let width = -1;

  const update = () => {
    if (!small.matches || !table.tHead) {
      setAttr(table, 'data-stacked', null);
      return;
    }
    if (!table.hasAttribute('data-stacked')) {
      if (!box.clientWidth || table.offsetWidth <= box.clientWidth + 1) return;
      setAttr(table, 'data-stacked', '');
    }
    markSelectAll(table);
    markCells(table);
  };

  const onWidth = () => {
    if (box.clientWidth === width) return;
    width = box.clientWidth;
    // A rotated device may have room for the real table again, so measure afresh.
    setAttr(table, 'data-stacked', null);
    update();
  };

  const resize = new ResizeObserver(onWidth);
  resize.observe(box);
  const changes = new MutationObserver(update);
  changes.observe(table, { childList: true, subtree: true, characterData: true });
  small.addEventListener('change', update);
  onWidth();
  return () => {
    resize.disconnect();
    changes.disconnect();
    small.removeEventListener('change', update);
    setAttr(table, 'data-stacked', null);
  };
}
