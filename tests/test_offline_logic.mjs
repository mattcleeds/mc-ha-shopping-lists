/**
 * Unit tests for offline optimistic mutations, per-shop ordering parity,
 * temporary ID remapping, and rebasing queued offline changes onto fresh server state.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  applyOfflineOp,
  replayOfflineQueueLocally,
  resolveOpIds,
} from "../custom_components/mc_shopping_lists/frontend/mc-shopping-lists-panel.js";

const DOMAIN = "mc_shopping_lists";

function baseSnapshot() {
  return {
    shops: [
      {
        id: "shop_tesco",
        name: "Tesco",
        active_count: 3,
        active_items: [
          { id: "item_apples", name: "Apples", quantity: "6x" },
          { id: "item_bread", name: "Bread", quantity: "" },
          { id: "item_milk", name: "Milk", quantity: "2L" },
        ],
        item_order: ["item_apples", "item_cheese", "item_bread", "item_milk"],
      },
      {
        id: "shop_aldi",
        name: "Aldi",
        active_count: 1,
        active_items: [{ id: "item_milk", name: "Milk", quantity: "" }],
        item_order: ["item_milk", "item_apples"],
      },
    ],
    items: [
      { id: "item_apples", name: "Apples" },
      { id: "item_bread", name: "Bread" },
      { id: "item_cheese", name: "Cheese" },
      { id: "item_milk", name: "Milk" },
    ],
  };
}

test("offline cross-off clears quantity and re-activate restores remembered shop position", () => {
  const s0 = baseSnapshot();
  // Cross off Bread
  const r1 = applyOfflineOp(s0, {
    type: `${DOMAIN}/toggle_item`,
    shop_id: "shop_tesco",
    item_id: "item_bread",
    active: false,
  });
  assert.deepEqual(
    r1.state.shops.find((s) => s.id === "shop_tesco").active_items.map((i) => i.name),
    ["Apples", "Milk"]
  );

  // Re-activate Cheese (which sits between Apples and Bread in Tesco's item_order)
  const r2 = applyOfflineOp(r1.state, {
    type: `${DOMAIN}/toggle_item`,
    shop_id: "shop_tesco",
    item_id: "item_cheese",
    active: true,
  });
  assert.deepEqual(
    r2.state.shops.find((s) => s.id === "shop_tesco").active_items.map((i) => i.name),
    ["Apples", "Cheese", "Milk"]
  );

  // Cross off Milk and re-activate it -> quantity must be cleared!
  const r3 = applyOfflineOp(r2.state, {
    type: `${DOMAIN}/toggle_item`,
    shop_id: "shop_tesco",
    item_id: "item_milk",
    active: false,
  });
  const r4 = applyOfflineOp(r3.state, {
    type: `${DOMAIN}/toggle_item`,
    shop_id: "shop_tesco",
    item_id: "item_milk",
    active: true,
  });
  const milk = r4.state.shops
    .find((s) => s.id === "shop_tesco")
    .active_items.find((i) => i.id === "item_milk");
  assert.equal(milk.quantity, "");
});

test("offline reorder updates this shop only while preserving crossed-off positions", () => {
  const s0 = baseSnapshot();
  // Move Milk to index 0 in Tesco while Cheese is crossed off between Apples & Bread
  const r1 = applyOfflineOp(s0, {
    type: `${DOMAIN}/reorder_item`,
    shop_id: "shop_tesco",
    item_id: "item_milk",
    new_index: 0,
  });

  const tesco = r1.state.shops.find((s) => s.id === "shop_tesco");
  const aldi = r1.state.shops.find((s) => s.id === "shop_aldi");

  assert.deepEqual(
    tesco.active_items.map((i) => i.name),
    ["Milk", "Apples", "Bread"]
  );
  // Cheese still sits between Apples and Bread in Tesco's item_order
  assert.deepEqual(tesco.item_order, [
    "item_milk",
    "item_apples",
    "item_cheese",
    "item_bread",
  ]);
  // Aldi order untouched
  assert.deepEqual(aldi.item_order, ["item_milk", "item_apples"]);
});

test("offline temp IDs remap cleanly and concurrent remote edits are preserved on rebase", () => {
  // Server received a remote edit ("Eggs" added by partner at home) while shopper was offline
  const freshServerState = baseSnapshot();
  freshServerState.items.push({ id: "item_eggs", name: "Eggs" });
  const tescoServer = freshServerState.shops.find((s) => s.id === "shop_tesco");
  tescoServer.item_order.push("item_eggs");
  tescoServer.active_items.push({ id: "item_eggs", name: "Eggs", quantity: "12x" });
  tescoServer.active_count = tescoServer.active_items.length;

  // Shopper queued 3 offline operations:
  // 1) Cross off Milk
  // 2) Add new offline item "Pasta" with tempId
  // 3) Update Pasta quantity to "500g" referencing tempId
  const offlineQueue = [
    {
      id: "op_1",
      payload: {
        type: `${DOMAIN}/toggle_item`,
        shop_id: "shop_tesco",
        item_id: "item_milk",
        active: false,
      },
      tempId: null,
    },
    {
      id: "op_2",
      payload: {
        type: `${DOMAIN}/add_item`,
        shop_id: "shop_tesco",
        name: "Pasta",
        quantity: "",
      },
      tempId: "offline_item_temp_1",
    },
    {
      id: "op_3",
      payload: {
        type: `${DOMAIN}/set_quantity`,
        shop_id: "shop_tesco",
        item_id: "offline_item_temp_1",
        quantity: "500g",
      },
      tempId: null,
    },
  ];

  // Rebase preserves BOTH partner's "Eggs" AND shopper's offline edits!
  const rebased = replayOfflineQueueLocally(freshServerState, offlineQueue);
  const tescoRebased = rebased.shops.find((s) => s.id === "shop_tesco");
  assert.deepEqual(
    tescoRebased.active_items.map((i) => [i.name, i.quantity]),
    [
      ["Apples", "6x"],
      ["Bread", ""],
      ["Eggs", "12x"],
      ["Pasta", "500g"],
    ]
  );

  // Verify resolveOpIds replaces temp IDs with real server IDs during queue flush
  const idMap = new Map([["offline_item_temp_1", "real_server_pasta_id"]]);
  const resolved = resolveOpIds(offlineQueue[2].payload, idMap);
  assert.equal(resolved.item_id, "real_server_pasta_id");
  assert.equal(resolved.quantity, "500g");
});

test("offline global delete removes item from all shops", () => {
  const s0 = baseSnapshot();
  const r1 = applyOfflineOp(s0, {
    type: `${DOMAIN}/delete_item`,
    item_id: "item_milk",
  });
  assert.equal(
    r1.state.items.some((i) => i.id === "item_milk"),
    false
  );
  for (const shop of r1.state.shops) {
    assert.equal(shop.item_order.includes("item_milk"), false);
    assert.equal(shop.active_items.some((i) => i.id === "item_milk"), false);
  }
});
