import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBingo, GameError, ROUND_STATUS } from './game.js';

const tracksOf = count =>
    Array.from({ length: count }, (_, index) => ({
        artist: `Artist ${index}`,
        durationMs: 200_000,
        imageUrl: `https://img/${index}`,
        title: `Song ${index}`,
        trackId: `spotify:track:${index}`
    }));

function bingoWithSongs(count = 25) {
    const bingo = createBingo();

    bingo.loadSongs(tracksOf(count));

    return bingo;
}

const cardOf = (bingo, player) => bingo.playerView(player.token).card.map(({ trackId }) => trackId);
const columnOf = (card, col) => [0, 1, 2, 3].map(row => card[row * 4 + col]);

/** Plays songs until every one given has sounded. */
function playAll(bingo, trackIds) {
    while (trackIds.some(trackId => !bingo.adminView().played.some(song => song.trackId === trackId))) {
        bingo.nextSong();
    }
}

test('registers players with a unique name and a secret token, dealing a card only while a round is on', () => {
    const bingo = bingoWithSongs();
    const ana = bingo.join('  Ana  ');
    const otherAna = bingo.join('ana');

    assert.equal(ana.name, 'Ana');
    assert.equal(otherAna.name, 'ana 2');
    assert.ok(ana.token.length > 20);
    assert.equal(ana.card, null);

    bingo.startRound();

    assert.equal(bingo.join('Luis').card.length, 16);
    assert.throws(() => bingo.join('   '), GameError);
});

test('deals 4 x 4 cards of different songs, and needs at least 16 songs to start', () => {
    const short = bingoWithSongs(15);

    assert.throws(() => short.startRound(), /al menos 16 canciones; ahora tiene 15/);

    const bingo = bingoWithSongs();
    const ana = bingo.join('Ana');

    bingo.startRound();

    const view = bingo.playerView(ana.token);

    assert.equal(view.rows, 4);
    assert.equal(view.cols, 4);
    assert.equal(new Set(view.card.map(({ trackId }) => trackId)).size, 16);
});

test('gives each player a different choice of songs when the list has more than 16', () => {
    const bingo = bingoWithSongs(30);
    const players = Array.from({ length: 25 }, (_, index) => bingo.join(`Player ${index}`));

    bingo.startRound();

    const choices = players.map(player => [...cardOf(bingo, player)].sort().join('|'));

    assert.equal(new Set(choices).size, 25);
});

test('gives everyone the same 16 songs in a different order when the list has exactly 16', () => {
    const bingo = bingoWithSongs(16);
    const ana = bingo.join('Ana');
    const luis = bingo.join('Luis');

    bingo.startRound();

    assert.deepEqual([...cardOf(bingo, ana)].sort(), [...cardOf(bingo, luis)].sort());
});

test('plays each song of the round once from its beginning, and refuses songs outside a round', () => {
    const bingo = bingoWithSongs();

    assert.throws(() => bingo.nextSong(), { code: 'not-playing' });

    bingo.startRound();

    const songs = Array.from({ length: 25 }, () => bingo.nextSong());

    assert.equal(new Set(songs.map(({ trackId }) => trackId)).size, 25);
    assert.ok(songs.every(({ startAt }) => startAt === 0));
    assert.throws(() => bingo.nextSong(), { code: 'no-songs-left' });
});

test('accepts a line on a whole row once its songs are marked and have played, and only the first one', () => {
    const bingo = bingoWithSongs();
    const ana = bingo.join('Ana');
    const luis = bingo.join('Luis');

    bingo.startRound();

    const anaRow = cardOf(bingo, ana).slice(0, 4);

    assert.equal(bingo.claim(ana.token, 'line', anaRow).isValid, false);

    playAll(bingo, anaRow);

    assert.equal(bingo.claim(ana.token, 'line', anaRow.slice(0, 3)).isValid, false);
    assert.equal(bingo.claim(ana.token, 'line', anaRow).isValid, true);
    assert.equal(bingo.publicRound().line, 'Ana');

    const luisRow = cardOf(bingo, luis).slice(4, 8);

    playAll(bingo, luisRow);

    assert.match(bingo.claim(luis.token, 'line', luisRow).reason, /Ana/);
});

test('accepts a line on a whole column too', () => {
    const bingo = bingoWithSongs();
    const ana = bingo.join('Ana');

    bingo.startRound();

    const column = columnOf(cardOf(bingo, ana), 2);

    playAll(bingo, column);

    assert.equal(bingo.claim(ana.token, 'line', column).isValid, true);
});

test('does not take a diagonal as a line', () => {
    const bingo = bingoWithSongs();
    const ana = bingo.join('Ana');

    bingo.startRound();

    const card = cardOf(bingo, ana);
    const diagonal = [card[0], card[5], card[10], card[15]];

    // Play only the diagonal, so no row or column can be complete.
    playAll(bingo, diagonal);

    const played = new Set(bingo.adminView().played.map(({ trackId }) => trackId));
    const markedAndPlayed = card.filter(trackId => played.has(trackId));
    const lines = [0, 1, 2, 3].flatMap(index => [card.slice(index * 4, index * 4 + 4), columnOf(card, index)]);
    const hasFullLine = lines.some(line => line.every(trackId => played.has(trackId)));

    assert.equal(bingo.claim(ana.token, 'line', diagonal).isValid, false);
    assert.equal(bingo.claim(ana.token, 'line', markedAndPlayed).isValid, hasFullLine);
});

test('ends the round with the first valid bingo', () => {
    const bingo = bingoWithSongs();
    const ana = bingo.join('Ana');

    bingo.startRound();

    const card = cardOf(bingo, ana);

    playAll(bingo, card);

    const claim = bingo.claim(ana.token, 'bingo', card);

    assert.equal(claim.isValid, true);
    assert.equal(bingo.publicRound().status, ROUND_STATUS.Finished);
    assert.equal(bingo.publicRound().bingo, 'Ana');
    assert.equal(bingo.publicRound().line, 'Ana');
    assert.equal(bingo.claim(ana.token, 'bingo', card).isValid, false);
});

test('starts a new round with new cards and nothing played, and keeps everything across a restart', () => {
    const bingo = bingoWithSongs();
    const ana = bingo.join('Ana');

    bingo.startRound();
    bingo.nextSong();
    bingo.startRound();

    assert.equal(bingo.publicRound().number, 2);
    assert.equal(bingo.publicRound().playedCount, 0);

    const restored = createBingo({ saved: JSON.parse(JSON.stringify(bingo.toJSON())) });

    assert.deepEqual(restored.playerView(ana.token), bingo.playerView(ana.token));
});

test('never shows a player the songs played, only how many', () => {
    const bingo = bingoWithSongs();
    const ana = bingo.join('Ana');

    bingo.startRound();
    bingo.nextSong();

    const view = bingo.playerView(ana.token);

    assert.equal(view.round.playedCount, 1);
    assert.equal('played' in view.round, false);
    assert.equal(bingo.playerView('unknown'), null);
});

test('takes a player out with their card, leaving the others as they were', () => {
    const bingo = bingoWithSongs();
    const ana = bingo.join('Ana');
    const luis = bingo.join('Luis');

    bingo.startRound();

    const luisCard = cardOf(bingo, luis);

    assert.equal(bingo.removePlayer(ana.id).name, 'Ana');
    assert.equal(bingo.playerView(ana.token), null);
    assert.deepEqual(cardOf(bingo, luis), luisCard);
    assert.equal(bingo.removePlayer('unknown'), null);
    assert.deepEqual(
        bingo.adminView().players.map(({ name }) => name),
        ['Luis']
    );
});
