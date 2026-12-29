/**
 * MC Shopping Lists - Home Assistant Custom Sidebar Panel
 * Mobile-first shopping list app with per-shop item ordering,
 * free-text non-persisted quantities, live multi-device WebSocket sync,
 * drag-to-reorder, and long-press global database deletion.
 */

const DOMAIN = "mc_shopping_lists";
const LONG_PRESS_MS = 580;
const MOVE_CANCEL_PX = 10;
const QTY_DEBOUNCE_MS = 350;
const CACHE_STORAGE_KEY = "mc_shopping_lists_cache_v1";
const QUEUE_STORAGE_KEY = "mc_shopping_lists_offline_queue_v1";
const MAX_SHOP_NAME_LENGTH = 100;
const MAX_ITEM_NAME_LENGTH = 200;
const MAX_QUANTITY_LENGTH = 100;

function cloneState(state) {
  return {
    shops: (state?.shops || []).map((s) => ({
      id: s.id,
      name: s.name,
      active_count: (s.active_items || []).length,
      active_items: (s.active_items || []).map((i) => ({
        id: i.id,
        name: i.name,
        quantity: i.quantity || "",
      })),
      item_order: Array.isArray(s.item_order) ? [...s.item_order] : [],
    })),
    items: (state?.items || []).map((i) => ({ id: i.id, name: i.name })),
  };
}

function sortByName(list) {
  return list.sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  );
}

function rebuildActiveItems(shop, itemsById, activeQtyById) {
  const ordered = [];
  for (const itemId of shop.item_order) {
    if (activeQtyById.has(itemId) && itemsById.has(itemId)) {
      const rec = itemsById.get(itemId);
      ordered.push({
        id: rec.id,
        name: rec.name,
        quantity: activeQtyById.get(itemId) || "",
      });
    }
  }
  shop.active_items = ordered;
  shop.active_count = ordered.length;
}

/**
 * Resolve temporary offline IDs in a queued payload using `idMap`.
 */
export function resolveOpIds(payload, idMap) {
  const resolved = { ...payload };
  if (resolved.shop_id && idMap.has(resolved.shop_id)) {
    resolved.shop_id = idMap.get(resolved.shop_id);
  }
  if (resolved.item_id && idMap.has(resolved.item_id)) {
    resolved.item_id = idMap.get(resolved.item_id);
  }
  return resolved;
}

/**
 * Pure local state reducer mirroring `manager.py` for offline optimistic updates
 * and rebasing queued offline changes onto fresh server snapshots.
 */
export function applyOfflineOp(baseState, payload, tempId = null) {
  const next = cloneState(baseState);
  const type = payload?.type;
  const itemsById = new Map(next.items.map((i) => [i.id, i]));

  if (type === `${DOMAIN}/add_shop`) {
    const clean = String(payload.name || "").trim();
    if (!clean) throw new Error("Shop name cannot be empty");
    if (clean.length > MAX_SHOP_NAME_LENGTH) {
      throw new Error(`Shop name must be ${MAX_SHOP_NAME_LENGTH} characters or fewer`);
    }
    if (next.shops.some((s) => s.name.toLowerCase() === clean.toLowerCase())) {
      throw new Error(`Shop '${clean}' already exists`);
    }
    const id = tempId || `offline_shop_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
    next.shops.push({
      id,
      name: clean,
      active_count: 0,
      active_items: [],
      item_order: [],
    });
    sortByName(next.shops);
    return { state: next, createdId: id };
  }

  if (type === `${DOMAIN}/rename_shop`) {
    const shop = next.shops.find((s) => s.id === payload.shop_id);
    if (!shop) throw new Error("Shop not found");
    const clean = String(payload.name || "").trim();
    if (!clean) throw new Error("Shop name cannot be empty");
    if (clean.length > MAX_SHOP_NAME_LENGTH) {
      throw new Error(`Shop name must be ${MAX_SHOP_NAME_LENGTH} characters or fewer`);
    }
    if (
      next.shops.some(
        (s) => s.id !== shop.id && s.name.toLowerCase() === clean.toLowerCase()
      )
    ) {
      throw new Error(`Shop '${clean}' already exists`);
    }
    shop.name = clean;
    sortByName(next.shops);
    return { state: next };
  }

  if (type === `${DOMAIN}/delete_shop`) {
    const idx = next.shops.findIndex((s) => s.id === payload.shop_id);
    if (idx === -1) throw new Error("Shop not found");
    next.shops.splice(idx, 1);
    return { state: next };
  }

  if (type === `${DOMAIN}/add_item`) {
    const shop = next.shops.find((s) => s.id === payload.shop_id);
    if (!shop) throw new Error("Shop not found");
    const clean = String(payload.name || "").trim();
    if (!clean) throw new Error("Item name cannot be empty");
    if (clean.length > MAX_ITEM_NAME_LENGTH) {
      throw new Error(`Item name must be ${MAX_ITEM_NAME_LENGTH} characters or fewer`);
    }
    const cleanQty = String(payload.quantity || "").trim();
    if (cleanQty.length > MAX_QUANTITY_LENGTH) {
      throw new Error(`Quantity must be ${MAX_QUANTITY_LENGTH} characters or fewer`);
    }

    let item = next.items.find((i) => i.name.toLowerCase() === clean.toLowerCase());
    let createdId = null;
    if (!item) {
      createdId =
        tempId || `offline_item_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
      item = { id: createdId, name: clean };
      next.items.push(item);
      itemsById.set(item.id, item);
      sortByName(next.items);
    }

    if (!shop.item_order.includes(item.id)) {
      shop.item_order.push(item.id);
    }
    const activeQtyById = new Map(shop.active_items.map((i) => [i.id, i.quantity || ""]));
    if (activeQtyById.has(item.id)) {
      if (cleanQty) activeQtyById.set(item.id, cleanQty);
    } else {
      activeQtyById.set(item.id, cleanQty);
    }
    rebuildActiveItems(shop, itemsById, activeQtyById);
    return { state: next, createdId: createdId || item.id };
  }

  if (type === `${DOMAIN}/toggle_item`) {
    const shop = next.shops.find((s) => s.id === payload.shop_id);
    if (!shop) throw new Error("Shop not found");
    if (!itemsById.has(payload.item_id)) throw new Error("Item not found");

    const activeQtyById = new Map(shop.active_items.map((i) => [i.id, i.quantity || ""]));
    if (payload.active) {
      const cleanQty = String(payload.quantity || "").trim();
      if (cleanQty.length > MAX_QUANTITY_LENGTH) {
        throw new Error(`Quantity must be ${MAX_QUANTITY_LENGTH} characters or fewer`);
      }
      if (!shop.item_order.includes(payload.item_id)) {
        shop.item_order.push(payload.item_id);
      }
      activeQtyById.set(payload.item_id, cleanQty);
    } else {
      activeQtyById.delete(payload.item_id);
    }
    rebuildActiveItems(shop, itemsById, activeQtyById);
    return { state: next };
  }

  if (type === `${DOMAIN}/set_quantity`) {
    const shop = next.shops.find((s) => s.id === payload.shop_id);
    if (!shop) throw new Error("Shop not found");
    const cleanQty = String(payload.quantity || "").trim();
    if (cleanQty.length > MAX_QUANTITY_LENGTH) {
      throw new Error(`Quantity must be ${MAX_QUANTITY_LENGTH} characters or fewer`);
    }
    const activeQtyById = new Map(shop.active_items.map((i) => [i.id, i.quantity || ""]));
    if (!activeQtyById.has(payload.item_id)) {
      throw new Error("Cannot set quantity on an inactive item");
    }
    activeQtyById.set(payload.item_id, cleanQty);
    rebuildActiveItems(shop, itemsById, activeQtyById);
    return { state: next };
  }

  if (type === `${DOMAIN}/reorder_item`) {
    const shop = next.shops.find((s) => s.id === payload.shop_id);
    if (!shop) throw new Error("Shop not found");
    const activeQtyById = new Map(shop.active_items.map((i) => [i.id, i.quantity || ""]));
    if (!activeQtyById.has(payload.item_id)) {
      throw new Error("Cannot reorder an inactive item");
    }

    const activeOrdered = shop.item_order.filter((id) => activeQtyById.has(id));
    if (!activeOrdered.includes(payload.item_id)) {
      shop.item_order.push(payload.item_id);
      activeOrdered.push(payload.item_id);
    }
    const remainingActive = activeOrdered.filter((id) => id !== payload.item_id);
    const clamped = Math.max(0, Math.min(Number(payload.new_index) || 0, remainingActive.length));

    shop.item_order = shop.item_order.filter((id) => id !== payload.item_id);
    if (remainingActive.length === 0) {
      shop.item_order.push(payload.item_id);
    } else if (clamped === 0) {
      const idx = shop.item_order.indexOf(remainingActive[0]);
      shop.item_order.splice(idx, 0, payload.item_id);
    } else if (clamped >= remainingActive.length) {
      const idx = shop.item_order.indexOf(remainingActive[remainingActive.length - 1]);
      shop.item_order.splice(idx + 1, 0, payload.item_id);
    } else {
      const idx = shop.item_order.indexOf(remainingActive[clamped]);
      shop.item_order.splice(idx, 0, payload.item_id);
    }
    rebuildActiveItems(shop, itemsById, activeQtyById);
    return { state: next };
  }

  if (type === `${DOMAIN}/delete_item`) {
    const idx = next.items.findIndex((i) => i.id === payload.item_id);
    if (idx === -1) throw new Error("Item not found");
    next.items.splice(idx, 1);
    itemsById.delete(payload.item_id);
    for (const shop of next.shops) {
      shop.item_order = shop.item_order.filter((id) => id !== payload.item_id);
      const activeQtyById = new Map(
        shop.active_items
          .filter((i) => i.id !== payload.item_id)
          .map((i) => [i.id, i.quantity || ""])
      );
      rebuildActiveItems(shop, itemsById, activeQtyById);
    }
    return { state: next };
  }

  return { state: next };
}

