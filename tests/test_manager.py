"""Unit tests for the MC Shopping Lists data model and per-shop ordering engine."""

from __future__ import annotations

import importlib.util
from pathlib import Path
import sys
import unittest

# Load manager.py directly so tests run cleanly without requiring Home Assistant installed.
_MANAGER_PATH = (
    Path(__file__).resolve().parents[1]
    / "custom_components"
    / "mc_shopping_lists"
    / "manager.py"
)
_SPEC = importlib.util.spec_from_file_location("mc_shopping_lists_manager", _MANAGER_PATH)
assert _SPEC and _SPEC.loader
_MODULE = importlib.util.module_from_spec(_SPEC)
sys.modules[_SPEC.name] = _MODULE
_SPEC.loader.exec_module(_MODULE)

ShoppingListError = _MODULE.ShoppingListError
ShoppingListManager = _MODULE.ShoppingListManager
MAX_SHOP_NAME_LENGTH = _MODULE.MAX_SHOP_NAME_LENGTH
MAX_ITEM_NAME_LENGTH = _MODULE.MAX_ITEM_NAME_LENGTH
MAX_QUANTITY_LENGTH = _MODULE.MAX_QUANTITY_LENGTH


class TestShoppingListManager(unittest.TestCase):
    """Verify shop management, per-shop ordering, transient quantities, and deletion."""

    def setUp(self) -> None:
        self.mgr = ShoppingListManager()

    def test_starts_empty(self) -> None:
        snapshot = self.mgr.get_snapshot()
        self.assertEqual(snapshot["shops"], [])
        self.assertEqual(snapshot["items"], [])

    def test_shop_crud_and_validation(self) -> None:
        tesco = self.mgr.add_shop("  Tesco  ")
        self.assertEqual(tesco.name, "Tesco")

        with self.assertRaises(ShoppingListError):
            self.mgr.add_shop("")
        with self.assertRaises(ShoppingListError):
            self.mgr.add_shop("tesco")

        self.mgr.rename_shop(tesco.id, "Tesco Extra")
        self.assertEqual(self.mgr.get_shop(tesco.id).name, "Tesco Extra")

        aldi = self.mgr.add_shop("Aldi")
        with self.assertRaises(ShoppingListError):
            self.mgr.rename_shop(aldi.id, "tesco extra")

        # Deleting a shop keeps global items intact
        milk = self.mgr.add_or_activate_item(tesco.id, "Milk")
        self.mgr.delete_shop(tesco.id)
        self.assertNotIn(tesco.id, self.mgr.shops)
        self.assertIn(milk.id, self.mgr.items)

    def test_per_shop_ordering_and_remembered_positions(self) -> None:
        tesco = self.mgr.add_shop("Tesco")
        aldi = self.mgr.add_shop("Aldi")

        apples = self.mgr.add_or_activate_item(tesco.id, "Apples")
        bread = self.mgr.add_or_activate_item(tesco.id, "Bread")
        milk = self.mgr.add_or_activate_item(tesco.id, "Milk")
        eggs = self.mgr.add_or_activate_item(tesco.id, "Eggs")

        # Initial Tesco order: Apples, Bread, Milk, Eggs
        self.assertEqual(
            [i["name"] for i in self.mgr.get_active_items_for_shop(tesco.id)],
            ["Apples", "Bread", "Milk", "Eggs"],
        )

        # Add same items to Aldi in a different order
        self.mgr.activate_item(aldi.id, eggs.id)
        self.mgr.activate_item(aldi.id, milk.id)
        self.mgr.activate_item(aldi.id, bread.id)
        self.mgr.activate_item(aldi.id, apples.id)
        self.assertEqual(
            [i["name"] for i in self.mgr.get_active_items_for_shop(aldi.id)],
            ["Eggs", "Milk", "Bread", "Apples"],
        )

        # Drag Eggs to top (index 0) in Tesco -> MUST affect Tesco ONLY
        self.mgr.reorder_active_item(tesco.id, eggs.id, 0)
        self.assertEqual(
            [i["name"] for i in self.mgr.get_active_items_for_shop(tesco.id)],
            ["Eggs", "Apples", "Bread", "Milk"],
        )
        # Aldi unchanged
        self.assertEqual(
            [i["name"] for i in self.mgr.get_active_items_for_shop(aldi.id)],
            ["Eggs", "Milk", "Bread", "Apples"],
        )

        # Cross off Bread in Tesco
        self.mgr.cross_off_item(tesco.id, bread.id)
        self.assertEqual(
            [i["name"] for i in self.mgr.get_active_items_for_shop(tesco.id)],
            ["Eggs", "Apples", "Milk"],
        )

        # Drag Milk between Eggs and Apples (index 1) while Bread is crossed off
        self.mgr.reorder_active_item(tesco.id, milk.id, 1)
        self.assertEqual(
            [i["name"] for i in self.mgr.get_active_items_for_shop(tesco.id)],
            ["Eggs", "Milk", "Apples"],
        )

        # Re-activate Bread -> returns to its remembered position AFTER Apples
        self.mgr.activate_item(tesco.id, bread.id)
        self.assertEqual(
            [i["name"] for i in self.mgr.get_active_items_for_shop(tesco.id)],
            ["Eggs", "Milk", "Apples", "Bread"],
        )

    def test_clicking_never_before_added_crossed_item_appends_to_bottom(self) -> None:
        tesco = self.mgr.add_shop("Tesco")
        aldi = self.mgr.add_shop("Aldi")

        cheese = self.mgr.add_or_activate_item(tesco.id, "Cheese")
        pasta = self.mgr.add_or_activate_item(aldi.id, "Pasta")
        rice = self.mgr.add_or_activate_item(aldi.id, "Rice")

        # Cheese exists globally (from Tesco) and appears crossed off in Aldi
        crossed_aldi = self.mgr.get_crossed_off_items_for_shop(aldi.id)
        self.assertEqual([i["name"] for i in crossed_aldi], ["Cheese"])
        self.assertFalse(crossed_aldi[0]["known_in_shop"])

        # Clicking Cheese in Aldi places it at the bottom of Aldi's active list
        self.mgr.activate_item(aldi.id, cheese.id)
        self.assertEqual(
            [i["id"] for i in self.mgr.get_active_items_for_shop(aldi.id)],
            [pasta.id, rice.id, cheese.id],
        )

        # Drag Cheese to top in Aldi, cross it off, then re-activate -> snaps to top!
        self.mgr.reorder_active_item(aldi.id, cheese.id, 0)
        self.mgr.cross_off_item(aldi.id, cheese.id)
        self.mgr.activate_item(aldi.id, cheese.id)
        self.assertEqual(
            [i["id"] for i in self.mgr.get_active_items_for_shop(aldi.id)],
            [cheese.id, pasta.id, rice.id],
        )

    def test_quantity_survives_restart_while_active_but_cleared_on_cross_off(self) -> None:
        tesco = self.mgr.add_shop("Tesco")
        flour = self.mgr.add_or_activate_item(tesco.id, "Flour", "500g")
        milk = self.mgr.add_or_activate_item(tesco.id, "Milk")
        self.mgr.set_item_quantity(tesco.id, milk.id, "2x")

        # Simulate Home Assistant restart while items are active
        persisted = self.mgr.to_storage_dict()
        # Verify quantity is NEVER stored on global item records
        for raw_item in persisted["items"]:
            self.assertNotIn("quantity", raw_item)

        reloaded = ShoppingListManager()
        reloaded.load_storage_dict(persisted)

        active = {i["name"]: i["quantity"] for i in reloaded.get_active_items_for_shop(tesco.id)}
        self.assertEqual(active, {"Flour": "500g", "Milk": "2x"})

        # Crossing off Flour clears its quantity completely
        reloaded.cross_off_item(tesco.id, flour.id)
        persisted_after = reloaded.to_storage_dict()
        self.assertNotIn(flour.id, persisted_after["shops"][0]["active_items"])

        # Re-activating Flour on a future shopping visit starts with blank quantity
        reloaded.activate_item(tesco.id, flour.id)
        active_next = {i["name"]: i["quantity"] for i in reloaded.get_active_items_for_shop(tesco.id)}
        self.assertEqual(active_next["Flour"], "")

    def test_global_item_delete_removes_from_all_shops(self) -> None:
        tesco = self.mgr.add_shop("Tesco")
        aldi = self.mgr.add_shop("Aldi")

        butter = self.mgr.add_or_activate_item(tesco.id, "Butter", "250g")
        self.mgr.activate_item(aldi.id, butter.id, "1 pack")
        bread = self.mgr.add_or_activate_item(tesco.id, "Bread")

        self.mgr.delete_item_globally(butter.id)

        self.assertNotIn(butter.id, self.mgr.items)
        self.assertEqual(
            [i["id"] for i in self.mgr.get_active_items_for_shop(tesco.id)],
            [bread.id],
        )
        self.assertEqual(self.mgr.get_active_items_for_shop(aldi.id), [])
        self.assertNotIn(butter.id, self.mgr.get_shop(tesco.id).item_order)
        self.assertNotIn(butter.id, self.mgr.get_shop(aldi.id).item_order)

    def test_add_existing_item_name_reuses_db_entry(self) -> None:
        tesco = self.mgr.add_shop("Tesco")
        a = self.mgr.add_or_activate_item(tesco.id, "Oat Milk")
        self.mgr.cross_off_item(tesco.id, a.id)

        b = self.mgr.add_or_activate_item(tesco.id, "  oat milk  ", "4 packs")
        self.assertEqual(a.id, b.id)
        self.assertEqual(len(self.mgr.items), 1)
        active = self.mgr.get_active_items_for_shop(tesco.id)
        self.assertEqual(len(active), 1)
        self.assertEqual(active[0]["quantity"], "4 packs")

    def test_move_active_item_after_for_todo_entity(self) -> None:
        tesco = self.mgr.add_shop("Tesco")
        a = self.mgr.add_or_activate_item(tesco.id, "A")
        b = self.mgr.add_or_activate_item(tesco.id, "B")
        c = self.mgr.add_or_activate_item(tesco.id, "C")

        # Move C to top
        self.mgr.move_active_item_after(tesco.id, c.id, None)
        self.assertEqual(
            [i["id"] for i in self.mgr.get_active_items_for_shop(tesco.id)],
            [c.id, a.id, b.id],
        )
        # Move C after A -> A, C, B
        self.mgr.move_active_item_after(tesco.id, c.id, a.id)
        self.assertEqual(
            [i["id"] for i in self.mgr.get_active_items_for_shop(tesco.id)],
            [a.id, c.id, b.id],
        )

    def test_crossed_off_sorted_alphabetically(self) -> None:
        tesco = self.mgr.add_shop("Tesco")
        for name in ["Zucchini", "apples", "Milk", "bread"]:
            item = self.mgr.add_or_activate_item(tesco.id, name)
            self.mgr.cross_off_item(tesco.id, item.id)

        crossed = self.mgr.get_crossed_off_items_for_shop(tesco.id)
        self.assertEqual(
            [i["name"] for i in crossed],
            ["apples", "bread", "Milk", "Zucchini"],
        )

    def test_max_length_guards(self) -> None:
        # Exact limits succeed
        shop = self.mgr.add_shop("S" * MAX_SHOP_NAME_LENGTH)
        item = self.mgr.add_or_activate_item(
            shop.id,
            "I" * MAX_ITEM_NAME_LENGTH,
            "Q" * MAX_QUANTITY_LENGTH,
        )
        self.assertEqual(len(shop.name), MAX_SHOP_NAME_LENGTH)
        self.assertEqual(len(item.name), MAX_ITEM_NAME_LENGTH)

        # Exceeding limits raises ShoppingListError
        with self.assertRaises(ShoppingListError):
            self.mgr.add_shop("S" * (MAX_SHOP_NAME_LENGTH + 1))
        with self.assertRaises(ShoppingListError):
            self.mgr.rename_shop(shop.id, "R" * (MAX_SHOP_NAME_LENGTH + 1))
        with self.assertRaises(ShoppingListError):
            self.mgr.add_or_activate_item(shop.id, "I" * (MAX_ITEM_NAME_LENGTH + 1))
        with self.assertRaises(ShoppingListError):
            self.mgr.rename_item(item.id, "N" * (MAX_ITEM_NAME_LENGTH + 1))
        with self.assertRaises(ShoppingListError):
            self.mgr.add_or_activate_item(shop.id, "Milk", "Q" * (MAX_QUANTITY_LENGTH + 1))
        with self.assertRaises(ShoppingListError):
            self.mgr.set_item_quantity(shop.id, item.id, "Q" * (MAX_QUANTITY_LENGTH + 1))

    def test_remove_items_from_shop_keeps_global_db_and_other_shops(self) -> None:
        tesco = self.mgr.add_shop("Tesco")
        aldi = self.mgr.add_shop("Aldi")

        milk = self.mgr.add_or_activate_item(tesco.id, "Milk", "2L")
        bread = self.mgr.add_or_activate_item(tesco.id, "Bread")
        self.mgr.cross_off_item(tesco.id, bread.id)
        self.mgr.activate_item(aldi.id, bread.id)

        changed = self.mgr.remove_items_from_shop(tesco.id, [bread.id])
        self.assertTrue(changed)
        # Removed from Tesco's item_order, still in global DB and Aldi's list
        self.assertNotIn(bread.id, self.mgr.get_shop(tesco.id).item_order)
        self.assertIn(bread.id, self.mgr.items)
        self.assertEqual(
            [i["id"] for i in self.mgr.get_active_items_for_shop(aldi.id)],
            [bread.id],
        )
        # Removing again is a safe no-op
        self.assertFalse(self.mgr.remove_items_from_shop(tesco.id, [bread.id]))
        self.assertEqual(
            [i["id"] for i in self.mgr.get_active_items_for_shop(tesco.id)],
            [milk.id],
        )


if __name__ == "__main__":
    unittest.main()
