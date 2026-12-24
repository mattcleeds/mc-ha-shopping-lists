"""Config and Options flow for MC Shopping Lists."""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import callback
from homeassistant.helpers import selector

from .const import (
    CONF_REQUIRE_ADMIN,
    CONF_SIDEBAR_ICON,
    CONF_SIDEBAR_TITLE,
    DEFAULT_REQUIRE_ADMIN,
    DEFAULT_SIDEBAR_ICON,
    DEFAULT_SIDEBAR_TITLE,
    DOMAIN,
    MAX_SIDEBAR_TITLE_LENGTH,
)


def _build_schema(defaults: dict[str, Any]) -> vol.Schema:
    """Build config/options schema with current defaults."""
    return vol.Schema(
        {
            vol.Required(
                CONF_SIDEBAR_TITLE,
                default=defaults.get(CONF_SIDEBAR_TITLE, DEFAULT_SIDEBAR_TITLE),
            ): selector.TextSelector(),
            vol.Required(
                CONF_SIDEBAR_ICON,
                default=defaults.get(CONF_SIDEBAR_ICON, DEFAULT_SIDEBAR_ICON),
            ): selector.IconSelector(),
            vol.Required(
                CONF_REQUIRE_ADMIN,
                default=defaults.get(CONF_REQUIRE_ADMIN, DEFAULT_REQUIRE_ADMIN),
            ): selector.BooleanSelector(),
        }
    )


class MCShoppingListsConfigFlow(ConfigFlow, domain=DOMAIN):
    """Handle a config flow for MC Shopping Lists."""

    VERSION = 1

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Handle the initial configuration step."""
        if self._async_current_entries():
            return self.async_abort(reason="single_instance_allowed")

        if user_input is not None:
            title = str(user_input.get(CONF_SIDEBAR_TITLE, DEFAULT_SIDEBAR_TITLE)).strip()[
                :MAX_SIDEBAR_TITLE_LENGTH
            ]
            if not title:
                title = DEFAULT_SIDEBAR_TITLE
            icon = str(user_input.get(CONF_SIDEBAR_ICON, DEFAULT_SIDEBAR_ICON)).strip()
            if not icon:
                icon = DEFAULT_SIDEBAR_ICON
            return self.async_create_entry(
                title="MC Shopping Lists",
                data={
                    CONF_SIDEBAR_TITLE: title,
                    CONF_SIDEBAR_ICON: icon,
                    CONF_REQUIRE_ADMIN: bool(
                        user_input.get(CONF_REQUIRE_ADMIN, DEFAULT_REQUIRE_ADMIN)
                    ),
                },
            )

        return self.async_show_form(
            step_id="user",
            data_schema=_build_schema({}),
        )

    @staticmethod
    @callback
    def async_get_options_flow(
        config_entry: ConfigEntry,
    ) -> MCShoppingListsOptionsFlow:
        """Return the options flow handler."""
        return MCShoppingListsOptionsFlow()


class MCShoppingListsOptionsFlow(OptionsFlow):
    """Handle options for MC Shopping Lists."""

    async def async_step_init(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Manage sidebar display options."""
        if user_input is not None:
            title = str(user_input.get(CONF_SIDEBAR_TITLE, DEFAULT_SIDEBAR_TITLE)).strip()[
                :MAX_SIDEBAR_TITLE_LENGTH
            ]
            if not title:
                title = DEFAULT_SIDEBAR_TITLE
            icon = str(user_input.get(CONF_SIDEBAR_ICON, DEFAULT_SIDEBAR_ICON)).strip()
            if not icon:
                icon = DEFAULT_SIDEBAR_ICON
            return self.async_create_entry(
                title="",
                data={
                    CONF_SIDEBAR_TITLE: title,
                    CONF_SIDEBAR_ICON: icon,
                    CONF_REQUIRE_ADMIN: bool(
                        user_input.get(CONF_REQUIRE_ADMIN, DEFAULT_REQUIRE_ADMIN)
                    ),
                },
            )

        current = {**self.config_entry.data, **self.config_entry.options}
        return self.async_show_form(
            step_id="init",
            data_schema=_build_schema(current),
        )
