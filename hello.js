import { calling } from './utils/funk.js';

const STATUS_TEXT = { finished: 'Terminada', playing: 'En juego', waiting: 'Sin empezar' };

const $ = selector => document.querySelector(selector);
const elements = {
    actionError: $('#actionError'),
    claimsList: $('#claimsList'),
    cover: $('#coverimg'),
    finishButton: $('#finishButton'),
    loginButton: $('#loginButton'),
    nextButton: $('#nextButton'),
    nowArtist: $('#nowArtist'),
    nowTitle: $('#nowTitle'),
    pauseButton: $('#pauseButton'),
    playedList: $('#playedList'),
    playersCount: $('#playersCount'),
    playersList: $('#playersList'),
    playLabel: $('#playLabel'),
    playState: $('#playState'),
    playTime: $('#playTime'),
    progressBar: $('#progressBar'),
    publicUrl: $('#publicUrl'),
    reloadButton: $('#reloadButton'),
    removeOfflineButton: $('#removeOfflineButton'),
    qr: $('#qr'),
    revealButton: $('#revealButton'),
    roundInfo: $('#roundInfo'),
    roundTitle: $('#roundTitle'),
    spotifyStatus: $('#spotifyStatus'),
    startButton: $('#startButton')
};

let deviceId = '';
let playerInstance = null;
let shownUrl = '';
let isRoundOn = false;

/**
 * What the speakers are doing, told plainly: loading from the click until Spotify really starts the song, then
 * playing or paused, with the time going by. Spotify takes a second or two to start a song, so the loading state
 * keeps the admin from clicking twice.
 */
const playback = (() => {
    const LOAD_TIMEOUT_MS = 10_000;
    let phase = 'idle';
    let expected = null;
    let position = 0;
    let duration = 0;
    let since = 0;
    let loadTimer = null;

    const timeOf = ms => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

    const show = () => {
        const labels = {
            idle: '⏹ Nada sonando',
            loading: '⏳ Poniendo la canción…',
            paused: '⏸ En pausa',
            playing: '▶ Sonando'
        };

        elements.playState.className = `play-state ${phase}`;
        elements.playLabel.textContent = labels[phase];
        elements.pauseButton.textContent = phase === 'paused' ? '▶ Seguir' : '⏸ Pausa';
        elements.pauseButton.disabled = phase === 'idle' || phase === 'loading';
        elements.nextButton.disabled = !isRoundOn || phase === 'loading';
        elements.nextButton.textContent = phase === 'loading' ? 'Cargando…' : 'Siguiente canción';
    };

    const tick = () => {
        const now = phase === 'playing' ? position + (Date.now() - since) : position;
        const shown = duration ? Math.min(now, duration) : now;

        elements.progressBar.style.width = duration ? `${(shown / duration) * 100}%` : '0%';
        elements.playTime.textContent = duration ? `${timeOf(shown)} / ${timeOf(duration)}` : '';
    };

    setInterval(tick, 250);

    return {
        isLoading: () => phase === 'loading',

        load() {
            phase = 'loading';
            expected = null;
            clearTimeout(loadTimer);
            loadTimer = setTimeout(
                () => this.fail('Spotify no ha empezado la canción. Pulsa «Siguiente canción» otra vez.'),
                LOAD_TIMEOUT_MS
            );
            elements.actionError.textContent = '';
            show();
        },

        expect(trackId) {
            expected = trackId;
        },

        fail(message) {
            clearTimeout(loadTimer);
            phase = position > 0 ? 'paused' : 'idle';
            elements.actionError.textContent = message;
            show();
        },

        update(state) {
            if (!state) {
                return;
            }

            const uri = state.track_window?.current_track?.uri;

            // Until the new song is the one playing, keep saying it is loading.
            if (phase === 'loading' && (!expected || uri !== expected || state.paused || state.loading)) {
                return;
            }

            clearTimeout(loadTimer);
            phase = state.paused ? 'paused' : 'playing';
            position = state.position;
            duration = state.duration;
            since = Date.now();
            show();
            tick();
        }
    };
})();

// ---- Spotify login: the server builds it with the app of server/.env --------------------------------------------

const codeOf = () => new URLSearchParams(window.location.search).get('code');

function login() {
    window.location.href = '/login';
}

