const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');

const app = express();
const PORT = process.env.PORT || 3000;

// ═══════════════════════════════════════
// CORS — allow ARCANE netlify site
// ═══════════════════════════════════════
app.use(cors({
  origin: [
    'https://arcanebyproofy-desktop.netlify.app',
    'http://localhost:3000',
    '*'
  ]
}));
app.use(express.json());

// ═══════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.5',
};

async function safeFetch(url, options = {}) {
  try {
    const res = await fetch(url, {
      headers: { ...HEADERS, ...options.headers },
      timeout: 15000,
      ...options
    });
    return res;
  } catch (e) {
    return null;
  }
}

// ═══════════════════════════════════════
// IMDB → TMDB CONVERTER
// ═══════════════════════════════════════
async function imdbToTmdb(imdbId, type) {
  try {
    const url = `https://api.themoviedb.org/3/find/${imdbId}?api_key=8265bd1679663a7ea12ac168da84d2e8&external_source=imdb_id`;
    const res = await safeFetch(url);
    if (!res) return null;
    const data = await res.json();
    if (type === 'movie' && data.movie_results?.[0]) return data.movie_results[0].id;
    if (type === 'tv' && data.tv_results?.[0]) return data.tv_results[0].id;
    return null;
  } catch { return null; }
}

// ═══════════════════════════════════════
// 4KHDHUB PROVIDER
// ═══════════════════════════════════════
async function get4KHDHubStreams(imdbId, type, season, episode) {
  const streams = [];
  try {
    const baseUrl = 'https://4khdhub.com';
    let searchUrl;

    if (type === 'movie') {
      searchUrl = `${baseUrl}/?s=${imdbId}`;
    } else {
      searchUrl = `${baseUrl}/?s=${imdbId}`;
    }

    const searchRes = await safeFetch(searchUrl, {
      headers: { ...HEADERS, 'Referer': baseUrl }
    });
    if (!searchRes) return streams;

    const html = await searchRes.text();

    // Extract direct stream links from page
    const m3u8Matches = html.match(/https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/g) || [];
    const mp4Matches = html.match(/https?:\/\/[^"'\s]+\.mp4[^"'\s]*/g) || [];

    m3u8Matches.slice(0, 3).forEach((url, i) => {
      streams.push({
        url,
        quality: i === 0 ? '4K' : '1080p',
        provider: '4khdhub',
        type: 'hls'
      });
    });

    mp4Matches.slice(0, 2).forEach((url, i) => {
      streams.push({
        url,
        quality: '1080p',
        provider: '4khdhub',
        type: 'mp4'
      });
    });

    // Try direct embed approach
    if (streams.length === 0) {
      const embedUrl = `${baseUrl}/embed/${imdbId}`;
      const embedRes = await safeFetch(embedUrl, {
        headers: { ...HEADERS, 'Referer': baseUrl }
      });
      if (embedRes) {
        const embedHtml = await embedRes.text();
        const sourceMatch = embedHtml.match(/file:\s*["']([^"']+\.m3u8[^"']*)/);
        if (sourceMatch) {
          streams.push({
            url: sourceMatch[1],
            quality: '1080p',
            provider: '4khdhub',
            type: 'hls'
          });
        }
      }
    }

  } catch (e) {
    console.error('4KHDHub error:', e.message);
  }
  return streams;
}

// ═══════════════════════════════════════
// VIDZEE PROVIDER (AES-256 decryption)
// ═══════════════════════════════════════
async function getVidZeeStreams(imdbId, type, season, episode) {
  const streams = [];
  try {
    const { createDecipheriv } = require('crypto');

    // Step 1: Fetch encrypted API key
    const keyRes = await safeFetch('https://core.vidzee.wtf/api-key', {
      headers: {
        ...HEADERS,
        'Origin': 'https://core.vidzee.wtf',
        'Referer': 'https://core.vidzee.wtf/'
      }
    });
    if (!keyRes) return streams;

    const keyData = await keyRes.json();
    const encryptedToken = keyData?.token || keyData?.key || keyData?.data;
    if (!encryptedToken) return streams;

    // Step 2: Decrypt AES-256-CBC
    // Known key from open-source research: 'qrincywincyspider'
    const masterKey = 'qrincywincyspider';
    const keyBuffer = Buffer.alloc(32);
    Buffer.from(masterKey).copy(keyBuffer);

    let sessionKey;
    try {
      // Decode base64 token → ivBase64:cipherBase64
      const decoded = Buffer.from(encryptedToken, 'base64').toString('utf8');
      const parts = decoded.split(':');
      if (parts.length >= 2) {
        const iv = Buffer.from(parts[0], 'base64');
        const cipher = Buffer.from(parts[1], 'base64');
        const decipher = createDecipheriv('aes-256-cbc', keyBuffer, iv);
        decipher.setAutoPadding(true);
        sessionKey = Buffer.concat([decipher.update(cipher), decipher.final()]).toString('utf8');
      }
    } catch (decryptErr) {
      console.error('VidZee decrypt error:', decryptErr.message);
      return streams;
    }

    if (!sessionKey) return streams;

    // Step 3: Fetch stream using session key
    let streamUrl;
    if (type === 'movie') {
      streamUrl = `https://core.vidzee.wtf/movie/${imdbId}?key=${encodeURIComponent(sessionKey)}`;
    } else {
      streamUrl = `https://core.vidzee.wtf/tv/${imdbId}/${season}/${episode}?key=${encodeURIComponent(sessionKey)}`;
    }

    const streamRes = await safeFetch(streamUrl, {
      headers: {
        ...HEADERS,
        'Origin': 'https://core.vidzee.wtf',
        'Referer': 'https://core.vidzee.wtf/'
      }
    });
    if (!streamRes) return streams;

    const streamData = await streamRes.json();
    const sources = streamData?.sources || streamData?.streams || streamData?.data || [];

    sources.forEach(src => {
      if (src.file || src.url) {
        streams.push({
          url: src.file || src.url,
          quality: src.label || src.quality || '1080p',
          provider: 'vidzee',
          type: (src.file || src.url).includes('.m3u8') ? 'hls' : 'mp4'
        });
      }
    });

  } catch (e) {
    console.error('VidZee error:', e.message);
  }
  return streams;
}

// ═══════════════════════════════════════
// M3U8 PROXY — rewrites playlist URLs
// ═══════════════════════════════════════
app.get('/m3u8-proxy', async (req, res) => {
  const { url } = req.query;
  if (!url) return res.status(400).send('Missing url');

  try {
    const upstream = await safeFetch(decodeURIComponent(url), {
      headers: { ...HEADERS, 'Referer': new URL(decodeURIComponent(url)).origin }
    });
    if (!upstream) return res.status(502).send('Upstream failed');

    const text = await upstream.text();
    const baseUrl = decodeURIComponent(url).replace(/[^/]+$/, '');
    const proxyBase = `${req.protocol}://${req.get('host')}`;

    // Rewrite .ts and .m3u8 segment URLs to go through proxy
    const rewritten = text.replace(/^(?!#)(.+\.(ts|m3u8|aac|mp4|vtt))(\?.*)?$/gm, (match) => {
      const absolute = match.startsWith('http') ? match : baseUrl + match;
      return `${proxyBase}/ts-proxy?url=${encodeURIComponent(absolute)}`;
    });

    res.set('Content-Type', 'application/vnd.apple.mpegurl');
    res.set('Access-Control-Allow-Origin', '*');
    res.send(rewritten);
  } catch (e) {
    res.status(500).send('Proxy error: ' + e.message);
  }
});

// ═══════════════════════════════════════
// TS PROXY — streams video segments
// ═══════════════════════════════════════
app.get('/ts-proxy', async (req, res) => {
  const { url } = req.query;
  if (!url) return res.status(400).send('Missing url');

  try {
    const decodedUrl = decodeURIComponent(url);
    const upstream = await fetch(decodedUrl, {
      headers: {
        ...HEADERS,
        'Referer': new URL(decodedUrl).origin,
        'Range': req.headers.range || 'bytes=0-'
      }
    });

    res.set('Access-Control-Allow-Origin', '*');
    res.set('Content-Type', upstream.headers.get('content-type') || 'video/mp2t');
    if (upstream.headers.get('content-length')) {
      res.set('Content-Length', upstream.headers.get('content-length'));
    }
    res.status(upstream.status);
    upstream.body.pipe(res);
  } catch (e) {
    res.status(500).send('Segment proxy error');
  }
});

// ═══════════════════════════════════════
// MAIN STREAMS API
// GET /api/streams/:type/:id
// GET /api/streams/:type/:id/:season/:episode
// ═══════════════════════════════════════
app.get('/api/streams/:type/:id', async (req, res) => {
  await handleStreams(req, res);
});

app.get('/api/streams/:type/:id/:season/:episode', async (req, res) => {
  await handleStreams(req, res);
});

async function handleStreams(req, res) {
  const { type, id, season = 1, episode = 1 } = req.params;
  const { provider = 'all' } = req.query;

  console.log(`[ARCANE] ${type} | ${id} | S${season}E${episode} | provider=${provider}`);

  const results = { id, type, season, episode, streams: [], error: null };

  try {
    const proxyBase = `${req.protocol}://${req.get('host')}`;
    let allStreams = [];

    // Run providers in parallel
    const providerJobs = [];

    if (provider === 'all' || provider === '4khdhub') {
      providerJobs.push(
        get4KHDHubStreams(id, type, season, episode)
          .then(s => allStreams.push(...s))
          .catch(() => {})
      );
    }

    if (provider === 'all' || provider === 'vidzee') {
      providerJobs.push(
        getVidZeeStreams(id, type, season, episode)
          .then(s => allStreams.push(...s))
          .catch(() => {})
      );
    }

    await Promise.all(providerJobs);

    // Rewrite m3u8 URLs through proxy for CORS
    results.streams = allStreams.map(stream => ({
      ...stream,
      originalUrl: stream.url,
      url: stream.type === 'hls'
        ? `${proxyBase}/m3u8-proxy?url=${encodeURIComponent(stream.url)}`
        : stream.url // mp4 served direct
    }));

    console.log(`[ARCANE] Found ${results.streams.length} streams for ${id}`);
    res.json(results);

  } catch (e) {
    results.error = e.message;
    res.status(500).json(results);
  }
}

// ═══════════════════════════════════════
// HEALTH CHECK
// ═══════════════════════════════════════
app.get('/', (req, res) => {
  res.json({
    status: 'online',
    name: 'ARCANE Stream Proxy',
    version: '1.0.0',
    endpoints: {
      movie: '/api/streams/movie/:imdbId',
      tv: '/api/streams/tv/:imdbId/:season/:episode',
      health: '/'
    },
    providers: ['4khdhub', 'vidzee']
  });
});

app.listen(PORT, () => {
  console.log(`ARCANE Proxy running on port ${PORT}`);
});
