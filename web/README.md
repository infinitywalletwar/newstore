# The web app

newstore's browser app: React with TypeScript, built by Vite. ADR 0037 (`docs/adr/0037-the-web-app-in-react.md`) says why; `ARCHITECTURE.md` in this folder is the map for anyone who writes a page.

Node 26.12.1 or later. Every command runs in `web/`.

## Commands

| Command                   | What it does                                                                                                                                         |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm ci --ignore-scripts` | Installs exactly what `package-lock.json` lists. No package's install script runs (`.npmrc` says so as well).                                        |
| `npm run start:mock`      | The app on http://localhost:4201 with every API call answered from fixtures. Nothing else has to run. See [the mock API](#the-mock-api).             |
| `npm start`               | The app on https://localhost:4200 against the local stack: `/api`, `/auth` and the sign-in callbacks go to the front door on https://localhost:8443. |
| `npm test`                | The unit tests: Vitest in jsdom, no browser. `npm run test:watch` reruns them on a change; `npx vitest run src/pages/home` runs one folder.          |
| `npm run lint`            | ESLint.                                                                                                                                              |
| `npm run format:check`    | Prettier's check; `npm run format` rewrites the files.                                                                                               |
| `npm run build`           | Type-checks (`tsc -b`), then bundles into `dist/`. Fails when the first load passes 500 kB or contains Leaflet, hls.js or the SignalR client.        |

CI's `web` job runs `npm ci --ignore-scripts`, the lint, the format check, the tests and the build. Run the last four before a commit.

`npm start` needs the stack (`docker compose up -d --wait` in the repository's root). Its certificate is self-signed, made by `@vitejs/plugin-basic-ssl` ("untrusted certificates which still allows to access the page after proceeding a wall with warning", the plugin's README), so the browser asks before it opens the page. The dev server answers on HTTPS because the session cookie has the `__Host-` prefix, which a browser accepts only from an HTTPS page (ADR 0024); it keeps port 4200 because the realm and the gateway list `https://localhost:4200`.

## What the build prints

The numbers are those of commit df5baaf; yours follow the code.

```
[plugin newstore:bundle-budget] first load: 437.3 kB of 500.0 kB (JavaScript and CSS, not compressed)
  assets/index-<hash>.js                         384.1 kB
  assets/index-<hash>.css                         53.2 kB
```

After it Vite lists every file of `dist/` and warns that one chunk is over 500 kB. That chunk is hls.js (578 kB), which only a page with a player fetches; ADR 0037 says why it stays as it is.

The first load is the entry chunk, every chunk it imports statically, and their style sheets (`build/bundle-budget.ts`). A page other than the home page is a chunk of its own and is not in it. Its CSS is: Tailwind writes one style sheet for the whole app.

## The mock API

`npm run start:mock` is for looking at a page: its layout, its states, a click through a purchase. It is the Vite dev server with one more plugin (`mock/`), which answers `/api`, `/auth` and the tracking hub from data in memory. Restarting the server puts the data back. No build contains it, and it proves nothing: the proof that the app works is `tests/e2e` against the real stack.

### Switching the visitor

Add `?mock=` to any address of the app. The flags are kept in a cookie until you change them.

