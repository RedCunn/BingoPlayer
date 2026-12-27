import { randomBytes, randomUUID } from 'node:crypto';

export const ROUND_STATUS = { Finished: 'finished', Playing: 'playing', Waiting: 'waiting' };
export const CLAIM_KIND = { Bingo: 'bingo', Line: 'line' };

const NAME_MAX_LENGTH = 24;
const PLAYERS_MAX = 200;

/** Tries to deal a card nobody else has before accepting a repeated one. */
const DEAL_ATTEMPTS = 50;

/**
 * One music bingo: the songs of the playlist, the players with their cards, and the round in course. Every round deals
 * new cards of 4 x 4 songs: with more songs than a card holds, each player gets a different random choice; with just
 * enough, everyone gets the same songs in a different order. The admin plays songs one by one; a line is a whole row or
 * column, the first valid line and the first valid bingo win, and the bingo ends the round. A claim is checked against
 * what really played, so marking a song that did not sound does not count.
 */
export function createBingo({ cols = 4, random = Math.random, rows = 4, saved = null } = {}) {
    let songs = saved?.songs ?? [];
    let players = saved?.players ?? [];
    let round = saved?.round ?? { bingo: null, line: null, number: 0, played: [], status: ROUND_STATUS.Waiting };
    let claims = saved?.claims ?? [];

    const cardSize = rows * cols;
    const songOf = trackId => songs.find(song => song.trackId === trackId);
    const playerOf = token => players.find(player => player.token === token) ?? null;

    const dealCard = (taken = new Set()) => {
        let card = [];

        for (let attempt = 0; attempt < DEAL_ATTEMPTS; attempt++) {
            card = shuffle(songs.map(({ trackId }) => trackId), random).slice(0, cardSize);

            if (!taken.has(choiceOf(card))) {
                break;
            }
        }

        taken.add(choiceOf(card));

        return card;
    };
    const takenChoices = () => new Set(players.filter(({ card }) => card).map(({ card }) => choiceOf(card)));

    const publicRound = () => ({
        bingo: round.bingo?.name ?? null,
        line: round.line?.name ?? null,
        number: round.number,
        playedCount: round.played.length,
        songCount: songs.length,
        status: round.status
    });

    return {
        loadSongs(tracks) {
            songs = tracks.map(({ artist, durationMs, imageUrl, title, trackId }) => ({
                artist,
                durationMs,
                imageUrl,
                title,
                trackId
            }));
        },

        songCount() {
            return songs.length;
        },

        /** Registers a player and deals a card when a round is in course; a repeated name gets a number. */
        join(rawName) {
            const name = String(rawName ?? '')
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, NAME_MAX_LENGTH);

            if (!name) {
                throw new GameError('name-required', 'Escribe tu nombre para jugar.');
            }

            if (players.length >= PLAYERS_MAX) {
                throw new GameError('game-full', 'La partida está llena.');
            }

            const player = {
                card: round.status === ROUND_STATUS.Playing ? dealCard(takenChoices()) : null,
                id: randomUUID(),
                name: uniqueName(name, players),
                token: randomBytes(24).toString('base64url')
            };

            players.push(player);

            return player;
        },

        playerOf,

        /** Takes a player out of the game, for instance one who left; their card goes with them. */
        removePlayer(id) {
            const player = players.find(candidate => candidate.id === id) ?? null;

            players = players.filter(candidate => candidate.id !== id);

            return player;
        },

        startRound() {
            if (songs.length < cardSize) {
                throw new GameError(
                    'not-enough-songs',
                    `La lista necesita al menos ${cardSize} canciones; ahora tiene ${songs.length}.`
                );
            }

            round = { bingo: null, line: null, number: round.number + 1, played: [], status: ROUND_STATUS.Playing };
            claims = [];
            const taken = new Set();

            players = players.map(player => ({ ...player, card: dealCard(taken) }));

            return publicRound();
        },

        finishRound() {
            round = { ...round, status: ROUND_STATUS.Finished };

            return publicRound();
        },

        /** A random song not played yet in this round, played from its beginning. */
        nextSong() {
            if (round.status !== ROUND_STATUS.Playing) {
                throw new GameError('not-playing', 'Empieza una ronda antes de poner canciones.');
            }

            const left = songs.filter(({ trackId }) => !round.played.includes(trackId));

            if (left.length === 0) {
                throw new GameError('no-songs-left', 'Ya han sonado todas las canciones de la lista.');
            }

            const song = left[Math.floor(random() * left.length)];

            round.played.push(song.trackId);

            return { ...song, number: round.played.length, startAt: 0 };
        },

        /** Checks a claim against the player's card and the songs played; the first valid one of each kind wins. */
        claim(token, kind, marked) {
            const player = playerOf(token);

            if (!player) {
                throw new GameError('unknown-player', 'No estás en la partida: vuelve a apuntarte.');
            }

            if (!Object.values(CLAIM_KIND).includes(kind)) {
                throw new GameError('invalid-claim', 'Solo se canta línea o bingo.');
            }

            const result = judge({ kind, marked, player, round, cols });
            const entry = { at: new Date().toISOString(), kind, name: player.name, playerId: player.id, ...result };

            claims.push(entry);

            if (entry.isValid && kind === CLAIM_KIND.Line) {
                round = { ...round, line: { name: player.name, playerId: player.id } };
            }

            if (entry.isValid && kind === CLAIM_KIND.Bingo) {
                round = {
                    ...round,
                    bingo: { name: player.name, playerId: player.id },
                    line: round.line ?? { name: player.name, playerId: player.id },
                    status: ROUND_STATUS.Finished
                };
            }

            return entry;
        },

        publicRound,

        /** What a player sees: the round and their own card, never the songs played. */
        playerView(token) {
            const player = playerOf(token);

            if (!player) {
                return null;
            }

            return {
                card: player.card
                    ? player.card.map(trackId => {
                          const song = songOf(trackId);

                          return { artist: song?.artist ?? '', title: song?.title ?? '?', trackId };
                      })
                    : null,
                cols,
                name: player.name,
                round: publicRound(),
                rows
            };
        },

        adminView() {
            return {
                claims: [...claims].reverse(),
                played: round.played.map(songOf).filter(Boolean),
                players: players.map(({ card, id, name }) => ({ hasCard: card !== null, id, name })),
                round: publicRound()
            };
        },

        toJSON() {
            return { claims, players, round, songs };
        }
    };
}

