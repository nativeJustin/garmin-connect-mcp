# Garmin Connect MCP

A single-owner, read-only MCP server for the official Garmin Connect Personal API. Built with TypeScript, Cloudflare Workers, Cloudflare Agents and MCP SDK v2. No unofficial scraping and no Garmin login credentials.

## Tools

- `get_daily_summary`, `get_activities`, `get_activity_details`
- `get_sleep`, `get_hrv`, `get_heart_rate`, `get_heart_rate_zones`
- `get_body_battery`, `get_stress`, `get_vo2_max`
- `get_body_composition`, `get_steps`, `get_weekly_summary`

Dates are inclusive YYYY-MM-DD local calendar dates; Garmin-native units and null/missing values are preserved. The weekly summary combines the four upstream datasets for analysis; it is not a Garmin Training Readiness score. The activities tool returns a next offset for paging. Long range requests are chunked; overly large results require smaller requests.

## Setup

1. Clone this repository and run `npm ci` (Node 24 or newer).
2. Run `npm run typecheck && npm test && npm run build`.
3. Create a Garmin Personal API key from [Garmin Connect](https://developer.garmin.com/gc-developer-program/personal/personal-api/). Keep the key private.
4. Create a Cloudflare Worker named `garmin-connect-mcp`, with Workers Builds connected to this repository's main branch. Alternatively run `npx wrangler login` and `npm run deploy`. Wrangler can provision the OAUTH_KV namespace; if not, create and bind a KV namespace in the dashboard (binding name OAUTH_KV).
5. Obtain the base URL of your Worker. In GitHub Settings > Developer settings > OAuth Apps, register an OAuth app with the Worker base URL as homepage and the Worker base URL plus `/callback` as the authorization callback URL. Generate a client secret.
6. In your Worker Settings > Variables and Secrets, add these bindings (do not put real values in the repository):

| Binding | Type | Value |
|---|---|---|
| GARMIN_API_KEY | Secret | Your Garmin Personal API key |
| GITHUB_CLIENT_ID | Secret | The GitHub OAuth application's client ID |
| GITHUB_CLIENT_SECRET | Secret | Its client secret |
| GITHUB_OWNER_ID | Text | Your immutable numeric GitHub user ID |
| MCP_RESOURCE | Text | https://your-worker.your-subdomain.workers.dev/mcp |
| OAUTH_KV | KV binding | Dedicated OAuth KV namespace |

You can also use `npx wrangler secret put GARMIN_API_KEY` and equivalent commands for OAuth credentials. Do not enter secrets into shell command arguments, chat, screenshots, or committed files. For local development copy .dev.vars.example to .dev.vars and supply local test credentials; the OAuth flow requires a configured HTTPS origin.
7. Redeploy. Verify `GET /health` returns only status, and an anonymous request to `/mcp` returns 401 and OAuth discovery metadata (never a tool result).
8. In ChatGPT web, open Plugins > Add custom MCP server. Set the HTTPS MCP_RESOURCE URL, OAuth authentication, dynamic registration and authorize using your GitHub account. Install the plugin and test a known day of Garmin data. Custom MCP feature availability depends on your ChatGPT account.

## Separate personal accounts

A second personal deployment can use `wrangler.secondary.jsonc` on the same source branch. Configure a separate Worker called `garmin-connect-mcp-secondary`, with its build deploy command set to `npx wrangler deploy --config wrangler.secondary.jsonc`. Use a dedicated OAuth application and KV namespace for that Worker, even if the two deployments use the same trusted GitHub identity. Configure its own Garmin Personal API key and canonical MCP resource URL as runtime bindings. Never reuse the first account's Garmin key, OAuth grant storage, or GitHub client secret. Each personal account must consent before connecting its data to a shared AI account. Give the plugins distinct names so their data cannot be confused.

## Deployment safety

The Worker fails closed when secrets or configuration are missing. GitHub OAuth identity is matched against a numeric owner ID on every MCP request. PKCE is required; consent is session-bound and short-lived. We use Cloudflare's OAuth provider for MCP client registration, token issuance and refresh, and never persist the upstream GitHub token. Garmin access tokens are cached only in the Worker isolate and refreshed on expiry/401. The Worker does not persist health records; common account identifiers and coordinates are filtered from tool responses, but activity names/descriptions may still contain private details. Do not use a shared ChatGPT account or share conversations unless you are comfortable revealing that data.

For revocation, disconnect the plugin, revoke access from GitHub, and revoke the Garmin key. For immediate Worker-side access revocation, remove or replace GITHUB_OWNER_ID and GARMIN_API_KEY, and delete the dedicated OAuth KV namespace if you need to invalidate all outstanding grants. A public repo does not make deployed health data public.

Tests use synthetic fixtures and do not contact Garmin. Live Garmin validation and OAuth connection are deployment steps.

## References

- [Garmin Personal API FAQ](https://developer.garmin.com/gc-developer-program/personal/personal-faq/)
- [Garmin Personal API Swagger](https://developer.garmin.com/gc-developer-program/personal/swagger-docs/)
- [Cloudflare remote MCP](https://developers.cloudflare.com/agents/model-context-protocol/guides/remote-mcp-server/)
- [Cloudflare OAuth provider](https://github.com/cloudflare/workers-oauth-provider)
