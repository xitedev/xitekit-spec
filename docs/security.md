# Security model

Normative chapter, added in `0.6.0-alpha.5` by D74 (`docs/decisions.md`). It collects the security rules spread over §6a and §8.3 of `docs/02-schema-contract.md` and the decisions, and completes them. The decisions stay the detailed record; where this chapter and a decision differ, the decision wins and this chapter is the one to fix.

A xitekit UI is meant to run in front of ordinary end users (a client cabinet), not only staff. Every rule here assumes the user is authenticated but untrusted: they can read everything the browser holds, edit every request, replay old requests, and share or bookmark any URL.

## 1. Principles

1. **The server decides; the client only shows.** Every visibility, access and validation decision is made by the server on every request. Nothing on the wire is a grant: a URL, a key, a command, a `can` flag or a token only names something the server checks again.
2. **Absent, not hidden.** What an actor may not see is not sent: no `hidden` flag, no placeholder, no empty shell (§6a.2, D14). Masked values travel masked (§6a.3, Q3); the raw value comes only through an audited reveal (§6a.5).
3. **Deny by default.** An endpoint, table, form, field, command, widget or menu entry without a declared ability and scope is refused, not opened (S8). A backend library makes the safe path the default one: registering a table or form without `authorize` and `scope` fails at build time or answers 403.
4. **Handles, not state.** Whatever the client must send back (selection and locked values, D66; upload tokens, D69; child-form parents, D73) is an opaque server-issued handle bound to actor, login session, target and use. State lives on the server.
5. **One answer per refusal.** A refusal never tells an actor whether something exists outside their scope. Out-of-scope and unknown are the same `404`; every unresolvable handle gets the same status, body and headers, with no early exit (D66 item 8).
6. **Secrets never leave the server unasked.** No secret is in a page prop, a shared prop, a URL, client storage, a log, telemetry or an error body. The one exception is a secret created for the user and shown once (§5).

## 2. Authentication and session

- Every page and every `/_xk/` endpoint requires an authenticated session except the `auth.*` preset pages and endpoints and pages the application explicitly marks as guest. Uploads on guest forms are refused unless the application opts in (D69).
- Every non-`GET` call carries the session's CSRF token (`419` when stale). Every plain-JSON call under `/_xk/` carries `X-Xitekit: 1` and is refused with `400` without it, before routing and access checks (D24), so a cross-site navigation or `<img>` never reaches a handler.
- `401` always means "no valid session": a failed sign-in or a failed preset submit is a `422` to a JSON client or the `303` of D20 to an Inertia visit (D22), never a `401`. A renderer hands every `401` and `419` to the app's session-expiry handling.
- The login session is the server's per-login secret (D66 item 2). It is replaced on every actor change: sign-in, sign-out, impersonation start or stop, a password change, "log out other sessions". Replacing it revokes every handle bound to it (D66, D69, D73).
- Session cookies are `Secure`, `HttpOnly` and `SameSite=Lax` (or `Strict`), on HTTPS with HSTS.
- The post-login intended URL is a `localHref` (same origin, never an `/_xk/` endpoint) kept in the guest session only, which sign-in replaces; it never carries another actor's state into a new session. A URL confers nothing anyway (D72 item 7).

## 3. Authorization on every endpoint

Order on every call: `400` without `X-Xitekit` (plain-JSON calls), session and CSRF (`401`, `419`), the throttle (`429`, D50), the ability of the page, table or form (`403`), the record or row through the actor's scope (`404`), handles (D66, D69, D73), then validation and side effects. Scope narrows before ability, so a row outside the scope is `404`, never `403` (§6a.2).

