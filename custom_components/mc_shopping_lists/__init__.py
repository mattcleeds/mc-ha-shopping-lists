"""The MC Shopping Lists integration."""

from __future__ import annotations

from pathlib import Path

from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.typing import ConfigType

from .const import (
    CONF_REQUIRE_ADMIN,
    CONF_SIDEBAR_ICON,
    CONF_SIDEBAR_TITLE,
    DEFAULT_REQUIRE_ADMIN,
    DEFAULT_SIDEBAR_ICON,
    DEFAULT_SIDEBAR_TITLE,
    DOMAIN,
    PANEL_URL_PATH,
    PLATFORMS,
    STATIC_URL_PATH,
    VERSION,
    WEBCOMPONENT_NAME,
)
from .store import ShoppingListStore
from .websocket_api import async_register_websocket_api

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Set up domain-level HTTP static path and WebSocket API once."""
    domain_data = hass.data.setdefault(DOMAIN, {})
    if not domain_data.get("api_registered"):
        async_register_websocket_api(hass)
        domain_data["api_registered"] = True

    if not domain_data.get("static_registered"):
        frontend_dir = str(Path(__file__).parent / "frontend")
        await hass.http.async_register_static_paths(
            [
                StaticPathConfig(
                    STATIC_URL_PATH,
                    frontend_dir,
                    cache_headers=False,
                )
            ]
        )
        domain_data["static_registered"] = True

    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up MC Shopping Lists from a config entry."""
    domain_data = hass.data.setdefault(DOMAIN, {})

    store = ShoppingListStore(hass)
    await store.async_load()

    merged_config = {**entry.data, **entry.options}
    sidebar_title = str(
        merged_config.get(CONF_SIDEBAR_TITLE, DEFAULT_SIDEBAR_TITLE)
    ).strip() or DEFAULT_SIDEBAR_TITLE
    sidebar_icon = str(
        merged_config.get(CONF_SIDEBAR_ICON, DEFAULT_SIDEBAR_ICON)
    ).strip() or DEFAULT_SIDEBAR_ICON
    require_admin = bool(
        merged_config.get(CONF_REQUIRE_ADMIN, DEFAULT_REQUIRE_ADMIN)
    )

    domain_data["store"] = store
    domain_data[CONF_REQUIRE_ADMIN] = require_admin

    await panel_custom.async_register_panel(
        hass=hass,
        frontend_url_path=PANEL_URL_PATH,
        webcomponent_name=WEBCOMPONENT_NAME,
        sidebar_title=sidebar_title,
        sidebar_icon=sidebar_icon,
        module_url=f"{STATIC_URL_PATH}/mc-shopping-lists-panel.js?v={VERSION}",
        require_admin=require_admin,
        config={"title": sidebar_title, "version": VERSION},
    )

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    entry.async_on_unload(entry.add_update_listener(async_reload_entry))
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a config entry."""
    unload_ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unload_ok:
        frontend.async_remove_panel(hass, PANEL_URL_PATH)
        domain_data = hass.data.get(DOMAIN, {})
        domain_data.pop("store", None)
        domain_data.pop(CONF_REQUIRE_ADMIN, None)
    return unload_ok


async def async_reload_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Reload config entry when options change."""
    await hass.config_entries.async_reload(entry.entry_id)