/**
 * Re-apply a list of queued offline operations on top of a server snapshot.
 */
export function replayOfflineQueueLocally(serverSnapshot, queue) {
  let current = cloneState(serverSnapshot);
  const idMap = new Map();
  for (const op of queue) {
    try {
      const resolved = resolveOpIds(op.payload, idMap);
      const res = applyOfflineOp(current, resolved, op.tempId || null);
      current = res.state;
      if (op.tempId && res.createdId && res.createdId !== op.tempId) {
        idMap.set(op.tempId, res.createdId);
      }
    } catch (_) {
      // Skip stale ops (e.g. item/shop already removed remotely)
    }
  }
  return current;
}

const ICONS = {
  menu: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 6h18v2H3V6m0 5h18v2H3v-2m0 5h18v2H3v-2Z"/></svg>`,
  back: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M20 11v2H8l5.5 5.5-1.42 1.42L4.16 12l7.92-7.92L13.5 5.5 8 11h12Z"/></svg>`,
  settings: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 15.5A3.5 3.5 0 0 1 8.5 12 3.5 3.5 0 0 1 12 8.5a3.5 3.5 0 0 1 3.5 3.5 3.5 3.5 0 0 1-3.5 3.5m7.43-2.53c.04-.32.07-.64.07-.97s-.03-.66-.07-1l2.11-1.63c.19-.15.24-.42.12-.64l-2-3.46c-.12-.22-.39-.31-.61-.22l-2.49 1c-.52-.39-1.06-.73-1.69-.98l-.37-2.65A.506.506 0 0 0 14 2h-4c-.25 0-.46.18-.5.42l-.37 2.65c-.63.25-1.17.59-1.69.98l-2.49-1c-.22-.09-.49 0-.61.22l-2 3.46c-.13.22-.07.49.12.64L4.57 11c-.04.34-.07.67-.07 1s.03.65.07.97l-2.11 1.66c-.19.15-.25.42-.12.64l2 3.46c.12.22.39.3.61.22l2.49-1.01c.52.4 1.06.74 1.69.99l.37 2.65c.04.24.25.42.5.42h4c.25 0 .46-.18.5-.42l.37-2.65c.63-.26 1.17-.59 1.69-.99l2.49 1.01c.22.08.49 0 .61-.22l2-3.46c.12-.22.07-.49-.12-.64l-2.11-1.66Z"/></svg>`,
  cart: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M17 18a2 2 0 0 1 2 2 2 2 0 0 1-2 2 2 2 0 0 1-2-2c0-1.11.89-2 2-2M1 2h3.27l.94 2H20a1 1 0 0 1 1 1c0 .17-.05.34-.12.5l-3.58 6.47c-.34.61-1 1.03-1.75 1.03H8.1l-.9 1.63-.03.12a.25.25 0 0 0 .25.25H19v2H7a2 2 0 0 1-2-2c0-.35.09-.68.24-.96l1.36-2.45L3 4H1V2m6 16a2 2 0 0 1 2 2 2 2 0 0 1-2 2 2 2 0 0 1-2-2c0-1.11.89-2 2-2m9-7 2.78-5H6.14l2.36 5H16Z"/></svg>`,
  chevronRight: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8.59 16.58 13.17 12 8.59 7.41 10 6l6 6-6 6-1.41-1.42Z"/></svg>`,
  drag: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9 3h2v2H9V3m4 0h2v2h-2V3M9 7h2v2H9V7m4 0h2v2h-2V7M9 11h2v2H9v-2m4 0h2v2h-2v-2M9 15h2v2H9v-2m4 0h2v2h-2v-2M9 19h2v2H9v-2m4 0h2v2h-2v-2Z"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2Z"/></svg>`,
  check: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17Z"/></svg>`,
  edit: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M20.71 7.04c.39-.39.39-1.04 0-1.41l-2.34-2.34c-.37-.39-1.02-.39-1.41 0l-1.84 1.83 3.75 3.75M3 17.25V21h3.75L17.81 9.93l-3.75-3.75L3 17.25Z"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19 4h-3.5l-1-1h-5l-1 1H5v2h14M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12Z"/></svg>`,
  close: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12 19 6.41Z"/></svg>`,
  store: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 18H6v-4h6m9 0v-2l-1-5H4l-1 5v2h1v6h10v-6h4v6h2v-6m0-10H4v2h16V4Z"/></svg>`,
  offline: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M23.64 7c-.45-.34-4.93-4-11.64-4-1.5 0-2.89.19-4.15.48L18.18 13.8 23.64 7m-6.6 8.22L3.27 1.44 2 2.72l2.05 2.06C1.91 5.76.59 6.82.36 7L12 21.5l3.07-3.83 3.38 3.38 1.27-1.27-2.68-4.56Z"/></svg>`,
  sync: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46A7.93 7.93 0 0 0 20 12c0-4.42-3.58-8-8-8m0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74A7.93 7.93 0 0 0 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3Z"/></svg>`,
  phone: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M17 1.01 7 1c-1.1 0-2 .9-2 2v18c0 1.1.9 2 2 2h10c1.1 0 2-.9 2-2V3c0-1.1-.9-1.99-2-1.99M17 19H7V5h10v14Z"/></svg>`,
};

