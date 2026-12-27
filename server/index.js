import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createBingo, GameError } from './game.js';
import { createSpotify } from './spotify.js';

/** A variable of .env without the spaces a value may carry around it. */
const env = name => process.env[name]?.trim() || undefined;

const ADMIN_PORT = Number(env('PORT') ?? 5500);
const PLAYER_PORT = Number(env('PLAYER_PORT') ?? 5501);
const FRONT_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const STATE_FILE = env('STATE_FILE') ?? fileURLToPath(new URL('./data/state.json', import.meta.url));
const SESSION_FILE = join(dirname(STATE_FILE), 'spotify-session.json');
const BODY_MAX_BYTES = 16_384;
const HEARTBEAT_MS = 20_000;
const PLAYER_FILES = { '/': 'jugar.html', '/jugar.css': 'jugar.css', '/jugar.html': 'jugar.html', '/jugar.js': 'jugar.js' };
const CONTENT_TYPES = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.jpeg': 'image/jpeg',
    '.jpg': 'image/jpeg',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml'
};

const missing = ['SPOTIFY_CLIENT_ID', 'SPOTIFY_CLIENT_SECRET', 'SPOTIFY_PLAYLIST_ID'].filter(name => !env(name));

if (missing.length > 0) {
    console.error(`Missing in server/.env: ${missing.join(', ')}. Copy .env.example to .env and fill it in.`);
    process.exit(1);
}

const playlistId = playlistIdOf(env('SPOTIFY_PLAYLIST_ID'));
const spotify = createSpotify({
    clientId: env('SPOTIFY_CLIENT_ID'),
    clientSecret: env('SPOTIFY_CLIENT_SECRET'),
    onSession: session => writeJson(SESSION_FILE, session),
    redirectUri: env('SPOTIFY_REDIRECT_URI') ?? `http://127.0.0.1:${ADMIN_PORT}/hello.html`,
    saved: readJson(SESSION_FILE)
});
const bingo = createBingo({
    cols: Number(env('CARD_COLS') ?? 4),
    rows: Number(env('CARD_ROWS') ?? 4),
    saved: readJson(STATE_FILE)
});
const streams = { admin: new Set(), players: new Map() };

/** What both doors answer: joining, a player's own view, their live updates and their claims. */
const playerRoutes = {
    'POST /api/join': async (request, response) => {
        const { name } = await readBody(request);
        const player = bingo.join(name);

        changed({ admin: true });
        sendJson(response, 201, { name: player.name, token: player.token });
    },

    'GET /api/me': (request, response) => {
        const view = bingo.playerView(tokenOf(request));

        if (!view) {
            sendJson(response, 401, { error: 'No estás en la partida: vuelve a apuntarte.' });

            return;
        }

        sendJson(response, 200, view);
    },

    'GET /api/events': (request, response) => {
        const token = tokenOf(request);

        if (!bingo.playerOf(token)) {
            sendJson(response, 401, { error: 'No estás en la partida.' });

            return;
        }

        const { id } = bingo.playerOf(token);

        openStream(response, () => {
            streams.players.delete(response);
            notifyAdmin();
        });
        streams.players.set(response, id);
        sendEvent(response, 'round', bingo.publicRound());
        notifyAdmin();
    },

    'POST /api/claim': async (request, response) => {
        const { kind, marked } = await readBody(request);
        const claim = bingo.claim(tokenOf(request), kind, marked);

        changed({ admin: true, round: claim.isValid });
        broadcastPlayers('claim', { isValid: claim.isValid, kind: claim.kind, name: claim.name });
        sendJson(response, 200, claim);
    }
};

