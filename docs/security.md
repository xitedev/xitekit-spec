# Security model

Normative chapter, added in `0.6.0-alpha.5` by D74 (`docs/decisions.md`). It collects the security rules spread over §6a and §8.3 of `docs/02-schema-contract.md` and the decisions, and completes them. The decisions stay the detailed record; where this chapter and a decision differ, the decision wins and this chapter is the one to fix.

A xitekit UI is meant to run in front of ordinary end users (a client cabinet), not only staff. Every rule here assumes the user is authenticated but untrusted: they can read everything the browser holds, edit every request, replay old requests, and share or bookmark any URL.

## 1. Principles

1. **The server decides; the client only shows.** Every visibility, access and validation decision is made by the server on every request. Nothing on the wire is a grant: a URL, a key, a command, a `can` flag or a token only names something the server checks again.
2. **Absent, not hidden.** What an actor may not see is not sent: no `hidden` flag, no placeholder, no empty shell (§6a.2, D14). Masked values travel masked (§6a.3, Q3); the raw value comes only through an audited reveal (§6a.5).
3. **Deny by default.** An endpoint, table, form, field, command, widget or menu entry without a declared ability and scope is refused, not opened (S8). A backend library makes the safe path the default one: registering a table or form without `authorize` and `scope` fails at build time or answers 403.
4. **Handles, not state.** Whatever the client must send back (selection and locked values, D66; upload tokens, D69; child-form parents, D73) is an opaque server-issued handle bound to actor, login session, target and use. State lives on the server.
5. **One answer per refusal.** A refusal never tells an actor whether something exists outside their scope. Out-of-scope and unknown are the same `404`; every unresolvable handle gets the same status, body and headers, with no early exit (D66 item 8).
6. **Secrets never leave the server unasked.** No secret is in a page prop, a shared prop, a URL, client storage, a log, telemetry or an error body. The one exception is a secret created for the user and shown once (§5): `saveResponse.secret`, and the two-factor setup and recovery codes (`twoFactorResponse`, D76).

## 2. Authentication and session

- Every page and every `/_xk/` endpoint requires an authenticated actor (a cookie session, or the credential of a plain-JSON client without a session, D66 item 2) except the `auth.*` preset pages and endpoints and pages the application explicitly marks as guest. Uploads on guest forms are refused unless the application opts in (D69).
- Every non-`GET` call of a cookie session carries the session's CSRF token (`419` when stale), guest submits of the `auth.*` presets included (login CSRF). Every plain-JSON call under `/_xk/` carries `X-Xitekit: 1` and is refused with `400` without it, before routing and access checks (D24), so a cross-site navigation or `<img>` never reaches a handler.
- `401` always means "no valid session": a failed sign-in or a failed preset submit is a `422` to a JSON client or the `303` of D20 to an Inertia visit (D22), never a `401`. A renderer hands every `401` and `419` to the app's session-expiry handling.
- Sign-in regenerates the session id (no session fixation), and sign-out and sign-in end in a full page load, so no in-memory state of the previous actor survives. The login session is the server's per-login secret (D66 item 2). It is replaced on every actor change: sign-in, sign-out, impersonation start or stop, a password change, "log out other sessions". Replacing it revokes every handle bound to it (D66, D69, D73).
- Session cookies are `Secure`, `HttpOnly` and `SameSite=Lax` (or `Strict`), on HTTPS with HSTS.
- **CORS.** Pages and `/_xk/` answer no foreign origin with `Access-Control-Allow-Origin`, never send `Access-Control-Allow-Credentials` for one, and never allow `X-Xitekit`, `X-Xitekit-Parent` or `X-Inertia` in a cross-origin preflight: the `X-Xitekit` defence (D24) holds only while no foreign origin can pass a preflight.
- **Two-factor (D76).** A correct password of an actor with two-factor opens only a pending challenge in the guest session (new session id, at most 15 minutes, at most 5 failed codes, a per-actor throttle across challenges); the actor is signed in only after the TOTP or recovery code passes. No other path skips the second factor: not a password reset, a remember-me cookie, email verification, an invitation or registration; a remember-device token (app opt-in, hashed, `HttpOnly`) skips only the challenge, never the password. TOTP codes are accepted for one step either side and never twice (the last accepted step is stored); recovery codes are hashed and consumed atomically. The TOTP secret, its `otpauth://` URI and recovery codes are secrets shown once (§5): only in the plain-JSON answers of `profile.twofactor`, with the QR code drawn locally by the renderer. Who must use two-factor, storage and audit are the application's; the confinement guard of a session that must enroll is the core's.
- **No account enumeration.** The `auth.*` presets (login, forgot, register, reset) answer an unknown and a known account with the same message, status and comparable timing.
- The post-login intended URL is a `localHref` (same origin, never an `/_xk/` endpoint) kept in the guest session only, which sign-in replaces; it never carries another actor's state into a new session. A URL confers nothing anyway (D72 item 7).

