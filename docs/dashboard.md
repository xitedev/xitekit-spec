# Dashboard pages and the auth layout

Contract for `kind: "dashboard"` (`schema/dashboard.schema.json`) and for the `auth` layout, added in `0.3.0-alpha.0`. The decisions behind both are D14 and D15 in `docs/decisions.md`. Fixtures: `fixtures/dashboard/`, `fixtures/auth/valid/`, `fixtures/layout/valid/auth.json`.

## Page

A dashboard is a page payload like a table or a form: the same `$v`, a `kind`, a stable `id`.

```json
{
  "$v": 1,
  "kind": "dashboard",
  "id": "admin.dashboard",
  "title": "Dashboard",
  "description": "Key figures for the last 30 days.",
  "grid": { "cols": 12 },
  "widgets": [
    { "type": "stat", "id": "orders-today", "label": "Orders today", "value": 128, "span": 3 },
    { "type": "stat", "id": "revenue", "label": "Revenue",
      "value": { "amount": "10250.00", "currency": "USD" },
      "delta": { "value": "430.00", "direction": "down", "tone": "danger" }, "span": 3 },
    { "type": "table", "id": "top-products", "title": "Top products", "span": 6,
      "url": "/_xk/dashboard/admin.dashboard/widgets/top-products" }
  ]
}
```

| Key | Required | Meaning |
| --- | --- | --- |
| `$v` | yes | `1` |
| `kind` | yes | `"dashboard"` |
| `id` | yes | identifier of the page |
| `title` | no | server-localized plain text; without it the client shows `ui.dashboard.title` |
| `description` | no | plain text |
| `grid` | no | `{cols}`, 1–12: columns of the widget grid on wide screens. The client may use fewer on narrow screens. Without it the client picks its own grid. |
| `widgets` | yes | widgets in display order. May be empty: an actor who may see no widget gets an empty dashboard, not an error. |

Every object is closed (`additionalProperties: false`), keys are camelCase, and a widget with an unknown `type` makes the page invalid. Texts (`title`, `label`) are plain text the server has already localized, as everywhere else in the contract (table and column titles, menu titles); they are rendered escaped.

Widget `id`s are unique within the page. JSON Schema cannot say that, so `check:schema` checks it (`scripts/lib.mjs`, `dashboardProblems`); backends must guarantee it.

`span` (on every widget type) is the number of grid columns the widget covers, 1–12. A span wider than `grid.cols` is clamped by the client.

## Widgets

### `stat`

| Key | Required | Meaning |
| --- | --- | --- |
| `type` | yes | `"stat"` |
| `id` | yes | identifier, unique within the page |
| `label` | yes | plain text |
| `value` | yes | a JSON number, a plain decimal string, or money `{amount, currency}` |
| `delta` | no | change against a comparison period, see below |
| `icon` | no | icon token (`common.schema.json#/$defs/icon`) |
| `href` | no | link of the card (`common.schema.json#/$defs/href`) |
| `span` | no | grid columns, 1–12 |

**Value and formatting.** The wire carries the value, never display text; there is no `formatted` key. The client formats with the display locale (`shared.xk.locale`) through `Intl.NumberFormat`:

- a JSON number: counts and other figures that a double holds exactly. Use it for integers.
- a decimal string (`"3.75"`): any figure that must not go through a float. Same rules as a money amount (`money.schema.json#/$defs/amount`: `.` separator, no exponent, no grouping, no leading `+`, no negative zero). The client formats it without converting through a float (string input to `Intl.NumberFormat`), keeping the digits after the point as sent.
- money (`money.schema.json`): formatted as currency, display scale from CLDR and HALF_UP rounding, as for money cells (`docs/fixtures.md`, codec cases).

Because the string is formatted on the client, two clients with different CLDR versions may show different text for the same stat. Fixtures therefore pin the value, never the display string.

**Delta.** `{value, direction, tone?, unit?}`:

- `value` is the magnitude of the change, a non-negative decimal string (`"12.5"`). The sign lives in `direction`, so there is one way to write each change.
- `direction` is `up`, `down` or `flat`. The client shows it as an arrow (or none for `flat`) with the accessible label `ui.dashboard.delta_up`, `ui.dashboard.delta_down` or `ui.dashboard.delta_flat`. `flat` is the server's call: it may send `flat` for a change it considers negligible, with that change as `value`.
- `tone` is `success`, `danger`, `warning`, `neutral` or `info`, default `neutral`. It says whether the change is good or bad, independently of the direction: more revenue is `up` + `success`, more open tickets is `up` + `warning`. The renderer maps tones to its palette; there are no raw colors.
- `unit: "percent"` means `value` is a percentage (`"12.5"` is 12.5 %). Without `unit`, `value` is in the unit of the stat value: a count, a decimal, or for a money stat an amount in the stat's currency, formatted like the value.

**Masking.** Stats are hidden, never masked, in this version. A stat whose figure the actor may not see, or would only see masked (for example a sum over a masked column), is absent from `widgets`. There is no masked form of a stat: `masked` and mask strings are invalid (`dashboard/invalid/masked-stat.json`), so a stat cannot leak the formatted form of a value the masked-cell rules (B1, Q3) would withhold.

**Links.** `href` uses `common.schema.json#/$defs/href`, the same rule as menu items, breadcrumbs and cells: app-relative paths, `?query`, `#fragment`, `http(s)://`, `mailto:`, `tel:`. `javascript:`, `data:`, other schemes and protocol-relative `//host` are rejected (`dashboard/invalid/javascript-href.json`, gate tests in `check:gates`). A typical `href` points at the table behind the figure, e.g. `/admin/tickets?filter[status]=open`; the target page applies its own access rules.

