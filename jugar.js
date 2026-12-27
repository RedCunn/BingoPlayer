const TOKEN_KEY = 'bingo-token';
const STATUS_TEXT = {
    finished: 'Ronda terminada',
    playing: 'En juego',
    waiting: 'Esperando a que empiece la primera ronda'
};

const elements = {
    bingoButton: document.querySelector('#bingoButton'),
    card: document.querySelector('#card'),
    game: document.querySelector('#game'),
    join: document.querySelector('#join'),
    joinError: document.querySelector('#joinError'),
    joinForm: document.querySelector('#joinForm'),
    lineButton: document.querySelector('#lineButton'),
    nameInput: document.querySelector('#nameInput'),
    roundLabel: document.querySelector('#roundLabel'),
    songsLabel: document.querySelector('#songsLabel'),
    toast: document.querySelector('#toast'),
    waiting: document.querySelector('#waiting'),
    who: document.querySelector('#who')
};

let view = null;
let events = null;
let toastTimer = null;

const storage = {
    get: key => {
        try {
            return localStorage.getItem(key);
        } catch {
            return null;
        }
    },
    remove: key => {
        try {
            localStorage.removeItem(key);
        } catch {
            /* private mode: the token lives only in this page */
        }
    },
    set: (key, value) => {
        try {
            localStorage.setItem(key, value);
        } catch {
            /* private mode: the token lives only in this page */
        }
    }
};

let token = storage.get(TOKEN_KEY);

/** Marks belong to this player's card in this round: another player, game or round on the same phone starts clean. */
const marksKey = () => `bingo-marks-${(token ?? '').slice(0, 12)}-${view?.round.number ?? 0}`;
const readMarks = () => {
    const card = new Set((view?.card ?? []).map(({ trackId }) => trackId));

    return new Set(JSON.parse(storage.get(marksKey()) ?? '[]').filter(trackId => card.has(trackId)));
};
const saveMarks = marks => {
    try {
        // Forget the marks of earlier rounds and players.
        Object.keys(localStorage)
            .filter(key => key.startsWith('bingo-marks-') && key !== marksKey())
            .forEach(key => localStorage.removeItem(key));
    } catch {
        /* without storage there is nothing to forget */
    }

    storage.set(marksKey(), JSON.stringify([...marks]));
};

async function api(method, path, body) {
    const response = await fetch(path, {
        body: body ? JSON.stringify(body) : undefined,
        headers: { Authorization: `Bearer ${token ?? ''}`, 'Content-Type': 'application/json' },
        method
    });
    const data = await response.json().catch(() => ({}));

    return { data, status: response.status };
}

function showJoin() {
    elements.game.hidden = true;
    elements.who.hidden = true;
    elements.join.hidden = false;
    elements.nameInput.focus();
}

async function refresh() {
    if (!token) {
        showJoin();

        return;
    }

    const { data, status } = await api('GET', '/api/me');

    if (status === 401) {
        token = null;
        storage.remove(TOKEN_KEY);
        events?.close();
        showJoin();

        return;
    }

    if (status !== 200) {
        showToast('No se pudo conectar con el bingo. Reintentando…', 'bad');
        setTimeout(refresh, 3000);

        return;
    }

    view = data;
    render();
    listen();
}

function render() {
    const { card, cols, name, round } = view;

    elements.join.hidden = true;
    elements.game.hidden = false;
    elements.who.hidden = false;
    elements.who.textContent = `Juegas como ${name}`;
    renderRound(round);

    elements.card.replaceChildren();
    elements.card.style.setProperty('--cols', cols);
    elements.card.hidden = !card;

    if (!card) {
        return;
    }

    const marks = readMarks();

    for (const { artist, title, trackId } of card) {
        const cell = document.createElement('button');
        const song = document.createElement('span');
        const singer = document.createElement('span');

        cell.type = 'button';
        cell.className = 'cell';
        cell.setAttribute('aria-pressed', String(marks.has(trackId)));
        song.className = 'song';
        song.textContent = title;
        singer.className = 'artist';
        singer.textContent = artist;
        cell.append(song, singer);
        cell.addEventListener('click', () => toggle(cell, trackId));
        elements.card.append(cell);
    }
}

