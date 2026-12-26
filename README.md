# OAuth Readiness

**How hard is it to ship your own OAuth app, and what will block you?** Per-provider guides for developers moving a Composio toolkit from the managed OAuth app to their own, plus a live research agent that writes the same guide for any app on request.

- **Live:** https://oauth-readiness-saloni-garg.vercel.app
- **Library:** 10 guides chosen for varied setup problems (GitHub, Outlook, Salesforce, DocuSign, Gmail, Shopify, Slack, X, Xero, Spotify)
- **Live generation:** type any app name or website. An agent reads the provider's docs, checks Composio's toolkit page, probes the provider's live OAuth endpoints and returns a validated guide in about 2–4 minutes. The share link holds the whole guide, so it opens for anyone without a database.

## The problem, as I understood it

A **provider OAuth app** is the client registration (client ID, secret, redirect URI, approved scopes) that represents *your product* to Google, Slack and the rest. Every end user who clicks "connect" creates a **connection**: a token grant issued through that app. Composio provides a managed app for 159 of the 1,089 OAuth toolkits in its [directory](https://docs.composio.dev/toolkits/managed-auth). That covers prototyping. In production, though, the consent screen shows Composio's name, the quota is shared across all Composio customers, and you only get the scopes Composio was approved for. The other 930 toolkits have no managed app at all.

The steps ("click here, paste this") are rarely the hard part, and Composio's toolkit pages already cover many of them. What developers can't easily find out is **how long until real customers can connect, what could block them, what it costs, and what they must do themselves.** The library shows how much that varies:

| Provider | Difficulty | To test | To production (hands-on · wait) | What actually gates you |
|---|---|---|---|---|
| GitHub | easy | 5–15 min | 20–60 min · 0–7 d | Customer org owners must approve OAuth Apps |
| Outlook | moderate | 20–45 min | 1–4 h · 0–10 d | Tenant admin consent for Mail/Calendar scopes |
| Salesforce | moderate | 20–40 min | 4–16 h · 0–5 d | Other orgs need your app in a managed package they install |
| DocuSign | hard | 15–30 min | 30–90 min · 0–2 d | Paid account + Go-Live; Partner Program for multi-customer |
| Gmail | hard | 20–45 min | 10–40 h · 2–13 wk | Restricted scopes → verification + annual paid CASA assessment |
| Shopify | hard | 20–45 min | 16–48 h · 5–30 d | App Store review, protected data, IP allowlist (new rules 2026–27) |
| Slack | hard | 15–30 min | 4–16 h · 0–12 wk | Non-Marketplace apps: 1 req/min on conversation history |
| X | hard | 20–45 min | 30–90 min · none | Pay-per-use credits; you pay for every user's calls |
| Xero | hard | 15–30 min | 30 min–8 h · 0–60 d | Free plan caps at 5 orgs; >50 needs certification |
| Spotify | gated | 15–30 min | 1–3 h · 7–60 d | 5-user cap; Business tier needs KYB + approval |

The same "register an app, paste the keys" task ranges from five minutes to a quarter of a year, and the reason is different every time.

## Key decisions

1. **Answer "how long until production" before "where do I click".** Every guide opens with a difficulty verdict, then two milestones: **test** (you plus a few test users) and **production** (any customer, at scale). For half the library these differ by weeks, so a single time estimate would mislead.
2. **Hands-on time and waiting time are kept apart.** Agents can shrink hands-on time; nothing shrinks a review queue. A developer plans differently around 40 hours of work than around 40 days of waiting.
3. **Gates are first-class.** Each review, assessment, paid tier, user cap or admin-consent requirement is listed with what triggers it (often one scope) and whether it blocks. That is where most of the developer's risk sits.
4. **Every step has an owner: Agent, Together or You.** Agents can research, draft scope justifications, privacy policies, demo-video scripts and Slack manifests, build the Composio auth config, probe URLs and test connections. Logins, identity and business verification, payment, legal acceptance and recording your own app stay with you. Discovery documents are also checked for dynamic client registration, the one case where an agent could register the app itself.
5. **Every claim carries its evidence.** `S` is a source that was read, `P` is a live probe that was run, and *inferred* means nothing directly supports it. Each guide ends with "What we tested", its sources, and "What we could not verify". I preferred a visible *inferred* label to padding claims with loosely related citations.
6. **Scoped to the Composio context.** The directory is parsed from Composio's docs. Each guide starts from the toolkit page (callback URL, default scopes, managed or not) and flags where Composio's defaults cause trouble: Gmail's default `https://mail.google.com/` scope forces CASA, Slack's default `search:read` can't pass Marketplace review, Salesforce's "Local" distribution state only works in your own org, and Composio's DocuSign config defaults to production.
7. **Zero running cost.** Gemini's free tier does the reasoning, Tavily's keyless API does search and page reading (Google Search grounding is no longer free), and Vercel Hobby hosts it. A paid model would research more deeply, but a take-home shouldn't need a credit card to evaluate.
8. **Shareable without infrastructure.** Live guides are compressed into the URL fragment (deflate + base64url, about 9 KB), so sharing needs no database and nothing stored server-side. Guides also export as Markdown or JSON.

## How the agents were used

- **Library research:** one research agent per provider, each told to read official docs, look for recent policy changes, run 2–6 unauthenticated probes (discovery documents, an authorize request with a fake client ID and Composio's callback, token-endpoint error formats, console login walls) and write a guide that conforms to [`schema/guide.schema.json`](schema/guide.schema.json).
- **Independent verification:** for 4 guides, chosen for having the most surprising or highest-stakes claims, a second agent got only the guide file and re-checked its highest-impact claims against primary sources. Results are in [`data/verification/`](data/verification). Corrections were applied, and each guide shows a verification table.
- **Live agent** ([`lib/agent.js`](lib/agent.js)): Google Gemini on the **free tier**, using function calling with six tools that run on this server ([`lib/tools.js`](lib/tools.js)): `web_search` and `read_page` (Tavily, keyless), `composio_lookup`, `oauth_discovery`, `probe_authorize` and `http_probe`. Phase 1 researches until the model calls `done_researching`. Phase 2 writes the guide as JSON constrained by the schema, then validates it, including that every evidence ID resolves; failures go back to the model to fix. If one free model's daily quota runs out, the agent moves to the next free model. Progress streams to the browser as NDJSON. The library itself was researched and checked with Claude Code subagents.

### What verification found

| Guide | Claims checked | Confirmed | Corrected | Contradicted | Unverifiable | Most important fix |
|---|---|---|---|---|---|---|
| Salesforce | 10 | 3 | 4 | 1 | 2 | **Contradicted:** cross-org access needs a released 2GP managed package each customer installs (the guide had an admin approving the app after a first connection). Production effort rose from 1–4 h to 4–16 h. |
| Slack | 12 | 9 | 3 | 0 | 0 | Unlisted public distribution is for pilots only: Slack's API terms make the Marketplace the channel for commercial apps. |
| Spotify | 15 | 10 | 3 | 0 | 2 | The claim that "Spotify said the app stops working if Premium lapses" was the agent's own inference; the endpoint removals apply only to apps created after 11 Feb 2026. |
| X | 13 | 11 | 2 | 0 | 0 | "Basic/Pro only for existing subscribers" isn't supported (X says they "remain available"); consent with zero credits is untested, now labelled as such. |
| **Total** | **50** | **33** | **12** | **1** | **4** | |

The pattern was consistent: research agents got the structure and most facts right, but **over-stated** in two ways. They turned their own inference into a provider statement ("Spotify said the app stops working if Premium lapses": no source says that), and they generalised a rule past its scope (Spotify's endpoint removals apply only to apps created after 11 Feb 2026). Both are exactly the errors a developer would act on, which is why the evidence labels and the verification pass exist.

## Setup

Requires Node 20+.

```bash
npm install
cp .env.example .env          # add a free GEMINI_API_KEY from aistudio.google.com (only for live generation)
npm run dev                   # http://localhost:4321
```

- `npm run check`: validate every library guide (schema + evidence IDs)
- `npm run build:library`: copy guides and verification logs into `public/` and rebuild the index
- `npm run generate -- "Notion" "HubSpot"`: grow the library with the same live agent (writes `data/guides/*.json`); feed it names from `public/data/composio-directory.json` to work toward 100
- `node tests/agent-loop.test.js`: offline test of the agent loop against a fake Gemini API (model fallback, tool calls, validation rejection, acceptance)

**Deploy (Vercel, Hobby plan):** import the repo, set `GEMINI_API_KEY`, deploy. `vercel.json` serves `public/` and gives `api/generate.js` a 300 s limit. Without a key, the library still works and live generation says it isn't configured. Optional: `TAVILY_API_KEY` (free key, higher search limit than keyless), `GEMINI_MODEL` (comma-separated fallback order), `ACCESS_CODE` (share the site as `/?code=…`), `RATE_PER_IP_PER_HOUR` (default 6).

## Limitations

- **No real app was registered and no account was connected.** That needs logins and accepting provider terms, and the brief says to keep credentials out. "Tested" means unauthenticated probes of live endpoints. They show how an endpoint behaves, not that an app will be approved.
- **Review times are rarely published.** Ranges come from the provider where possible, otherwise from vendor or community reports, and the evidence label says which.
- **Policies move fast.** Six of the ten guides depend on a change made or announced in 2025–2026 (X pay-per-use, Spotify's tiers, Slack's rate limits, Shopify's IP allowlist, GitHub's expiring tokens for new apps, Xero's pricing). Guides carry their generation date, and live generation can rebuild any of them.
- **Runs at zero cost, so it has free-tier limits.** The Gemini free tier and Tavily's keyless search are rate-limited, so a burst of live requests can hit a daily cap. The agent then falls back to other free models, and repeat requests for the same app come from a 6-hour cache. Free-tier Gemini requests may be used by Google to improve its products; only public app names and public docs are sent. Live generation takes about 2–4 minutes per guide, because free models are often busy and the agent switches between them.
- **Only 4 of 10 library guides** were independently re-checked. The rest are labelled accordingly.
- **Salesforce's primary docs block automated readers**, so that guide leans more on secondary sources (see its verification table).