### `table`

| Key | Required | Meaning |
| --- | --- | --- |
| `type` | yes | `"table"` |
| `id` | yes | identifier of the widget, unique within the page |
| `title` | no | plain text |
| `span` | no | grid columns, 1–12 |
| `table` + `data` | one of | embedded: the table schema (`table.schema.json`) and its first page (`table-data.schema.json`) |
| `url` | one of | lazy: a `GET` path under `/_xk/` |

Exactly one source: `table` with `data`, or `url`. Both, neither, or `table` without `data` are invalid (`dashboard/invalid/table-and-url.json`, `table-without-source.json`, `table-without-data.json`).

**Lazy URL.** `url` is a same-origin protocol path that starts with `/_xk/`, without query or fragment (`common.schema.json#/$defs/endpoint` plus the prefix); absolute URLs and paths outside `/_xk/` are invalid. The client fetches it with `GET` after the page renders. The answer is:

- 200 with `dashboard.schema.json#/$defs/tableWidgetResponse`: `{table, data}`, the same pair an embedded widget carries;
- 403 or 404 with an empty body or exactly `{message}` (`common.schema.json#/$defs/errorBody`), like every other protocol call (S3). The client shows the widget's error state (`ui.state.forbidden`, `ui.state.not_found`, `ui.state.error`) and keeps the rest of the dashboard.

The path shape below `/_xk/` is the backend's choice; the fixtures use `/_xk/dashboard/{dashboard id}/widgets/{widget id}`. The server re-checks access on that call: a URL on the wire is not a grant.

**Table rules apply unchanged.** An embedded or lazily loaded table is an ordinary table: row scoping, hidden columns (absent), masked columns and masked cells (B1, Q3), `meta.ignored`, reveal, commands with per-row checks, 403/404 bodies, and selection scoped by `table.id` plus actor (Q17). Row links and commands use the table's own `endpoint`.

**Table ids.** The `table.id` values of embedded tables are unique within a dashboard; `check:schema` checks it. Two widgets with the same `table.id` would share one selection per actor (Q17). For lazy tables the id is only known after the fetch, so uniqueness across lazy and embedded tables is a backend requirement.

**Interaction.** Paging, sorting, filtering and search inside a widget are not defined in this version (open question 7 in `docs/decisions.md`). The client renders the first page as received, without query-string state; a "view all" link, if wanted, belongs in the table's own global buttons.

## Access and visibility

There is no access key on a widget. The contract keeps one access vocabulary, the one used for columns, fields, commands and menu entries: the server evaluates its policies (the `see` ability of the case DSL, `canSee` of §6, policies of §6a), and **a widget the actor may not see is absent from `widgets`**. It is never sent with a `hidden` or `visible: false` flag and never as an empty shell. The same holds for the data behind a widget: a stat derived from rows outside the actor's scope counts only the rows inside it, exactly like `meta.total`.

Nothing on the client decides visibility. A widget that is on the wire is one the server decided to show.

## Auth layout

`shared.xk.layout.kind` is `app`, `guest` or `auth` (`layout.schema.json`):

| Kind | For |
| --- | --- |
| `app` | signed-in pages: sidebar, topbar, menu. Dashboards, tables, forms, and `profile.*` preset forms. |
| `auth` | `auth.*` preset forms: sign in, register, forgot and reset password, email verification, two-factor. A centered card without app navigation. |
| `guest` | public pages that are not auth pages. |

Which layout the client uses:

1. When `shared.xk.layout` is present, its `kind` wins.
2. When it is absent and the page is a form whose `preset` starts with `auth.`, the client uses `auth`.
3. Otherwise the renderer's default applies; the contract does not fix it yet (open question 9 in `docs/decisions.md`).

Servers **should** send `layout.kind: "auth"` for `auth.*` presets and `"app"` for `profile.*` presets (`fixtures/layout/valid/auth.json`, `fixtures/shared-props/valid/auth-page.json`).

### Preset titles and submit labels

Auth and profile pages are `kind: "form"` with a `preset` (Q1). When such a form has no `title` or no `submit.label`, the client takes them from the shared dictionaries:

| Preset | Title key | Submit key |
| --- | --- | --- |
| `auth.login` | `auth.login.title` | `auth.login.submit` |
| `auth.register` | `auth.register.title` | `auth.register.submit` |
| `auth.forgot` | `auth.forgot.title` | `auth.forgot.submit` |
| `auth.reset` | `auth.reset.title` | `auth.reset.submit` |
| `auth.verify` | `auth.verify.title` | `auth.verify.submit` |
| `auth.twofactor` | `auth.twofactor.title` | `auth.twofactor.submit` |
| `profile.edit` | `auth.profile.title` | `auth.profile.save` |
| `profile.password` | `auth.profile.password` | `auth.profile.update_password` |

A field without `label` on a preset form uses `auth.field.<name>` when the key exists (`email`, `password`, `remember`, `name`, `code`); the confirmation input of a password uses `ui.password.confirm`, a `currentPassword` input `ui.password.current`. The login page links use `auth.login.forgot_link` and `auth.login.register_link`. A `title` or `label` on the wire is server-localized text and always wins.

The fixtures `auth/valid/{register,forgot,reset,verify,profile-edit}.json` carry no `title` and no `submit.label`, so they exercise the dictionary path; `auth/valid/login.json` carries both.