| Endpoint | What the server checks on every call | Record |
| --- | --- | --- |
| Page visit, full or partial reload (`only: [...]`) | page ability; the record through the scope (detail and edit pages); what the actor may see of the payload | §6a, D16, D54 |
| Table data, filters, sort, search, pagination | table ability; row scope (`meta.total` counted inside it); hidden columns absent from `sort.allowed`, `filters`, `search`; masked columns not sortable, filterable or searchable | §6a.1–3, D41, D48 |
| Lazy widgets (stat, table) | widget visibility; scope of every figure and row; the URL is not a grant | D14, D56 |
| Selection (`selection`) | table ability; state keyed by table id and actor; `all` counts only the scope | Q17, D66 |
| Row, global and bulk commands (`buttons/{key}`, `actions/{key}`) | command ability **per row** (S3), scope of every key, the locked state | D39, D40, D66 |
| Run progress (`actions/runs/{runId}`) and its broadcast channel | the run belongs to the actor and login session; channel authorization checks the same | §3 |
| Reorder | model policy, scope of every key, body shape before anything (D52) | S4, D34, D52 |
| Reveal | `revealable` right, scope of the key, an audit entry per call | §6a.5 |
| Form load (`GET {endpoint}?key=`) | form ability; the record through the scope; fill allowlist (§6a.6) | D59 |
| Options (`options/{name}`) | the field or filter exists for the actor; options only from the actor's scope; dependency values are untrusted (D58) | Q6, D42, D58 |
| Resolve, validate | form ability; validate only what the save would write (no oracle for masked or read-only values) | D70 |
| Save (`POST`, `PUT {endpoint}/{key}`) | form ability; the record through the scope; masked, read-only, hidden and unknown values ignored (§6a.6); the lock; locked values from the server's store | Q22, D66, D67 |
| Upload | form and field ability; content sniffing, size, type | D69 |
| Child forms | the handle, and the parent form's ability and the parent record's scope again on every call | D73 |
| Media and file URLs (`existing`, media cells) | served by an endpoint that checks session and scope, or by short-lived signed URLs bound to the object; never a guessable public path for private files | this chapter |
| Row links, command `href`s | the target page checks access itself; a link is not a grant | D21 |
| Command palette, notifications | results and notifications only from the actor's scope; marking read only the actor's own | §6, §8.9 |
| Locale switch | an allowed locale only; nothing else changes | §6 |
| Menu (`xk.menu`) | an entry the actor may not open is absent; badge counts only from the actor's scope | §6 |

Tenant and owner scoping is part of the scope: a tenant is never a filter the client sends. A filter, a search term, a key or a fill value can only narrow what the scope already allows.

## 4. What the wire never carries

- **No secrets in props.** No API key, password or password hash, secret token, session id, CSRF token outside the framework's own channel, private key, internal host or path, stack trace, SQL, or provider error body in `schema`, `data`, `xk`, `errors` or any JSON answer. Sensitive personal data travels masked or not at all; the raw value only through reveal.
- **No authorization internals.** No permission, role or policy names, ability lists or scope conditions on the wire (§6a.1). `can` carries only the booleans the UI needs. `xk.user` is `{id, name, email?, avatar?}` and nothing more (`shared-props.schema.json`).
- **No raw markup.** Every text is plain text, rendered escaped (§8.2). The only inline markup is the server-sanitized `b`, `i`, `a[href]` subset of `description` and `help`; `rich_text` and `markdown` values are sanitized by the server on save and again by the renderer on display (no script, event handler, `style`, `iframe`, `object`, `javascript:` or `data:` URL). A `component` gets JSON props only; a registered component never renders a prop as HTML.
- **No secrets in URLs.** Handles, tokens, secrets and passwords never go into a URL, `return`, `Location`, toast or message (D66, D69, D73). Query strings carry only table state (filter values, search terms, sort, page; D72) and `fill` (D59, D73), which servers log: a column or field that holds a secret is never filterable, searchable, sortable or a `fillFrom` source, masked or not, and a password, masked or `sensitive` field is never a `dependsOn` source (dependency values travel in the options query, D58). Renderers drop such values from those queries even if a server declares them.
- **No secrets in logs.** Servers, proxies and the renderer never log handles and tokens (`state`, `locked`, upload tokens, `X-Xitekit-Parent`), password inputs, revealed values, created secrets or request bodies of auth presets. Query strings are logged redacted where they may carry personal search terms. Error reporters and tracing on both sides redact the same keys and headers.