const STYLES = `
  :host {
    display: block;
    min-height: 100%;
    height: 100%;
    box-sizing: border-box;
    background: var(--primary-background-color, #fafafa);
    color: var(--primary-text-color, #212121);
    font-family: var(--paper-font-body1_-_font-family, Roboto, system-ui, -apple-system, sans-serif);
    -webkit-tap-highlight-color: transparent;
  }

  *, *::before, *::after {
    box-sizing: border-box;
  }

  .app-shell {
    display: flex;
    flex-direction: column;
    min-height: 100%;
    height: 100%;
  }

  .app-header {
    position: sticky;
    top: 0;
    z-index: 20;
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: calc(56px + env(safe-area-inset-top, 0px));
    padding: env(safe-area-inset-top, 0px) 12px 0 8px;
    background: var(--app-header-background-color, var(--primary-color, #03a9f4));
    color: var(--app-header-text-color, var(--text-primary-color, #ffffff));
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.14);
  }

  .header-title-wrap {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    padding: 4px 4px;
  }

  .header-title {
    margin: 0;
    font-size: 20px;
    font-weight: 500;
    line-height: 1.25;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .header-subtitle {
    font-size: 12px;
    opacity: 0.88;
    line-height: 1.2;
  }

  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: inherit;
    cursor: pointer;
    flex-shrink: 0;
    transition: background-color 0.15s ease;
  }

  .icon-btn:hover {
    background: rgba(255, 255, 255, 0.14);
  }

  .icon-btn:active {
    background: rgba(255, 255, 255, 0.24);
  }

  .icon-btn.surface {
    color: var(--secondary-text-color, #616161);
  }

  .icon-btn.surface:hover {
    background: rgba(127, 127, 127, 0.14);
  }

  .icon-btn.danger {
    color: var(--error-color, #db4437);
  }

  .icon-btn svg {
    width: 24px;
    height: 24px;
  }

  .main-content {
    flex: 1;
    width: 100%;
    max-width: 720px;
    margin: 0 auto;
    padding: 16px 14px calc(28px + env(safe-area-inset-bottom, 0px));
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .card {
    background: var(--card-background-color, #ffffff);
    border-radius: var(--ha-card-border-radius, 12px);
    box-shadow: var(--ha-card-box-shadow, 0 2px 6px rgba(0, 0, 0, 0.08));
    border: 1px solid var(--ha-card-border-color, var(--divider-color, rgba(0, 0, 0, 0.08)));
    overflow: hidden;
  }

  .card-pad {
    padding: 16px;
  }

  .section-label {
    font-size: 13px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--secondary-text-color, #727272);
    margin: 0 4px 8px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .active-shop-row {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 14px 16px;
    background: transparent;
    border: none;
    border-bottom: 1px solid var(--divider-color, rgba(0, 0, 0, 0.08));
    color: var(--primary-text-color, #212121);
    text-align: left;
    cursor: pointer;
    font-size: 16px;
    min-height: 58px;
    transition: background-color 0.12s ease;
  }

  .active-shop-row:last-child {
    border-bottom: none;
  }

  .active-shop-row:hover {
    background: var(--secondary-background-color, rgba(0, 0, 0, 0.03));
  }

  .active-shop-row:active {
    background: var(--secondary-background-color, rgba(0, 0, 0, 0.07));
  }

  .shop-avatar {
    width: 38px;
    height: 38px;
    border-radius: 10px;
    background: color-mix(in srgb, var(--primary-color, #03a9f4) 14%, transparent);
    color: var(--primary-color, #03a9f4);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .shop-avatar svg {
    width: 22px;
    height: 22px;
  }

  .shop-row-name {
    flex: 1;
    min-width: 0;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .count-pill {
    font-size: 13px;
    font-weight: 600;
    padding: 4px 10px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--primary-color, #03a9f4) 15%, transparent);
    color: var(--primary-color, #03a9f4);
    flex-shrink: 0;
  }

  .chevron {
    color: var(--secondary-text-color, #757575);
    display: inline-flex;
  }

  .chevron svg {
    width: 22px;
    height: 22px;
  }

  .empty-state {
    padding: 24px 16px;
    text-align: center;
    color: var(--secondary-text-color, #727272);
    font-size: 14px;
    line-height: 1.5;
  }

  .start-form {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .field-select,
  .field-input {
    width: 100%;
    height: 46px;
    padding: 0 14px;
    border-radius: 10px;
    border: 1px solid var(--divider-color, rgba(0, 0, 0, 0.22));
    background: var(--secondary-background-color, #f5f5f5);
    color: var(--primary-text-color, #212121);
    font-size: 16px;
    font-family: inherit;
    outline: none;
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }

  .field-select:focus,
  .field-input:focus {
    border-color: var(--primary-color, #03a9f4);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--primary-color, #03a9f4) 22%, transparent);
  }

  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 46px;
    padding: 0 18px;
    border-radius: 10px;
    border: none;
    font-size: 15px;
    font-weight: 600;
    font-family: inherit;
    cursor: pointer;
    transition: filter 0.15s ease, transform 0.08s ease;
  }

  .btn:active {
    transform: scale(0.985);
  }

  .btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .btn-primary {
    background: var(--primary-color, #03a9f4);
    color: var(--text-primary-color, #ffffff);
  }

  .btn-primary:hover:not(:disabled) {
    filter: brightness(1.06);
  }

  .btn-secondary {
    background: var(--secondary-background-color, #eeeeee);
    color: var(--primary-text-color, #212121);
  }

  .btn-danger {
    background: var(--error-color, #db4437);
    color: #ffffff;
  }

  .btn svg {
    width: 20px;
    height: 20px;
  }

  /* Add item bar */
  .add-bar-wrap {
    position: sticky;
    top: calc(56px + env(safe-area-inset-top, 0px));
    z-index: 15;
    background: var(--primary-background-color, #fafafa);
    padding: 4px 0 6px;
    margin: -4px 0 -2px;
  }

  .add-bar {
    display: flex;
    gap: 8px;
    align-items: center;
    padding: 10px;
  }

  .add-name-input {
    flex: 1;
    min-width: 0;
    height: 44px;
  }

  .add-qty-input {
    width: 78px;
    flex-shrink: 0;
    height: 44px;
    padding: 0 10px;
    text-align: center;
  }

  .add-submit-btn {
    min-height: 44px;
    padding: 0 14px;
    flex-shrink: 0;
  }

  /* Shopping list item rows */
  .items-list {
    position: relative;
    display: flex;
    flex-direction: column;
  }

  .item-row {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 56px;
    padding: 6px 10px 6px 4px;
    background: var(--card-background-color, #ffffff);
    border-bottom: 1px solid var(--divider-color, rgba(0, 0, 0, 0.08));
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    transition: background-color 0.12s ease;
  }

  .item-row:last-child {
    border-bottom: none;
  }

  .item-row.crossed-row {
    padding-left: 14px;
    opacity: 0.78;
  }

  .item-row.crossed-row:hover {
    opacity: 1;
    background: var(--secondary-background-color, rgba(0, 0, 0, 0.03));
  }

  .item-row.drag-placeholder {
    opacity: 0.22;
    background: color-mix(in srgb, var(--primary-color, #03a9f4) 12%, transparent);
  }

  .drag-handle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 40px;
    height: 44px;
    flex-shrink: 0;
    color: var(--secondary-text-color, #8a8a8a);
    cursor: grab;
    touch-action: none;
    border-radius: 8px;
  }

  .drag-handle:active {
    cursor: grabbing;
    color: var(--primary-color, #03a9f4);
    background: color-mix(in srgb, var(--primary-color, #03a9f4) 12%, transparent);
  }

  .drag-handle svg {
    width: 22px;
    height: 22px;
  }

  .item-hit-area {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 44px;
    padding: 6px 4px;
    cursor: pointer;
    border-radius: 8px;
  }

  .item-hit-area:active {
    background: rgba(127, 127, 127, 0.1);
  }

  .check-circle {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: 2px solid var(--primary-color, #03a9f4);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .check-circle.checked {
    border-color: var(--disabled-text-color, #9e9e9e);
    background: var(--disabled-text-color, #9e9e9e);
    color: #ffffff;
  }

  .check-circle svg {
    width: 15px;
    height: 15px;
  }

  .item-name {
    flex: 1;
    min-width: 0;
    font-size: 16px;
    line-height: 1.3;
    word-break: break-word;
  }

  .item-name.crossed {
    text-decoration: line-through;
    color: var(--secondary-text-color, #757575);
  }

  .qty-input {
    width: 86px;
    height: 36px;
    padding: 0 9px;
    border-radius: 8px;
    border: 1px solid var(--divider-color, rgba(0, 0, 0, 0.18));
    background: var(--secondary-background-color, #f4f4f4);
    color: var(--primary-text-color, #212121);
    font-size: 14px;
    font-family: inherit;
    text-align: center;
    flex-shrink: 0;
    outline: none;
    user-select: text;
    -webkit-user-select: text;
  }

  .qty-input:focus {
    border-color: var(--primary-color, #03a9f4);
    background: var(--card-background-color, #ffffff);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--primary-color, #03a9f4) 20%, transparent);
  }

  .qty-input::placeholder {
    color: var(--secondary-text-color, #9e9e9e);
    opacity: 0.7;
  }

  /* Drag floating ghost */
  .drag-ghost {
    position: fixed;
    left: 0;
    top: 0;
    z-index: 1000;
    pointer-events: none;
    border-radius: 10px;
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.24);
    border: 2px solid var(--primary-color, #03a9f4);
    background: var(--card-background-color, #ffffff);
    opacity: 0.96;
  }

  .hint-footer {
    text-align: center;
    font-size: 12px;
    color: var(--secondary-text-color, #757575);
    padding: 4px 8px 8px;
    line-height: 1.45;
  }

  /* Settings shop rows */
  .settings-add-row {
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .settings-shop-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 10px 10px 16px;
    border-bottom: 1px solid var(--divider-color, rgba(0, 0, 0, 0.08));
    min-height: 58px;
  }

  .settings-shop-row:last-child {
    border-bottom: none;
  }

  .settings-shop-info {
    flex: 1;
    min-width: 0;
  }

  .settings-shop-name {
    font-size: 16px;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .settings-shop-meta {
    font-size: 12px;
    color: var(--secondary-text-color, #757575);
    margin-top: 2px;
  }

  .error-banner {
    padding: 10px 14px;
    border-radius: 10px;
    background: color-mix(in srgb, var(--error-color, #db4437) 14%, transparent);
    color: var(--error-color, #db4437);
    font-size: 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .error-banner button {
    background: none;
    border: none;
    color: inherit;
    cursor: pointer;
    padding: 4px;
    display: inline-flex;
  }

  .error-banner button svg {
    width: 18px;
    height: 18px;
  }

  .status-banner {
    padding: 10px 14px;
    border-radius: 10px;
    font-size: 13px;
    font-weight: 500;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .status-banner.offline {
    background: color-mix(in srgb, var(--warning-color, #f59e0b) 16%, transparent);
    color: var(--primary-text-color, #212121);
    border: 1px solid color-mix(in srgb, var(--warning-color, #f59e0b) 42%, transparent);
  }

  .status-banner.syncing {
    background: color-mix(in srgb, var(--primary-color, #03a9f4) 14%, transparent);
    color: var(--primary-text-color, #212121);
    border: 1px solid color-mix(in srgb, var(--primary-color, #03a9f4) 36%, transparent);
  }

  .status-banner-left {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .status-banner-left svg {
    width: 18px;
    height: 18px;
    flex-shrink: 0;
  }

  .status-action-btn {
    border: none;
    border-radius: 8px;
    padding: 6px 12px;
    font-size: 12px;
    font-weight: 600;
    font-family: inherit;
    background: var(--card-background-color, #ffffff);
    color: var(--primary-color, #03a9f4);
    cursor: pointer;
    flex-shrink: 0;
  }

  .offline-info-card {
    display: flex;
    flex-direction: column;
    gap: 12px;
    font-size: 14px;
    line-height: 1.45;
    color: var(--secondary-text-color, #616161);
  }

  .offline-info-actions {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
  }

  .offline-info-actions .btn {
    flex: 1;
    min-width: 120px;
  }

  /* Modal dialog */
  .modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 2000;
    background: rgba(0, 0, 0, 0.52);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
  }

  .modal-card {
    width: 100%;
    max-width: 380px;
    background: var(--card-background-color, #ffffff);
    color: var(--primary-text-color, #212121);
    border-radius: 16px;
    padding: 20px;
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.32);
  }

  .modal-title {
    margin: 0 0 10px;
    font-size: 18px;
    font-weight: 600;
  }

  .modal-message {
    margin: 0 0 20px;
    font-size: 15px;
    line-height: 1.45;
    color: var(--secondary-text-color, #616161);
  }

  .modal-actions {
    display: flex;
    justify-content: flex-end;
    gap: 10px;
  }

  .modal-actions .btn {
    min-height: 40px;
    padding: 0 16px;
  }

  .hidden {
    display: none !important;
  }

  @media (min-width: 600px) {
    .main-content {
      padding: 20px 20px 36px;
    }
    .qty-input {
      width: 108px;
    }
    .add-qty-input {
      width: 96px;
    }
  }
`;

const BaseElement = typeof HTMLElement !== "undefined" ? HTMLElement : class {};

