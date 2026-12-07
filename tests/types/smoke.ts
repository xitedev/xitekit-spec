// Compile-only checks that the generated types accept contract payloads and reject drift.
import type { Command, Dashboard, GlobalCommandRequest, LazyTableWidget, Money, Phone, SearchSpec, TableData, ValidationError } from "../../types/index.js";

const cost: Money = { amount: "12.50", currency: "USD" };
const phone: Phone = { number: "+380501234567", country: "UA" };

export const data: TableData = {
  rows: [
    {
      key: 1,
      cells: {
        id: { v: 1 },
        cost: { v: cost, format: "money", formatted: "$12.50" },
        phone: { v: phone, format: "phone", formatted: "+380 50 123 4567" },
        masked: { v: "•••• •• 4567", masked: true },
      },
      buttons: ["publish"],
    },
  ],
  meta: {
    page: 1,
    perPage: 25,
    total: 1,
    lastPage: 1,
    sort: "-id",
    search: { term: "", fields: {}, strict: false },
    filters: { status: "draft" },
    ignored: [{ param: "sort", value: "-phone", reason: "masked" }],
  },
};

export const search: SearchSpec = {
  enabled: true,
  fields: ["name"],
  normalize: { sku: "alnum_upper" },
  strategy: { sku: "prefix" },
};

export const publish: Command = { key: "publish", scope: "row", kind: "action", title: "Publish" };

export const dashboard: Dashboard = {
  $v: 1,
  kind: "dashboard",
  id: "admin.dashboard",
  widgets: [
    { type: "stat", id: "orders", label: "Orders", value: 128 },
    { type: "stat", id: "revenue", label: "Revenue", value: cost, delta: { value: "4.5", direction: "down", tone: "danger", unit: "percent", label: "vs last month" } },
    { type: "table", id: "recent", url: "/_xk/dashboard/admin.dashboard/widgets/recent" },
  ],
};

export const errors: ValidationError = { errors: { name: ["Name is required."] } };

// @ts-expect-error money amounts are decimal strings, never numbers
export const numericMoney: Money = { amount: 12.5, currency: "USD" };

// @ts-expect-error `contains` is not a search mode
export const contains: SearchSpec = { enabled: true, mode: "contains" };

// @ts-expect-error unknown ignored reason
export const badIgnored: TableData["meta"]["ignored"][number] = { param: "sort", reason: "hidden" };

// @ts-expect-error a lazy table widget has `url` and no inline `table`
export const bothSources: LazyTableWidget = { type: "table", id: "t", url: "/_xk/t", table: { $v: 1, kind: "table", id: "t", endpoint: "/_xk/table/t", columns: [{ type: "text", name: "name" }] } };

// @ts-expect-error delta direction is up, down or flat
export const sideways: Dashboard["widgets"][number] = { type: "stat", id: "s", label: "S", value: 1, delta: { value: "1", direction: "sideways" } };

// D39 / D40: a global action has no rowKey; `return` is optional.
export const globalRequest: GlobalCommandRequest = {};
export const globalRequestWithReturn: GlobalCommandRequest = { return: "/items?page=2" };
// @ts-expect-error a global action carries no rowKey
export const globalRequestWithRowKey: GlobalCommandRequest = { rowKey: 1 };
export const tollFree: Phone = { number: "+80012345678", country: null };