/**
 * The token comes from the server, which keeps the session and renews it every hour, so the player never runs out
 * and the page never has to reload in the middle of a round.
 */
let cachedToken = null;

async function spotifyToken() {
    if (cachedToken && Date.parse(cachedToken.expiresAt) - Date.now() > 60_000) {
        return cachedToken.token;
    }

    const response = await fetch('/token');

    if (!response.ok) {
        cachedToken = null;
        throw new Error('El servidor no tiene la sesión de Spotify: pulsa «Conectar Spotify».');
    }

    cachedToken = await response.json();

    return cachedToken.token;
}

async function exchangeCode(code) {
    const response = await fetch('/auth-code', {
        body: JSON.stringify({ code }),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST'
    });
    const data = await response.json();

    if (!response.ok) {
        elements.spotifyStatus.textContent = `Spotify no aceptó el inicio de sesión: ${data.error}`;
        elements.loginButton.hidden = false;

        return;
    }

    try {
        // Logged in: a later loss of the session may reconnect on its own again.
        sessionStorage.removeItem('bingo-reconnected');
    } catch {
        /* without sessionStorage the button does it */
    }

    // Reload without the code, so the player connects with the new session.
    window.location.replace('/hello.html');
}

if (codeOf()) {
    exchangeCode(codeOf());
}

window.onSpotifyWebPlaybackSDKReady = () => {
    const player = new Spotify.Player({
        getOAuthToken: callback => spotifyToken().then(callback).catch(() => {}),
        name: 'Bingo Musical',
        volume: 1
    });

    player.on('initialization_error', ({ message }) => {
        elements.spotifyStatus.textContent = `Este navegador no puede reproducir Spotify (${message}). Usa Chrome.`;
    });
    player.on('authentication_error', () => {
        elements.spotifyStatus.textContent = 'La sesión de Spotify ha caducado.';
        elements.loginButton.hidden = false;
    });
    player.on('account_error', () => {
        elements.spotifyStatus.textContent = 'Reproducir en el navegador necesita Spotify Premium.';
    });
    player.on('ready', ({ device_id }) => {
        deviceId = device_id;
        elements.spotifyStatus.textContent = '🔊 Spotify listo en este navegador';
        // Making this browser the active device now saves the handover delay on the first song.
        spotifyToken()
            .then(token => calling.transferTo(deviceId, token))
            .catch(() => {});
    });
    player.on('not_ready', () => {
        elements.spotifyStatus.textContent = 'Spotify se ha desconectado de este navegador; recarga la página.';
    });
    player.on('player_state_changed', state => playback.update(state));

    player.connect().then(success => {
        playerInstance = success ? player : null;
    });
};

// ---- The game ---------------------------------------------------------------------------------------------------

async function post(path) {
    elements.actionError.textContent = '';

    const response = await fetch(path, { method: 'POST' });
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        elements.actionError.textContent = data.error ?? 'Algo ha fallado.';

        return null;
    }

    return data;
}

async function loadState() {
    const response = await fetch('/admin/state');

    if (response.ok) {
        render(await response.json());
    }
}

function render({ claims, isLoggedIn, played, players, publicUrl, round }) {
    elements.loginButton.hidden = isLoggedIn && round.songCount > 0;

    if (!isLoggedIn) {
        elements.spotifyStatus.textContent = 'El servidor no tiene la sesión de Spotify: conéctala para cargar la lista.';
        reconnectOnce();
    }

    elements.roundTitle.textContent = round.number > 0 ? `Ronda ${round.number} · ${STATUS_TEXT[round.status]}` : 'Sin ronda';
    elements.roundInfo.textContent = [
        `${round.playedCount} de ${round.songCount} canciones`,
        round.line ? `Línea: ${round.line}` : null,
        round.bingo ? `Bingo: ${round.bingo}` : null
    ]
        .filter(Boolean)
        .join(' · ');
    isRoundOn = round.status === 'playing';
    elements.nextButton.disabled = !isRoundOn || playback.isLoading();
    elements.finishButton.disabled = round.status !== 'playing';
    elements.startButton.textContent = round.number === 0 ? 'Empezar primera ronda' : 'Nueva ronda';

    elements.playedList.replaceChildren(...played.map((song, index) => playedItem(song, index + 1)));
    restoreCurrentSong(round, played);
    elements.claimsList.replaceChildren(
        ...claims.map(({ isValid, kind, name, reason }) => {
            const item = listItem(
                `${isValid ? '✅' : '❌'} ${name} canta ${kind === 'bingo' ? 'BINGO' : 'línea'}${isValid ? '' : ` · ${reason}`}`
            );

            item.className = isValid ? 'valid' : 'invalid';

            return item;
        })
    );
    const offline = players.filter(({ isConnected }) => !isConnected).length;

    elements.playersCount.textContent = offline ? `${players.length} · ${offline} sin conexión` : String(players.length);
    elements.removeOfflineButton.hidden = offline === 0;
    elements.playersList.replaceChildren(...players.map(playerItem));
    showJoinUrl(publicUrl);
}