## 3. Authorization on every endpoint

Order on every call: `400` without `X-Xitekit` (plain-JSON calls), session and CSRF (`401`, `419`), the throttle (`429`, D50), the page-, table- or form-level ability (`403`), the record or row through the actor's scope (`404`), and only then any per-record policy; a record outside the scope is `404`, never `403` (§6a.2). Handles are resolved after session, CSRF and ability, and before or after the record as D66 and D73 say. The exact order per endpoint is in D52, D59, D66, D69, D70, D73 and D94; on form calls with `key` (D70, D94) the record (`404`) comes before the form's ability (`403`), except in a child form (D73 item 5). The `404` for an unknown and for an out-of-scope record come from the same scoped query, so neither status nor timing tells them apart.

| Endpoint | What the server checks on every call | Record |
| --- | --- | --- |
| Page visit, full or partial reload (`only: [...]`) | page ability; the record through the scope (detail and edit pages); what the actor may see of the payload | §6a, D16, D54 |
| Table data, filters, sort, search, pagination | table ability; row scope (`meta.total` counted inside it); hidden columns absent from `sort.allowed`, `filters`, `search`; masked columns not sortable, filterable or searchable | §6a.1–3, D41, D48 |
| Lazy widgets (stat, table, chart) | widget visibility; scope of every figure and row; the URL is not a grant | D14, D56; every chart refresh (D78) re-authorized like the first request and never extending an idle-session window |
| Selection (`selection`) | table ability; state keyed by table id and actor; `all` counts only the scope | Q17, D66 |
| Row, global and bulk commands (`buttons/{key}`, `actions/{key}`) | command ability **per row** (S3), scope of every key, the locked state | D39, D40, D66 |
| Run progress (`actions/runs/{runId}`) and its broadcast channel | `runId` is unguessable (at least 128 bits); the run belongs to the actor and login session; a foreign or unknown run is the same `404` or channel denial; the `xk.run.progress` payload carries counts only and HTTP stays the authority | §3, D82 |
| Notifications channel (Reverb or polling) | private per actor, authorized against actor and login session, closed on every actor change; the `xk.notifications.changed` payload is always `{}`, so content, counts and badges come only through the scoped poll | §8.9, D82 |
| Reorder | model policy, scope of every key, body shape before anything (D52); renderers move only on-screen rows in the default order (D92, D93) | S4, D34, D52, D92, D93 |
| Reveal | `revealable` right, scope of the key, an audit entry per call | §6a.5 |
| Form load (`GET {endpoint}?key=`) | form ability; the record through the scope; fill allowlist (§6a.6) | D59 |
| Options (`options/{name}`) | the field or filter exists for the actor; options only from the actor's scope; dependency values are untrusted (D58); with `key`, the record through the scope first, and the record narrows options, never widens them (D94) | Q6, D42, D58, D94 |
| Generate (`generate/{name}`) | the form's save ability and the record through the scope; generators allowlisted per field; secrets left out of the request and generated from a CSPRNG; `no-store`; a uniqueness suffix only where a `unique` error would tell the same | D81 |
| Resolve, validate | form ability; with `key`, the record through the scope (D70, D94); resolve answers with the load's field rules; validate only what the save would write (no oracle for masked or read-only values); a uniqueness rule counts only records inside the actor's scope, or answers the same message for a taken value outside it as for a free one that fails another rule | D70, D94 |
| Save (`POST`, `PUT {endpoint}/{key}`) | form ability; the record through the scope; masked, read-only, hidden and unknown values ignored (§6a.6); the lock; locked values from the server's store; a submitted or filled key that names a record outside the scope gets the same error as an unknown key and never comes back with a label | Q22, D66, D67 |
| Auth and profile presets, sign-out | login CSRF, throttle (D26, D50), no account enumeration (§2), `current_password` for `profile.password`, session-id regeneration on sign-in, the login session replaced on every actor change; two-factor (D76): the challenge only after a correct password, its lifetime, attempts and per-actor throttle, no path that skips it; `profile.twofactor` actions plain-JSON only (`400` with `X-Inertia`), re-authenticated, refused with `403` when not offered now; the enrollment guard | D20, D22, D26, D76 |
| `return`, `redirect`, intended URL | re-validated as `localHref` by the server before it becomes a `Location` | D40, D54, D21 |
| Upload | form and field ability; content sniffing, size, type | D69 |
| Child forms | the handle, and the parent form's ability and the parent record's scope again on every call | D73 |
| Media and file URLs (`existing`, media cells, media blocks (D77)) | served by an endpoint that checks session and scope on every request; never a guessable public path for private files; signed URLs only as the exception of §4 | this chapter |
| Row links, command `href`s | the target page checks access itself; a link is not a grant | D21 |
| Command palette (`GET /_xk/palette`), notifications | results and notifications only from the actor's scope; palette terms never match masked, hidden, `sensitive` or secret values, cursors re-scoped on every page, `no-store`; marking read only the actor's own | §6, §8.9, D79 |
| Dashboard page commands (D100) | the list filtered for the actor; `link` and `modal` only (no POST endpoint); each modal form authorizes itself on every call | D59, D100 |
| Activity pages (D99) | the record through the scope and the block's visibility on every call; entries filtered as embedded ones; the cursor MACed or encrypted and bound to actor, login session, record and block, a missing or bad one ends the list; filtered before the page is cut; `no-store`; the block's entries discarded on any refusal | D77, D99 |
| Row confirmation text (D96) | server-built plain text naming only the row key and values sent unmasked in that row; rewords a confirmation, never adds, removes or weakens one; malformed shapes drop the command | D96 |
| Brand version (D89) | only on `app` pages to actors who may know it; rejected in `guest` and `auth` layouts | D89 |
| Relation counters and related-table links (D90) | counts and items inside the actor's scope of the related resource; `href` to a related table only when the actor may open it with that filter, never depending on whether rows exist; a single relation outside the scope carries no `id`, `href` or `filter`; relation links `localHref` only; quick filters only for declared filters | D90 |
| Page tabs, user menu (D85, D86) | same-origin `get` links only; an entry or tab the actor may not open is absent; the target page re-authorizes | D85, D86 |
| Locale switch | an allowed locale only; nothing else changes | §6 |
| Menu (`xk.menu`, live `menuBadges`) | an entry the actor may not open is absent and never named in `menuBadges`; badge counts only from the actor's scope; the renderer drops answers from before an actor change | §6, D75 |

