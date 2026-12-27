const PLAYER_URL = 'https://api.spotify.com/v1/me/player';

/** The Spotify calls the admin page makes to play the songs in this browser. */
export const calling = {
    playTrack: async (deviceId, track, accessToken) => {
        const response = await fetch(`${PLAYER_URL}/play?device_id=${deviceId}`, {
            body: JSON.stringify({ position_ms: track.startAt, uris: [track.trackId] }),
            headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            method: 'PUT'
        });

        if (!response.ok) {
            throw Object.assign(new Error(`Spotify no pudo reproducir la canción (${response.status}).`), {
                status: response.status
            });
        }
    },

    /** Makes the device the active one without playing anything, so the first song starts sooner. */
    transferTo: async (deviceId, accessToken) => {
        await fetch(PLAYER_URL, {
            body: JSON.stringify({ device_ids: [deviceId], play: false }),
            headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            method: 'PUT'
        });
    },

    pauseTrack: async (deviceId, accessToken) => {
        await fetch(`${PLAYER_URL}/pause?device_id=${deviceId}`, {
            headers: { Authorization: `Bearer ${accessToken}` },
            method: 'PUT'
        });
    }
};