/**
 * A restarted server forgets the Spotify session even if this browser still has a token: log in again on its own,
 * once per tab, so the playlist loads. If that fails, the button stays for a manual try.
 */
function reconnectOnce() {
    try {
        if (sessionStorage.getItem('bingo-reconnected')) {
            return;
        }

        sessionStorage.setItem('bingo-reconnected', '1');
    } catch {
        return;
    }

    login();
}

/**
 * After a reload in the middle of a round, shows the last song again (cover hidden) so the admin knows where the game
 * was. The music itself stopped with the page: ▶ next to the song plays it again.
 */
let hasRestored = false;

function restoreCurrentSong(round, played) {
    if (hasRestored) {
        return;
    }

    hasRestored = true;

    if (round.status === 'playing' && played.length > 0) {
        showSong({ ...played[played.length - 1], number: played.length });
        elements.nowArtist.textContent = `Canción ${played.length} · se cortó al recargar, ▶ para volver a ponerla`;
    }
}

/** A played song with a button to play it again from the start, without counting it twice. */
function playedItem(song, number) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    const replay = document.createElement('button');

    label.textContent = `${song.title} — ${song.artist}`;
    replay.type = 'button';
    replay.className = 'admin-replay';
    replay.textContent = '▶';
    replay.title = `Volver a poner «${song.title}»`;
    replay.setAttribute('aria-label', replay.title);
    replay.addEventListener('click', () => play({ ...song, number, startAt: 0 }, true));
    item.append(label, replay);

    return item;
}

/** A player with a dot that says whether their phone is connected, and a button to take them out. */
function playerItem({ id, isConnected, name }) {
    const item = document.createElement('li');
    const remove = document.createElement('button');

    item.className = isConnected ? 'online' : 'offline';
    item.title = isConnected ? 'Conectado' : 'Sin conexión';
    item.append(document.createTextNode(name));
    remove.type = 'button';
    remove.className = 'admin-remove';
    remove.textContent = '✕';
    remove.setAttribute('aria-label', `Quitar a ${name}`);
    remove.addEventListener('click', async () => {
        if (window.confirm(`¿Quitar a ${name} de la partida? Perderá su cartilla.`)) {
            await postJson('/admin/players/remove', { id });
        }
    });
    item.append(remove);

    return item;
}

async function postJson(path, body) {
    elements.actionError.textContent = '';

    const response = await fetch(path, {
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST'
    });
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        elements.actionError.textContent = data.error ?? 'Algo ha fallado.';

        return null;
    }

    return data;
}

function listItem(text) {
    const item = document.createElement('li');

    item.textContent = text;

    return item;
}

function showJoinUrl(url) {
    if (url === shownUrl) {
        return;
    }

    shownUrl = url;
    elements.publicUrl.textContent = url;
    elements.publicUrl.href = url;
    elements.qr.replaceChildren();

    if (window.QRCode) {
        new window.QRCode(elements.qr, { height: 200, text: url, width: 200 });
    }
}

function showSong(song, isReplay = false) {
    elements.cover.style.display = 'none';
    elements.cover.src = song.imageUrl;
    elements.revealButton.style.display = 'block';
    elements.nowTitle.textContent = isReplay ? `🔁 ${song.title}` : '🎵 ¿Cuál será?';
    elements.nowArtist.textContent = isReplay ? `Repetición · canción ${song.number}` : `Canción ${song.number}`;
    elements.revealButton.onclick = () => {
        elements.cover.classList.remove('hidden');
        elements.cover.style.display = 'block';
        elements.revealButton.style.display = 'none';
        elements.nowTitle.textContent = song.title;
        elements.nowArtist.textContent = song.artist;
    };
}

