"""Constants for the MC Shopping Lists integration."""

from __future__ import annotations

DOMAIN = "mc_shopping_lists"
VERSION = "1.0.3"

MAX_SIDEBAR_TITLE_LENGTH = 60

STORAGE_KEY = f"{DOMAIN}.data"
STORAGE_VERSION = 1

PANEL_URL_PATH = "mc-shopping-lists"
STATIC_URL_PATH = f"/{DOMAIN}_static"
WEBCOMPONENT_NAME = "mc-shopping-lists-panel"

CONF_SIDEBAR_TITLE = "sidebar_title"
CONF_SIDEBAR_ICON = "sidebar_icon"
CONF_REQUIRE_ADMIN = "require_admin"

DEFAULT_SIDEBAR_TITLE = "Shopping Lists"
DEFAULT_SIDEBAR_ICON = "mdi:cart-outline"
DEFAULT_REQUIRE_ADMIN = False

EVENT_UPDATED = f"{DOMAIN}_updated"
PLATFORMS: list[str] = ["todo"]
