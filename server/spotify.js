import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';

const ACCOUNTS_URL = 'https://accounts.spotify.com';
const API_URL = 'https://api.spotify.com/v1';

/** The Web Playback SDK needs streaming, user-read-email and user-read-private; the rest is for playback and the playlist. */
const SCOPES = [
    'streaming',
    'user-read-email',
    'user-read-private',
    'user-read-playback-state',
    'user-modify-playback-state',
    'playlist-read-private'
];

const ATTEMPTS = 3;

// Node gives each address only 250 ms to connect before trying the next; on a slow network every attempt runs out and
// the request fails with ETIMEDOUT although Spotify is reachable. Give each address a few seconds instead.
setDefaultAutoSelectFamilyAttemptTimeout(3000);

/** Failures before the request is sent, so trying again cannot repeat it (a login code works only once). */
const CONNECT_ERRORS = new Set(['EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'ENOTFOUND', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT']);

/** fetch that tries again when the connection itself fails, not when Spotify answers with an error. */
async function fetchWithRetry(url, options) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await fetch(url, { ...options, signal: AbortSignal.timeout(15_000) });
        } catch (error) {
            const code = error.cause?.code ?? error.cause?.errors?.[0]?.code;

            if (attempt >= ATTEMPTS || !CONNECT_ERRORS.has(code)) {
                throw new Error(`Spotify is not reachable from this laptop (${error.cause?.code ?? error.name})`);
            }

            await new Promise(resolve => setTimeout(resolve, 500 * attempt));
        }
    }
}

/**
 * The Spotify session of the admin. An access token lasts an hour; the refresh token renews it, so the session lasts
 * until someone revokes the app. `saved` and `onSession` keep it across restarts of the server.
 */
export function createSpotify({ clientId, clientSecret, onSession = () => {}, redirectUri, saved = null }) {
    let session = saved?.refreshToken ? saved : null;
    let renewing = null;

    const requestToken = async parameters => {
        const response = await fetchWithRetry(`${ACCOUNTS_URL}/api/token`, {
            body: new URLSearchParams(parameters),
            headers: {
                Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
                'Content-Type': 'application/x-www-form-urlencoded'
            },
            method: 'POST'
        });
        const body = await response.json();

        if (!response.ok) {
            throw new Error(`Spotify refused the token: ${body.error_description ?? body.error ?? response.status}`);
        }

        session = {
            accessToken: body.access_token,
            expiresAt: Date.now() + body.expires_in * 1000,
            refreshToken: body.refresh_token ?? session?.refreshToken
        };
        onSession(session);

        return session;
    };

    const accessToken = async () => {
        if (!session) {
            throw new Error('Nobody has logged in to Spotify yet');
        }

        if (Date.now() > session.expiresAt - 60_000) {
            // Several pages may ask at once: renew only once.
            renewing ??= requestToken({ grant_type: 'refresh_token', refresh_token: session.refreshToken }).finally(
                () => (renewing = null)
            );
            await renewing;
        }

        return session.accessToken;
    };

    return {
        authorizeUrl() {
            const query = new URLSearchParams({
                client_id: clientId,
                redirect_uri: redirectUri,
                response_type: 'code',
                scope: SCOPES.join(' ')
            });

            return `${ACCOUNTS_URL}/authorize?${query}`;
        },

        exchangeCode(code) {
            return requestToken({ code, grant_type: 'authorization_code', redirect_uri: redirectUri });
        },

        accessToken,

        /** A valid token and when it expires, for the admin page's player. */
        async currentToken() {
            const token = await accessToken();

            return { expiresAt: new Date(session.expiresAt).toISOString(), token };
        },

        isLoggedIn() {
            return session !== null;
        },

        /** Every track of the playlist, skipping local files and episodes, which the player cannot play by URI. */
        async playlistTracks(playlistId) {
            const tracks = [];
            let url = `${API_URL}/playlists/${playlistId}/items?limit=50`;

            while (url) {
                const response = await fetchWithRetry(url, { headers: { Authorization: `Bearer ${await accessToken()}` } });
                const body = await response.json();

                if (!response.ok) {
                    throw new Error(`Spotify refused the playlist: ${body.error?.message ?? response.status}`);
                }

                for (const { item, track } of body.items) {
                    const entry = item ?? track;

                    if (entry?.type === 'track' && !entry.is_local && entry.uri) {
                        tracks.push({
                            artist: entry.artists.map(({ name }) => name).join(', '),
                            durationMs: entry.duration_ms,
                            imageUrl: entry.album?.images?.[0]?.url ?? '',
                            title: entry.name,
                            trackId: entry.uri
                        });
                    }
                }

                url = body.next;
            }

            return tracks;
        }
    };
}