/** Only on the laptop: the Spotify login and the controls of the game. */
const adminRoutes = {
    ...playerRoutes,

    'GET /login': (_request, response) => {
        response.writeHead(302, { Location: spotify.authorizeUrl() }).end();
    },

    'POST /auth-code': async (request, response) => {
        const { code } = await readBody(request);
        const session = await spotify.exchangeCode(code);

        bingo.loadSongs(await spotify.playlistTracks(playlistId));
        console.log(`Logged in to Spotify; the playlist has ${bingo.songCount()} songs.`);
        changed({ admin: true, round: true });
        sendJson(response, 200, {
            accessToken: session.accessToken,
            expirationDate: new Date(session.expiresAt).toISOString()
        });
    },

    'GET /token': async (_request, response) => {
        if (!spotify.isLoggedIn()) {
            sendJson(response, 401, { error: 'Conecta Spotify.' });

            return;
        }

        sendJson(response, 200, await spotify.currentToken());
    },

    'GET /admin/state': (_request, response) => {
        const view = bingo.adminView();
        const connected = new Set(streams.players.values());

        sendJson(response, 200, {
            ...view,
            players: view.players.map(player => ({ ...player, isConnected: connected.has(player.id) })),
            isLoggedIn: spotify.isLoggedIn(),
            publicUrl: env('PUBLIC_URL') ?? `http://127.0.0.1:${PLAYER_PORT}`
        });
    },

    'GET /admin/events': (_request, response) => {
        openStream(response, () => streams.admin.delete(response));
        streams.admin.add(response);
        sendEvent(response, 'state', {});
    },

    'POST /admin/round/start': (_request, response) => {
        const round = bingo.startRound();

        changed({ admin: true, cards: true, round: true });
        sendJson(response, 200, round);
    },

    'POST /admin/round/finish': (_request, response) => {
        const round = bingo.finishRound();

        changed({ admin: true, round: true });
        sendJson(response, 200, round);
    },

    /** Reads the playlist again, so songs added in Spotify can play and go into the next cards. */
    'POST /admin/playlist/reload': async (_request, response) => {
        if (!spotify.isLoggedIn()) {
            sendJson(response, 409, { error: 'Conecta Spotify antes de actualizar la lista.' });

            return;
        }

        const before = bingo.songCount();

        bingo.loadSongs(await spotify.playlistTracks(playlistId));
        console.log(`Playlist reloaded: ${before} -> ${bingo.songCount()} songs.`);
        changed({ admin: true, round: true });
        sendJson(response, 200, { after: bingo.songCount(), before });
    },

    'POST /admin/players/remove': async (request, response) => {
        const { id } = await readBody(request);

        sendJson(response, 200, { removed: removePlayers([id]) });
    },

    'POST /admin/players/remove-disconnected': (_request, response) => {
        const connected = new Set(streams.players.values());
        const ids = bingo
            .adminView()
            .players.filter(player => !connected.has(player.id))
            .map(({ id }) => id);

        sendJson(response, 200, { removed: removePlayers(ids) });
    },

    'POST /admin/song/next': (_request, response) => {
        const song = bingo.nextSong();

        changed({ admin: true, round: true });
        sendJson(response, 200, song);
    }
};

listen(ADMIN_PORT, adminRoutes, servedFromFront, 'Admin (only this laptop)');
listen(PLAYER_PORT, playerRoutes, servedForPlayers, 'Players (publish this one with Tailscale Funnel)');

function listen(port, routes, fileOf, label) {
    createServer(async (request, response) => {
        const { pathname } = new URL(request.url, 'http://localhost');
        const route = routes[`${request.method} ${pathname}`];

        try {
            if (route) {
                await route(request, response);
            } else if (request.method === 'GET') {
                await serveFile(fileOf(pathname), response);
            } else {
                sendJson(response, 404, { error: 'Not found' });
            }
        } catch (error) {
            if (error instanceof GameError) {
                sendJson(response, 409, { code: error.code, error: error.message });
            } else {
                console.error(error);
                sendJson(response, error.status ?? 500, { error: error.message });
            }
        }
    }).listen(port, '127.0.0.1', () => console.log(`${label}: http://127.0.0.1:${port}`));
}

