"""Home Assistant storage and change-notification wrapper for MC Shopping Lists."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store

from .const import EVENT_UPDATED, STORAGE_KEY, STORAGE_VERSION
from .manager import ItemRecord, ShoppingListManager, ShopRecord

ListenerCallback = Callable[[], None]


class ShoppingListStore:
    """Async store coordinating persistence and live updates across devices."""

    def __init__(self, hass: HomeAssistant) -> None:
        self._hass = hass
        self._store: Store[dict[str, Any]] = Store(
            hass, STORAGE_VERSION, STORAGE_KEY
        )
        self._manager = ShoppingListManager()
        self._lock = asyncio.Lock()
        self._listeners: list[ListenerCallback] = []

    @property
    def manager(self) -> ShoppingListManager:
        """Return underlying ShoppingListManager."""
        return self._manager

    async def async_load(self) -> None:
        """Load data from Home Assistant storage."""
        async with self._lock:
            data = await self._store.async_load()
            self._manager.load_storage_dict(data)

    async def _async_save_and_notify(self) -> None:
        """Persist current state and notify all subscribers and entities."""
        await self._store.async_save(self._manager.to_storage_dict())
        for listener in list(self._listeners):
            listener()
        self._hass.bus.async_fire(EVENT_UPDATED)

    def async_add_listener(self, listener: ListenerCallback) -> Callable[[], None]:
        """Register a callback invoked whenever state changes."""
        self._listeners.append(listener)

        def _remove() -> None:
            if listener in self._listeners:
                self._listeners.remove(listener)

        return _remove

    def get_snapshot(self) -> dict[str, Any]:
        """Return JSON-serializable state snapshot."""
        return self._manager.get_snapshot()

    async def async_add_shop(self, name: str) -> ShopRecord:
        """Create a new shop and persist."""
        async with self._lock:
            shop = self._manager.add_shop(name)
            await self._async_save_and_notify()
            return shop

    async def async_rename_shop(self, shop_id: str, new_name: str) -> ShopRecord:
        """Rename a shop and persist."""
        async with self._lock:
            shop = self._manager.rename_shop(shop_id, new_name)
            await self._async_save_and_notify()
            return shop

    async def async_delete_shop(self, shop_id: str) -> ShopRecord:
        """Delete a shop and persist."""
        async with self._lock:
            shop = self._manager.delete_shop(shop_id)
            await self._async_save_and_notify()
            return shop

    async def async_add_or_activate_item(
        self, shop_id: str, name: str, quantity: str = ""
    ) -> ItemRecord:
        """Add or re-activate an item on a shop's list and persist."""
        async with self._lock:
            item = self._manager.add_or_activate_item(shop_id, name, quantity)
            await self._async_save_and_notify()
            return item

    async def async_activate_item(
        self, shop_id: str, item_id: str, quantity: str = ""
    ) -> ItemRecord:
        """Move a crossed-off item to its active position for this shop."""
        async with self._lock:
            item = self._manager.activate_item(shop_id, item_id, quantity)
            await self._async_save_and_notify()
            return item

    async def async_cross_off_item(self, shop_id: str, item_id: str) -> ItemRecord:
        """Cross off an active item on a shop's list and clear its quantity."""
        async with self._lock:
            item = self._manager.cross_off_item(shop_id, item_id)
            await self._async_save_and_notify()
            return item

    async def async_set_item_quantity(
        self, shop_id: str, item_id: str, quantity: str
    ) -> None:
        """Set transient free-text quantity on an active item."""
        async with self._lock:
            self._manager.set_item_quantity(shop_id, item_id, quantity)
            await self._async_save_and_notify()

    async def async_rename_item(self, item_id: str, new_name: str) -> ItemRecord:
        """Rename an item in the global item database."""
        async with self._lock:
            item = self._manager.rename_item(item_id, new_name)
            await self._async_save_and_notify()
            return item

    async def async_reorder_active_item(
        self, shop_id: str, item_id: str, new_active_index: int
    ) -> list[str]:
        """Reorder an active item within this shop only."""
        async with self._lock:
            order = self._manager.reorder_active_item(
                shop_id, item_id, new_active_index
            )
            await self._async_save_and_notify()
            return order

    async def async_move_active_item_after(
        self, shop_id: str, item_id: str, previous_item_id: str | None
    ) -> list[str]:
        """Move an active item after `previous_item_id` within this shop only."""
        async with self._lock:
            order = self._manager.move_active_item_after(
                shop_id, item_id, previous_item_id
            )
            await self._async_save_and_notify()
            return order

    async def async_remove_items_from_shop(
        self, shop_id: str, item_ids: list[str]
    ) -> None:
        """Remove items from one shop's list/order while keeping them in the global DB."""
        async with self._lock:
            if self._manager.remove_items_from_shop(shop_id, item_ids):
                await self._async_save_and_notify()

    async def async_delete_item_globally(self, item_id: str) -> ItemRecord:
        """Delete an item from the database for all shops."""
        async with self._lock:
            item = self._manager.delete_item_globally(item_id)
            await self._async_save_and_notify()
            return item
