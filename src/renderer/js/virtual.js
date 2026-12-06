/**
 * Windowed rendering for the file list.
 *
 * A home directory with 40,000 files is ordinary, and building 40,000 rows
 * costs seconds and hundreds of megabytes. This renders only the rows that
 * intersect the viewport (plus an overscan band) and reserves the remaining
 * scroll height with padding on the container.
 *
 * Padding rather than spacer elements: the icon and tile views are CSS grids
 * with a fixed `grid-auto-rows`, which clamps any spacer child to one row
 * height and silently breaks the scroll extent. Padding is applied to the
 * container itself, so it works identically for block, flex and grid layouts
 * and never becomes a phantom grid item.
 *
 * The same class drives row layouts and grid layouts: a grid is just a row
 * layout where each "row" holds `columns` items.
 */

export class VirtualList {
  /**
   * @param {HTMLElement} scroller  the scrolling container
   * @param {HTMLElement} host      element the rows are appended to
   */
  constructor(scroller, host) {
    this.scroller = scroller;
    this.host = host;
    this.items = [];
    this.renderItem = () => document.createElement('div');
    this.rowHeight = 30;
    this.columns = 1;
    this.overscan = 6;
    this.enabled = true;
    /** Rows currently in the DOM, keyed by row index. */
    this.rendered = new Map();
    /** The container's own padding, which the virtual offset is added to. */
    this.basePadding = { top: 0, bottom: 0 };
    this.frame = null;

    /**
     * Supplied by the owner so a resize can hand back a column count derived
     * from the current view mode.
     */
    this.onResize = null;

    this.onScroll = this.onScroll.bind(this);
    this.scroller.addEventListener('scroll', this.onScroll, { passive: true });
    this.observer = new ResizeObserver(() => this.measure(this.onResize?.()));
    this.observer.observe(this.scroller);
  }

  destroy() {
    this.scroller.removeEventListener('scroll', this.onScroll);
    this.observer.disconnect();
    cancelAnimationFrame(this.frame);
  }

  /**
   * @param {any[]} items
   * @param {object} layout
   * @param {number} layout.rowHeight   px per row, including any row gap
   * @param {number} [layout.columns]   items per row; 1 for list layouts
   * @param {boolean} [layout.wrap]     column-wrapping layout; can't be windowed
   * @param {(item:any, index:number) => HTMLElement} render
   */
  setItems(items, layout, render) {
    this.items = items;
    this.rowHeight = layout.rowHeight;
    this.columns = Math.max(1, layout.columns || 1);
    this.renderItem = render;
    // Below this count, plain rendering is faster than managing a window.
    // Explorer's List view flows top-to-bottom then wraps into a new column;
    // a vertical window has no meaning there, so it opts out.
    this.enabled = items.length > 600 && !layout.wrap;
    this.reset();
  }

  /** Cache the container's authored padding before we start adding to it. */
  measureBasePadding() {
    this.host.style.paddingTop = '';
    this.host.style.paddingBottom = '';
    const style = getComputedStyle(this.host);
    this.basePadding = {
      top: parseFloat(style.paddingTop) || 0,
      bottom: parseFloat(style.paddingBottom) || 0,
    };
  }

  reset() {
    this.rendered.clear();
    this.host.replaceChildren();
    this.measureBasePadding();

    if (!this.enabled) {
      const frag = document.createDocumentFragment();
      for (let i = 0; i < this.items.length; i++) frag.append(this.renderItem(this.items[i], i));
      this.host.append(frag);
      return;
    }
    this.update();
  }

  /**
   * Recompute after a resize. The column count depends on view mode and width,
   * so the owner supplies it; without that a windowed grid keeps laying out
   * against a stale column count and rows land in the wrong place.
   */
  measure(columns) {
    if (!this.enabled) return;
    if (columns && columns !== this.columns) {
      this.columns = Math.max(1, columns);
      this.rendered.clear();
      this.host.replaceChildren();
    }
    this.update();
  }

  onScroll() {
    if (!this.enabled) return;
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.update());
  }

  totalRows() {
    return Math.ceil(this.items.length / this.columns);
  }

  update() {
    if (!this.enabled) return;

    const rows = this.totalRows();
    const viewport = this.scroller.clientHeight;
    // Scroll position is relative to the container's padding box, so the base
    // top padding has to come off before it maps onto a row index.
    const scrollTop = Math.max(0, this.scroller.scrollTop - this.basePadding.top);

    const first = Math.max(0, Math.floor(scrollTop / this.rowHeight) - this.overscan);
    const visible = Math.ceil(viewport / this.rowHeight) + this.overscan * 2;
    const last = Math.min(rows, first + visible);

    // Drop rows that scrolled out of the window.
    for (const [index, nodes] of this.rendered) {
      if (index < first || index >= last) {
        for (const node of nodes) node.remove();
        this.rendered.delete(index);
      }
    }

    // Build rows that scrolled in.
    for (let row = first; row < last; row++) {
      if (this.rendered.has(row)) continue;
      const nodes = [];
      const start = row * this.columns;
      for (let c = 0; c < this.columns; c++) {
        const index = start + c;
        if (index >= this.items.length) break;
        nodes.push(this.renderItem(this.items[index], index));
      }
      this.rendered.set(row, nodes);
    }

    // Re-insert everything in row order. Grid and flex both place children by
    // DOM order, so this has to be exact or items land in the wrong cells.
    const ordered = [...this.rendered.keys()].sort((a, b) => a - b);
    let cursor = this.host.firstChild;
    for (const row of ordered) {
      for (const node of this.rendered.get(row)) {
        if (node === cursor) {
          cursor = cursor.nextSibling;
        } else {
          this.host.insertBefore(node, cursor);
        }
      }
    }

    // Reserve the off-screen extent with padding rather than spacer elements.
    this.host.style.paddingTop = `${this.basePadding.top + first * this.rowHeight}px`;
    this.host.style.paddingBottom = `${this.basePadding.bottom + Math.max(0, rows - last) * this.rowHeight}px`;
  }

  /** Scroll an item index into view, nudging by the minimum distance. */
  scrollToIndex(index, block = 'nearest') {
    const row = Math.floor(index / this.columns);
    const top = this.basePadding.top + row * this.rowHeight;
    const bottom = top + this.rowHeight;
    const viewTop = this.scroller.scrollTop;
    const viewBottom = viewTop + this.scroller.clientHeight;

    if (block === 'center') {
      this.scroller.scrollTop = top - this.scroller.clientHeight / 2 + this.rowHeight / 2;
    } else if (top < viewTop) {
      this.scroller.scrollTop = top;
    } else if (bottom > viewBottom) {
      this.scroller.scrollTop = bottom - this.scroller.clientHeight;
    }
    if (this.enabled) this.update();
  }

  /** The DOM node for an item index, if it is currently rendered. */
  nodeFor(index) {
    if (!this.enabled) return this.host.children[index] || null;
    const nodes = this.rendered.get(Math.floor(index / this.columns));
    return nodes ? nodes[index % this.columns] || null : null;
  }
}
