"""Pure data model and per-shop ordering engine for MC Shopping Lists."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any
import uuid

MAX_SHOP_NAME_LENGTH = 100
MAX_ITEM_NAME_LENGTH = 200
MAX_QUANTITY_LENGTH = 100


class ShoppingListError(ValueError):
    """Domain error raised for invalid shopping list operations."""


@dataclass
class ItemRecord:
    """Global item in the shared item database."""

    id: str
    name: str

    def to_dict(self) -> dict[str, str]:
        """Serialize item record."""
        return {"id": self.id, "name": self.name}


@dataclass
class ShopRecord:
    """Shop record holding its remembered per-shop item order and active list."""

    id: str
    name: str
    # Ordered list of item_ids remembered for this shop (aisle/visit order).
    item_order: list[str] = field(default_factory=list)
    # Currently active item_ids -> transient free-text quantity (never persisted on ItemRecord,
    # and cleared immediately when the item is crossed off).
    active_items: dict[str, str] = field(default_factory=dict)


class ShoppingListManager:
    """Manages shops, the shared item database, and per-shop item ordering.

    Note on transient quantities:
    Quantities are free-text strings (e.g. "2x", "500g", "4 packs") attached
    only to an active shopping list entry while shopping so they sync across
    devices and survive Home Assistant restarts during an active trip. Crossing
    an item off immediately deletes its quantity, and quantity is never stored
    on the item in the global database or remembered for future visits.
    """

    def __init__(self) -> None:
        self._items: dict[str, ItemRecord] = {}
        self._shops: dict[str, ShopRecord] = {}

    # ------------------------------------------------------------------
    # Serialization (quantity is stored only on currently active entries,
    # never on ItemRecord, and deleted immediately when crossed off)
    # ------------------------------------------------------------------

    def to_storage_dict(self) -> dict[str, Any]:
        """Serialize state for persistence."""
        return {
            "items": [
                {"id": item.id, "name": item.name}
                for item in self._items.values()
            ],
            "shops": [
                {
                    "id": shop.id,
                    "name": shop.name,
                    "item_order": list(shop.item_order),
                    "active_items": {
                        item_id: shop.active_items[item_id]
                        for item_id in shop.item_order
                        if item_id in shop.active_items
                    },
                }
                for shop in self._shops.values()
            ],
        }

    def load_storage_dict(self, data: dict[str, Any] | None) -> None:
        """Load persisted state into the manager."""
        self._items = {}
        self._shops = {}
        if not data:
            return

        for raw_item in data.get("items", []):
            item_id = str(raw_item.get("id", "")).strip()
            name = str(raw_item.get("name", "")).strip()[:MAX_ITEM_NAME_LENGTH]
            if item_id and name:
                self._items[item_id] = ItemRecord(id=item_id, name=name)

        for raw_shop in data.get("shops", []):
            shop_id = str(raw_shop.get("id", "")).strip()
            name = str(raw_shop.get("name", "")).strip()[:MAX_SHOP_NAME_LENGTH]
            if not shop_id or not name:
                continue

            # Deduplicate item_order and drop stale item references.
            seen: set[str] = set()
            item_order: list[str] = []
            for item_id in raw_shop.get("item_order", []):
                if item_id in self._items and item_id not in seen:
                    seen.add(item_id)
                    item_order.append(item_id)

            active_items: dict[str, str] = {}
            raw_active = raw_shop.get("active_items")
            if isinstance(raw_active, dict):
                for item_id, qty in raw_active.items():
                    if item_id in self._items:
                        if item_id not in seen:
                            seen.add(item_id)
                            item_order.append(item_id)
                        active_items[item_id] = (
                            str(qty).strip()[:MAX_QUANTITY_LENGTH]
                            if qty is not None
                            else ""
                        )
            else:
                for item_id in raw_shop.get("active_item_ids", []):
                    if item_id in self._items:
                        if item_id not in seen:
                            seen.add(item_id)
                            item_order.append(item_id)
                        active_items[item_id] = ""

            self._shops[shop_id] = ShopRecord(
                id=shop_id,
                name=name,
                item_order=item_order,
                active_items=active_items,
            )

    # ------------------------------------------------------------------
    # Read API / Frontend Snapshot
    # ------------------------------------------------------------------

    @property
    def shops(self) -> dict[str, ShopRecord]:
        """Return mapping of shop_id -> ShopRecord."""
        return self._shops

    @property
    def items(self) -> dict[str, ItemRecord]:
        """Return mapping of item_id -> ItemRecord."""
        return self._items

    def get_shop(self, shop_id: str) -> ShopRecord:
        """Return a shop by ID or raise ShoppingListError."""
        shop = self._shops.get(shop_id)
        if shop is None:
            raise ShoppingListError(f"Shop not found: {shop_id}")
        return shop

    def get_item(self, item_id: str) -> ItemRecord:
        """Return an item by ID or raise ShoppingListError."""
        item = self._items.get(item_id)
        if item is None:
            raise ShoppingListError(f"Item not found: {item_id}")
        return item

    def get_active_items_for_shop(self, shop_id: str) -> list[dict[str, str]]:
        """Return active items for a shop sorted by the shop's remembered order."""
        shop = self.get_shop(shop_id)
        result: list[dict[str, str]] = []
        for item_id in shop.item_order:
            if item_id in shop.active_items and item_id in self._items:
                item = self._items[item_id]
                result.append(
                    {
                        "id": item.id,
                        "name": item.name,
                        "quantity": shop.active_items[item_id],
                    }
                )
        return result

    def get_crossed_off_items_for_shop(self, shop_id: str) -> list[dict[str, Any]]:
        """Return all database items not currently active on this shop's list.

        Sorted alphabetically (case-insensitive) for fast lookup while shopping.
        """
        shop = self.get_shop(shop_id)
        known_in_shop = set(shop.item_order)
        crossed = [
            {
                "id": item.id,
                "name": item.name,
                "known_in_shop": item.id in known_in_shop,
            }
            for item in self._items.values()
            if item.id not in shop.active_items
        ]
        crossed.sort(key=lambda entry: entry["name"].casefold())
        return crossed

    def get_snapshot(self) -> dict[str, Any]:
        """Return full JSON-serializable state snapshot for the frontend UI."""
        shops_list: list[dict[str, Any]] = []
        for shop in sorted(self._shops.values(), key=lambda s: s.name.casefold()):
            active = self.get_active_items_for_shop(shop.id)
            shops_list.append(
                {
                    "id": shop.id,
                    "name": shop.name,
                    "active_count": len(active),
                    "active_items": active,
                    "item_order": list(shop.item_order),
                }
            )

        items_list = [
            item.to_dict()
            for item in sorted(self._items.values(), key=lambda i: i.name.casefold())
        ]
        return {
            "shops": shops_list,
            "items": items_list,
        }

    # ------------------------------------------------------------------
    # Shop Management
    # ------------------------------------------------------------------

    def add_shop(self, name: str) -> ShopRecord:
        """Create a new shop."""
        clean_name = name.strip()
        if not clean_name:
            raise ShoppingListError("Shop name cannot be empty")
        if len(clean_name) > MAX_SHOP_NAME_LENGTH:
            raise ShoppingListError(
                f"Shop name must be {MAX_SHOP_NAME_LENGTH} characters or fewer"
            )
        if any(s.name.casefold() == clean_name.casefold() for s in self._shops.values()):
            raise ShoppingListError(f"Shop '{clean_name}' already exists")

        shop = ShopRecord(id=uuid.uuid4().hex, name=clean_name)
        self._shops[shop.id] = shop
        return shop

    def rename_shop(self, shop_id: str, new_name: str) -> ShopRecord:
        """Rename an existing shop."""
        shop = self.get_shop(shop_id)
        clean_name = new_name.strip()
        if not clean_name:
            raise ShoppingListError("Shop name cannot be empty")
        if len(clean_name) > MAX_SHOP_NAME_LENGTH:
            raise ShoppingListError(
                f"Shop name must be {MAX_SHOP_NAME_LENGTH} characters or fewer"
            )
        if any(
            s.id != shop_id and s.name.casefold() == clean_name.casefold()
            for s in self._shops.values()
        ):
            raise ShoppingListError(f"Shop '{clean_name}' already exists")

        shop.name = clean_name
        return shop

    def delete_shop(self, shop_id: str) -> ShopRecord:
        """Delete a shop without deleting items from the global item database."""
        shop = self.get_shop(shop_id)
        del self._shops[shop_id]
        return shop

    # ------------------------------------------------------------------
    # Item & Shopping List Operations
    # ------------------------------------------------------------------

    def find_item_by_name(self, name: str) -> ItemRecord | None:
        """Find an item in the global database by case-insensitive exact name."""
        target = name.strip().casefold()
        if not target:
            return None
        for item in self._items.values():
            if item.name.casefold() == target:
                return item
        return None

    def add_or_activate_item(
        self, shop_id: str, name: str, quantity: str = ""
    ) -> ItemRecord:
        """Add a new item to the global database and activate it on the given shop.

        If an item with the same name (case-insensitive) already exists in the
        database, reuse it and activate it at its remembered position for this
        shop (or bottom of the active list if never added to this shop before).
        """
        shop = self.get_shop(shop_id)
        clean_name = name.strip()
        if not clean_name:
            raise ShoppingListError("Item name cannot be empty")
        if len(clean_name) > MAX_ITEM_NAME_LENGTH:
            raise ShoppingListError(
                f"Item name must be {MAX_ITEM_NAME_LENGTH} characters or fewer"
            )
        clean_qty = quantity.strip()
        if len(clean_qty) > MAX_QUANTITY_LENGTH:
            raise ShoppingListError(
                f"Quantity must be {MAX_QUANTITY_LENGTH} characters or fewer"
            )

        existing = self.find_item_by_name(clean_name)
        if existing is None:
            item = ItemRecord(id=uuid.uuid4().hex, name=clean_name)
            self._items[item.id] = item
        else:
            item = existing

        # Remember at bottom of this shop's list if never added to this shop before.
        if item.id not in shop.item_order:
            shop.item_order.append(item.id)

        if item.id in shop.active_items:
            if clean_qty:
                shop.active_items[item.id] = clean_qty
        else:
            shop.active_items[item.id] = clean_qty

        return item

    def activate_item(
        self, shop_id: str, item_id: str, quantity: str = ""
    ) -> ItemRecord:
        """Move a crossed-off item to its active position for this shop.

        If the item has never been added to this shop before, it is placed at
        the bottom of the active list (and remembered there for this shop).
        Quantity always starts empty unless explicitly supplied.
        """
        shop = self.get_shop(shop_id)
        item = self.get_item(item_id)
        clean_qty = quantity.strip()
        if len(clean_qty) > MAX_QUANTITY_LENGTH:
            raise ShoppingListError(
                f"Quantity must be {MAX_QUANTITY_LENGTH} characters or fewer"
            )

        if item_id not in shop.item_order:
            shop.item_order.append(item_id)

        shop.active_items[item_id] = clean_qty
        return item

    def cross_off_item(self, shop_id: str, item_id: str) -> ItemRecord:
        """Cross off an active item on a shop's list and clear its transient quantity.

        Its position in `shop.item_order` is preserved for future visits to this shop.
        """
        shop = self.get_shop(shop_id)
        item = self.get_item(item_id)
        shop.active_items.pop(item_id, None)
        return item

    def set_item_quantity(self, shop_id: str, item_id: str, quantity: str) -> None:
        """Update the transient free-text quantity of an active item on a shop's list."""
        shop = self.get_shop(shop_id)
        self.get_item(item_id)
        if item_id not in shop.active_items:
            raise ShoppingListError("Cannot set quantity on an inactive item")
        clean_qty = quantity.strip()
        if len(clean_qty) > MAX_QUANTITY_LENGTH:
            raise ShoppingListError(
                f"Quantity must be {MAX_QUANTITY_LENGTH} characters or fewer"
            )
        shop.active_items[item_id] = clean_qty

    def rename_item(self, item_id: str, new_name: str) -> ItemRecord:
        """Rename an item in the global item database."""
        item = self.get_item(item_id)
        clean_name = new_name.strip()
        if not clean_name:
            raise ShoppingListError("Item name cannot be empty")
        if len(clean_name) > MAX_ITEM_NAME_LENGTH:
            raise ShoppingListError(
                f"Item name must be {MAX_ITEM_NAME_LENGTH} characters or fewer"
            )
        if any(
            other.id != item_id and other.name.casefold() == clean_name.casefold()
            for other in self._items.values()
        ):
            raise ShoppingListError(f"Item '{clean_name}' already exists")
        item.name = clean_name
        return item

    def reorder_active_item(
        self, shop_id: str, item_id: str, new_active_index: int
    ) -> list[str]:
        """Move an active item to `new_active_index` within THIS shop's active list.

        Updates `shop.item_order` for this shop only while preserving the
        relative ordering of all crossed-off items in this shop.
        """
        shop = self.get_shop(shop_id)
        self.get_item(item_id)
        if item_id not in shop.active_items:
            raise ShoppingListError("Cannot reorder an inactive item")

        active_ordered = [
            iid for iid in shop.item_order if iid in shop.active_items
        ]
        if item_id not in active_ordered:
            shop.item_order.append(item_id)
            active_ordered.append(item_id)

        remaining_active = [iid for iid in active_ordered if iid != item_id]
        clamped_index = max(0, min(new_active_index, len(remaining_active)))

        shop.item_order.remove(item_id)

        if not remaining_active:
            shop.item_order.append(item_id)
        elif clamped_index == 0:
            first_active_idx = shop.item_order.index(remaining_active[0])
            shop.item_order.insert(first_active_idx, item_id)
        elif clamped_index >= len(remaining_active):
            last_active_idx = shop.item_order.index(remaining_active[-1])
            shop.item_order.insert(last_active_idx + 1, item_id)
        else:
            next_active_idx = shop.item_order.index(remaining_active[clamped_index])
            shop.item_order.insert(next_active_idx, item_id)

        return [iid for iid in shop.item_order if iid in shop.active_items]

    def move_active_item_after(
        self, shop_id: str, item_id: str, previous_item_id: str | None
    ) -> list[str]:
        """Move an active item right after `previous_item_id` (or to top if None).

        Used by Home Assistant's `TodoListEntity.async_move_todo_item`.
        """
        shop = self.get_shop(shop_id)
        active_ordered = [
            iid
            for iid in shop.item_order
            if iid in shop.active_items and iid != item_id
        ]
        if previous_item_id is None:
            target_index = 0
        else:
            if previous_item_id not in active_ordered:
                raise ShoppingListError(
                    f"Previous item not active in shop: {previous_item_id}"
                )
            target_index = active_ordered.index(previous_item_id) + 1
        return self.reorder_active_item(shop_id, item_id, target_index)

    def remove_items_from_shop(self, shop_id: str, item_ids: list[str]) -> bool:
        """Remove items from a single shop's active list and item_order.

        Items remain in the shared global database and in all other shops.
        Returns True if the shop's state changed.
        """
        shop = self.get_shop(shop_id)
        to_remove = set(item_ids)
        changed = False

        for item_id in to_remove:
            if shop.active_items.pop(item_id, None) is not None:
                changed = True

        new_order = [iid for iid in shop.item_order if iid not in to_remove]
        if len(new_order) != len(shop.item_order):
            shop.item_order = new_order
            changed = True

        return changed

    def delete_item_globally(self, item_id: str) -> ItemRecord:
        """Delete an item from the global database and from all shops."""
        item = self.get_item(item_id)
        del self._items[item_id]
        for shop in self._shops.values():
            shop.active_items.pop(item_id, None)
            if item_id in shop.item_order:
                shop.item_order.remove(item_id)
        return item