/** Takes players out and closes their open pages, which go back to the join form. */
function removePlayers(ids) {
    const removed = ids.map(id => bingo.removePlayer(id)).filter(Boolean);
    const gone = new Set(removed.map(({ id }) => id));

    for (const [stream, id] of streams.players) {
        if (gone.has(id)) {
            sendEvent(stream, 'removed', {});
            stream.end();
        }
    }

    changed({ admin: true });

    return removed.map(({ name }) => name);
}

function notifyAdmin() {
    for (const stream of streams.admin) {
        sendEvent(stream, 'state', {});
    }
}

/** Tells the open pages what changed and saves the game, so a restart keeps the players and their cards. */
function changed({ admin = false, cards = false, round = false }) {
    saveState();

    if (admin) {
        notifyAdmin();
    }

    if (cards) {
        broadcastPlayers('cards', {});
    }

    if (round) {
        broadcastPlayers('round', bingo.publicRound());
    }
}

function broadcastPlayers(event, data) {
    for (const stream of streams.players.keys()) {
        sendEvent(stream, event, data);
    }
}

function openStream(response, onClose) {
    response.writeHead(200, {
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Content-Type': 'text/event-stream; charset=utf-8',
        'X-Accel-Buffering': 'no'
    });
    response.write(': open\n\n');

    const heartbeat = setInterval(() => response.write(': ping\n\n'), HEARTBEAT_MS);

    response.on('close', () => {
        clearInterval(heartbeat);
        onClose();
    });
}

function sendEvent(response, event, data) {
    response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function tokenOf(request) {
    const header = request.headers.authorization ?? '';

    return header.startsWith('Bearer ')
        ? header.slice(7)
        : (new URL(request.url, 'http://localhost').searchParams.get('token') ?? '');
}

/** Accepts the bare id or the playlist link Spotify copies to share it. */
function playlistIdOf(value) {
    return value.match(/playlist[/:]([A-Za-z0-9]+)/)?.[1] ?? value.trim();
}

/** A JSON file of data/, or null when it is missing or broken. */
function readJson(file) {
    try {
        return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
    } catch (error) {
        console.error(`Could not read ${file}, ignoring it:`, error.message);

        return null;
    }
}

function writeJson(file, data) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(data));
}

function saveState() {
    writeJson(STATE_FILE, bingo.toJSON());
}

async function readBody(request) {
    let body = '';

    for await (const chunk of request) {
        body += chunk;

        if (body.length > BODY_MAX_BYTES) {
            throw Object.assign(new Error('Request too large'), { status: 413 });
        }
    }

    try {
        return body ? JSON.parse(body) : {};
    } catch {
        throw Object.assign(new Error('Invalid JSON'), { status: 400 });
    }
}

function sendJson(response, status, body) {
    response.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(body));
}

/** The admin door serves the whole front, never the server's own files nor git. */
function servedFromFront(pathname) {
    const path = normalize(join(FRONT_DIR, decodeURIComponent(pathname === '/' ? '/hello.html' : pathname)));
    const isInside = path.startsWith(FRONT_DIR + sep);
    const isPrivate = path.startsWith(join(FRONT_DIR, 'server') + sep) || path.includes(`${sep}.git`);

    return isInside && !isPrivate ? path : null;
}

/** The players' door serves only their page. */
function servedForPlayers(pathname) {
    return PLAYER_FILES[pathname] ? join(FRONT_DIR, PLAYER_FILES[pathname]) : null;
}

async function serveFile(path, response) {
    const file = path ? await stat(path).catch(() => null) : null;

    if (!file?.isFile()) {
        sendJson(response, 404, { error: 'Not found' });

        return;
    }

    response.writeHead(200, { 'Content-Type': CONTENT_TYPES[extname(path)] ?? 'application/octet-stream' });
    createReadStream(path).pipe(response);
}
