# Company sign-in (OpenID Connect)

People can sign in to a self-hosted server with their company account — Microsoft Entra ID, Okta, Google Workspace,
Keycloak or any OpenID Connect provider — instead of a pairing code or an emailed code. Who gets in, and at what
level, is the same sign-in list as email sign-in: `a@acme.com` is that person, `@acme.com` is everyone at acme.com,
admins and members as set in Settings → People.

1. At the provider, register a **web application** (a confidential client) with the redirect address
   `https://<your server's address>/api/auth/oidc/callback`, and the scopes `openid email profile`.
2. Give the server, in its environment:

| Name | Value |
|---|---|
| `OMB_OIDC_ISSUER` | the provider's issuer, an `https://` address (Entra: `https://login.microsoftonline.com/<tenant id>/v2.0`) |
| `OMB_OIDC_CLIENT_ID` | the application's client id |
| `OMB_OIDC_CLIENT_SECRET` | the application's client secret |
| `OMB_OIDC_NAME` | the name on the button, such as `Microsoft` or `Okta` |
| `OMB_PUBLIC_URL` | the server's `https://` address, the one registered above |

The pairing page then shows **Sign in with <name>**. The server only offers it with an `https://` public address (or
`http://localhost` while you try it on one computer), and always sends people back to that address, never to one a
request names.

What it checks: the authorization code flow with PKCE, a `state` bound to the browser that started it and used once,
the ID token's signature against the provider's published keys (RS256 or ES256), its issuer, audience, expiry and
nonce, and that the provider vouches for the email address (`email_verified`, or on Entra the optional claim
`xms_edov`: add it under Token configuration, or Entra people are refused). The provider's tokens are not kept; the
result is an ordinary session of this server.

Not on a Cloud home or a hosted workspace: those sign in through their own Admin.
