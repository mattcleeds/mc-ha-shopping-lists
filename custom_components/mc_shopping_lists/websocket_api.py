"""WebSocket API for MC Shopping Lists."""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback

from .const import CONF_REQUIRE_ADMIN, DEFAULT_REQUIRE_ADMIN, DOMAIN
from .manager import ShoppingListError
from .store import ShoppingListStore


def _get_store_and_check_auth(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg_id: int,
) -> ShoppingListStore | None:
    """Resolve the active store and enforce require_admin if configured."""
    domain_data = hass.data.get(DOMAIN)
    if not domain_data or "store" not in domain_data:
        connection.send_error(msg_id, "not_loaded", "MC Shopping Lists is not loaded")
        return None

    require_admin = bool(domain_data.get(CONF_REQUIRE_ADMIN, DEFAULT_REQUIRE_ADMIN))
    if require_admin and (connection.user is None or not connection.user.is_admin):
        connection.send_error(msg_id, "unauthorized", "Admin access required")
        return None

    return domain_data["store"]


@callback
def async_register_websocket_api(hass: HomeAssistant) -> None:
    """Register all MC Shopping Lists WebSocket commands."""
    websocket_api.async_register_command(hass, ws_get_state)
    websocket_api.async_register_command(hass, ws_subscribe)
    websocket_api.async_register_command(hass, ws_add_shop)
    websocket_api.async_register_command(hass, ws_rename_shop)
    websocket_api.async_register_command(hass, ws_delete_shop)
    websocket_api.async_register_command(hass, ws_add_item)
    websocket_api.async_register_command(hass, ws_toggle_item)
    websocket_api.async_register_command(hass, ws_set_quantity)
    websocket_api.async_register_command(hass, ws_reorder_item)
    websocket_api.async_register_command(hass, ws_delete_item)


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/get_state"})
@callback
def ws_get_state(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Return full shopping lists state snapshot."""
    store = _get_store_and_check_auth(hass, connection, msg["id"])
    if store is None:
        return
    connection.send_result(msg["id"], store.get_snapshot())


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/subscribe"})
@callback
def ws_subscribe(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Subscribe to live shopping list state snapshots."""
    store = _get_store_and_check_auth(hass, connection, msg["id"])
    if store is None:
        return

    msg_id = msg["id"]

    @callback
    def _send_update() -> None:
        connection.send_message(
            websocket_api.event_message(msg_id, store.get_snapshot())
        )

    connection.subscriptions[msg_id] = store.async_add_listener(_send_update)
    connection.send_result(msg_id)
    _send_update()


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/add_shop",
        vol.Required("name"): str,
    }
)
@websocket_api.async_response
async def ws_add_shop(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Add a new shop."""
    store = _get_store_and_check_auth(hass, connection, msg["id"])
    if store is None:
        return
    try:
        shop = await store.async_add_shop(msg["name"])
    except ShoppingListError as err:
        connection.send_error(msg["id"], "invalid_input", str(err))
        return
    connection.send_result(
        msg["id"],
        {"shop": {"id": shop.id, "name": shop.name}, "state": store.get_snapshot()},
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/rename_shop",
        vol.Required("shop_id"): str,
        vol.Required("name"): str,
    }
)
@websocket_api.async_response
async def ws_rename_shop(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Rename an existing shop."""
    store = _get_store_and_check_auth(hass, connection, msg["id"])
    if store is None:
        return
    try:
        shop = await store.async_rename_shop(msg["shop_id"], msg["name"])
    except ShoppingListError as err:
        connection.send_error(msg["id"], "invalid_input", str(err))
        return
    connection.send_result(
        msg["id"],
        {"shop": {"id": shop.id, "name": shop.name}, "state": store.get_snapshot()},
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/delete_shop",
        vol.Required("shop_id"): str,
    }
)
@websocket_api.async_response
async def ws_delete_shop(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Delete a shop."""
    store = _get_store_and_check_auth(hass, connection, msg["id"])
    if store is None:
        return
    try:
        await store.async_delete_shop(msg["shop_id"])
    except ShoppingListError as err:
        connection.send_error(msg["id"], "invalid_input", str(err))
        return
    connection.send_result(msg["id"], {"state": store.get_snapshot()})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/add_item",
        vol.Required("shop_id"): str,
        vol.Required("name"): str,
        vol.Optional("quantity", default=""): str,
    }
)
@websocket_api.async_response
async def ws_add_item(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Add an item to the global database and activate it on the current shop."""
    store = _get_store_and_check_auth(hass, connection, msg["id"])
    if store is None:
        return
    try:
        item = await store.async_add_or_activate_item(
            msg["shop_id"], msg["name"], msg.get("quantity", "")
        )
    except ShoppingListError as err:
        connection.send_error(msg["id"], "invalid_input", str(err))
        return
    connection.send_result(
        msg["id"],
        {"item": item.to_dict(), "state": store.get_snapshot()},
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/toggle_item",
        vol.Required("shop_id"): str,
        vol.Required("item_id"): str,
        vol.Required("active"): bool,
        vol.Optional("quantity", default=""): str,
    }
)
@websocket_api.async_response
async def ws_toggle_item(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Cross off an active item or activate a crossed-off item for a shop."""
    store = _get_store_and_check_auth(hass, connection, msg["id"])
    if store is None:
        return
    try:
        if msg["active"]:
            await store.async_activate_item(
                msg["shop_id"], msg["item_id"], msg.get("quantity", "")
            )
        else:
            await store.async_cross_off_item(msg["shop_id"], msg["item_id"])
    except ShoppingListError as err:
        connection.send_error(msg["id"], "invalid_input", str(err))
        return
    connection.send_result(msg["id"], {"state": store.get_snapshot()})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/set_quantity",
        vol.Required("shop_id"): str,
        vol.Required("item_id"): str,
        vol.Required("quantity"): str,
    }
)
@websocket_api.async_response
async def ws_set_quantity(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Update transient free-text quantity on an active item."""
    store = _get_store_and_check_auth(hass, connection, msg["id"])
    if store is None:
        return
    try:
        await store.async_set_item_quantity(
            msg["shop_id"], msg["item_id"], msg["quantity"]
        )
    except ShoppingListError as err:
        connection.send_error(msg["id"], "invalid_input", str(err))
        return
    connection.send_result(msg["id"], {"state": store.get_snapshot()})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/reorder_item",
        vol.Required("shop_id"): str,
        vol.Required("item_id"): str,
        vol.Required("new_index"): int,
    }
)
@websocket_api.async_response
async def ws_reorder_item(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Move an active item to a new position for this shop only."""
    store = _get_store_and_check_auth(hass, connection, msg["id"])
    if store is None:
        return
    try:
        await store.async_reorder_active_item(
            msg["shop_id"], msg["item_id"], msg["new_index"]
        )
    except ShoppingListError as err:
        connection.send_error(msg["id"], "invalid_input", str(err))
        return
    connection.send_result(msg["id"], {"state": store.get_snapshot()})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/delete_item",
        vol.Required("item_id"): str,
    }
)
@websocket_api.async_response
async def ws_delete_item(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Permanently delete an item from the database for all shops."""
    store = _get_store_and_check_auth(hass, connection, msg["id"])
    if store is None:
        return
    try:
        await store.async_delete_item_globally(msg["item_id"])
    except ShoppingListError as err:
        connection.send_error(msg["id"], "invalid_input", str(err))
        return
    connection.send_result(msg["id"], {"state": store.get_snapshot()})
