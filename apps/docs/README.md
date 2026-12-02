# Unelora documentation

The public documentation site is a Next.js 16 + Fumadocs app. User-facing content lives in `content/docs`; the repository's top-level `docs` folder remains available for implementation notes and detailed platform records.

## Develop

From the repository root:

```bash
pnpm install
pnpm docs:dev
```

The site opens at `http://localhost:3000` and redirects `/` to `/docs`.

## Verify

```bash
pnpm docs:build
pnpm --filter @unelora/docs types:check
pnpm --filter @unelora/docs lint
```

The changelog checks releases in `yunyminaya/Unelora` first, then includes the original `milind-soni/OpenMausBot` releases and legacy updater archive. Upstream builds are identified as upstream; they are not Unelora releases. Results are cached for five minutes.

## Deploy to Vercel

This deploys only the documentation site. It does not deploy the Electron app, local harness, credentials, agents, or user data.

1. Import the `yunyminaya/Unelora` repository into a Vercel project.
2. Set **Root Directory** to `apps/docs` and keep the detected **Next.js** framework settings.
3. Set the production branch to `main`.
4. Set `NEXT_PUBLIC_SITE_URL` to the HTTPS URL of a domain you control.
5. Add that same domain under **Settings → Domains**, then deploy.

Do not configure inherited upstream domains unless you have explicit control of them. No Unelora production domain or deployment is configured by this repository change.

For an immediate changelog refresh after each desktop release, create a Vercel Deploy Hook for the production branch and save it in the GitHub repository as the `DOCS_DEPLOY_HOOK_URL` Actions secret. Without the optional hook, the next normal docs deployment still pulls the current published releases.