## 5. A secret shown once

Some records are created with a secret the user must copy once (an API key, a webhook signing secret). Only the server stores it, as a hash.

- It travels only in the JSON answer of the save that created it: `saveResponse.secret` (`form.schema.json`), `{label, value}`, on a modal or drawer save or any plain-JSON save, with `Cache-Control: no-store`. A page form submitted by an Inertia visit never gets it (its answer is a `303`, and anything in the next page lands in the page HTML and the browser history), so the creating form is a modal or drawer.
- It never appears in Inertia props, `xk.notify`, a flash message, a `redirect` target, a toast, a log or an error body, and it is never sent again: a later load of the record shows a masked hint at most.
- The renderer shows it once in a dialog with a copy control and `ui.secret.notice`, keeps it only in memory, never in storage, history, the URL or telemetry, and drops it when the dialog closes. A save answer with a `secret` and a `redirect` shows the secret first and follows the redirect after the dialog closes.

## 6. Response headers

On every authenticated page and every `/_xk/` answer:

- `Cache-Control: no-store` (a lazy stat MAY use `private, max-age=N`, D56). Pages after sign-out must not come back from the back-forward cache.
- `Referrer-Policy: same-origin` (at least `strict-origin-when-cross-origin`), because page URLs may carry widget state and search terms (D72) and data links may leave the app.
- `X-Content-Type-Options: nosniff`.
- A Content-Security-Policy with at least `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'` and `frame-ancestors 'none'` (or `'self'`); no `unsafe-eval`. Media hosts are listed explicitly.
- Uploaded files are served with their detected type, `Content-Disposition: attachment` unless they are images shown inline, and never from the app's own origin path without those headers (D69).

## 7. Browser history

Inertia keeps every page object (props included) in `history.state`, and the first page is inlined in the HTML.

- Servers SHOULD set the Inertia page keys `encryptHistory: true` on authenticated pages and `clearHistory: true` on the first page after an actor change (sign-in, sign-out, impersonation). The page envelope allows both keys (`envelope.schema.json` is open for protocol fields; `page/valid/encrypted-history.json`).
- Renderers keep handles only in the page object or the loaded form, never elsewhere (D66 item 3), so clearing history clears them too.
- Nothing in §4 may be in a page object even when history is encrypted: encryption protects against another user of the same browser, not against the user.

## 8. Renderer duties

- Render every text escaped; build no HTML from data; follow only `localHref` targets for navigation and same-origin `endpoint`s for calls, computed as D25 says; percent-encode every key and value it puts into a query (`application/x-www-form-urlencoded`, as `URLSearchParams` does; D72 vectors).
- Send `X-Xitekit: 1` on plain-JSON calls, CSRF on non-`GET` calls, handles only to their own endpoints, and `X-Xitekit-Parent` only to the child form's endpoints.
- Never persist props, handles, tokens or secrets outside the page object and component memory; never log them or send them to telemetry.
- Treat `can`, `visible` and `readonly` as display hints; never send a masked value back as if it were a value.
- Fail closed on payloads that break the contract (D51): render an error, not a partial form.

## 9. Conformance

Machine-checked today:

- `check:schema`: closed objects, `localHref` and `endpoint` patterns, masked cells without raw keys (B1), password values never echoed (D20), handle formats (D66, D69, D73), child refs only on field refs and from key-like sources (D73), unique names (D68).
- `check:cases` with `leaks`: access cases under `fixtures/access/` (scoping, hidden columns, masked sort, reveal audit, read-only forms, fill allowlist, hidden values not saved, locked selection, per-row command policy, dashboard widgets, rate limits, reorder failures) scan every body an actor receives for values they must not see.

Not yet machine-checked (follow-up tasks for the case DSL and the package backlogs): run progress and channel authorization, options scoping, resolve and validate oracles, upload and media access, child-form handles, palette and notifications scope, response headers, and the one-time secret. Until then they are review items: every PR to a backend or renderer that touches one of them gets a security review against this chapter.
