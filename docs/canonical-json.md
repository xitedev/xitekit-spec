# Canonical JSON

Shared fixtures must round-trip to the same bytes on PHP, Rust, and JavaScript. This file defines that byte form. The checker is `scripts/check-canonical.mjs`.

The rules below apply to every JSON file under `fixtures/`. They are inspired by [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) (JSON Canonicalization Scheme) for key order and numbers, with pretty-printing so fixtures stay readable.

## Encoding and layout

- UTF-8, no BOM.
- Line endings are LF (`\n`). CR and CRLF are not canonical.
- Pretty-printed with two-space indent, a single space after each `:`, and a comma at the end of every non-final member or array element line — the layout produced by `JSON.stringify(value, null, 2)` in ECMAScript.
- The file ends with exactly one trailing newline.
- No trailing spaces, no trailing commas, no comments, no `undefined`.

## Objects and arrays

- Object keys are sorted lexicographically by UTF-16 code unit order (the order of JavaScript `Object.keys(obj).sort()`). For the ASCII and BMP keys used in this spec, that is the same as Unicode code point order.
- Sorting is recursive: every nested object is sorted the same way.
- Arrays keep their existing order. Only the objects inside them are sorted.
- Duplicate keys are forbidden.

## Numbers

- JSON numbers, not quoted strings, unless a schema explicitly types the value as a string (for example decimal money amounts).
- No `NaN`, `Infinity`, or `-Infinity`.
- No leading `+`, no leading zeros, no trailing decimal zeros.
- Integers are written without a decimal point or exponent (`1`, not `1.0` or `1e0`).
- Serialization must match ECMAScript `JSON.stringify` (shortest round-trip form). If a file's number literal does not survive parse-then-stringify unchanged, it is not canonical.

## Time

- Instants are JSON strings, not numbers.
- Canonical form is UTC RFC 3339 with a `Z` suffix: `2026-12-04T12:00:00Z`.
- Offsets such as `+00:00` or `+02:00` are not canonical.
- Fractional seconds are omitted unless a schema says they are significant.
- Date-only values (`2026-12-04`) stay dates; do not coerce them into instants.

The checker flags any string that looks like an RFC 3339 / ISO-8601 datetime and does not end in `Z`.

## Strings and literals

- String escaping matches ECMAScript `JSON.stringify`.
- `true`, `false`, and `null` are lowercase.

## What the checker does

`scripts/check-canonical.mjs` parses each fixture, recursively sorts object keys, serializes with `JSON.stringify(value, null, 2)` plus a trailing newline, and compares the result to the file bytes. A mismatch fails CI. It also rejects datetime strings that are not UTC with `Z`.