function renderRound(round) {
    const isPlaying = round.status === 'playing';
    const hasCard = Boolean(view?.card);

    elements.roundLabel.textContent = round.number > 0 ? `Ronda ${round.number} · ${STATUS_TEXT[round.status]}` : '';
    elements.songsLabel.textContent = isPlaying ? `${round.playedCount} canciones sonadas` : '';
    elements.lineButton.disabled = !isPlaying || !hasCard || Boolean(round.line);
    elements.bingoButton.disabled = !isPlaying || !hasCard;

    const waitingText = waitingTextOf(round, hasCard);

    elements.waiting.hidden = !waitingText;
    elements.waiting.textContent = waitingText;
}

function waitingTextOf(round, hasCard) {
    if (round.status === 'waiting') {
        return 'Ya estás dentro. Tu cartilla aparecerá cuando empiece la ronda.';
    }

    if (round.status === 'finished') {
        return round.bingo
            ? `🎉 Bingo de ${round.bingo}. Espera a la siguiente ronda para recibir una cartilla nueva.`
            : 'Ronda terminada. Espera a la siguiente para recibir una cartilla nueva.';
    }

    return hasCard ? '' : 'Te has unido con la ronda empezada: tu cartilla llega en un momento.';
}

function toggle(cell, trackId) {
    const marks = readMarks();
    const isMarked = !marks.has(trackId);

    if (isMarked) {
        marks.add(trackId);
    } else {
        marks.delete(trackId);
    }

    saveMarks(marks);
    cell.setAttribute('aria-pressed', String(isMarked));
}

async function claim(kind) {
    const { data, status } = await api('POST', '/api/claim', { kind, marked: [...readMarks()] });

    if (status !== 200) {
        showToast(data.error ?? 'No se pudo cantar.', 'bad');

        return;
    }

    showToast(
        data.isValid ? `¡${kind === 'bingo' ? 'Bingo' : 'Línea'} válido! 🎉` : data.reason,
        data.isValid ? 'good' : 'bad'
    );
}

function listen() {
    if (events) {
        return;
    }

    events = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);

    events.addEventListener('round', ({ data }) => {
        const round = JSON.parse(data);

        if (!view || round.number !== view.round.number) {
            refresh();

            return;
        }

        view.round = round;
        renderRound(round);
    });

    events.addEventListener('cards', () => refresh());

    events.addEventListener('removed', () => {
        events.close();
        events = null;
        token = null;
        storage.remove(TOKEN_KEY);
        showJoin();
        elements.joinError.textContent = 'Te han quitado de la partida. Si quieres volver, apúntate otra vez.';
    });

    events.addEventListener('claim', ({ data }) => {
        const { isValid, kind, name } = JSON.parse(data);

        if (isValid && name !== view?.name) {
            showToast(`🎤 ${name} canta ${kind === 'bingo' ? 'BINGO' : 'LÍNEA'}`, 'good');
        }
    });

    events.addEventListener('error', () => {
        if (events.readyState === EventSource.CLOSED) {
            events = null;
            setTimeout(refresh, 3000);
        }
    });
}

function showToast(text, tone = '') {
    clearTimeout(toastTimer);
    elements.toast.textContent = text;
    elements.toast.className = `toast ${tone}`;
    elements.toast.hidden = false;
    toastTimer = setTimeout(() => (elements.toast.hidden = true), 4000);
}

elements.joinForm.addEventListener('submit', async event => {
    event.preventDefault();
    elements.joinError.textContent = '';

    const { data, status } = await api('POST', '/api/join', { name: elements.nameInput.value });

    if (status !== 201) {
        elements.joinError.textContent = data.error ?? 'No se pudo entrar. Prueba otra vez.';

        return;
    }

    token = data.token;
    storage.set(TOKEN_KEY, token);
    refresh();
});

elements.lineButton.addEventListener('click', () => claim('line'));
elements.bingoButton.addEventListener('click', () => claim('bingo'));

refresh();
