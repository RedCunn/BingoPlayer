# Bingo server

A music bingo for a room full of phones. The laptop plays the songs from a Spotify playlist; every player opens a
public link on their phone, writes their name and gets a card. No dependencies: Node 20.6 or later.

The server opens two doors:

| Door | Address | Who | What |
|---|---|---|---|
| Admin | `http://127.0.0.1:5500` | Only the laptop, never published | Spotify login, rounds, next song, claims, QR to join |
| Players | `http://127.0.0.1:5501` | Published with Tailscale Funnel | Join with a name, the card, line and bingo |

The players' door answers only the player page and its API, so nobody outside can reach the controls.

## How a game goes

1. The admin starts a round: every player gets a new card of 16 songs (4 rows of 4). With more than 16 songs in the
   playlist, each player gets a different random choice; with exactly 16, everyone has the same songs in a different
   order. With fewer than 16, the round does not start.
2. The admin plays songs one by one with **Siguiente canción**; each one plays from the beginning until the next one
   or **Pausa**.
3. Players tap the songs they recognise. **¡Línea!** checks that a whole row or column is marked and has played; **¡Bingo!**
   checks the whole card. The first valid line and the first valid bingo win, and the bingo ends the round.
4. Claims, good and bad, show on the admin page; the good ones also pop up on every phone.

Players, cards and the round are saved in `data/state.json`, so a restart keeps the game where it was. Delete that
file to start from zero. The Spotify session is saved in `data/spotify-session.json`: the server renews the token every
hour on its own and gives it to the admin page, so the music does not stop when it expires and a restart needs no new
login. Delete that file (or remove the app from your Spotify account) to log out.

## Set up

1. Create an app at <https://developer.spotify.com/dashboard> with the Web API and the Web Playback SDK, and register
   the redirect URI `http://127.0.0.1:5500/hello.html`. Spotify no longer accepts `localhost`.
2. Copy `.env.example` to `.env` and fill in the client id, the client secret and the playlist (its id or its link).
3. In the folder above, run `npm install` once so Bootstrap is there.
4. Here, run `npm start` and open `http://127.0.0.1:5500/hello.html` in Chrome. Playing needs Spotify Premium.

## Publish the players' door with Tailscale Funnel

Players need nothing installed: Funnel gives a public `https://` address that any phone opens on any network. Only
the laptop runs Tailscale.

1. Start Tailscale on the laptop and log in: `tailscale up`.
2. In the admin console, **DNS**: enable **MagicDNS** and **HTTPS Certificates**.
3. In **Access controls**, let the laptop use Funnel by adding to the policy:

   ```json
   "nodeAttrs": [
       { "target": ["autogroup:member"], "attr": ["funnel"] }
   ]
   ```

   If the policy already has `nodeAttrs`, add the entry to it. If you skip this step, the command below prints a link
   that enables it for you.
4. Publish the players' door: `tailscale funnel --bg 5501`. It prints the public address, such as
   `https://laptop.your-tailnet.ts.net/`.
5. Put that address in `.env` as `PUBLIC_URL` and restart the server: the admin page shows it with a QR code.
6. When the game is over, close the public address: `tailscale funnel --https=443 off` (or `tailscale funnel reset`).

The address may take a minute to work the first time, while Tailscale gets its certificate.

## Endpoints

Players' door (also on the admin door):

| Route | What it does |
|---|---|
| `POST /api/join` | `{ name }` → `{ name, token }`; the token goes in `Authorization: Bearer` |
| `GET /api/me` | The player's name, card and round |
| `GET /api/events?token=` | Live events: `round`, `cards`, `claim` |
| `POST /api/claim` | `{ kind: 'line' \| 'bingo', marked: [trackId] }` → whether it is valid, and why not |

Admin door only:

| Route | What it does |
|---|---|
| `GET /login`, `POST /auth-code` | Spotify login; loads the playlist |
| `GET /admin/state`, `GET /admin/events` | Everything for the admin page, and when it changes |
| `POST /admin/playlist/reload` | Reads the playlist again, for songs added in Spotify |
| `POST /admin/players/remove`, `POST /admin/players/remove-disconnected` | Takes players out; their pages go back to joining |
| `POST /admin/round/start` | A new round with new cards |
| `POST /admin/song/next` | The next song, never repeated within a round |
| `POST /admin/round/finish` | Ends the round without a bingo |

## Tests

`npm test`