Tenant and owner scoping is part of the scope: a tenant is never a filter the client sends. A filter, a search term, a key or a fill value can only narrow what the scope already allows.

## 4. What the wire never carries

- **No secrets in props.** No API key, password or password hash, secret token, session id, CSRF token outside the framework's own channel, private key, internal host or path, stack trace, SQL, or provider error body in `schema`, `data`, `xk`, `errors` or any JSON answer. Sensitive personal data travels masked or not at all; the raw value only through reveal.
- **No authorization internals.** No permission, role or policy names, ability lists or scope conditions on the wire (§6a.1). `can` carries only the booleans the UI needs. `xk.user` is `{id, name, email?, avatar?}` and nothing more (`shared-props.schema.json`); its `id` is not a secret and confers nothing.
- **No raw markup.** Every text is plain text, rendered escaped (§8.2). The only inline markup is the server-sanitized `b`, `i`, `a[href]` subset of `description` and `help`; `rich_text` and `markdown` values are sanitized by the server on save and again by the renderer on display (no script, event handler, `style`, `iframe`, `object`, `javascript:` or `data:` URL). A `component` gets JSON props only; a registered component never renders a prop as HTML.
- **Detail blocks (D77).** An activity entry's `text` and `actor` and a component block's `props` never carry a value hidden from or masked for the actor, nor a secret, handle or token; such an entry is absent or names the field only.
- **Generated passwords (D81)** are the one exception to "no password in any JSON answer": the actor asked for it for their own input, it travels only in the `no-store` plain-JSON answer of `POST {endpoint}/generate/{name}`, is never logged, and lives only in the form state.
- **No secrets in URLs.** Handles, tokens, secrets and passwords never go into a URL (signed media URLs excepted, below), `return`, `Location`, toast or message (D66, D69, D73). Query strings carry only table state (filter values, search terms, sort, page; D72) and `fill` (D59, D73), which servers log: a column or field that holds a secret is never filterable, searchable, sortable or a `fillFrom` source, masked or not, and a password, masked or `sensitive` field is never a `dependsOn` source (dependency values travel in the options query, D58). Renderers drop such values from those queries even if a server declares them.
- **Signed media URLs** are the one named exception to "no grant in a URL": allowed only for media a session-checked endpoint cannot serve (a CDN), with a lifetime in minutes, bound to the object and the actor or login session, never logged, and served with `Referrer-Policy: no-referrer`. They still land in props and the browser history (§7), so a private file prefers the checked endpoint.
- **No secrets in logs.** Servers, proxies and the renderer never log handles and tokens (`state`, `locked`, upload tokens, `X-Xitekit-Parent`), password inputs, revealed values, created secrets, two-factor secrets and codes, or request bodies of auth presets and of `profile.twofactor` actions, or the bodies and answers of `generate/{name}` calls (D81). Query strings are logged redacted where they may carry personal search terms. Error reporters and tracing on both sides redact the same keys and headers.

