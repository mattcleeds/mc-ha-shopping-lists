"""Home Assistant To-do entity platform for MC Shopping Lists."""

from __future__ import annotations

from homeassistant.components.todo import (
    TodoItem,
    TodoItemStatus,
    TodoListEntity,
    TodoListEntityFeature,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN
from .manager import ShoppingListError
from .store import ShoppingListStore


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Set up a Home Assistant To-do entity for each configured shop."""
    store: ShoppingListStore = hass.data[DOMAIN]["store"]
    tracked_entities: dict[str, MCShoppingListTodoEntity] = {}

    @callback
    def _sync_shop_entities() -> None:
        current_shop_ids = set(store.manager.shops.keys())
        tracked_shop_ids = set(tracked_entities.keys())

        # Create entities for newly added shops.
        new_entities: list[MCShoppingListTodoEntity] = []
        for shop_id in sorted(current_shop_ids - tracked_shop_ids):
            entity = MCShoppingListTodoEntity(store, entry.entry_id, shop_id)
            tracked_entities[shop_id] = entity
            new_entities.append(entity)
        if new_entities:
            async_add_entities(new_entities)

        # Remove entities for deleted shops.
        ent_reg = er.async_get(hass)
        for shop_id in tracked_shop_ids - current_shop_ids:
            entity = tracked_entities.pop(shop_id)
            if entity.entity_id and ent_reg.async_get(entity.entity_id):
                ent_reg.async_remove(entity.entity_id)

        # Refresh remaining entities so state, items, and renames stay synced.
        for shop_id in current_shop_ids & tracked_shop_ids:
            entity = tracked_entities[shop_id]
            if entity.hass is not None:
                entity.async_write_ha_state()

    _sync_shop_entities()
    entry.async_on_unload(store.async_add_listener(_sync_shop_entities))


class MCShoppingListTodoEntity(TodoListEntity):
    """Represents one shop's shopping list as a native Home Assistant To-do list."""

    _attr_has_entity_name = False
    _attr_should_poll = False
    _attr_icon = "mdi:cart-outline"

    def __init__(
        self,
        store: ShoppingListStore,
        entry_id: str,
        shop_id: str,
    ) -> None:
        self._store = store
        self._shop_id = shop_id
        self._attr_unique_id = f"{entry_id}_{shop_id}"
        features = (
            TodoListEntityFeature.CREATE_TODO_ITEM
            | TodoListEntityFeature.UPDATE_TODO_ITEM
            | TodoListEntityFeature.DELETE_TODO_ITEM
            | TodoListEntityFeature.MOVE_TODO_ITEM
        )
        desc_flag = getattr(TodoListEntityFeature, "SET_DESCRIPTION_ON_ITEM", None)
        if desc_flag is not None:
            features |= desc_flag
        self._attr_supported_features = features

    @property
    def available(self) -> bool:
        """Return True while the shop exists."""
        return self._shop_id in self._store.manager.shops

    @property
    def name(self) -> str:
        """Return the shop's name."""
        shop = self._store.manager.shops.get(self._shop_id)
        return shop.name if shop else "Shopping List"

    @property
    def todo_items(self) -> list[TodoItem] | None:
        """Return active items in remembered shop order, plus shop-known completed items."""
        shop = self._store.manager.shops.get(self._shop_id)
        if shop is None:
            return None

        items: list[TodoItem] = []
        # Active items in exact remembered shop order.
        for active in self._store.manager.get_active_items_for_shop(self._shop_id):
            items.append(
                TodoItem(
                    uid=active["id"],
                    summary=active["name"],
                    status=TodoItemStatus.NEEDS_ACTION,
                    description=active["quantity"] or None,
                )
            )

        # Crossed-off items previously used in this shop (so Assist / Todo cards can re-activate).
        for item_id in shop.item_order:
            if item_id not in shop.active_items and item_id in self._store.manager.items:
                record = self._store.manager.items[item_id]
                items.append(
                    TodoItem(
                        uid=record.id,
                        summary=record.name,
                        status=TodoItemStatus.COMPLETED,
                        description=None,
                    )
                )
        return items

    async def async_create_todo_item(self, item: TodoItem) -> None:
        """Add or re-activate an item on this shop's shopping list."""
        summary = (item.summary or "").strip()
        if not summary:
            return
        quantity = (item.description or "").strip()
        try:
            await self._store.async_add_or_activate_item(self._shop_id, summary, quantity)
        except ShoppingListError as err:
            raise HomeAssistantError(str(err)) from err

    async def async_update_todo_item(self, item: TodoItem) -> None:
        """Update item status, name, or transient quantity."""
        if not item.uid or item.uid not in self._store.manager.items:
            return

        current = self._store.manager.items[item.uid]
        if item.summary and item.summary.strip() and item.summary.strip() != current.name:
            try:
                await self._store.async_rename_item(item.uid, item.summary.strip())
            except ShoppingListError as err:
                raise HomeAssistantError(str(err)) from err

        if item.status == TodoItemStatus.COMPLETED:
            await self._store.async_cross_off_item(self._shop_id, item.uid)
        elif item.status == TodoItemStatus.NEEDS_ACTION:
            shop = self._store.manager.shops.get(self._shop_id)
            qty = (item.description or "").strip()
            try:
                if shop and item.uid in shop.active_items:
                    await self._store.async_set_item_quantity(self._shop_id, item.uid, qty)
                else:
                    await self._store.async_activate_item(self._shop_id, item.uid, qty)
            except ShoppingListError as err:
                raise HomeAssistantError(str(err)) from err

    async def async_delete_todo_items(self, uids: list[str]) -> None:
        """Remove active items from this shop's list without deleting global database items."""
        shop = self._store.manager.shops.get(self._shop_id)
        if shop is None:
            return
        for uid in uids:
            if uid in shop.active_items:
                await self._store.async_cross_off_item(self._shop_id, uid)

    async def async_move_todo_item(
        self, uid: str, previous_uid: str | None = None
    ) -> None:
        """Reorder an active item within this shop only."""
        try:
            await self._store.async_move_active_item_after(
                self._shop_id, uid, previous_uid
            )
        except ShoppingListError:
            pass
