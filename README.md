# Browser Gate

A local-only Chrome extension that lets scripts inspect tabs, fetch session credentials, and run TypeScript automations on matching URLs.

The extension connects to a Bun WebSocket bridge on `127.0.0.1:17373`.

## Setup

```sh
bun install
bun run install-extension
```

On macOS the installer also registers the local bridge as a per-user LaunchAgent, so it is available after login without a terminal process. If the extension is not connected yet, the installer opens `chrome://extensions`. Enable Developer mode, remove any older Browser Gate entry, click **Load unpacked**, and choose this repository's `dist` directory. Chrome ignores `--load-extension` since version 137, so this click is needed once per Chrome profile.

For development, leave this running:

```sh
bun run dev
```

It rebuilds changed TypeScript and reloads the connected extension. The CLI starts the local bridge automatically when needed.

## Security

Any web page can open a WebSocket to `127.0.0.1`, so the bridge does not trust localhost alone:

- Requests carrying an `Origin` header come from a browser. The bridge accepts only the extension's own `chrome-extension://<id>` origin, and only for the extension role. Every other origin gets a 403.
- The extension id is pinned by the `key` in `src/manifest.json`, so it is the same in every checkout. The bridge derives the id from that key and refuses to start without it.
- Local clients (`scripts/invoke`, `/reload`) send `Authorization: Bearer <token>`. The token is generated on first run into `~/.config/browser-gate/token` (mode 600) and read from there by the repo's client code. `/health` stays open so other tools can check whether the extension is connected.
- Requests whose `Host` is not `127.0.0.1:17373` or `localhost:17373` are refused, which stops DNS-rebinding pages.

To rotate the token, delete the file and restart the bridge: `launchctl kickstart -k gui/$(id -u)/com.local.browser-gate`.

## Tabs

```sh
scripts/invoke tabs list
scripts/invoke tabs list --group domain --sort title
scripts/invoke tabs list -g none -s url
```

Tabs have stable numbers based on their Chrome window and tab position. `--group` accepts `window`, `domain`, or `none`; `--sort` accepts `position`, `title`, `url`, or `domain`.

## Sessions

```sh
scripts/invoke get-session 4
scripts/invoke get-session https://subscription.cookunity.com/home
scripts/invoke get-session 4 --json
```

The plain command writes only the credential, so it can be piped to another script. When the target is a URL with no open tab, the command opens one, closes it when it finishes (even on failure), and gives focus back to the tab that was active before. `automations run` does the same. `--json` also shows the tab, strategy, credential type, and source.

CookUnity has a dedicated strategy in `src/session-strategies.ts`. It briefly attaches Chrome's network debugger, reloads the selected CookUnity tab, captures the bearer token from its outgoing API request, and immediately detaches. Chrome may show its standard debugging banner during those few seconds. Other sites use the same Authorization-header capture, then storage and cookie fallbacks. Add domain-specific behavior to the same file when a site needs it.

Airbnb uses its full cookie session directly, without attaching the debugger or reloading the tab:

```sh
scripts/invoke get-session https://www.airbnb.com/trips --json
```

The companion `~/code/scripts/airbnb.ts` command uses this connector only with `--refresh-session`. Its `reservations` and `wishlists` commands normally read Airbnb's API using credentials saved in the scripts repo's ignored `.env.local`, without opening browser tabs.

Zindi reads its API token straight from the web app's `localStorage` (`persist:primary` → `cookie` → `auth_token`), also without attaching the debugger or reloading the tab. `zindi.africa` redirects to `zindi.world` and uses the same strategy:

```sh
scripts/invoke get-session https://zindi.world/competitions --json
```

The web app sends the token to `https://api.zindi.world/v1/...` as an `Auth-Token` header, and as an `auth_token=` query parameter on data-file downloads. Zindi's password login sits behind reCAPTCHA, so this is the only scripted way in. Competition pages are public: check a token against `/v1/me`, which answers 401 without one. If that storage entry is ever missing, the strategy falls back to capturing the `auth-token` header from a request to `api.zindi.world`, the way CookUnity's does. A strategy that knows exactly where a site keeps its credential declares it as `storageLocation`; nothing else in storage is scanned for it, so a signed-out tab ends in the sign-in hint instead of some other token-shaped value.

## Automations

Automations live in `src/automations.ts` and are compiled into the extension. They run once whenever a matching URL finishes loading or changes through client-side navigation.

```ts
export const automations: BrowserAutomation[] = [
  {
    id: 'dismiss-example-banner',
    matches: ['*://*.example.com/*'],
    run: () => document.querySelector<HTMLElement>('.banner')?.click(),
  },
];
```

The function must be self-contained because Chrome injects it into the tab. It runs in an isolated world by default; set `world: 'MAIN'` when it needs the page's JavaScript context.

```sh
scripts/invoke automations list
scripts/invoke automations run dismiss-example-banner 4
```