class MCShoppingListsPanel extends BaseElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });

    this._hass = null;
    this._narrow = false;
    this._panel = null;
    this._unsub = null;
    this._subscribedConn = null;
    this._connListeners = null;

    this._state = { shops: [], items: [] };
    this._serverState = null;
    this._loaded = false;
    this._offlineQueue = [];
    this._isOnline = typeof navigator !== "undefined" ? navigator.onLine !== false : true;
    this._isSyncing = false;

    this._view = "home"; // "home" | "shop" | "settings"
    this._selectedShopId = null;
    this._dropdownShopId = "";
    this._filterText = "";
    this._addQtyText = "";
    this._editingShopId = null;
    this._editingShopName = "";
    this._errorMessage = "";
    this._modal = null; // { title, message, confirmLabel, onConfirm }

    this._qtyTimers = new Map();
    this._pendingQty = new Map(); // `${shopId}:${itemId}` -> string
    this._dragState = null;

    this._boundKeyDown = (e) => {
      if (e.key === "Escape" && this._modal) {
        this._closeModal();
      }
    };
    this._boundWindowOnline = () => {
      if (this._hass?.connection?.connected !== false) {
        this._isOnline = true;
      }
      this._panel?.config?.onReconnectNow?.();
      this._renderStatusBanner();
      this._flushOfflineQueue();
    };
    this._boundWindowOffline = () => {
      this._isOnline = false;
      this._renderStatusBanner();
    };

    this._hydrateFromLocalStorage();
  }

  connectedCallback() {
    this._buildShell();
    document.addEventListener("keydown", this._boundKeyDown);
    window.addEventListener("online", this._boundWindowOnline);
    window.addEventListener("offline", this._boundWindowOffline);
    this._ensureSubscribed();
    this._render();
  }

  disconnectedCallback() {
    document.removeEventListener("keydown", this._boundKeyDown);
    window.removeEventListener("online", this._boundWindowOnline);
    window.removeEventListener("offline", this._boundWindowOffline);
    this._cleanupSubscription();
    this._flushAllQtyTimers();
    this._cleanupDrag();
  }

  set hass(hass) {
    const prevConn = this._hass?.connection;
    this._hass = hass;
    if (hass?.connection && hass.connection !== prevConn) {
      this._ensureSubscribed();
    }
  }

  set narrow(value) {
    const next = Boolean(value);
    if (this._narrow !== next) {
      this._narrow = next;
      this._renderHeader();
    }
  }

  set panel(value) {
    this._panel = value;
    this._renderHeader();
    if (this._view === "settings") {
      this._renderSettingsView();
    }
  }

  // ------------------------------------------------------------------
  // Offline Cache & Queue Persistence
  // ------------------------------------------------------------------

  _hydrateFromLocalStorage() {
    try {
      const rawQueue = localStorage.getItem(QUEUE_STORAGE_KEY);
      if (rawQueue) {
        const parsed = JSON.parse(rawQueue);
        if (Array.isArray(parsed)) {
          this._offlineQueue = parsed;
        }
      }
    } catch (_) {
      this._offlineQueue = [];
    }

    try {
      const rawCache = localStorage.getItem(CACHE_STORAGE_KEY);
      if (rawCache) {
        const parsed = JSON.parse(rawCache);
        if (parsed && Array.isArray(parsed.shops) && Array.isArray(parsed.items)) {
          this._state = parsed;
          this._loaded = true;
          if (!this._dropdownShopId && parsed.shops.length > 0) {
            this._dropdownShopId = parsed.shops[0].id;
          }
        }
      }
    } catch (_) {
      // Ignore corrupt cache
    }
  }

  _persistCache() {
    try {
      localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(this._state));
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  _persistQueue() {
    try {
      localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(this._offlineQueue));
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  _isConnectionLikelyOnline() {
    if (navigator.onLine === false) return false;
    const conn = this._hass?.connection;
    if (!conn) return false;
    if (typeof conn.connected === "boolean" && !conn.connected) return false;
    return this._isOnline;
  }

  _isNetworkError(err) {
    const code = String(err?.code || "").toLowerCase();
    if (
      code === "connection_lost" ||
      code === "timeout" ||
      code === "not_connected"
    ) {
      return true;
    }
    if (code === "invalid_input" || code === "unauthorized" || code === "not_loaded") {
      return false;
    }
    const msg = String(err?.message || "").toLowerCase();
    return (
      navigator.onLine === false ||
      this._hass?.connection?.connected === false ||
      msg.includes("offline") ||
      msg.includes("connection") ||
      msg.includes("timeout") ||
      msg.includes("network") ||
      msg.includes("websocket") ||
      msg.includes("closed")
    );
  }

  // ------------------------------------------------------------------
  // WebSocket Subscription, Offline Fallback & Sync Replay
  // ------------------------------------------------------------------

  async _ensureSubscribed() {
    const conn = this._hass?.connection;
    if (!conn || conn === this._subscribedConn) {
      return;
    }
    this._cleanupSubscription();
    this._subscribedConn = conn;
    this._isOnline =
      navigator.onLine !== false &&
      (typeof conn.connected === "boolean" ? conn.connected : true);

    if (typeof conn.addEventListener === "function") {
      const onReady = () => {
        this._isOnline = true;
        this._renderStatusBanner();
        if (this._view === "settings") this._renderSettingsView();
        this._flushOfflineQueue();
      };
      const onDisconnected = () => {
        this._isOnline = false;
        this._renderStatusBanner();
        if (this._view === "settings") this._renderSettingsView();
      };
      conn.addEventListener("ready", onReady);
      conn.addEventListener("disconnected", onDisconnected);
      this._connListeners = { conn, onReady, onDisconnected };
    }

    this._renderStatusBanner();

    try {
      this._unsub = await conn.subscribeMessage(
        (snapshot) => {
          this._isOnline = true;
          this._applyServerState(snapshot);
        },
        { type: `${DOMAIN}/subscribe` }
      );
      if (this._isConnectionLikelyOnline() && this._offlineQueue.length > 0) {
        this._flushOfflineQueue();
      }
    } catch (err) {
      if (this._isNetworkError(err)) {
        this._isOnline = false;
        this._renderStatusBanner();
        return;
      }
      this._subscribedConn = null;
      this._setError(err?.message || "Failed to connect to MC Shopping Lists.");
      try {
        const snapshot = await this._hass.callWS({ type: `${DOMAIN}/get_state` });
        this._isOnline = true;
        this._applyServerState(snapshot);
      } catch (_) {
        // Keep cached state visible if available
      }
    }
  }

  _cleanupSubscription() {
    if (this._connListeners) {
      const { conn, onReady, onDisconnected } = this._connListeners;
      if (typeof conn.removeEventListener === "function") {
        conn.removeEventListener("ready", onReady);
        conn.removeEventListener("disconnected", onDisconnected);
      }
      this._connListeners = null;
    }
    if (typeof this._unsub === "function") {
      try {
        this._unsub();
      } catch (_) {
        // Ignore teardown errors
      }
    }
    this._unsub = null;
    this._subscribedConn = null;
  }

  async _callWS(payload) {
    this._clearError();

    // If offline or already holding queued operations, queue in order so changes stay atomic.
    if (!this._isConnectionLikelyOnline() || this._offlineQueue.length > 0 || this._isSyncing) {
      return this._enqueueAndApplyLocally(payload);
    }

    try {
      const res = await this._hass.callWS(payload);
      this._isOnline = true;
      if (res && res.state) {
        this._applyServerState(res.state);
      }
      return res;
    } catch (err) {
      if (this._isNetworkError(err)) {
        this._isOnline = false;
        return this._enqueueAndApplyLocally(payload);
      }
      this._setError(err?.message || "Operation failed");
      return null;
    }
  }

  _enqueueAndApplyLocally(payload) {
    const needsTempShopId = payload.type === `${DOMAIN}/add_shop`;
    const needsTempItemId = payload.type === `${DOMAIN}/add_item`;
    const tempId = needsTempShopId
      ? `offline_shop_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`
      : needsTempItemId
        ? `offline_item_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`
        : null;

    let result;
    try {
      result = applyOfflineOp(this._state, payload, tempId);
    } catch (err) {
      this._setError(err?.message || "Operation failed");
      return null;
    }

    const op = {
      id: `op_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`,
      payload: { ...payload },
      tempId: needsTempShopId || needsTempItemId ? result.createdId : null,
    };

    this._offlineQueue.push(op);
    this._persistQueue();
    this._applyState(result.state);
    this._persistCache();

    // If connection actually came back online while queueing, flush immediately.
    if (this._isConnectionLikelyOnline() && !this._isSyncing) {
      this._flushOfflineQueue();
    }

    return {
      offline: true,
      state: result.state,
      ...(needsTempShopId ? { shop: { id: result.createdId, name: payload.name.trim() } } : {}),
      ...(needsTempItemId ? { item: { id: result.createdId, name: payload.name.trim() } } : {}),
    };
  }

  async _flushOfflineQueue() {
    if (
      this._isSyncing ||
      this._offlineQueue.length === 0 ||
      !this._hass ||
      !this._isConnectionLikelyOnline()
    ) {
      return;
    }

    this._isSyncing = true;
    this._renderStatusBanner();

    const idMap = new Map();
    let latestServerState = null;

    try {
      while (this._offlineQueue.length > 0) {
        const op = this._offlineQueue[0];
        const resolvedPayload = resolveOpIds(op.payload, idMap);

        try {
          const res = await this._hass.callWS(resolvedPayload);
          if (res?.state) {
            latestServerState = res.state;
          }

          const serverCreatedId = res?.shop?.id || res?.item?.id || null;
          if (op.tempId && serverCreatedId && serverCreatedId !== op.tempId) {
            idMap.set(op.tempId, serverCreatedId);

            // Rewrite active UI selection if user is currently viewing an offline-created shop.
            if (this._selectedShopId === op.tempId) {
              this._selectedShopId = serverCreatedId;
            }
            if (this._dropdownShopId === op.tempId) {
              this._dropdownShopId = serverCreatedId;
            }

            // Persist remapped IDs into remaining queued ops in case connection drops mid-sync.
            for (let i = 1; i < this._offlineQueue.length; i++) {
              this._offlineQueue[i].payload = resolveOpIds(
                this._offlineQueue[i].payload,
                idMap
              );
            }
          }

          this._offlineQueue.shift();
          this._persistQueue();
          this._renderStatusBanner();
        } catch (err) {
          if (this._isNetworkError(err)) {
            this._isOnline = false;
            break;
          }
          // Permanent validation/conflict error (e.g. item/shop deleted remotely): drop stale op and continue.
          this._offlineQueue.shift();
          this._persistQueue();
        }
      }

      if (this._offlineQueue.length === 0) {
        if (latestServerState) {
          this._applyServerState(latestServerState);
        } else if (this._isConnectionLikelyOnline()) {
          try {
            const snapshot = await this._hass.callWS({ type: `${DOMAIN}/get_state` });
            this._applyServerState(snapshot);
          } catch (_) {
            // Keep existing state
          }
        }
      }
    } finally {
      this._isSyncing = false;
      this._renderStatusBanner();
      if (this._view === "settings") {
        this._renderSettingsView();
      }
    }
  }

  _applyServerState(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.shops) || !Array.isArray(snapshot.items)) {
      return;
    }
    this._serverState = snapshot;

    if (this._offlineQueue.length > 0) {
      const rebased = replayOfflineQueueLocally(snapshot, this._offlineQueue);
      this._applyState(rebased);
      this._persistCache();
      if (this._isConnectionLikelyOnline() && !this._isSyncing) {
        this._flushOfflineQueue();
      }
      return;
    }

    this._applyState(snapshot);
    this._persistCache();
  }

  _applyState(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.shops) || !Array.isArray(snapshot.items)) {
      return;
    }
    this._state = snapshot;
    this._loaded = true;

    // Keep dropdown selection valid
    if (
      this._dropdownShopId &&
      !this._state.shops.some((s) => s.id === this._dropdownShopId)
    ) {
      this._dropdownShopId = "";
    }
    if (!this._dropdownShopId && this._state.shops.length > 0) {
      this._dropdownShopId = this._state.shops[0].id;
    }

    // If the currently open shop was deleted on another device, return home
    if (
      this._view === "shop" &&
      !this._state.shops.some((s) => s.id === this._selectedShopId)
    ) {
      this._view = "home";
      this._selectedShopId = null;
      this._filterText = "";
      this._addQtyText = "";
    }

    // Avoid tearing down DOM mid-drag; render once drop finishes
    if (!this._dragState) {
      this._render();
    }
  }

  _setError(msg) {
    this._errorMessage = msg;
    this._renderError();
  }

  _clearError() {
    if (this._errorMessage) {
      this._errorMessage = "";
      this._renderError();
    }
  }

  _getCurrentShop() {
    return this._state.shops.find((s) => s.id === this._selectedShopId) || null;
  }

  _getAppTitle() {
    return this._panel?.config?.title || "Shopping Lists";
  }

  // ------------------------------------------------------------------
  // Shell Construction (keeps stable containers for smooth mobile UX)
  // ------------------------------------------------------------------

  _buildShell() {
    if (this._shellBuilt) return;
    this._shellBuilt = true;

    this.shadowRoot.innerHTML = `
      <style>${STYLES}</style>
      <div class="app-shell">
        <header class="app-header" id="app-header"></header>
        <main class="main-content">
          <div id="status-slot" class="hidden"></div>
          <div id="error-slot" class="hidden"></div>
          <div id="add-bar-slot" class="add-bar-wrap hidden">
            <form class="card add-bar" id="add-item-form" autocomplete="off">
              <input
                type="text"
                id="add-item-name"
                class="field-input add-name-input"
                maxlength="200"
                placeholder="Add or find item..."
                aria-label="Add or find item"
              />
              <input
                type="text"
                id="add-item-qty"
                class="field-input add-qty-input"
                maxlength="100"
                placeholder="Qty"
                aria-label="Optional quantity"
              />
              <button type="submit" class="btn btn-primary add-submit-btn" aria-label="Add item">
                ${ICONS.plus}
                <span>Add</span>
              </button>
            </form>
          </div>
          <div id="view-slot"></div>
        </main>
        <div id="modal-slot"></div>
      </div>
    `;

    this._headerEl = this.shadowRoot.getElementById("app-header");
    this._statusEl = this.shadowRoot.getElementById("status-slot");
    this._errorEl = this.shadowRoot.getElementById("error-slot");
    this._addBarSlot = this.shadowRoot.getElementById("add-bar-slot");
    this._addForm = this.shadowRoot.getElementById("add-item-form");
    this._addNameInput = this.shadowRoot.getElementById("add-item-name");
    this._addQtyInput = this.shadowRoot.getElementById("add-item-qty");
    this._addSubmitBtn = this._addForm.querySelector(".add-submit-btn");
    this._viewSlot = this.shadowRoot.getElementById("view-slot");
    this._modalSlot = this.shadowRoot.getElementById("modal-slot");

    this._addNameInput.addEventListener("input", (e) => {
      this._filterText = e.target.value;
      if (this._view === "shop") {
        this._renderShopBody();
      }
    });

    this._addQtyInput.addEventListener("input", (e) => {
      this._addQtyText = e.target.value;
    });

    // Prevent clicking/tapping the Add button from stealing focus out of the input.
    this._addSubmitBtn?.addEventListener("mousedown", (e) => {
      e.preventDefault();
    });

    // Handle Enter directly on both inputs so mobile keyboards do not dismiss/blur on submit.
    const onAddEnter = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this._handleAddItem();
      }
    };
    this._addNameInput.addEventListener("keydown", onAddEnter);
    this._addQtyInput.addEventListener("keydown", onAddEnter);

    this._addForm.addEventListener("submit", (e) => {
      e.preventDefault();
      this._handleAddItem();
    });
  }

  // ------------------------------------------------------------------
  // Navigation
  // ------------------------------------------------------------------

  _openHome() {
    this._flushAllQtyTimers();
    this._view = "home";
    this._selectedShopId = null;
    this._filterText = "";
    this._addQtyText = "";
    this._editingShopId = null;
    this._clearError();
    this._render();
  }

  _openShop(shopId) {
    this._flushAllQtyTimers();
    this._view = "shop";
    this._selectedShopId = shopId;
    this._filterText = "";
    this._addQtyText = "";
    if (this._addNameInput) this._addNameInput.value = "";
    if (this._addQtyInput) this._addQtyInput.value = "";
    this._clearError();
    this._render();
  }

  _openSettings() {
    this._flushAllQtyTimers();
    this._view = "settings";
    this._editingShopId = null;
    this._clearError();
    this._render();
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------

  _render() {
    if (!this._shellBuilt) return;
    this._renderHeader();
    this._renderStatusBanner();
    this._renderError();
    this._renderModal();

    if (!this._loaded) {
      this._addBarSlot.classList.add("hidden");
      this._viewSlot.innerHTML = `<div class="card empty-state">${
        this._isConnectionLikelyOnline()
          ? "Loading shopping lists..."
          : "Offline — connect to Home Assistant once to download your shopping lists."
      }</div>`;
      return;
    }

    if (this._view === "home") {
      this._addBarSlot.classList.add("hidden");
      this._renderHomeView();
    } else if (this._view === "settings") {
      this._addBarSlot.classList.add("hidden");
      this._renderSettingsView();
    } else if (this._view === "shop") {
      this._addBarSlot.classList.remove("hidden");
      this._renderShopBody();
    }
  }

  _renderHeader() {
    if (!this._headerEl) return;

    let leftBtn = "";
    let title = this._getAppTitle();
    let subtitle = "";
    let rightBtn = "";

    if (this._view === "home") {
      if (this._narrow) {
        leftBtn = `<button class="icon-btn" id="ha-menu-btn" aria-label="Open Home Assistant menu">${ICONS.menu}</button>`;
      }
      rightBtn = `<button class="icon-btn" id="open-settings-btn" aria-label="Settings">${ICONS.settings}</button>`;
    } else if (this._view === "settings") {
      leftBtn = `<button class="icon-btn" id="back-btn" aria-label="Back to main menu">${ICONS.back}</button>`;
      title = "Settings";
      subtitle = "Manage shops";
    } else if (this._view === "shop") {
      const shop = this._getCurrentShop();
      leftBtn = `<button class="icon-btn" id="back-btn" aria-label="Back to main menu">${ICONS.back}</button>`;
      title = shop ? shop.name : "Shopping List";
      if (shop) {
        const count = shop.active_items.length;
        subtitle = count === 1 ? "1 active item" : `${count} active items`;
      }
    }

    this._headerEl.innerHTML = `
      ${leftBtn}
      <div class="header-title-wrap">
        <h1 class="header-title">${this._escapeHtml(title)}</h1>
        ${subtitle ? `<div class="header-subtitle">${this._escapeHtml(subtitle)}</div>` : ""}
      </div>
      ${rightBtn}
    `;

    const menuBtn = this._headerEl.querySelector("#ha-menu-btn");
    if (menuBtn) {
      menuBtn.addEventListener("click", () => {
        this.dispatchEvent(
          new CustomEvent("hass-toggle-menu", { bubbles: true, composed: true })
        );
      });
    }

    const backBtn = this._headerEl.querySelector("#back-btn");
    if (backBtn) {
      backBtn.addEventListener("click", () => this._openHome());
    }

    const settingsBtn = this._headerEl.querySelector("#open-settings-btn");
    if (settingsBtn) {
      settingsBtn.addEventListener("click", () => this._openSettings());
    }
  }

  _renderStatusBanner() {
    if (!this._statusEl) return;
    const pending = this._offlineQueue.length;
    const online = this._isConnectionLikelyOnline();

    if (this._isSyncing) {
      this._statusEl.className = "status-banner syncing";
      this._statusEl.innerHTML = `
        <span class="status-banner-left">
          ${ICONS.sync}
          <span>Syncing ${pending} ${pending === 1 ? "change" : "changes"} with Home Assistant...</span>
        </span>
      `;
      return;
    }

    if (!online || pending > 0) {
      const label =
        pending > 0
          ? `${online ? "Pending sync" : "Offline"} · ${pending} ${pending === 1 ? "change" : "changes"} waiting to sync`
          : "Offline · Using saved shopping lists";
      this._statusEl.className = "status-banner offline";
      this._statusEl.innerHTML = `
        <span class="status-banner-left">
          ${ICONS.offline}
          <span>${this._escapeHtml(label)}</span>
        </span>
        <button type="button" class="status-action-btn" id="status-retry-btn">
          ${online ? "Sync now" : "Retry"}
        </button>
      `;
      this._statusEl
        .querySelector("#status-retry-btn")
        ?.addEventListener("click", () => {
          this._panel?.config?.onReconnectNow?.();
          if (this._isConnectionLikelyOnline()) {
            this._flushOfflineQueue();
          }
        });
      return;
    }

    this._statusEl.className = "hidden";
    this._statusEl.innerHTML = "";
  }

  _renderError() {
    if (!this._errorEl) return;
    if (!this._errorMessage) {
      this._errorEl.className = "hidden";
      this._errorEl.innerHTML = "";
      return;
    }
    this._errorEl.className = "error-banner";
    this._errorEl.innerHTML = `
      <span>${this._escapeHtml(this._errorMessage)}</span>
      <button type="button" id="dismiss-err" aria-label="Dismiss error">${ICONS.close}</button>
    `;
    this._errorEl
      .querySelector("#dismiss-err")
      ?.addEventListener("click", () => this._clearError());
  }

  _renderHomeView() {
    const activeShops = this._state.shops.filter((s) => s.active_count > 0);
    const allShops = this._state.shops;

    const activeSectionHtml =
      activeShops.length > 0
        ? activeShops
            .map(
              (shop) => `
              <button type="button" class="active-shop-row" data-open-shop="${this._escapeAttr(shop.id)}">
                <span class="shop-avatar">${ICONS.cart}</span>
                <span class="shop-row-name">${this._escapeHtml(shop.name)}</span>
                <span class="count-pill">${shop.active_count} ${shop.active_count === 1 ? "item" : "items"}</span>
                <span class="chevron">${ICONS.chevronRight}</span>
              </button>
            `
            )
            .join("")
        : `<div class="empty-state">No active shopping lists yet.<br/>Pick a shop below to start shopping.</div>`;

    const startSectionHtml =
      allShops.length > 0
        ? `
          <div class="card card-pad">
            <div class="start-form">
              <select id="shop-dropdown" class="field-select" aria-label="Select a shop">
                ${allShops
                  .map(
                    (shop) => `
                    <option value="${this._escapeAttr(shop.id)}" ${shop.id === this._dropdownShopId ? "selected" : ""}>
                      ${this._escapeHtml(shop.name)}${shop.active_count > 0 ? ` (${shop.active_count} active)` : ""}
                    </option>
                  `
                  )
                  .join("")}
              </select>
              <button type="button" id="start-list-btn" class="btn btn-primary">
                ${ICONS.cart}
                <span>Start Shopping List</span>
              </button>
            </div>
          </div>
        `
        : `
          <div class="card card-pad">
            <div class="empty-state" style="padding: 8px 4px 16px;">
              You haven't added any shops yet. Add your favourite shops in Settings to get started.
            </div>
            <button type="button" id="empty-open-settings-btn" class="btn btn-primary" style="width: 100%;">
              ${ICONS.settings}
              <span>Add Shops in Settings</span>
            </button>
          </div>
        `;

    this._viewSlot.innerHTML = `
      <section>
        <div class="section-label">
          <span>Active Shopping Lists</span>
          <span>${activeShops.length}</span>
        </div>
        <div class="card">${activeSectionHtml}</div>
      </section>
      <section style="margin-top: 16px;">
        <div class="section-label"><span>Start a Shopping List</span></div>
        ${startSectionHtml}
      </section>
    `;

    this._viewSlot.querySelectorAll("[data-open-shop]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this._openShop(btn.getAttribute("data-open-shop"));
      });
    });

    const dropdown = this._viewSlot.querySelector("#shop-dropdown");
    if (dropdown) {
      dropdown.addEventListener("change", (e) => {
        this._dropdownShopId = e.target.value;
      });
    }

    const startBtn = this._viewSlot.querySelector("#start-list-btn");
    if (startBtn) {
      startBtn.addEventListener("click", () => {
        const targetId = dropdown?.value || this._dropdownShopId;
        if (targetId) {
          this._openShop(targetId);
        }
      });
    }

    const emptySettingsBtn = this._viewSlot.querySelector("#empty-open-settings-btn");
    if (emptySettingsBtn) {
      emptySettingsBtn.addEventListener("click", () => this._openSettings());
    }
  }

  _renderSettingsView() {
    const shops = this._state.shops;

    const shopsListHtml =
      shops.length > 0
        ? shops
            .map((shop) => {
              if (this._editingShopId === shop.id) {
                return `
                  <div class="settings-shop-row">
                    <input
                      type="text"
                      class="field-input"
                      id="rename-shop-input"
                      maxlength="100"
                      style="flex:1; height: 40px;"
                      value="${this._escapeAttr(this._editingShopName)}"
                      aria-label="New shop name"
                    />
                    <button type="button" class="icon-btn surface" id="save-rename-btn" aria-label="Save rename" style="color: var(--primary-color, #03a9f4);">
                      ${ICONS.check}
                    </button>
                    <button type="button" class="icon-btn surface" id="cancel-rename-btn" aria-label="Cancel rename">
                      ${ICONS.close}
                    </button>
                  </div>
                `;
              }
              const meta =
                shop.active_count === 0
                  ? "No active items"
                  : shop.active_count === 1
                    ? "1 active item"
                    : `${shop.active_count} active items`;
              return `
                <div class="settings-shop-row">
                  <span class="shop-avatar">${ICONS.store}</span>
                  <div class="settings-shop-info">
                    <div class="settings-shop-name">${this._escapeHtml(shop.name)}</div>
                    <div class="settings-shop-meta">${meta}</div>
                  </div>
                  <button type="button" class="icon-btn surface" data-rename-shop="${this._escapeAttr(shop.id)}" aria-label="Rename ${this._escapeAttr(shop.name)}">
                    ${ICONS.edit}
                  </button>
                  <button type="button" class="icon-btn danger" data-delete-shop="${this._escapeAttr(shop.id)}" aria-label="Delete ${this._escapeAttr(shop.name)}">
                    ${ICONS.trash}
                  </button>
                </div>
              `;
            })
            .join("")
        : `<div class="empty-state">No shops added yet. Add your first shop above.</div>`;

    this._viewSlot.innerHTML = `
      <section>
        <div class="section-label"><span>Add New Shop</span></div>
        <form class="card card-pad settings-add-row" id="add-shop-form" autocomplete="off">
          <input
            type="text"
            id="new-shop-name"
            class="field-input"
            maxlength="100"
            style="flex:1; min-width: 0;"
            placeholder="Shop name (e.g. Tesco, Aldi)"
            aria-label="New shop name"
          />
          <button type="submit" class="btn btn-primary" style="flex-shrink:0;">
            ${ICONS.plus}
            <span>Add</span>
          </button>
        </form>
      </section>
      <section style="margin-top: 16px;">
        <div class="section-label">
          <span>Existing Shops</span>
          <span>${shops.length}</span>
        </div>
        <div class="card">${shopsListHtml}</div>
      </section>
      ${
        this._panel?.config?.standalone
          ? `
            <section style="margin-top: 16px;">
              <div class="section-label"><span>Offline Sync &amp; Account</span></div>
              <div class="card card-pad offline-info-card">
                <div>
                  Status: <strong>${
                    this._isConnectionLikelyOnline()
                      ? this._offlineQueue.length > 0
                        ? `Connected (${this._offlineQueue.length} pending)`
                        : "Connected to Home Assistant"
                      : `Offline (${this._offlineQueue.length} queued)`
                  }</strong>
                </div>
                <div class="offline-info-actions">
                  <button type="button" class="btn btn-primary" id="pwa-sync-now-btn">
                    ${ICONS.sync}
                    <span>Sync Now</span>
                  </button>
                  <button type="button" class="btn btn-secondary" id="pwa-signout-btn">
                    <span>Sign Out</span>
                  </button>
                </div>
              </div>
            </section>
          `
          : `
            <section style="margin-top: 16px;">
              <div class="section-label"><span>Offline Mobile App</span></div>
              <div class="card card-pad offline-info-card">
                <div>
                  Install the standalone offline app on your phone's Home Screen to use your shopping lists in shops with no mobile signal. Any changes sync back automatically once signal returns.
                </div>
                <button type="button" class="btn btn-primary" id="open-offline-pwa-btn">
                  ${ICONS.phone}
                  <span>Open Installable Offline App</span>
                </button>
              </div>
            </section>
          `
      }
      <div class="hint-footer">
        MC Shopping Lists${this._panel?.config?.version ? ` v${this._escapeHtml(this._panel.config.version)}` : ""}
      </div>
    `;

    const addShopForm = this._viewSlot.querySelector("#add-shop-form");
    const newShopInput = this._viewSlot.querySelector("#new-shop-name");
    addShopForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = newShopInput.value.trim();
      if (!name) return;
      const res = await this._callWS({ type: `${DOMAIN}/add_shop`, name });
      if (res) {
        newShopInput.value = "";
      }
    });

    this._viewSlot.querySelectorAll("[data-rename-shop]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const shopId = btn.getAttribute("data-rename-shop");
        const shop = this._state.shops.find((s) => s.id === shopId);
        if (!shop) return;
        this._editingShopId = shopId;
        this._editingShopName = shop.name;
        this._renderSettingsView();
        const input = this._viewSlot.querySelector("#rename-shop-input");
        input?.focus();
        input?.select();
      });
    });

    const renameInput = this._viewSlot.querySelector("#rename-shop-input");
    const saveRenameBtn = this._viewSlot.querySelector("#save-rename-btn");
    const cancelRenameBtn = this._viewSlot.querySelector("#cancel-rename-btn");

    const commitRename = async () => {
      if (!this._editingShopId || !renameInput) return;
      const nextName = renameInput.value.trim();
      if (!nextName) return;
      const res = await this._callWS({
        type: `${DOMAIN}/rename_shop`,
        shop_id: this._editingShopId,
        name: nextName,
      });
      if (res) {
        this._editingShopId = null;
        this._editingShopName = "";
        this._renderSettingsView();
      }
    };

    renameInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitRename();
      } else if (e.key === "Escape") {
        this._editingShopId = null;
        this._renderSettingsView();
      }
    });
    saveRenameBtn?.addEventListener("click", commitRename);
    cancelRenameBtn?.addEventListener("click", () => {
      this._editingShopId = null;
      this._renderSettingsView();
    });

    this._viewSlot.querySelectorAll("[data-delete-shop]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const shopId = btn.getAttribute("data-delete-shop");
        const shop = this._state.shops.find((s) => s.id === shopId);
        if (!shop) return;
        this._openModal({
          title: `Delete "${shop.name}"?`,
          message: `Remove "${shop.name}" and its saved item order? Items will remain in your database for other shops.`,
          confirmLabel: "Delete Shop",
          onConfirm: async () => {
            await this._callWS({ type: `${DOMAIN}/delete_shop`, shop_id: shopId });
          },
        });
      });
    });

    this._viewSlot
      .querySelector("#open-offline-pwa-btn")
      ?.addEventListener("click", () => {
        window.open("/mc_shopping_lists_static/offline.html", "_blank", "noopener");
      });

    this._viewSlot
      .querySelector("#pwa-sync-now-btn")
      ?.addEventListener("click", async () => {
        this._panel?.config?.onReconnectNow?.();
        if (this._isConnectionLikelyOnline()) {
          await this._flushOfflineQueue();
          if (this._offlineQueue.length === 0) {
            try {
              const snapshot = await this._hass.callWS({ type: `${DOMAIN}/get_state` });
              this._applyServerState(snapshot);
            } catch (_) {
              // Status banner reflects offline state
            }
          }
        }
      });

    this._viewSlot
      .querySelector("#pwa-signout-btn")
      ?.addEventListener("click", () => {
        const pending = this._offlineQueue.length;
        const msg =
          pending > 0
            ? `You still have ${pending} unsynced offline ${pending === 1 ? "change" : "changes"}. Signing out now will sign out your Home Assistant session on this device.`
            : "Sign out of Home Assistant on this offline app? You can sign back in anytime when online.";
        this._openModal({
          title: "Sign out?",
          message: msg,
          confirmLabel: "Sign Out",
          onConfirm: async () => {
            await this._panel?.config?.onSignOut?.();
          },
        });
      });
  }

  _renderShopBody() {
    const shop = this._getCurrentShop();
    if (!shop) return;

    // Preserve active quantity input focus/cursor across live WebSocket updates
    const focusedEl = this.shadowRoot.activeElement;
    let focusedQtyId = null;
    let focusedSelection = null;
    if (focusedEl && focusedEl.classList?.contains("qty-input")) {
      focusedQtyId = focusedEl.getAttribute("data-qty-item-id");
      focusedSelection = [focusedEl.selectionStart, focusedEl.selectionEnd];
    }

    const activeItems = shop.active_items || [];
    const activeIds = new Set(activeItems.map((i) => i.id));
    const filter = this._filterText.trim().toLowerCase();

    // All database items not currently active on this shop's list, A-Z, filtered live
    const crossedItems = this._state.items
      .filter((item) => !activeIds.has(item.id))
      .filter((item) => !filter || item.name.toLowerCase().includes(filter))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

    const activeListHtml =
      activeItems.length > 0
        ? `<div class="items-list" id="active-items-list">
            ${activeItems
              .map((item, idx) => {
                const pendingKey = `${shop.id}:${item.id}`;
                const qtyValue = this._pendingQty.has(pendingKey)
                  ? this._pendingQty.get(pendingKey)
                  : item.quantity || "";
                return `
                  <div class="item-row active-row" data-item-id="${this._escapeAttr(item.id)}" data-index="${idx}">
                    <span class="drag-handle" data-drag-handle="true" aria-label="Drag to reorder ${this._escapeAttr(item.name)}" title="Drag to reorder">
                      ${ICONS.drag}
                    </span>
                    <div class="item-hit-area" data-toggle-active="${this._escapeAttr(item.id)}" data-item-name="${this._escapeAttr(item.name)}" role="button" tabindex="0">
                      <span class="check-circle"></span>
                      <span class="item-name">${this._escapeHtml(item.name)}</span>
                    </div>
                    <input
                      type="text"
                      class="qty-input"
                      data-qty-item-id="${this._escapeAttr(item.id)}"
                      maxlength="100"
                      value="${this._escapeAttr(qtyValue)}"
                      placeholder="Qty"
                      aria-label="Quantity for ${this._escapeAttr(item.name)}"
                    />
                  </div>
                `;
              })
              .join("")}
          </div>`
        : `<div class="empty-state">No active items in ${this._escapeHtml(shop.name)}.<br/>Add an item above or tap a crossed-off item below.</div>`;

    const crossedLabel = filter
      ? `Matching Crossed-Off Items`
      : `Crossed Off`;

    const crossedListHtml =
      crossedItems.length > 0
        ? `<div class="items-list" id="crossed-items-list">
            ${crossedItems
              .map(
                (item) => `
                <div class="item-row crossed-row" data-item-id="${this._escapeAttr(item.id)}">
                  <div class="item-hit-area" data-toggle-crossed="${this._escapeAttr(item.id)}" data-item-name="${this._escapeAttr(item.name)}" role="button" tabindex="0">
                    <span class="check-circle checked">${ICONS.check}</span>
                    <span class="item-name crossed">${this._escapeHtml(item.name)}</span>
                  </div>
                </div>
              `
              )
              .join("")}
          </div>`
        : `<div class="empty-state">${
            filter
              ? `No crossed-off items matching "${this._escapeHtml(this._filterText.trim())}". Press Add to create it.`
              : this._state.items.length === 0
                ? `Your item database is empty. Add your first item above!`
                : `All items from your database are currently active on this list.`
          }</div>`;

    this._viewSlot.innerHTML = `
      <section>
        <div class="section-label">
          <span>Active Items</span>
          <span>${activeItems.length}</span>
        </div>
        <div class="card">${activeListHtml}</div>
      </section>
      <section style="margin-top: 16px;">
        <div class="section-label">
          <span>${crossedLabel}</span>
          <span>${crossedItems.length}</span>
        </div>
        <div class="card">${crossedListHtml}</div>
      </section>
      <div class="hint-footer">
        Drag ⋮⋮ to remember item order for ${this._escapeHtml(shop.name)} · Hold any item to delete from all shops
      </div>
    `;

    this._wireShopInteractions(shop);

    // Restore focus if the user was typing into a quantity box during a live update
    if (focusedQtyId) {
      const restored = this._viewSlot.querySelector(
        `.qty-input[data-qty-item-id="${CSS.escape(focusedQtyId)}"]`
      );
      if (restored) {
        restored.focus();
        if (focusedSelection && focusedSelection[0] != null) {
          try {
            restored.setSelectionRange(focusedSelection[0], focusedSelection[1]);
          } catch (_) {
            // Ignore selection errors on unsupported input types
          }
        }
      }
    }
  }

  _wireShopInteractions(shop) {
    // 1. Quantity free-text inputs (debounced live sync, never triggers row click or long-press)
    this._viewSlot.querySelectorAll(".qty-input").forEach((input) => {
      const itemId = input.getAttribute("data-qty-item-id");
      const key = `${shop.id}:${itemId}`;

      input.addEventListener("pointerdown", (e) => e.stopPropagation());
      input.addEventListener("click", (e) => e.stopPropagation());

      input.addEventListener("input", (e) => {
        const val = e.target.value;
        this._pendingQty.set(key, val);
        if (this._qtyTimers.has(key)) {
          clearTimeout(this._qtyTimers.get(key));
        }
        this._qtyTimers.set(
          key,
          setTimeout(() => {
            this._commitQuantity(shop.id, itemId);
          }, QTY_DEBOUNCE_MS)
        );
      });

      input.addEventListener("blur", () => {
        if (this._qtyTimers.has(key) || this._pendingQty.has(key)) {
          this._commitQuantity(shop.id, itemId);
        }
      });

      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          input.blur();
        }
      });
    });

    // 2. Tap to cross off active items + Long-press to delete globally
    this._viewSlot.querySelectorAll("[data-toggle-active]").forEach((el) => {
      const itemId = el.getAttribute("data-toggle-active");
      const itemName = el.getAttribute("data-item-name");
      this._attachTapAndLongPress(
        el,
        async () => {
          this._clearQtyTimer(shop.id, itemId);
          await this._callWS({
            type: `${DOMAIN}/toggle_item`,
            shop_id: shop.id,
            item_id: itemId,
            active: false,
          });
        },
        () => this._confirmDeleteItemGlobally(itemId, itemName)
      );
    });

    // 3. Tap to reactivate crossed-off items + Long-press to delete globally
    this._viewSlot.querySelectorAll("[data-toggle-crossed]").forEach((el) => {
      const itemId = el.getAttribute("data-toggle-crossed");
      const itemName = el.getAttribute("data-item-name");
      this._attachTapAndLongPress(
        el,
        async () => {
          const hadFilter = Boolean(this._filterText.trim());
          const qtyToUse = this._addQtyText.trim();
          if (hadFilter || qtyToUse) {
            this._filterText = "";
            this._addQtyText = "";
            if (this._addNameInput) this._addNameInput.value = "";
            if (this._addQtyInput) this._addQtyInput.value = "";
            if (hadFilter) {
              this._focusAddInput();
            }
          }
          const res = await this._callWS({
            type: `${DOMAIN}/toggle_item`,
            shop_id: shop.id,
            item_id: itemId,
            active: true,
            quantity: qtyToUse,
          });
          if (res && hadFilter) {
            this._focusAddInput();
          }
        },
        () => this._confirmDeleteItemGlobally(itemId, itemName)
      );
    });

    // 4. Drag handles on active items (Pointer Events - works smoothly on iOS/Android/Desktop)
    this._viewSlot.querySelectorAll("[data-drag-handle]").forEach((handle) => {
      handle.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 && e.pointerType === "mouse") return;
        const row = handle.closest(".active-row");
        if (!row) return;
        e.preventDefault();
        e.stopPropagation();
        this._startDrag(e, shop, row);
      });
    });
  }

  // ------------------------------------------------------------------
  // Tap + Long-Press Gesture Handler (safe against scrolling & dragging)
  // ------------------------------------------------------------------

  _attachTapAndLongPress(element, onTap, onLongPress) {
    let pressTimer = null;
    let longPressed = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let pointerActive = false;

    const clearTimer = () => {
      if (pressTimer !== null) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
    };

    element.addEventListener("contextmenu", (e) => {
      e.preventDefault();
    });

    element.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      if (this._dragState) return;
      pointerActive = true;
      longPressed = false;
      moved = false;
      startX = e.clientX;
      startY = e.clientY;

      clearTimer();
      pressTimer = setTimeout(() => {
        pressTimer = null;
        if (!pointerActive || moved || this._dragState) return;
        longPressed = true;
        if (navigator.vibrate) {
          try {
            navigator.vibrate(25);
          } catch (_) {
            // Ignore unsupported vibration
          }
        }
        onLongPress();
      }, LONG_PRESS_MS);
    });

    element.addEventListener("pointermove", (e) => {
      if (!pointerActive) return;
      const dx = Math.abs(e.clientX - startX);
      const dy = Math.abs(e.clientY - startY);
      if (dx > MOVE_CANCEL_PX || dy > MOVE_CANCEL_PX) {
        moved = true;
        clearTimer();
      }
    });

    element.addEventListener("pointercancel", () => {
      pointerActive = false;
      clearTimer();
    });

    element.addEventListener("pointerup", () => {
      const wasActive = pointerActive;
      pointerActive = false;
      clearTimer();
      if (wasActive && !moved && !longPressed && !this._dragState) {
        onTap();
      }
    });

    // Keyboard accessibility
    element.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onTap();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        onLongPress();
      }
    });
  }

  // ------------------------------------------------------------------
  // Pointer-Based Vertical Drag-to-Reorder (Shop-Specific Position)
  // ------------------------------------------------------------------

  _startDrag(event, shop, row) {
    const listEl = this._viewSlot.querySelector("#active-items-list");
    if (!listEl) return;

    const itemId = row.getAttribute("data-item-id");
    const rows = Array.from(listEl.querySelectorAll(".active-row"));
    if (rows.length <= 1) return;

    const startIndex = rows.indexOf(row);
    const rect = row.getBoundingClientRect();

    // Create floating ghost clone
    const ghost = row.cloneNode(true);
    ghost.classList.add("drag-ghost");
    ghost.style.width = `${rect.width}px`;
    ghost.style.height = `${rect.height}px`;
    ghost.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
    this.shadowRoot.appendChild(ghost);

    row.classList.add("drag-placeholder");

    if (navigator.vibrate) {
      try {
        navigator.vibrate(12);
      } catch (_) {
        // Ignore
      }
    }

    const offsetY = event.clientY - rect.top;
    const leftX = rect.left;

    const onPointerMove = (moveEvent) => {
      if (!this._dragState) return;
      moveEvent.preventDefault();
      const y = moveEvent.clientY - offsetY;
      ghost.style.transform = `translate3d(${leftX}px, ${y}px, 0)`;

      // Determine insertion target among sibling rows
      const currentRows = Array.from(listEl.querySelectorAll(".active-row"));
      const pointerCenterY = moveEvent.clientY;
      let targetRow = null;
      for (const candidate of currentRows) {
        if (candidate === row) continue;
        const cRect = candidate.getBoundingClientRect();
        const midY = cRect.top + cRect.height / 2;
        if (pointerCenterY < midY) {
          targetRow = candidate;
          break;
        }
      }

      if (targetRow) {
        if (row.nextSibling !== targetRow) {
          listEl.insertBefore(row, targetRow);
        }
      } else if (listEl.lastElementChild !== row) {
        listEl.appendChild(row);
      }

      // Gentle edge auto-scroll when dragging near viewport top/bottom
      const edgeThreshold = 70;
      if (moveEvent.clientY < edgeThreshold) {
        window.scrollBy(0, -10);
      } else if (moveEvent.clientY > window.innerHeight - edgeThreshold) {
        window.scrollBy(0, 10);
      }
    };

    const finishDrag = async () => {
      if (!this._dragState) return;
      const finalRows = Array.from(listEl.querySelectorAll(".active-row"));
      const newIndex = finalRows.indexOf(row);
      const draggedItemId = this._dragState.itemId;
      const draggedShopId = this._dragState.shopId;
      const initialIndex = this._dragState.startIndex;

      this._cleanupDrag();

      if (newIndex !== -1 && newIndex !== initialIndex) {
        await this._callWS({
          type: `${DOMAIN}/reorder_item`,
          shop_id: draggedShopId,
          item_id: draggedItemId,
          new_index: newIndex,
        });
      } else {
        this._render();
      }
    };

    this._dragState = {
      shopId: shop.id,
      itemId,
      startIndex,
      row,
      ghost,
      onPointerMove,
      finishDrag,
    };

    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", finishDrag);
    window.addEventListener("pointercancel", finishDrag);
  }

  _cleanupDrag() {
    if (!this._dragState) return;
    const { row, ghost, onPointerMove, finishDrag } = this._dragState;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", finishDrag);
    window.removeEventListener("pointercancel", finishDrag);
    row?.classList.remove("drag-placeholder");
    ghost?.remove();
    this._dragState = null;
  }

  // ------------------------------------------------------------------
  // Item & Quantity Actions
  // ------------------------------------------------------------------

  _focusAddInput() {
    if (!this._addNameInput || this._view !== "shop") return;
    this._addNameInput.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      if (this._addNameInput && this._view === "shop") {
        this._addNameInput.focus({ preventScroll: true });
      }
    });
  }

  async _handleAddItem() {
    const shop = this._getCurrentShop();
    if (!shop) return;

    const name = this._addNameInput.value.trim();
    const quantity = this._addQtyInput.value.trim();

    // Focus synchronously inside the click/Enter gesture so desktop and mobile WebViews
    // move the cursor straight back to "Add or find item..." without dismissing the keyboard.
    this._focusAddInput();

    if (!name) return;

    // Clear inputs immediately before awaiting WebSocket so focus and typing stay seamless.
    this._filterText = "";
    this._addQtyText = "";
    this._addNameInput.value = "";
    this._addQtyInput.value = "";
    this._renderShopBody();
    this._focusAddInput();

    const res = await this._callWS({
      type: `${DOMAIN}/add_item`,
      shop_id: shop.id,
      name,
      quantity,
    });
    if (!res) {
      // Restore inputs only if the server rejected the request.
      this._filterText = name;
      this._addQtyText = quantity;
      this._addNameInput.value = name;
      this._addQtyInput.value = quantity;
      this._renderShopBody();
    }
    this._focusAddInput();
  }

  _clearQtyTimer(shopId, itemId) {
    const key = `${shopId}:${itemId}`;
    if (this._qtyTimers.has(key)) {
      clearTimeout(this._qtyTimers.get(key));
      this._qtyTimers.delete(key);
    }
    this._pendingQty.delete(key);
  }

  async _commitQuantity(shopId, itemId) {
    const key = `${shopId}:${itemId}`;
    if (this._qtyTimers.has(key)) {
      clearTimeout(this._qtyTimers.get(key));
      this._qtyTimers.delete(key);
    }
    if (!this._pendingQty.has(key)) return;
    const quantity = this._pendingQty.get(key);
    this._pendingQty.delete(key);

    // Ensure item is still active on this shop before sending
    const shop = this._state.shops.find((s) => s.id === shopId);
    if (!shop || !shop.active_items.some((i) => i.id === itemId)) return;

    await this._callWS({
      type: `${DOMAIN}/set_quantity`,
      shop_id: shopId,
      item_id: itemId,
      quantity,
    });
  }

  _flushAllQtyTimers() {
    for (const key of Array.from(this._pendingQty.keys())) {
      const [shopId, itemId] = key.split(":");
      this._commitQuantity(shopId, itemId);
    }
  }

  _confirmDeleteItemGlobally(itemId, itemName) {
    this._openModal({
      title: `Delete "${itemName}"?`,
      message: `Delete "${itemName}" from the database for all shops?`,
      confirmLabel: "Delete",
      onConfirm: async () => {
        await this._callWS({
          type: `${DOMAIN}/delete_item`,
          item_id: itemId,
        });
      },
    });
  }

  // ------------------------------------------------------------------
  // Modal Dialog
  // ------------------------------------------------------------------

  _openModal(config) {
    this._modal = config;
    this._modalOpenedAt = Date.now();
    this._renderModal();
  }

  _closeModal() {
    this._modal = null;
    this._renderModal();
  }

  _renderModal() {
    if (!this._modalSlot) return;
    if (!this._modal) {
      this._modalSlot.innerHTML = "";
      return;
    }
    const { title, message, confirmLabel, onConfirm } = this._modal;
    this._modalSlot.innerHTML = `
      <div class="modal-backdrop" id="modal-backdrop" role="dialog" aria-modal="true">
        <div class="modal-card">
          <h2 class="modal-title">${this._escapeHtml(title)}</h2>
          <p class="modal-message">${this._escapeHtml(message)}</p>
          <div class="modal-actions">
            <button type="button" class="btn btn-secondary" id="modal-cancel">Cancel</button>
            <button type="button" class="btn btn-danger" id="modal-confirm">${this._escapeHtml(confirmLabel || "Confirm")}</button>
          </div>
        </div>
      </div>
    `;

    const isGuardActive = () => Date.now() - (this._modalOpenedAt || 0) < 250;

    this._modalSlot
      .querySelector("#modal-backdrop")
      ?.addEventListener("click", (e) => {
        if (isGuardActive()) return;
        if (e.target.id === "modal-backdrop") {
          this._closeModal();
        }
      });

    this._modalSlot
      .querySelector("#modal-cancel")
      ?.addEventListener("click", () => {
        if (isGuardActive()) return;
        this._closeModal();
      });

    this._modalSlot
      .querySelector("#modal-confirm")
      ?.addEventListener("click", async () => {
        if (isGuardActive()) return;
        this._closeModal();
        await onConfirm();
      });
  }

  // ------------------------------------------------------------------
  // Escaping Helpers
  // ------------------------------------------------------------------

  _escapeHtml(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  _escapeAttr(str) {
    return this._escapeHtml(str);
  }
}

if (
  typeof customElements !== "undefined" &&
  !customElements.get("mc-shopping-lists-panel")
) {
  customElements.define("mc-shopping-lists-panel", MCShoppingListsPanel);
}