export class GameError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

function judge({ cols, kind, marked, player, round }) {
    if (round.status !== ROUND_STATUS.Playing) {
        return { isValid: false, reason: 'La ronda no está en juego.' };
    }

    if (kind === CLAIM_KIND.Line && round.line) {
        return { isValid: false, reason: `La línea ya la cantó ${round.line.name}.` };
    }

    if (!player.card) {
        return { isValid: false, reason: 'No tienes cartilla en esta ronda.' };
    }

    const wanted = new Set(Array.isArray(marked) ? marked : []);
    const isGood = trackId => wanted.has(trackId) && round.played.includes(trackId);
    const isValid =
        kind === CLAIM_KIND.Bingo ? player.card.every(isGood) : linesOf(player.card, cols).some(line => line.every(isGood));

    return isValid
        ? { isValid: true, reason: null }
        : {
              isValid: false,
              reason:
                  kind === CLAIM_KIND.Bingo
                      ? 'Aún no han sonado todas las canciones que tienes marcadas.'
                      : 'Ninguna fila ni columna tiene todas sus canciones marcadas y sonadas.'
          };
}

/** The rows and the columns of a card laid out row by row. */
function linesOf(card, cols) {
    const rowCount = Math.ceil(card.length / cols);
    const rows = Array.from({ length: rowCount }, (_, row) => card.slice(row * cols, row * cols + cols));
    const columns = Array.from({ length: cols }, (_, col) => rows.map(row => row[col]).filter(Boolean));

    return [...rows, ...columns];
}

/** The songs of a card whatever their order, to tell whether two players got the same choice. */
function choiceOf(card) {
    return [...card].sort().join('|');
}

function shuffle(items, random) {
    const copy = [...items];

    for (let index = copy.length - 1; index > 0; index--) {
        const other = Math.floor(random() * (index + 1));

        [copy[index], copy[other]] = [copy[other], copy[index]];
    }

    return copy;
}

function uniqueName(name, players) {
    const taken = new Set(players.map(player => player.name.toLocaleLowerCase()));
    let candidate = name;

    for (let number = 2; taken.has(candidate.toLocaleLowerCase()); number++) {
        candidate = `${name} ${number}`;
    }

    return candidate;
}