## 5. A secret shown once

Some records are created with a secret the user must copy once (an API key, a webhook signing secret). The server stores it as a hash when it only verifies it (an API key), otherwise encrypted at rest (a signing secret it must use); either way it never sends it again.

- It travels only in the JSON answer of the save that created it: `saveResponse.secret` (`form.schema.json`), `{label, value}`, on a modal or drawer save or any plain-JSON save, with `Cache-Control: no-store`. A page form submitted by an Inertia visit never gets it (its answer is a `303`, and anything in the next page lands in the page HTML and the browser history), so the creating form is a modal or drawer.
- It never appears in Inertia props, `xk.notify`, a flash message, a `redirect` target, a toast, a log or an error body, and it is never sent again: a later load of the record shows a masked hint at most.
- The renderer shows it once in a dialog with a copy control and `ui.secret.notice`, keeps it only in memory, never in storage, history, the URL or telemetry, and drops it when the dialog closes. The dialog closes only through an explicit control (not escape or a click outside, whatever `modal.closeOnEscape` says). The value is rendered as text, not in a form control, and is excluded from session-replay and DOM-capture tools. A save answer with a `secret` and a `redirect` shows the secret first and follows the redirect after the dialog closes; for a child form (D73) the dialog shows before the answer goes back to the parent.
- A renderer never resends automatically a save whose answer was lost (as D69 item 9); the application offers to regenerate or revoke the secret instead.
- One secret per answer, printable ASCII without spaces (at most 4096 characters). Multi-line secrets (PEM keys) are not covered in 1.0 (D97); an application that hands one over does it in its own plain-JSON answer with `no-store`, never in page props, under the rest of this section.

- The two-factor setup (`secret`, `otpauthUri`) and recovery codes (`twoFactorResponse`, D76) follow the same rules: plain-JSON answers only, shown once, memory only; the QR code is drawn locally as inline SVG or canvas (no remote service, no `data:` URL needed) and a download of the codes is a `Blob` built on the user's request.

## 6. Response headers

On every authenticated page and every `/_xk/` answer:

- `Cache-Control: no-store`. A lazy stat MAY use `private, max-age=N` (D56) only with `Vary: Cookie` or an actor-specific URL, and sign-out sends `Clear-Site-Data: "cache"`. Pages after sign-out must not come back from the back-forward cache.
- `Referrer-Policy: same-origin` (at least `strict-origin-when-cross-origin`), because page URLs may carry widget state and search terms (D72) and data links may leave the app.
- `X-Content-Type-Options: nosniff`.
- A Content-Security-Policy header with at least `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'` and `frame-ancestors 'none'` (or `'self'`; a header, since `<meta>` cannot carry it); `script-src` without `'unsafe-inline'` and `'unsafe-eval'` (nonces or hashes for the inlined page). Media hosts and a websocket host other than `'self'` (`connect-src`) are listed explicitly.
- External links (`navHref`, external menu items, data links that leave the app) carry `rel="noopener noreferrer"`.
- Uploaded files are served with their detected type, `nosniff` and `Content-Security-Policy: sandbox; default-src 'none'`, as `Content-Disposition: attachment` unless they are raster images (`image/png`, `image/jpeg`, `image/gif`, `image/webp`, `image/avif`) shown inline; SVG and every other type are never served inline from the app's origin (or are served from a separate, cookieless origin) (D69).
- A server-side renderer (SSR) shares no per-user state between requests and caches no rendered authenticated page.

