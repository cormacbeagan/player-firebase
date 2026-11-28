import FirebaseFunc from './firebaseFunc';
let clientToken;
const name = '2Day4Life';
// Must exactly match a redirect URI registered in the Spotify dashboard.
// Locally that means opening the app on http://127.0.0.1:3000 (not localhost,
// which Spotify rejects as insecure).
const redirectUri = `${window.location.origin}/`;
const spotifyKey = process.env.REACT_APP_SPOTIFY_ID;
const scope =
  'playlist-read-private playlist-modify-public playlist-modify-private';
const tokenUrl = 'https://accounts.spotify.com/api/token';
const storageKey = 'spotifyAuth';

// { accessToken, refreshToken, expiresAt }
let userAuth = loadAuth();
let loginPromise;

function loadAuth() {
  try {
    return JSON.parse(window.localStorage.getItem(storageKey)) || {};
  } catch (err) {
    return {};
  }
}

function saveAuth(data) {
  userAuth = {
    accessToken: data.access_token,
    // a refresh response may omit the refresh token, keep the old one
    refreshToken: data.refresh_token || userAuth.refreshToken,
    expiresAt: Date.now() + (data.expires_in - 60) * 1000,
  };
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(userAuth));
  } catch (err) {
    /* storage unavailable, token lives in memory only */
  }
  return userAuth.accessToken;
}

function clearAuth() {
  userAuth = {};
  try {
    window.localStorage.removeItem(storageKey);
  } catch (err) {
    /* nothing to clear */
  }
}

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function randomString() {
  return base64Url(window.crypto.getRandomValues(new Uint8Array(48)));
}

async function requestToken(params) {
  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: spotifyKey, ...params }),
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error_description || data.error || 'Token error');
  }
  return saveAuth(data);
}

// waits for the popup to come back to our own origin with ?code=...
function waitForCode(popup, state) {
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (popup.closed) {
        clearInterval(timer);
        reject(new Error('Spotify login window was closed'));
        return;
      }
      let params;
      try {
        params = new URLSearchParams(popup.location.search);
      } catch (err) {
        // still on accounts.spotify.com (cross origin)
        return;
      }
      const code = params.get('code');
      const error = params.get('error');
      if (!code && !error) return;
      clearInterval(timer);
      popup.close();
      if (error) reject(new Error(`Spotify login failed: ${error}`));
      else if (params.get('state') !== state)
        reject(new Error('Spotify login failed: state mismatch'));
      else resolve(code);
    }, 500);
  });
}

// Authorization Code with PKCE (the implicit grant flow has been retired)
async function login() {
  // open the popup before any await so it is not blocked
  const popup = window.open('', 'Login with Spotify', 'width=600,height=700');
  if (!popup) throw new Error('Spotify login popup was blocked');
  const verifier = randomString();
  const state = randomString();
  const digest = await window.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(verifier)
  );
  const query = new URLSearchParams({
    client_id: spotifyKey,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope,
    state,
    code_challenge_method: 'S256',
    code_challenge: base64Url(new Uint8Array(digest)),
  });
  popup.location.href = `https://accounts.spotify.com/authorize?${query}`;
  const code = await waitForCode(popup, state);
  return requestToken({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
}

async function userFetch(url, options = {}) {
  const token = await Spotify.getAccessToken();
  const response = await fetch(url, {
    ...options,
    headers: { ...options.headers, Authorization: `Bearer ${token}` },
  });
  if (response.status === 401) clearAuth();
  const data = await response.json();
  if (!response.ok) {
    throw new Error((data.error && data.error.message) || response.status);
  }
  return data;
}

const Spotify = {
  getAccessToken() {
    if (userAuth.accessToken && Date.now() < userAuth.expiresAt) {
      return Promise.resolve(userAuth.accessToken);
    }
    if (!loginPromise) {
      const attempt = userAuth.refreshToken
        ? requestToken({
            grant_type: 'refresh_token',
            refresh_token: userAuth.refreshToken,
          }).catch((err) => {
            // refresh token expired or revoked, the next click logs in again
            clearAuth();
            throw err;
          })
        : login();
      loginPromise = attempt.finally(() => {
        loginPromise = null;
      });
    }
    return loginPromise;
  },
  async getClientToken() {
    if (clientToken) {
      return clientToken;
    }
    const response = await FirebaseFunc.spotifyId();
    clientToken = response.data.id;
    window.setTimeout(() => {
      clientToken = '';
      this.getClientToken();
    }, response.data.expiresIn * 1000);
    return clientToken;
  },
  async findTrackData(id) {
    const clientId = await Spotify.getClientToken();
    try {
      const response = await fetch(`https://api.spotify.com/v1/tracks/${id}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${clientId}` },
      });
      const data = await response.json();
      const featResp = await fetch(
        `https://api.spotify.com/v1/audio-features/${id}`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${clientId}` },
        }
      );
      const features = await featResp.json();
      console.log({ features, data });
      // console.log(
      //   'Spotify Artist: ',
      //   data.album.artists[0].name,
      //   ', Spotify release date: ',
      //   data.album.release_date
      // );
      const spotifyData = {
        album: data.album.name,
        image: data.album.images[1].url,
        releaseDate: data.album.release_date,
        popularity: Math.floor(features.danceability * 100),
        uri: data.uri,
        spotifyId: data.id,
        show: true,
      };
      return spotifyData;
    } catch (err) {
      console.log(err);
    }
  },
  async search(term) {
    try {
      const clientId = await Spotify.getClientToken();
      const response = await fetch(
        `https://api.spotify.com/v1/search?type=track&q=${term}`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${clientId}` },
        }
      );
      const data = await response.json();
      return data;
    } catch (err) {
      console.log(err);
    }
  },
  async createPlaylist() {
    const data = await userFetch('https://api.spotify.com/v1/me/playlists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name, public: true }),
    });
    return data.id;
  },
  async checkPlaylist() {
    let url = 'https://api.spotify.com/v1/me/playlists?limit=50';
    while (url) {
      const data = await userFetch(url);
      const playlist = data.items.find((item) => item && item.name === name);
      if (playlist) return playlist.id;
      url = data.next;
    }
    return Spotify.createPlaylist();
  },
  async addToPlaylist(playlistId, trackUri) {
    if (!(playlistId && trackUri)) {
      return;
    }
    return userFetch(
      `https://api.spotify.com/v1/playlists/${playlistId}/items`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uris: [trackUri] }),
      }
    );
  },
  async checkPlaylistTracks(id, trackId, trackUri) {
    if (!(id && trackId && trackUri)) {
      return;
    }
    let url = `https://api.spotify.com/v1/playlists/${id}/items?limit=50`;
    while (url) {
      const data = await userFetch(url);
      const found = data.items.some((entry) => {
        const track = entry.item || entry.track;
        return track && track.id === trackId;
      });
      if (found) {
        return {
          displayText: 'Song already in the playlist',
          success: false,
        };
      }
      url = data.next;
    }
    await Spotify.addToPlaylist(id, trackUri);
    return { displayText: 'Song added to Spotify', success: false };
  },
};
export default Spotify;
