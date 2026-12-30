"""End-to-end tests for store.py, websocket_api.py, and todo.py using lightweight HA stubs."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from enum import Enum, IntFlag
from pathlib import Path
import sys
import types
import unittest
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))


def _install_ha_stubs() -> dict[str, Any]:
    """Install lightweight Home Assistant module stubs for isolated testing."""
    registered_ws_commands: dict[str, Any] = {}

    ha = types.ModuleType("homeassistant")
    ha_core = types.ModuleType("homeassistant.core")
    ha_components = types.ModuleType("homeassistant.components")
    ha_ws = types.ModuleType("homeassistant.components.websocket_api")
    ha_todo = types.ModuleType("homeassistant.components.todo")
    ha_config_entries = types.ModuleType("homeassistant.config_entries")
    ha_exceptions = types.ModuleType("homeassistant.exceptions")
    ha_helpers = types.ModuleType("homeassistant.helpers")
    ha_storage = types.ModuleType("homeassistant.helpers.storage")
    ha_er = types.ModuleType("homeassistant.helpers.entity_registry")
    ha_ep = types.ModuleType("homeassistant.helpers.entity_platform")
    ha_cv = types.ModuleType("homeassistant.helpers.config_validation")
    ha_typing = types.ModuleType("homeassistant.helpers.typing")
    ha_frontend = types.ModuleType("homeassistant.components.frontend")
    ha_panel_custom = types.ModuleType("homeassistant.components.panel_custom")
    ha_http = types.ModuleType("homeassistant.components.http")
    vol_mod = types.ModuleType("voluptuous")

    # Minimal voluptuous stub
    vol_mod.Required = lambda key, default=None: key
    vol_mod.Optional = lambda key, default=None: key
    vol_mod.Schema = lambda schema: schema

    # homeassistant.core
    ha_core.HomeAssistant = object
    ha_core.callback = lambda fn: fn

    # homeassistant.helpers.typing
    ha_typing.ConfigType = dict

    # homeassistant.helpers.storage
    class FakeStore:
        _memory: dict[str, Any] = {}

        def __init__(self, hass: Any, version: int, key: str) -> None:
            self.key = key

        async def async_load(self) -> Any:
            return FakeStore._memory.get(self.key)

        async def async_save(self, data: Any) -> None:
            FakeStore._memory[self.key] = data

    ha_storage.Store = FakeStore

    # homeassistant.components.websocket_api
    def websocket_command(schema: dict[str, Any]):
        def decorator(fn):
            fn._ws_type = schema.get("type")
            return fn

        return decorator

    def async_response(fn):
        return fn

    def async_register_command(hass: Any, handler: Any) -> None:
        registered_ws_commands[handler._ws_type] = handler

    def event_message(msg_id: int, event: Any) -> dict[str, Any]:
        return {"id": msg_id, "type": "event", "event": event}

    ha_ws.ActiveConnection = object
    ha_ws.websocket_command = websocket_command
    ha_ws.async_response = async_response
    ha_ws.async_register_command = async_register_command
    ha_ws.event_message = event_message

    # homeassistant.components.todo
    class TodoItemStatus(Enum):
        NEEDS_ACTION = "needs_action"
        COMPLETED = "completed"

    class TodoListEntityFeature(IntFlag):
        CREATE_TODO_ITEM = 1
        DELETE_TODO_ITEM = 2
        UPDATE_TODO_ITEM = 4
        MOVE_TODO_ITEM = 8
        SET_DESCRIPTION_ON_ITEM = 64

    @dataclass
    class TodoItem:
        summary: str | None = None
        uid: str | None = None
        status: TodoItemStatus | None = None
        description: str | None = None

    class TodoListEntity:
        hass: Any = None
        entity_id: str | None = None

        def async_write_ha_state(self) -> None:
            self._state_writes = getattr(self, "_state_writes", 0) + 1

    ha_todo.TodoItem = TodoItem
    ha_todo.TodoItemStatus = TodoItemStatus
    ha_todo.TodoListEntity = TodoListEntity
    ha_todo.TodoListEntityFeature = TodoListEntityFeature

    # homeassistant.helpers.entity_registry
    class FakeEntityRegistry:
        def __init__(self) -> None:
            self.removed: list[str] = []
            self.existing: set[str] = set()

        def async_get(self, entity_id: str) -> Any:
            return entity_id if entity_id in self.existing else None

        def async_remove(self, entity_id: str) -> None:
            self.existing.discard(entity_id)
            self.removed.append(entity_id)

    ha_er.async_get = lambda hass: hass._entity_registry
    ha_ep.AddEntitiesCallback = Any
    ha_cv.config_entry_only_config_schema = lambda domain: (lambda config: config)

    # homeassistant.config_entries / exceptions / frontend / panel_custom / http
    class HomeAssistantError(Exception):
        pass

    ha_exceptions.HomeAssistantError = HomeAssistantError
    ha_config_entries.ConfigEntry = object
    ha_http.StaticPathConfig = lambda url, path, cache_headers=True: (url, path, cache_headers)
    ha_frontend.async_remove_panel = lambda hass, url_path: None
    ha_panel_custom.async_register_panel = lambda **kwargs: None

    # Wire parent-child attributes
    ha.core = ha_core
    ha.exceptions = ha_exceptions
    ha.components = ha_components
    ha.helpers = ha_helpers
    ha_components.websocket_api = ha_ws
    ha_components.todo = ha_todo
    ha_components.frontend = ha_frontend
    ha_components.panel_custom = ha_panel_custom
    ha_components.http = ha_http
    ha_helpers.storage = ha_storage
    ha_helpers.entity_registry = ha_er
    ha_helpers.entity_platform = ha_ep
    ha_helpers.config_validation = ha_cv
    ha_helpers.typing = ha_typing

    for name, mod in {
        "voluptuous": vol_mod,
        "homeassistant": ha,
        "homeassistant.core": ha_core,
        "homeassistant.components": ha_components,
        "homeassistant.components.websocket_api": ha_ws,
        "homeassistant.components.todo": ha_todo,
        "homeassistant.components.frontend": ha_frontend,
        "homeassistant.components.panel_custom": ha_panel_custom,
        "homeassistant.components.http": ha_http,
        "homeassistant.config_entries": ha_config_entries,
        "homeassistant.exceptions": ha_exceptions,
        "homeassistant.helpers": ha_helpers,
        "homeassistant.helpers.storage": ha_storage,
        "homeassistant.helpers.entity_registry": ha_er,
        "homeassistant.helpers.entity_platform": ha_ep,
        "homeassistant.helpers.config_validation": ha_cv,
        "homeassistant.helpers.typing": ha_typing,
    }.items():
        sys.modules[name] = mod

    return {
        "ws_commands": registered_ws_commands,
        "FakeStore": FakeStore,
        "FakeEntityRegistry": FakeEntityRegistry,
        "TodoItem": TodoItem,
        "TodoItemStatus": TodoItemStatus,
    }


class FakeBus:
    def __init__(self) -> None:
        self.events: list[str] = []

    def async_fire(self, event_type: str) -> None:
        self.events.append(event_type)


class FakeHass:
    def __init__(self, ent_reg: Any) -> None:
        self.data: dict[str, Any] = {}
        self.bus = FakeBus()
        self._entity_registry = ent_reg


class FakeUser:
    def __init__(self, is_admin: bool = True) -> None:
        self.is_admin = is_admin


class FakeConnection:
    def __init__(self, is_admin: bool = True) -> None:
        self.user = FakeUser(is_admin=is_admin)
        self.subscriptions: dict[int, Any] = {}
        self.results: list[tuple[int, Any]] = []
        self.errors: list[tuple[int, str, str]] = []
        self.messages: list[dict[str, Any]] = []

    def send_result(self, msg_id: int, payload: Any = None) -> None:
        self.results.append((msg_id, payload))

    def send_error(self, msg_id: int, code: str, message: str) -> None:
        self.errors.append((msg_id, code, message))

    def send_message(self, message: dict[str, Any]) -> None:
        self.messages.append(message)


class FakeConfigEntry:
    def __init__(self, entry_id: str = "entry_1") -> None:
        self.entry_id = entry_id
        self._unloads: list[Any] = []

    def async_on_unload(self, cb: Any) -> None:
        self._unloads.append(cb)


class TestHAIntegration(unittest.IsolatedAsyncioTestCase):
    """Test WebSocket API live sync, auth guard, and dynamic To-do entities."""

    async def asyncSetUp(self) -> None:
        self.stubs = _install_ha_stubs()
        self.stubs["FakeStore"]._memory.clear()

        # Re-import integration modules cleanly against the stubs
        for mod_name in list(sys.modules):
            if mod_name.startswith("custom_components.mc_shopping_lists"):
                del sys.modules[mod_name]

        from custom_components.mc_shopping_lists import const, store, todo, websocket_api

        self.const = const
        self.store_mod = store
        self.todo_mod = todo
        self.ws_mod = websocket_api

        self.ent_reg = self.stubs["FakeEntityRegistry"]()
        self.hass = FakeHass(self.ent_reg)
        self.store = self.store_mod.ShoppingListStore(self.hass)
        await self.store.async_load()
        self.hass.data[self.const.DOMAIN] = {
            "store": self.store,
            self.const.CONF_REQUIRE_ADMIN: False,
        }
        self.ws_mod.async_register_websocket_api(self.hass)
        self.cmds = self.stubs["ws_commands"]

    async def test_websocket_lifecycle_and_live_subscription(self) -> None:
        sub_conn = FakeConnection()
        self.cmds["mc_shopping_lists/subscribe"](self.hass, sub_conn, {"id": 1})
        # Should send_result AND an initial event snapshot
        self.assertEqual(len(sub_conn.results), 1)
        self.assertEqual(len(sub_conn.messages), 1)
        self.assertEqual(sub_conn.messages[0]["event"]["shops"], [])

        act_conn = FakeConnection()
        await self.cmds["mc_shopping_lists/add_shop"](
            self.hass, act_conn, {"id": 2, "name": "Tesco"}
        )
        shop_id = act_conn.results[-1][1]["shop"]["id"]
        # Subscriber automatically received the live update!
        self.assertEqual(len(sub_conn.messages), 2)
        self.assertEqual(sub_conn.messages[-1]["event"]["shops"][0]["name"], "Tesco")

        # Add two items with free-text quantities
        await self.cmds["mc_shopping_lists/add_item"](
            self.hass, act_conn, {"id": 3, "shop_id": shop_id, "name": "Milk", "quantity": "2x"}
        )
        milk_id = act_conn.results[-1][1]["item"]["id"]

        await self.cmds["mc_shopping_lists/add_item"](
            self.hass, act_conn, {"id": 4, "shop_id": shop_id, "name": "Flour", "quantity": "500g"}
        )
        flour_id = act_conn.results[-1][1]["item"]["id"]

        # Reorder Flour above Milk
        await self.cmds["mc_shopping_lists/reorder_item"](
            self.hass, act_conn, {"id": 5, "shop_id": shop_id, "item_id": flour_id, "new_index": 0}
        )
        latest_shop = sub_conn.messages[-1]["event"]["shops"][0]
        self.assertEqual([i["name"] for i in latest_shop["active_items"]], ["Flour", "Milk"])

        # Cross off Flour -> quantity cleared
        await self.cmds["mc_shopping_lists/toggle_item"](
            self.hass, act_conn, {"id": 6, "shop_id": shop_id, "item_id": flour_id, "active": False}
        )
        # Re-activate Flour -> snaps back to top with empty quantity!
        await self.cmds["mc_shopping_lists/toggle_item"](
            self.hass, act_conn, {"id": 7, "shop_id": shop_id, "item_id": flour_id, "active": True}
        )
        latest_shop = sub_conn.messages[-1]["event"]["shops"][0]
        self.assertEqual([i["name"] for i in latest_shop["active_items"]], ["Flour", "Milk"])
        self.assertEqual(latest_shop["active_items"][0]["quantity"], "")

        # Update quantity on Milk
        await self.cmds["mc_shopping_lists/set_quantity"](
            self.hass, act_conn, {"id": 8, "shop_id": shop_id, "item_id": milk_id, "quantity": "4 packs"}
        )
        latest_shop = sub_conn.messages[-1]["event"]["shops"][0]
        self.assertEqual(latest_shop["active_items"][1]["quantity"], "4 packs")

        # Global delete removes Milk everywhere
        await self.cmds["mc_shopping_lists/delete_item"](
            self.hass, act_conn, {"id": 9, "item_id": milk_id}
        )
        latest_state = sub_conn.messages[-1]["event"]
        self.assertEqual([i["name"] for i in latest_state["items"]], ["Flour"])

    async def test_require_admin_blocks_non_admin(self) -> None:
        self.hass.data[self.const.DOMAIN][self.const.CONF_REQUIRE_ADMIN] = True
        conn = FakeConnection(is_admin=False)
        self.cmds["mc_shopping_lists/get_state"](self.hass, conn, {"id": 10})
        self.assertEqual(len(conn.errors), 1)
        self.assertEqual(conn.errors[0][1], "unauthorized")

    async def test_dynamic_todo_entities_sync_with_shops(self) -> None:
        entry = FakeConfigEntry()
        added_entities: list[Any] = []

        def fake_add_entities(entities: list[Any]) -> None:
            for ent in entities:
                ent.hass = self.hass
                ent.entity_id = f"todo.{ent.name.lower()}"
                self.ent_reg.existing.add(ent.entity_id)
                added_entities.append(ent)

        await self.todo_mod.async_setup_entry(self.hass, entry, fake_add_entities)
        self.assertEqual(len(added_entities), 0)

        # Adding a shop creates a To-do entity automatically
        shop = await self.store.async_add_shop("Aldi")
        self.assertEqual(len(added_entities), 1)
        ent = added_entities[0]
        self.assertEqual(ent.name, "Aldi")

        # Voice assistant / Todo card creates items
        TodoItem = self.stubs["TodoItem"]
        TodoItemStatus = self.stubs["TodoItemStatus"]
        await ent.async_create_todo_item(TodoItem(summary="Bananas", description="6x"))
        await ent.async_create_todo_item(TodoItem(summary="Coffee"))

        items = ent.todo_items
        self.assertEqual([i.summary for i in items], ["Bananas", "Coffee"])
        self.assertEqual(items[0].description, "6x")

        # Moving Coffee to top updates shop's remembered order
        await ent.async_move_todo_item(items[1].uid, None)
        self.assertEqual([i.summary for i in ent.todo_items], ["Coffee", "Bananas"])

        # Completing Coffee clears its quantity and keeps it as completed
        await ent.async_update_todo_item(
            TodoItem(uid=items[1].uid, summary="Coffee", status=TodoItemStatus.COMPLETED)
        )
        statuses = {i.summary: i.status for i in ent.todo_items}
        self.assertEqual(statuses["Coffee"], TodoItemStatus.COMPLETED)
        self.assertEqual(statuses["Bananas"], TodoItemStatus.NEEDS_ACTION)

        # Deleting completed via HA Todo card (todo.remove_completed_items) removes from this
        # shop's todo_items & item_order, while keeping the item safely in the shared global DB!
        await ent.async_delete_todo_items([items[1].uid])
        self.assertIn(items[1].uid, self.store.manager.items)
        self.assertNotIn(items[1].uid, self.store.manager.get_shop(shop.id).item_order)
        self.assertEqual([i.summary for i in ent.todo_items], ["Bananas"])

        # Renaming shop updates entity name
        await self.store.async_rename_shop(shop.id, "Aldi Local")
        self.assertEqual(ent.name, "Aldi Local")

        # Deleting shop removes entity from registry
        entity_id = ent.entity_id
        await self.store.async_delete_shop(shop.id)
        self.assertIn(entity_id, self.ent_reg.removed)


if __name__ == "__main__":
    unittest.main()