elements.loginButton.addEventListener('click', login);

elements.reloadButton.addEventListener('click', async () => {
    elements.reloadButton.disabled = true;
    elements.reloadButton.textContent = '🔄 Actualizando…';

    const result = await post('/admin/playlist/reload');

    elements.reloadButton.disabled = false;
    elements.reloadButton.textContent = '🔄 Actualizar lista';

    if (result) {
        const added = result.after - result.before;

        elements.actionError.textContent = '';
        elements.spotifyStatus.textContent =
            added === 0
                ? `Lista al día: ${result.after} canciones.`
                : `Lista actualizada: ${result.before} → ${result.after} canciones.`;
    }
});

elements.removeOfflineButton.addEventListener('click', async () => {
    if (window.confirm('¿Quitar a todos los jugadores sin conexión? Perderán su cartilla.')) {
        await postJson('/admin/players/remove-disconnected', {});
    }
});

elements.startButton.addEventListener('click', async () => {
    const isOn = elements.finishButton.disabled === false;

    if (isOn && !window.confirm('Hay una ronda en juego. ¿Empezar otra con cartillas nuevas?')) {
        return;
    }

    if (await post('/admin/round/start')) {
        elements.nowTitle.textContent = '—';
        elements.nowArtist.textContent = '';
        elements.cover.style.display = 'none';
        elements.revealButton.style.display = 'block';
    }
});

elements.nextButton.addEventListener('click', async () => {
    if (!deviceId || !playerInstance) {
        elements.actionError.textContent = 'Spotify aún no está listo en este navegador.';

        return;
    }

    // Chrome only lets a page play sound from a click: unlock the player before anything is awaited.
    playerInstance.activateElement();
    playback.load();

    const song = await post('/admin/song/next');

    if (!song) {
        playback.fail('');

        return;
    }

    await play(song, false);
});

/** Plays a song in this browser; a replay shows its title at once, since everybody has already heard it. */
async function play(song, isReplay) {
    if (!deviceId || !playerInstance) {
        elements.actionError.textContent = 'Spotify aún no está listo en este navegador.';

        return;
    }

    playerInstance.activateElement();

    if (isReplay) {
        playback.load();
    }

    showSong(song, isReplay);
    playback.expect(song.trackId);

    try {
        await playOnThisBrowser(song);
    } catch (error) {
        playback.fail(
            error.status === 404
                ? 'Spotify no encuentra este navegador como altavoz. Recarga la página y vuelve a pulsar ▶.'
                : error.message
        );
    }
}

/**
 * Spotify forgets a browser player after a while without sound and answers 404 (device not found). Then make this
 * browser the active device again and retry; if it is still unknown, reconnect the player, which gets a new device.
 */
async function playOnThisBrowser(song) {
    try {
        await calling.playTrack(deviceId, song, await spotifyToken());

        return;
    } catch (error) {
        if (error.status !== 404) {
            throw error;
        }
    }

    await calling.transferTo(deviceId, await spotifyToken());

    try {
        await calling.playTrack(deviceId, song, await spotifyToken());

        return;
    } catch (error) {
        if (error.status !== 404) {
            throw error;
        }
    }

    await reconnectPlayer();
    await calling.playTrack(deviceId, song, await spotifyToken());
}

/** Connects the player again and waits until Spotify gives it a device id. */
function reconnectPlayer() {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { status: 404 })), 8000);

        playerInstance.addListener('ready', function onReady({ device_id }) {
            clearTimeout(timer);
            playerInstance.removeListener('ready', onReady);
            deviceId = device_id;
            resolve();
        });
        playerInstance.disconnect();
        playerInstance.connect();
    });
}

elements.pauseButton.addEventListener('click', () => playerInstance?.togglePlay());

elements.finishButton.addEventListener('click', async () => {
    if (window.confirm('¿Terminar la ronda sin bingo?')) {
        await post('/admin/round/finish');
        await calling.pauseTrack(deviceId, await spotifyToken());
    }
});

const events = new EventSource('/admin/events');

events.addEventListener('state', loadState);
loadState();