| Address                                     | The visitor                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/?mock=`                                   | Signed in as Ada Buyer, everything has data. The default.                                                                                                                                                                                                                                                                                       |
| `/?mock=signed-out`                         | Signed out. "Sign in" in the header signs in and comes back.                                                                                                                                                                                                                                                                                    |
| `/?mock=empty`                              | Every list is empty.                                                                                                                                                                                                                                                                                                                            |
| `/?mock=error`                              | Every read of the API answers 503, as the front door does when the gateway is down.                                                                                                                                                                                                                                                             |
| `/?mock=slow`                               | Every API call takes 1.2 s longer: the skeletons stay on screen.                                                                                                                                                                                                                                                                                |
| `/studio?mock=no-channel`                   | Signed in, but with no channel yet, as a new account: Catalog refuses the first Create video with `no-channel`, and the studio asks to open a channel. Opening one drops the flag; its slug stays taken until the server restarts (the four fixture channels' slugs, such as `orbital-kitchen`, are taken from the start). The lists are Ada's. |
| `/studio/videos/s-published?mock=reserved`  | Signed in; a buyer reserves a copy just before every change of an edition, so saving a new price of the open edition is refused with `edition-locked` and the edition is locked on the next read.                                                                                                                                               |
| `/studio/videos/s-unsold?mock=catalog-down` | Signed in; creating an edition answers 503 `dependency-unavailable`, as Inventory does when it cannot ask Catalog who owns the video.                                                                                                                                                                                                           |
| `/?mock=signed-out,slow`                    | Flags combine with commas.                                                                                                                                                                                                                                                                                                                      |

### Addresses worth opening

| Address                                                                                                                                | What it shows                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                                                                                                                                    | 52 videos on three pages, newest first: 26 of four channels, 24 of the archive channel and the two the visitor published. `v5` and `v11` have no thumbnail; `v8`'s thumbnail is a broken link. Each card's channel name leads to the channel.                                                                                |
| `/?q=zeppelin`                                                                                                                         | A search that finds nothing.                                                                                                                                                                                                                                                                                                 |
| `/videos/v1`                                                                                                                           | Digital and DVD on sale, USB sold out. The player plays a public HLS test stream (it needs the internet). The channel's name under the title leads to the channel.                                                                                                                                                           |
| `/videos/s-published`                                                                                                                  | One of the visitor's own videos as a buyer sees it, with the editions managed at `/studio/videos/s-published`. Buying a copy of the open edition here locks it there.                                                                                                                                                        |
| `/videos/v2`                                                                                                                           | The last 2 DVD copies of 10.                                                                                                                                                                                                                                                                                                 |
| `/videos/v3`, `/videos/v4`                                                                                                             | Digital only; nothing for sale.                                                                                                                                                                                                                                                                                              |
| `/videos/v5`, `/videos/v8`                                                                                                             | Still being processed (no player); a playlist that is missing (the player's error).                                                                                                                                                                                                                                          |
| `/videos/nope`                                                                                                                         | A 404.                                                                                                                                                                                                                                                                                                                       |
| `/orders/reserved`, `paying`, `completed-digital`, `completed-dvd`, `completed-dvd-late`, `expired`, `failed`, `refunding`, `refunded` | One order in every status. These never change. `completed-dvd` has a shipment; `completed-dvd-late` never gets one.                                                                                                                                                                                                          |
| Buy on a video's page                                                                                                                  | A new order: Pay opens a mock checkout with one button, and the order completes 3 s after it. A DVD's shipment appears 4 s later and drives for 40 s. Buying the USB edition of `v1` is a 409 "Sold out."                                                                                                                    |
| `/shipments/moving`                                                                                                                    | A courier that drives the same trip about once a minute, pushed over the mock's SignalR hub. Reload to see it again.                                                                                                                                                                                                         |
| `/shipments/delivered`, `/shipments/nope`                                                                                              | A delivered shipment; a 404.                                                                                                                                                                                                                                                                                                 |
| `/orders/session-expired`, `/shipments/session-expired`                                                                                | The gateway's 401 for a session that ended by itself: the shell's notice, and what the page does then.                                                                                                                                                                                                                       |
| `/studio`                                                                                                                              | A row in every upload state, and two published videos. A new upload is "processed" 6 s after its last part; a file whose name contains `broken` fails as `unreadable`.                                                                                                                                                       |
| `/studio?status=Published`, `/studio?q=upload`, `/studio?sort=title`, `/studio?status=Failed&q=zzz`                                    | The studio's list filtered by status, searched by title, sorted by title, and with filters that match nothing. The address is the state: reload it or share it.                                                                                                                                                              |
| `/studio/videos/s-published`                                                                                                           | One of the visitor's published videos with an edition in every state: open (Digital, 4.99), locked (DVD, 37 of 100 sold, 3 held), sold out (DVD, 10 of 10) and ended (Digital, 12 of 50). Changing, ending and creating editions work, with Inventory's refusals; buying the open edition on `/videos/s-published` locks it. |
| `/studio/videos/s-unsold`, `/studio/videos/v1`, `/studio/videos/nope`                                                                  | A published video with no editions yet; a video that is not the visitor's; an id that is no video.                                                                                                                                                                                                                           |
| `/studio/videos/s-draft`, `s-uploading`, `s-processing`, `s-failed`, `s-expired`                                                       | A draft's page says what the draft waits for, by its latest upload: no file yet, an upload that stopped, a file being converted (Check again), a file that failed, an upload that ended. Inventory refuses an edition of any of them with `video-not-published`.                                                             |
| `/channels/long-take`, `/channels/orbital-kitchen`                                                                                     | A channel with 24 videos on two pages; one with 7 on one page.                                                                                                                                                                                                                                                               |
| `/channels/ada-workshop`, `/channels/quiet-room`, `/channels/nope`                                                                     | The visitor's own channel (what the studio published); a channel that has published nothing; a 404.                                                                                                                                                                                                                          |
| `/me/copies`                                                                                                                           | Four copies: a DVD on its way, a digital one to download, a delivered DVD, a USB. Each row names its video's channel, a link to the channel's page.                                                                                                                                                                          |

### A screenshot without opening a browser

With the mock running, the installed Chrome takes one in headless mode. Use a throwaway profile, so your own Chrome is left alone:

```sh
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars \
  --user-data-dir="$(mktemp -d)" --window-size=1440,900 --virtual-time-budget=6000 \
  --screenshot=home.png "http://localhost:4201/?mock=signed-out"
```

Headless Chrome's window is never narrower than 500 px (measured on Chrome 159: `--window-size=390,844` gives `innerWidth` 500). For a phone, `/mock-frame` shows the app in a frame of the width you ask for, centred in the window:

```sh
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars \
  --user-data-dir="$(mktemp -d)" --window-size=500,844 --virtual-time-budget=6000 \
  --screenshot=phone.png "http://localhost:4201/mock-frame?width=390&height=844&src=%2F%3Fmock%3Dsigned-out"
sips -c 844 390 phone.png   # cuts the middle 390 px out of the 500
```

Open a guarded page (`/studio`, `/me/copies`, `/shipments/…`) signed in. With `--virtual-time-budget`, headless Chrome did not finish on an address that goes through the sign-in first (`/studio?mock=signed-out`: observed on Chrome 159, cause not established), so give the command a time limit of your own.

## The app this one replaced

Until ADR 0037 the web app was Angular. Its last version is in git: `git show bae1009:web/src/app/orders/order-page.component.ts` prints one of its files, and `git ls-tree -r --name-only bae1009 web/src` lists them. The unit tests here kept the names its specs had, so a test can be read next to the spec it came from.
