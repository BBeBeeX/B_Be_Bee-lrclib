// LRCLIB lyric source script — the entire `script` body executed by
// plugin-lyric-sources' sandbox. The runner exposes `httpFetch` (host-proxied,
// restricted to allowedHosts) and calls `searchLyrics({ title, artist, duration })`.
//
// Duration rule: when the audio duration (milliseconds) is known, a candidate
// is only returned if its duration is within 5 seconds of the audio's
// (DURATION_TOLERANCE_SEC) — on every tier below. If nothing fits, null is
// returned rather than lyrics of a differently-sized track. Without a known
// duration there is nothing to compare, so the unrestricted fallbacks apply.
//
// Fetch policy: exact match first, fuzzy search as fallback —
//   1. /api/get with track_name + artist_name (+ duration when known),
//      trying the cleaned title and then the raw title; a hit returns
//      synced lyrics, else plain, else the instrumental marker.
//   2. /api/search?q="artist title" — duration-windowed tiers
//      (synced within 3s, then within tolerance; plain within tolerance),
//      or with unknown duration any synced, then any plain.
//   3. /api/search?q=title — title-only last resort, same duration rule.

async function searchLyrics(query) {
  const { title, artist, duration } = query;
  if (!title || typeof title !== 'string') return null;

  const trimmedTitle = title.trim();
  const trimmedArtist = (artist || '').trim();
  // Exact audio duration in seconds, plus the whole seconds /api/get expects.
  // Both are 0 when the duration is unknown.
  const durationSecExact = duration && duration > 0 ? duration / 1000 : 0;
  const durationSec = Math.round(durationSecExact);

  // Largest accepted gap, in seconds, between a LRCLIB track's duration and
  // the audio's duration. Candidates outside this window are never returned.
  const DURATION_TOLERANCE_SEC = 5;

  const headers = {
    'User-Agent': 'BBeBee-MusicPlayer/1.0.0 (https://github.com/BBeBee)',
    'Lrclib-Client': 'BBeBee-MusicPlayer/1.0.0',
  };

  function toQueryString(params) {
    return Object.entries(params)
      .filter(([_, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&');
  }

  function cleanTitle(t) {
    if (!t) return '';
    return t
      .replace(/\s*[\(\[](?:(?:19|20)\d\d\s+)?(?:remaster(?:ed)?|live|explicit|deluxe|bonus(?:\s+track)?|anniversary|edit|mix|version|feat\.?.*)(?:\s+(?:19|20)\d\d)?[\)\]]\s*$/i, '')
      .replace(/\s*-\s*(?:(?:19|20)\d\d\s+)?(?:remaster(?:ed)?|live|deluxe|bonus(?:\s+track)?|anniversary|edit|mix|version)(?:\s+(?:19|20)\d\d)?\s*$/i, '')
      .trim();
  }

  async function parseBody(res) {
    if (!res) return null;
    try {
      if (typeof res.json === 'function') return await res.json();
      if (typeof res.body === 'string' && res.body) return JSON.parse(res.body);
    } catch (_) {}
    return null;
  }

  // Whether a candidate's duration is within `toleranceSec` of the audio
  // duration, compared against the exact (possibly fractional) audio length.
  // Only meaningful when durationSec > 0; a candidate carrying no usable
  // duration counts as 0 seconds and therefore never passes.
  function isDurationClose(candidate, toleranceSec) {
    return Math.abs((candidate.duration || 0) - durationSecExact) <= toleranceSec;
  }

  // First entry of `list` having `field` ('syncedLyrics' / 'plainLyrics') and
  // a duration within the tolerance of the audio duration.
  function findWithinTolerance(list, field) {
    return list.find((it) => it && it[field] && isDurationClose(it, DURATION_TOLERANCE_SEC));
  }

  let lastNetworkError = null;

  // 1. Try exact match via /api/get
  if (trimmedTitle && trimmedArtist) {
    const titlesToTry = [trimmedTitle];
    const cleaned = cleanTitle(trimmedTitle);
    if (cleaned && cleaned !== trimmedTitle) {
      titlesToTry.push(cleaned);
    }

    for (const curTitle of titlesToTry) {
      try {
        const getParams = {
          track_name: curTitle,
          artist_name: trimmedArtist,
        };
        if (durationSec > 0) {
          getParams.duration = String(durationSec);
        }

        const res = await httpFetch('https://lrclib.net/api/get?' + toQueryString(getParams), {
          headers,
        });

        if (res && res.status === 200) {
          const data = await parseBody(res);
          // The audio duration was sent along, yet still verify the response
          // against the tolerance instead of relying on the server's own window.
          if (data && (durationSec <= 0 || isDurationClose(data, DURATION_TOLERANCE_SEC))) {
            if (data.syncedLyrics && data.syncedLyrics.trim()) {
              return data.syncedLyrics;
            }
            if (data.plainLyrics && data.plainLyrics.trim()) {
              return data.plainLyrics;
            }
            if (data.instrumental) {
              return '[00:00.00]纯音乐，请欣赏';
            }
          }
        }
      } catch (err) {
        lastNetworkError = err;
      }
    }
  }

  // 2. Fallback to /api/search (fuzzy query)
  try {
    const searchTitle = cleanTitle(trimmedTitle) || trimmedTitle;
    const q = trimmedArtist ? `${trimmedArtist} ${searchTitle}` : searchTitle;
    const searchUrl = 'https://lrclib.net/api/search?' + toQueryString({ q });

    const res = await httpFetch(searchUrl, { headers });
    if (res && res.status === 200) {
      const list = await parseBody(res);
      if (Array.isArray(list) && list.length > 0) {
        let match = null;

        if (durationSec > 0) {
          // Duration known: every tier stays inside the tolerance window; the
          // narrow first tier only prefers the closest-duration synced match.
          match = list.find((it) => it && it.syncedLyrics && isDurationClose(it, 3));
          if (!match) {
            match = findWithinTolerance(list, 'syncedLyrics');
          }
          if (!match) {
            match = findWithinTolerance(list, 'plainLyrics');
          }
        } else {
          // Duration unknown: nothing to compare against, take the first hit.
          match = list.find((it) => it && it.syncedLyrics);
          if (!match) {
            match = list.find((it) => it && it.plainLyrics);
          }
        }

        if (match) {
          if (match.syncedLyrics && match.syncedLyrics.trim()) {
            return match.syncedLyrics;
          }
          if (match.plainLyrics && match.plainLyrics.trim()) {
            return match.plainLyrics;
          }
          if (match.instrumental) {
            return '[00:00.00]纯音乐，请欣赏';
          }
        }
      }
    }
  } catch (err) {
    lastNetworkError = err;
  }

  // 3. Fallback to title-only search if artist+title search returned nothing
  if (trimmedArtist && trimmedTitle) {
    try {
      const res = await httpFetch('https://lrclib.net/api/search?' + toQueryString({ q: trimmedTitle }), { headers });
      if (res && res.status === 200) {
        const list = await parseBody(res);
        if (Array.isArray(list) && list.length > 0) {
          // Same duration rule as above; only an unknown duration lets us take
          // the first entry carrying any lyrics.
          let match = null;
          if (durationSec > 0) {
            match = findWithinTolerance(list, 'syncedLyrics') || findWithinTolerance(list, 'plainLyrics');
          } else {
            match = list.find((it) => it && (it.syncedLyrics || it.plainLyrics));
          }
          if (match) {
            return match.syncedLyrics || match.plainLyrics || null;
          }
        }
      }
    } catch (err) {
      lastNetworkError = err;
    }
  }

  if (lastNetworkError) {
    throw lastNetworkError;
  }

  return null;
}
