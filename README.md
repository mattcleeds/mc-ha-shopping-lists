# MC Shopping Lists for Home Assistant

A mobile-first shopping list app for **Home Assistant** (designed primarily for the Home Assistant Companion mobile app, with full web browser support) that remembers the exact aisle/list position of every item **per shop**.

## Features

- **Per-Shop Remembered Item Ordering** — Drag items (`⋮⋮`) into the order you walk through each shop. Reordering updates **that shop only** and is remembered for future visits.
- **Shared Item Database** — Add an item once and reuse it across any shop.
  - Tap an **active item** to cross it off and move it to the bottom.
  - Tap a **crossed-off item** to snap it straight back to its remembered active position for the current shop (or the bottom of the active list if never used in that shop before).
  - **Hold (long-press)** any item without dragging to delete it from the database for **all shops** (with confirmation).
  - Live-filters crossed-off items alphabetically (A–Z) as you type in the Add box.
- **Free-Text Temporary Quantities** — Type any free-text quantity (`2x`, `500g`, `4 packs`, etc.) right on each active item. Quantities sync live across devices and survive restarts while the item is active, then are **cleared automatically when crossed off** (never remembered for future trips).
- **Shop Management** — Add, rename, and delete shops directly from the in-app **Settings** menu (starts clean and empty on first install).
- **Real-Time Multi-Device Sync** — Instant WebSocket synchronization across every phone, tablet, and browser connected to Home Assistant.
- **Offline-First Mobile App (PWA)** — Install the built-in standalone PWA onto your phone's Home Screen (works over Nabu Casa or any HTTPS Home Assistant URL). Open your lists instantly even with zero mobile signal / Airplane Mode; all changes (crossing off, re-adding, reordering, quantities, new items) queue locally and automatically sync back to Home Assistant once signal returns without overwriting concurrent edits from other devices.
- **Native Home Assistant To-do Entities** — Every shop automatically exposes a Home Assistant `todo` entity (for Assist voice commands like *"Add milk to Tesco"*, automations, and dashboard cards).
- **Native Home Assistant Theming** — Automatically matches your Home Assistant Light, Dark, or custom themes.

## Installation

### Home Assistant Marketplace / HACS (Recommended)

1. Open **Settings → Marketplace** (or **HACS** on earlier Home Assistant versions).
2. Add `https://github.com/mattcleeds/mc-ha-shopping-lists` as a custom repository (category: **Integration**), or install directly once listed in the default catalog.
3. Download **MC Shopping Lists** and restart Home Assistant.
4. Go to **Settings → Devices & Services → Add Integration** and search for **MC Shopping Lists**.
5. Optionally customize the sidebar title, icon, or admin-only access, then open **Shopping Lists** from the sidebar.

### Manual Installation

1. Copy `custom_components/mc_shopping_lists` into your Home Assistant `<config>/custom_components/` directory.
2. Restart Home Assistant.
3. Go to **Settings → Devices & Services → Add Integration** and add **MC Shopping Lists**.

## Usage

### Main Menu
- **Settings (`⚙️`)**: Add new shops, rename existing shops, or delete shops (deleting a shop keeps your items in the shared database).
- **Active Shopping Lists**: Displays every shop that currently has at least 1 active item. Tap any shop to jump right in.
- **Start a Shopping List**: Pick any existing shop from the dropdown and tap **Start Shopping List**.

### Inside a Shopping List
- **Add / Find Item**: Type an item name (and optional free-text quantity like `2x` or `500g`) and tap **Add**. As you type, matching crossed-off items filter live below for quick one-tap re-adding.
- **Cross Off**: Tap an active item to cross it off, clear its quantity, and move it to the bottom.
- **Re-add**: Tap any crossed-off item to move it back to its remembered active position for this shop (or the bottom of the active list if it has never been added to this shop before).
- **Reorder**: Drag the `⋮⋮` handle to update the item's position for **this shop only**.
- **Delete Globally**: Press and hold any item without dragging, then confirm to delete it from the item database for all shops.

### Offline Mode (For Shops With No Mobile Signal)
Requires accessing Home Assistant over **HTTPS** (e.g. **Home Assistant Cloud / Nabu Casa**, Cloudflare Tunnel, or reverse proxy with TLS):

1. Open **Shopping Lists → Settings (`⚙️`)** in Home Assistant on your phone and tap **Open Installable Offline App** (or visit `https://<your-ha-url>/mc_shopping_lists_static/offline.html` in Safari / Chrome).
2. Add it to your phone's Home Screen (**Share → Add to Home Screen** on iOS, or **Menu → Install app / Add to Home screen** on Android).
3. Launch **Shopping Lists** from your Home Screen and tap **Sign in with Home Assistant** once.
4. From then on, tapping the Home Screen icon opens your cached shopping lists instantly even with zero signal, queues every change locally, and syncs automatically as soon as your phone gets signal again.

## Submitting to the Home Assistant Marketplace Catalog

This repository is structured to pass `hacs/action` and `hassfest` validation out of the box:

1. Push this repository to GitHub (`mattcleeds/mc-ha-shopping-lists`) and ensure the repository is **Public** with GitHub **Issues** enabled and a repository description set.
2. Verify the `.github/workflows/validate.yaml` workflow passes cleanly on GitHub Actions (`HACS / Marketplace Validation`, `Hassfest Validation`, and `Unit Tests`).
3. Create a GitHub Release tagged `1.0.0` (matching `version` in `custom_components/mc_shopping_lists/manifest.json`).
4. Open a pull request adding `mattcleeds/mc-ha-shopping-lists` to [`hacs/default`](https://github.com/hacs/default) (which powers **Settings → Marketplace**).

## License

MIT — see [LICENSE](LICENSE).
