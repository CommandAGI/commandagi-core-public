# the Chrome Web Store: state and what is left

The publisher account is **hello@commandagi.com** (registered; a trader account, its address the San Francisco office). Chrome lets no extension script the Web Store or its
dashboard, so the dashboard is filled by hand, from this page. Everything to paste is here; everything to upload is in
`~/Downloads/commandagi-chrome-store/` on the owner's desktop (made from this folder and `dist/`).

## 1. account settings (once)

| field | value |
|---|---|
| Publisher display name | `CommandAGI` |
| Contact email | `hello@commandagi.com` (Google sends a code to verify it) |
| Trader declaration | **This is a trader account** (commandAGI INC. publishes for its business) |
| Address | `4596 Mission St, Ste 1, San Francisco, CA 94112, United States` (the office and commercial mail address; the company file's `office`) |
| Phone (trader) | the owner's choice: it is shown publicly on the listing (EU rule) |

## 2. the item

**New item** → upload `commandagi-chrome-0.1.0.zip`: `dist/` without source maps and without the manifest's `key`
(the store refuses `key`; the store gives the item its own id, see § 5).

## 3. store listing

| field | value |
|---|---|
| Description | `text/en/description.txt` (and each language's file under **Add language**) |
| Category | Productivity › Tools |
| Language | English |
| Store icon | `images/icon-128.png` (the brand's ⌘ tile at 96 px in 16 px of transparent margin; `chrome-store` in packages/appkit/brand/logo.config.json) |
| Screenshots | `images/screenshot-1-sign-in.png`, `images/screenshot-2-options.png` (1280 × 800, the real popup and options page) |
| Small promo tile | `images/promo-small-440x280.png` |
| Official URL / homepage | `https://commandagi.com` |
| Support URL | `https://commandagi.com/support` |

## 4. privacy practices

**Single purpose:** Puts this browser on the person's CommandAGI account as a machine, so that agents the person gives a
grant can see and act in its tabs.

**Permission justifications:**

- `debugger`: sends trusted mouse and keyboard input to a tab, takes tab screenshots and reads a page's accessibility
  tree, only for a tab an agent the person granted is working in. Chrome shows its debugging bar while it does.
- `tabs`: lists the tabs' titles and addresses so an agent can choose one and the person can pin one.
- `identity`: opens the window where the person signs in to CommandAGI and approves this browser (OAuth with PKCE).
- `nativeMessaging`: detects the CommandAGI desktop app on this computer and hands it the tabs instead of registering a
  second machine.
- `storage`: keeps this browser's connection, its install id and the pinned tab across Chrome's service-worker restarts.
- Host permissions (`api.commandagi.com`, `api-dev.commandagi.com`, `127.0.0.1`, `localhost`): the extension's own
  calls to put the browser on the account, and to pair with the CommandAGI app on this computer. It injects nothing
  into any site.

**Remote code:** No.

**Data usage** (what leaves the browser, to CommandAGI only, when an agent the person granted works in a tab): tick
**Website content** (screenshots and page text of the tab the agent works in) and **Web history** (the open tabs'
titles and addresses, when an agent lists them). Tick the three certifications: not sold to third parties, not used
for purposes unrelated to the single purpose, not used for creditworthiness or lending.

**Privacy policy:** `https://commandagi.com/legal/privacy`

## 5. distribution, review, and after

- Visibility: Public. Regions: all. Free.
- Test instructions for the reviewer: "Create a free account at https://commandagi.com, then click the extension's
  icon and Sign in to CommandAGI. Approve CommandAGI for Chrome; the popup then shows the browser as signed in."
- **The item:** `nhhldapenlloiooabmhiigbogcjjapoa` (made 2026-11-22). Its `https://nhhldapenlloiooabmhiigbogcjjapoa.chromiumapp.org/`
  is a redirect of `commandagi-chrome` (migration 0817), so a store install signs in. Once the listing is approved, an
  agent sets `HOST_APPS.chrome.url` to `https://chromewebstore.google.com/detail/nhhldapenlloiooabmhiigbogcjjapoa`
  (`packages/domain/world/capabilities.js`), so "Get the Chrome extension" links it.
- **Submit for review** (the owner's click: it publishes). Done: public since 2026-11-23, and `HOST_APPS.chrome.url`
  links the listing.

## 6. every later version: a script

`node scripts/release/publish-chrome.mjs` uploads and submits a version, as the service account
`chrome-web-store@commandagi.iam.gserviceaccount.com` (docs/deploy.md § the Chrome extension). The store lets that
account act only once the publisher adds it: Developer Dashboard (signed in as hello@commandagi.com) → **Account** →
**Service accounts** → add `chrome-web-store@commandagi.iam.gserviceaccount.com` → **Save**. Until then the script
stops with the store's 403 and says so.

The listing's fields (icon, screenshots, promo tile, description) are not in the API; change them in the dashboard
from § 3.
