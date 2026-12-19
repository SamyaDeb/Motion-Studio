# Browser authentication on additional trusted hosts

OpenMotion can serve browser login, account APIs and Google One Tap on more than one exact HTTPS host using the same identity provider, PostgreSQL session store and Redis cache. The canonical deployment keeps its existing configuration (`APP_PUBLIC_ORIGIN`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, and `OIDC_CALLBACK_URL`).

## API runtime configuration

Opt in by injecting the optional `OIDC_TRUSTED_HOSTS` environment variable into the **API process**. Its value is a JSON array of additional host entries:

```json
[
  {
    "origin": "https://secondary.example.com",
    "clientId": "secondary-web-client",
    "callbackUrl": "https://secondary.example.com/auth/callback",
    "postLogoutRedirectUri": "https://secondary.example.com/",
    "cookieDomain": null
  }
]
```

For a confidential client, inject its `clientSecret` field from the deployment's secret store into this JSON. Never commit the populated value or log the environment variable. A public client omits that field; it never inherits the canonical client's secret. All entries share the configured `OIDC_ISSUER`, scopes and identity claims.

The canonical host is implicit, so do not repeat it in the array. Each additional host must be unique, distinct from legacy redirect, preview and static playable hosts, and an exact HTTPS origin without a path, query or fragment. Its callback must be the exact same-origin `/auth/callback`; the logout destination must also belong to that origin. `cookieDomain: null` is required and means omit the Domain attribute (host-only cookies); sharing session or transaction cookies across sibling hosts is not supported.

## Deployment requirements

- Register the exact client and redirect/logout URIs with the existing identity provider. Register the additional One Tap origin and corresponding Google audience with the upstream identity service. OpenMotion does not create or modify upstream registrations.
- Route the additional host's browser authentication and API paths to the same API. Preserve the external HTTP Host at the trusted ingress and restrict ingress to the intended hosts. Do not derive auth configuration from the browser Origin or forwarded-host headers.
- Provide the normal TLS and access controls, and independently configure storage and preview access for additional browser origins where needed. The auth map does not change ingress, S3 CORS, preview frame policies, payment-provider registration or MCP metadata.
- Roll out the same configuration to all API replicas. Additional-host OIDC state and desktop handoff records are isolated from canonical transactions, while user and session persistence stays shared.

When the map is present, browser auth endpoints and session-cookie API authentication reject unlisted hosts. Cookie mutations, logout, One Tap and browser tracking validate the selected origin, not a union of all configured origins. Hosted Studio logout revokes its local session without ending the upstream OpenDesign session; desktop-marked sessions use the selected client's configured end-session destination. Existing primary-host logout parameters are unchanged. Without the opt-in variable, single-host behavior is unchanged.

MCP OAuth authorization continues to use the canonical origin. This configuration changes browser authentication only and does not advertise a second MCP issuer or resource.

## Verification

Verify both the canonical and additional host independently: authorization request parameters, OIDC callback and cancellation, session resolution and mutation origin checks, logout and cookie clearing, and One Tap challenge/exchange. Verify a session on one host remains usable after signing out of a separate session on the other host. Deterministic tests cover these boundaries; real provider sign-in, proxy routing and browser cookie acceptance require a deployed environment and authorized test account.
