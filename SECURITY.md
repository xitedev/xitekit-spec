# Security policy

## Supported versions

Before 1.0 only `main` is supported. After 1.0, the latest 1.x release is supported.

## Reporting a vulnerability

Report privately through GitHub: **Security → Report a vulnerability** on this repository (private vulnerability reporting, once it is enabled for the repository). Do not open a public issue or pull request for a vulnerability.

We aim to acknowledge a report within 3 working days and to agree on a fix plan within 14 days. We credit reporters who want credit once a fix is published.

## In scope

A flaw in the contract, its fixtures or its checks that lets a conforming server or renderer:

- show data outside the actor's scope (rows, columns, options, counts, labels, notifications, search results);
- skip an authorization check, or accept a write the actor may not make;
- run markup or script from server data in the renderer (XSS);
- follow an open redirect or an off-origin link the contract says it must refuse;
- leak a secret (password, token, one-time code, masked value) into props, URLs, logs, storage or history;
- tell whether an account or phone number exists where the contract says it must not.

## Out of scope

- Bugs in a single package ([xitekit-rs](https://github.com/xitedev/xitekit-rs), [xitekit-vue](https://github.com/xitedev/xitekit-vue), [xitekit-php](https://github.com/xitedev/xitekit-php)): report them in that repository.
- Issues that need a compromised server, browser or device.
- Missing hardening that the contract leaves to the application (`docs/security.md` says which duties belong to the application).
- Rate limits or denial of service against an application built on xitekit. A flaw in the contract's own rate-limit rules (429 answers, throttled cases) is in scope.