## 7. Browser history

Inertia keeps every page object (props included) in `history.state`, and the first page is inlined in the HTML.

Inertia restores a page from `history.state` without a request, so `no-store` does not stop the next user of a shared browser from pressing back after sign-out.

- Servers MUST set the Inertia page key `encryptHistory: true` on every authenticated page and `clearHistory: true` on the first page after an actor change (sign-in, sign-out, impersonation start or stop). `clearHistory` rotates the key that `encryptHistory` uses, so the two go together. History encryption needs a secure context (HTTPS). The page envelope allows both keys (`envelope.schema.json` is open for protocol fields; `page/valid/encrypted-history.json`).
- Renderers keep handles only in the page object or the loaded form, never elsewhere (D66 item 3), so clearing history clears them too.
- Nothing in §4 may be in a page object even when history is encrypted: encryption protects against another user of the same browser, not against the user.

## 8. Renderer duties

- Render every text escaped; build no HTML from data; follow only `localHref` targets for navigation and same-origin `endpoint`s for calls, computed as D25 says; serialize the page query with the WHATWG `application/x-www-form-urlencoded` serializer, so every key and value is percent-encoded (D72, D74 vectors); for the queries of D58 and D59 a server treats literal and percent-encoded brackets as the same key.
- Send `X-Xitekit: 1` on plain-JSON calls, CSRF on non-`GET` calls, handles only to their own endpoints, and `X-Xitekit-Parent` only to the child form's endpoints.
- Never persist props, handles, tokens or secrets outside the page object and component memory; never log them or send them to telemetry.
- Treat `can`, `visible` and `readonly` as display hints; never send a masked value back as if it were a value.
- Fail closed on payloads that break the contract (D51): render an error, not a partial form.

## 9. Conformance

Machine-checked today:

- `check:schema`: closed objects for every payload and protocol body (the Inertia envelope is open by design for protocol keys), `localHref` and `endpoint` patterns, masked cells without raw keys (B1), password values never echoed (D20), two-factor codes never echoed and setup and recovery codes consistent (D76), handle formats (D66, D69, D73), child refs only on field refs and from key-like sources (D73), unique names (D68).
- `check:cases` with `leaks`: the access cases `scoping`, `options-scope` (D101), `validate-scope` (D102), `resolve-scope` (D103), `column-hidden`, `masked-sort-blocked`, `reveal-audit`, `form-readonly`, `fill-ignores-masked`, `filter-invalid-422`, `table-query-rules`, `page-form-errors`, `rate-limited-submit`, `reorder-invalid`, `reorder-policy`, `dashboard-widgets` and the two-factor cases `two-factor-*` (D91, with the account scoped to the guest steps and the credentials and codes as automatic leak values: challenge lifetime, attempts, per-actor throttle, replay, no bypass through reset or remember-me, settings `actions`, the enrollment guard, replayed against D76 with a TOTP oracle) scan every body an actor receives for values they must not see. `action-per-row-policy`, `hidden-not-saved` and `locked-selection` check statuses and effects but declare no `leaks` yet.

Not yet machine-checked: reorder calls of widget tables (D92: scope, ability, `sortableRows` on the widget table's own endpoint), a page table without `sortableRows` answering 404 and the renderer's default-order and on-screen-keys rule (D93), relation counters, related-table links and single-relation scope (D90), run progress and channel authorization (D82), the generate endpoint (D81), the palette search scope and its masked-value oracle (D79), options dependency values, `key` and search (the basic options scope is the required case `access/options-scope`, D101), resolve options, computed values, readonly patches and `isRequiredWhen` over hidden fields (live validation and resolve are the required cases `access/validate-scope` and `access/resolve-scope`, D102, D103), upload and media access, child-form handles, palette and notifications scope, detail blocks (absent blocks, activity entries without hidden or masked values, component props, D77), chart scope and refresh (D78), `menuBadges` scope and no-naming of absent entries, account enumeration, the two-factor one-time setup and codes, `no-store` on their answers, the remember-device cookie attributes, concurrent use of one recovery code, the challenge page title and a successful confirm or disable (D91 security note), row confirmation text without masked or reveal-only values (D96), activity pages (D99), response headers, history keys and the one-time secret. They are tracked as SEC-1 to SEC-3 in `docs/backlog.md`; until they are cases, every backend or renderer PR that touches one of them gets a security review against this chapter.
