# Proposal 0001: a detail page kind and richer stat values

**Status: proposal, not part of the contract. No schema, fixture or type exists for anything below.** It records D49 (`docs/decisions.md`), which answers question INT-c with a proposal instead of a decision: the change is too large for 0.3.0-alpha.2 (a new page kind, a new stat value model, renderer and backend work). Open questions 20 and 21 track it.

## 1. A page `kind: "detail"` for one record

Today a record is shown either as a table row or as a form with `readonly` fields. Neither fits a read-only record page with related lists and commands.

**On the wire (sketch).** A new page payload next to `form`, `table` and `dashboard`, carried by the Xitekit page (D16) like every other kind:

```jsonc
{
  "$v": 1, "kind": "detail", "id": "admin.items.show",
  "title": "Alpha Widget",
  "back": { "href": "/items" },
  "model": { "key": 12, "updatedAt": "2026-12-01T09:00:00Z" },
  "sections": [
    { "id": "main", "title": "Item", "items": [
      { "name": "status", "label": "Status", "value": { "v": "draft", "text": "Draft", "color": "gray" } },
      { "name": "phone", "label": "Phone", "value": { "v": "•••• •• 4567", "masked": true } }
    ] }
  ],
  "buttons": { "global": [ /* command.schema.json, scope "global" */ ] },
  "widgets": [ /* dashboard table widgets for relations, D14/D17 */ ]
}
```

- **Values** reuse the cell shape of `table-data.schema.json` (`v`, `text`, `format`, `formatted`, `href`, `color`, …), so one renderer component formats both. A hidden value is absent (§6a.2); a masked value is `{v: mask, masked: true}` with the B1/Q3 restrictions; reveal uses the existing `POST {endpoint}/reveal`.
- **Commands** reuse `command.schema.json`: global commands act on the record, with `POST {endpoint}/buttons/{key}` and the record key as `rowKey` (D39, D40), so no new request shape is needed.
- **Relations** are embedded or lazy table widgets of the dashboard model (D14), each with its own table id (D17) and `features`.
- **`back`** is a display link (`href`, D46).
- **`model.updatedAt`** is the optimistic-lock token (Q22), so an edit opened from the page can detect a conflict.
- **Access.** A record outside the actor's scope is 404, never 403 (§6a.2); a record the actor may see but not a section of it simply lacks that section.
- **Transport.** Inertia `schema` (structure and values) like a form page; a later split into `schema` + `data` (as D16 does for tables) is possible if values must reload without the structure.

**Open choices.** Whether sections may nest; whether a value may carry an inline edit (or edits always open a form); how a detail page and a modal "view" share one payload; whether `widgets` may contain stats.

**Risks.** A second way to render a record next to readonly forms; value formatting must stay identical to table cells or two renderers diverge.

## 2. Stat values beyond number and money

Dashboard `stat.value` (D14, D19) is a safe integer, a canonical decimal string or money. Cards that show a date, a status or a short text cannot be expressed.

**Sketch.** New `stat` variants discriminated by a `valueType` key, while a stat without it keeps today's meaning, so every current stat stays valid:

| `valueType` | `value` | Notes |
| --- | --- | --- |
| absent (today) | safe integer, decimal string, money | D19 and the money rules unchanged |
| `text` | `plainText`, not empty | no `delta` |
| `date` / `datetime` | `YYYY-MM-DD` / RFC 3339 UTC `Z` instant (Q5) | formatted by the client in the display locale; `delta` in days or seconds? (open) |
| `badge` | `{label, color}` | `color` from the existing color tokens |
| `link` | `{label, href}` | `href` is `localHref` only (as D21 for notifications) |

Masking rules stay: a stat the actor would see only masked is absent.

**Open choices.** The discriminator name (`valueType` or a new widget `type`); whether `delta` exists for non-numeric values; whether a `link` stat duplicates the card `href`.

## 3. Next steps

- A separate stage after 0.3.0, with owner decisions for each open choice above.
- Adding a page kind is new optional schema surface; if `page.schema.json` must list `detail` in `props.schema`, the release is `0.4.0-alpha.0`.
- A backend needs a record builder (scope, visibility, masks, commands, relation widgets) and the reveal and command endpoints it already has; a renderer needs a detail view built from the cell renderer and the dashboard grid.
- Fixtures first: a valid detail page per actor in an access case (hidden and masked values, a record outside the scope answering 404), then the schemas.
