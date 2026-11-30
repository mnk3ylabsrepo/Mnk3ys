/**
 * Mnk3ys — Express server with Discord OAuth2 login
 * Serves static site and provides /api/discord/* routes.
 *
 * Required env: DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, SESSION_SECRET, BASE_URL. Pairs game: PAIRS_TREASURY_SECRET_KEY (testing).
 */

require('dotenv').config();
const path = require('path');
const express = require('express');
const db = require('./db');
const cookieSession = require('cookie-session');
const cookieParser = require('cookie-parser');
const axios = require('axios');
const bs58 = require('bs58');

const app = express();
const PORT = process.env.PORT || 3000;

const DISCORD_CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const DISCORD_CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;
const SESSION_SECRET = process.env.SESSION_SECRET || 'mnk3ys-session-secret-change-in-production';
const BASE_URL = (process.env.BASE_URL || 'http://localhost:' + PORT).replace(/\/$/, '');
const REDIRECT_URI = BASE_URL + '/api/discord/callback';
// Send Discord back to the domain the user started on, so the session cookie is readable there
const { requestHost, OAUTH_HOST_RE } = require('./lib/site-hosts');
function discordRedirectUri(req) {
  const host = requestHost(req);
  return OAUTH_HOST_RE.test(host) ? 'https://' + host + '/api/discord/callback' : REDIRECT_URI;
}

const DISCORD_AUTH_URL = 'https://discord.com/api/oauth2/authorize';
const DISCORD_TOKEN_URL = 'https://discord.com/api/oauth2/token';
const DISCORD_USER_URL = 'https://discord.com/api/users/@me';
const SCOPES = 'identify';

const HELIUS_API_KEY = process.env.HELIUS_API_KEY;
const HELIUS_RPC = 'https://mainnet.helius-rpc.com';
const ME_BASE = 'https://api-mainnet.magiceden.dev/v2';

// Collection slugs on Magic Eden; optional Helius collection mint for supply/metadata (cNFTs: mint may be tree id)
const COLLECTIONS = [
  { slug: 'mnk3ys', name: 'MNK3YS', collectionMint: process.env.MNK3YS_COLLECTION_MINT || '' },
  { slug: 'zmb3ys', name: 'ZMB3YS', collectionMint: process.env.ZMB3YS_COLLECTION_MINT || '' },
  { slug: 'blunanas', name: 'Blunanas', collectionMint: process.env.BLUNANANAS_COLLECTION_MINT || '' },
];

const LAMPORTS_PER_SOL = 1e9;
const BLUNANA_TOKEN_MINT = process.env.BLUNANA_TOKEN_MINT || process.env.TOKEN_MINT || 'C9vfeaCLhJy7sykgKnfzi6RikawQNoGtRKwsaupKavmV';
const DEXSCREENER_PAIR_ADDRESS = (process.env.DEXSCREENER_PAIR_ADDRESS || '').trim();
const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const BLUNANA_DECIMALS = parseInt(process.env.BLUNANA_DECIMALS || '6', 10);

// Pairs game: treasury wallet (testing then production). No SOL fee during testing.
const PAIRS_COST_BLUNANA = parseInt(process.env.PAIRS_COST_BLUNANA || '100000', 10);
const PAIRS_TURNS_PER_BUY = parseInt(process.env.PAIRS_TURNS_PER_BUY || '5', 10);
const PAIRS_SOL_FEE_LAMPORTS = parseInt(process.env.PAIRS_SOL_FEE_LAMPORTS || '0', 10); // 0 = no fee (testing)
let pairsTreasuryKeypair = null;
if (process.env.PAIRS_TREASURY_SECRET_KEY) {
  try {
    const secret = bs58.decode(process.env.PAIRS_TREASURY_SECRET_KEY);
    pairsTreasuryKeypair = require('@solana/web3.js').Keypair.fromSecretKey(secret);
  } catch (e) {
    console.warn('PAIRS_TREASURY_SECRET_KEY invalid:', e.message);
  }
}
const PAIRS_TREASURY_WALLET = pairsTreasuryKeypair ? pairsTreasuryKeypair.publicKey.toBase58() : (process.env.PAIRS_TREASURY_WALLET || '');

if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET) {
  console.warn('Missing DISCORD_CLIENT_ID or DISCORD_CLIENT_SECRET. Set them in .env to enable Discord login.');
}

// Vercel/serverless: request may have Web API Headers; Express expects plain object so cookie-session can read req.headers.cookie
app.use(function (req, res, next) {
  if (req.headers && typeof req.headers.get === 'function') {
    const plain = {};
    req.headers.forEach(function (v, k) { plain[k.toLowerCase()] = v; });
    req.headers = plain;
  }
  next();
});

app.set('trust proxy', 1);

app.use(cookieParser());
app.use(
  cookieSession({
    name: 'mnk3ys_session',
    keys: [SESSION_SECRET],
    maxAge: 7 * 24 * 60 * 60 * 1000,
    httpOnly: true,
    secure: BASE_URL.startsWith('https'),
    sameSite: 'lax',
    path: '/',
  })
);

// Homepage (before static so root index.html does not win)
app.get('/', function (req, res) {
  const { sendPreview2Html } = require('./lib/preview-site');
  if (!sendPreview2Html(res, __dirname)) res.status(404).end();
});

// Public game URLs → preview game folders
app.use('/blup3ts', express.static(path.join(__dirname, 'preview', 'blup3ts'), { index: 'index.html' }));
app.use('/blupa1rs', express.static(path.join(__dirname, 'preview', 'blupa1rs'), { index: 'index.html' }));
app.get('/blup3ts', function (req, res) { res.redirect(301, '/blup3ts/'); });
app.get('/blupa1rs', function (req, res) { res.redirect(301, '/blupa1rs/'); });

app.use(express.static(path.join(__dirname), { index: false }));

// Avoid 404 for favicon (browsers request it automatically)
app.get('/favicon.ico', function (req, res) {
  res.status(204).end();
});

// Pairs game: standalone page (Vercel sends /api/pairs for GET /pairs via rewrite)
app.get('/pairs', function (req, res) {
  res.sendFile(path.join(__dirname, 'pairs.html'));
});
app.get('/api/pairs', function (req, res) {
  res.sendFile(path.join(__dirname, 'pairs.html'));
});

// Keep /preview as the older revamp; /preview2 → live site
app.get('/preview', function (req, res) {
  const { sendPreviewHtml } = require('./lib/preview-site');
  if (!sendPreviewHtml(res, __dirname)) res.status(404).end();
});
app.get('/preview/', function (req, res) {
  res.redirect(301, '/preview');
});

app.get('/preview2', function (req, res) {
  res.redirect(301, '/');
});
app.get('/preview2/', function (req, res) {
  res.redirect(301, '/');
});

app.get('/legacy', function (req, res) {
  res.sendFile(path.join(__dirname, 'legacy', 'index.html'));
});
app.get('/legacy/', function (req, res) {
  res.redirect(301, '/legacy');
});

app.get('/poker', function (req, res) {
  res.sendFile(path.join(__dirname, 'poker', 'index.html'));
});
app.get('/poker/', function (req, res) {
  res.redirect(302, '/poker');
});

app.get('/api/poker-tournaments', async function (req, res) {
  try {
    const { fetchMnkTournaments } = require('./lib/poker-tournaments');
    const tournaments = await fetchMnkTournaments();
    res.setHeader('Cache-Control', 'public, max-age=30');
    res.json({ ok: true, updatedAt: new Date().toISOString(), tournaments: tournaments });
  } catch (e) {
    res.status(e.status || 502).json({
      ok: false,
      message: e.message || 'Could not load tournaments',
      tournaments: [],
    });
  }
});

// BLUP3TS preview: Azgog's read-only NFT check and floor-starter list. Real $BLUNANA payments stay off.
const blup3tsNft = require('./lib/blup3ts/nft-check');
const blup3tsFloor = require('./lib/blup3ts/floor-pets');
function blup3tsEvent(req) {
  return {
    httpMethod: req.method,
    queryStringParameters: req.query || {},
    headers: {
      origin: req.headers.origin || '',
      'x-forwarded-for': req.headers['x-forwarded-for'] || (req.socket && req.socket.remoteAddress) || ''
    },
    body: ''
  };
}
function sendBlup3ts(res, result) {
  res.status(result.statusCode || 200);
  Object.keys(result.headers || {}).forEach(function (k) { res.setHeader(k, result.headers[k]); });
  res.send(result.body || '');
}
app.get('/api/blup3ts-nfts', async function (req, res) {
  try {
    await sendBlup3ts(res, await blup3tsNft.handler(blup3tsEvent(req)));
  } catch (e) {
    res.status(502).json({ ok: false, code: 'rpc', message: 'Could not check NFTs right now.' });
  }
});
app.get('/api/blup3ts-floor', async function (req, res) {
  try {
    await sendBlup3ts(res, await blup3tsFloor.handler());
  } catch (e) {
    res.status(200).json({ live: false });
  }
});

// Preview live play. Forwards only the reads a feed transaction needs. The Helius key stays here.
const BLUP3TS_RPC_METHODS = { getAccountInfo: 1, getLatestBlockhash: 1, getSignatureStatuses: 1 };
app.post('/api/blup3ts-rpc', express.json({ limit: '16kb' }), async function (req, res) {
  const body = req.body || {};
  const id = body.id != null ? body.id : null;
  if (!HELIUS_API_KEY) return res.status(503).json({ jsonrpc: '2.0', id: id, error: { code: -32000, message: 'RPC off' } });
  if (body.jsonrpc !== '2.0' || !BLUP3TS_RPC_METHODS[body.method]) {
    return res.status(403).json({ jsonrpc: '2.0', id: id, error: { code: -32601, message: 'Method not allowed' } });
  }
  try {
    const r = await fetch(HELIUS_RPC + '/?api-key=' + encodeURIComponent(HELIUS_API_KEY), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: id, method: body.method, params: body.params || [] })
    });
    const j = await r.json();
    res.setHeader('cache-control', 'no-store');
    res.status(200).json(j);
  } catch (e) {
    res.status(502).json({ jsonrpc: '2.0', id: id, error: { code: -32000, message: 'RPC failed' } });
  }
});

async function blup3tsOwnedIds(wallet) {
  try {
    const body = await blup3tsNft.lookup(wallet, process.env, global.fetch);
    if (!body || !Array.isArray(body.pets)) return null;
    return body.pets.map(function (p) { return 'own-' + p.id; });
  } catch (e) {
    return null;
  }
}
app.get('/api/blup3ts-pets', async function (req, res) {
  const wallet = String(req.query.wallet || '').trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) return res.status(400).json({ ok: false, pets: [] });
  try {
    const owned = await blup3tsOwnedIds(wallet);
    const pets = owned ? await db.syncBlup3tsPets(wallet, owned) : await db.getBlup3tsPets(wallet);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ ok: true, pets: pets });
  } catch (e) {
    res.status(503).json({ ok: false, pets: [] });
  }
});
app.post('/api/blup3ts-pets', express.json({ limit: '128kb' }), async function (req, res) {
  const wallet = String((req.body && req.body.wallet) || '').trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) return res.status(400).json({ ok: false });
  try {
    const owned = await blup3tsOwnedIds(wallet);
    const saved = await db.saveBlup3tsPets(wallet, req.body && req.body.pets, owned);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ ok: true, saved: saved.saved, pets: saved.pets });
  } catch (e) {
    res.status(503).json({ ok: false });
  }
});

const blup3tsBoard = require('./lib/blup3ts/leaderboard');
app.get('/api/blup3ts-leaderboard', async function (req, res) {
  try {
    const discord = req.session && req.session.discord;
    const body = await blup3tsBoard.board(req.query || {}, discord);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(body);
  } catch (e) {
    res.status(503).json({ ok: false, entries: [], me: null });
  }
});
const blup3tsFeeds = require('./lib/blup3ts/feeds');
app.get('/api/blup3ts-feeds', async function (req, res) {
  try {
    const body = await blup3tsFeeds.recent(req.query && req.query.after);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(body);
  } catch (e) {
    res.status(503).json({ ok: false, latest: 0, feeds: [] });
  }
});
app.post('/api/blup3ts-feeds', express.json({ limit: '2kb' }), async function (req, res) {
  try {
    const out = await blup3tsFeeds.record(req.body, process.env);
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(out.status).json(out.body);
  } catch (e) {
    res.status(503).json({ ok: false });
  }
});
app.get('/api/blup3ts-reserve', async function (req, res) {
  try {
    const body = await blup3tsBoard.reserve();
    res.setHeader('Cache-Control', 'public, max-age=30');
    res.json(body);
  } catch (e) {
    res.json({ ok: false, balance: null });
  }
});

app.post('/api/blup3ts-claim', express.json({ limit: '1kb' }), async function (req, res) {
  try {
    const ip = String(req.headers['x-forwarded-for'] || (req.socket && req.socket.remoteAddress) || '').split(',')[0].trim();
    const out = await require('./lib/blup3ts/claim').claim(req.body && req.body.wallet, process.env, ip);
    res.setHeader('cache-control', 'no-store');
    res.status(out.status).json(out.body);
  } catch (e) {
    res.status(502).json({ ok: false, message: 'Could not send test tokens right now.' });
  }
});

// ——— Discord OAuth: start ———
app.get('/api/discord/auth', function (req, res) {
  if (!DISCORD_CLIENT_ID) {
    return res.redirect('/?discord=not_configured');
  }
  const token = Math.random().toString(36).slice(2);
  const nextPath = (req.query.next && typeof req.query.next === 'string')
    ? req.query.next.replace(/^\/+/, '/').replace(/[<>"']/g, '').slice(0, 200) || ''
    : '';
  const state = nextPath ? token + ':' + nextPath : token;
  req.session.discordState = state;
  const qs = new URLSearchParams({
    client_id: DISCORD_CLIENT_ID,
    redirect_uri: discordRedirectUri(req),
    response_type: 'code',
    scope: SCOPES,
    state: state,
  });
  res.setHeader('Cache-Control', 'no-store');
  res.redirect(302, DISCORD_AUTH_URL + '?' + qs.toString());
});

// ——— Discord OAuth: callback ———
app.get('/api/discord/callback', async function (req, res) {
  const { code, state } = req.query;
  const savedState = req.session.discordState;

  if (!code || state !== savedState) {
    return res.redirect('/?discord=error');
  }
  delete req.session.discordState;

  if (!DISCORD_CLIENT_SECRET) {
    return res.redirect('/?discord=error');
  }

  try {
    const tokenRes = await axios.post(
      DISCORD_TOKEN_URL,
      new URLSearchParams({
        client_id: DISCORD_CLIENT_ID,
        client_secret: DISCORD_CLIENT_SECRET,
        code: code,
        grant_type: 'authorization_code',
        redirect_uri: discordRedirectUri(req),
      }).toString(),
      {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        validateStatus: () => true,
      }
    );

    if (tokenRes.status !== 200 || !tokenRes.data.access_token) {
      console.warn('Discord token exchange failed', tokenRes.status, tokenRes.data);
      return res.redirect('/?discord=error');
    }

    const userRes = await axios.get(DISCORD_USER_URL, {
      headers: { Authorization: 'Bearer ' + tokenRes.data.access_token },
      validateStatus: () => true,
    });

    if (userRes.status !== 200 || !userRes.data.id) {
      return res.redirect('/?discord=error');
    }

    const user = userRes.data;
    req.session.discord = {
      id: user.id,
      username: user.username,
      discriminator: user.discriminator === '0' ? '' : user.discriminator,
      avatar: user.avatar,
      global_name: user.global_name || user.username,
    };
    if (db.upsertUser) {
      db.upsertUser(user.id, user.global_name || user.username, user.avatar).catch((e) =>
        console.warn('DB upsert user:', e.message)
      );
    }
    res.setHeader('Cache-Control', 'no-store');
    let redirectTo = '/?discord=connected';
    if (typeof savedState === 'string' && savedState.includes(':')) {
      const nextPath = savedState.slice(savedState.indexOf(':') + 1);
      if (nextPath && nextPath.startsWith('/')) {
        redirectTo = nextPath + (nextPath.includes('?') ? '&' : '?') + 'discord=connected';
      }
    }
    return res.redirect(302, redirectTo);
  } catch (err) {
    console.warn('Discord callback error', err.message);
    return res.redirect('/?discord=error');
  }
});

// ——— Current Discord user ———
app.get('/api/discord/me', function (req, res) {
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  if (!req.session || !req.session.discord) {
    return res.json({ connected: false });
  }
  res.json({ connected: true, user: req.session.discord });
});

// ——— Logout ———
app.post('/api/discord/logout', function (req, res) {
  delete req.session.discord;
  res.json({ ok: true });
});

app.get('/api/discord/logout', function (req, res) {
  delete req.session.discord;
  res.redirect('/');
});

// ——— Wallets: link / list ———
async function handleWalletsLink(req, res) {
  if (!req.session?.discord) return res.status(401).json({ error: 'Not logged in' });
  let wallet = req.method === 'GET' ? (req.query && req.query.wallet) : (req.body && req.body.wallet);
  if (wallet && typeof wallet !== 'string') wallet = null;
  if (!wallet || !wallet.trim()) return res.status(400).json({ error: 'wallet required' });
  const addr = String(wallet).trim();
  if (addr.length < 32 || addr.length > 64) return res.status(400).json({ error: 'Invalid wallet address' });
  if (!db.linkWallet) return res.status(503).json({ error: 'Database not configured' });
  try {
    await db.linkWallet(req.session.discord.id, req.session.discord.global_name || req.session.discord.username, addr);
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
  res.json({ ok: true });
}
app.get('/api/wallets/link', handleWalletsLink);
app.post('/api/wallets/link', express.json(), handleWalletsLink);

app.get('/api/wallets', async function (req, res) {
  if (!req.session?.discord) return res.status(401).json({ error: 'Not logged in' });
  if (!db.getWalletsByDiscord) return res.json({ wallets: [] });
  const wallets = await db.getWalletsByDiscord(req.session.discord.id);
  res.json({ wallets });
});

// ——— Pairs: state (wallet only, no Discord) ———
app.get('/api/pairs/state', async function (req, res) {
  const wallet = (req.query.wallet && String(req.query.wallet).trim()) || '';
  if (!wallet) return res.json({ state: null, pendingPrizes: [] });
  if (!db.getPairsState) return res.json({ state: null, pendingPrizes: [] });
  const state = await db.getPairsState(wallet);
  const pendingPrizes = (db.getPendingPairsPrizes && (await db.getPendingPairsPrizes(wallet))) || [];
  res.json({ state, pendingPrizes });
});

require('./pairs-routes').registerPairsRoutes(app, {
  express,
  db,
  HELIUS_API_KEY,
  HELIUS_RPC,
  getPairsState: db.getPairsState,
  savePairsState: db.savePairsState,
  env: process.env,
});

function prizeLabelToId(label) {
  if (!label || typeof label !== 'string') return null;
  const s = label.trim();
  if (/mnk3ys/i.test(s)) return 'mnk3ys';
  if (/zmb3ys/i.test(s)) return 'zmb3ys';
  const m = s.match(/(\d+)k/);
  if (m) return m[1] + 'k';
  return s;
}

app.post('/api/pairs/play', express.json(), async function (req, res) {
  const wallet = (req.body && req.body.wallet && String(req.body.wallet).trim()) || '';
  if (!wallet) return res.status(400).json({ error: 'wallet required' });
  const { deck, flipped, matched, turnsRemaining, prizesWon } = req.body || {};
  if (!db.savePairsState) return res.status(503).json({ error: 'Database not configured' });
  if (!Array.isArray(deck) || !Array.isArray(flipped) || typeof matched !== 'object') {
    return res.status(400).json({ error: 'deck, flipped, matched required' });
  }
  try {
    const state = {
      deck,
      flipped: Array.isArray(flipped) ? flipped : [],
      matched: matched || {},
      turnsRemaining: parseInt(turnsRemaining, 10) || 0,
      prizesWon: Array.isArray(prizesWon) ? prizesWon : [],
    };
    let wonPrizeId = null;
    const pendingList = (db.getPendingPairsPrizes && (await db.getPendingPairsPrizes(wallet))) || [];
    if (pendingList.length === 0) {
      const prev = await db.getPairsState(wallet);
      const oldPrizes = (prev && Array.isArray(prev.prizesWon) ? prev.prizesWon : []).map(prizeLabelToId).filter(Boolean);
      const newPrizes = (state.prizesWon || []).map(prizeLabelToId).filter(Boolean);
      const oldCounts = {};
      oldPrizes.forEach((id) => { oldCounts[id] = (oldCounts[id] || 0) + 1; });
      const newCounts = {};
      newPrizes.forEach((id) => { newCounts[id] = (newCounts[id] || 0) + 1; });
      const allIds = new Set([...Object.keys(oldCounts), ...Object.keys(newCounts)]);
      let inserted = 0;
      for (const prizeId of allIds) {
        const add = (newCounts[prizeId] || 0) - (oldCounts[prizeId] || 0);
        for (let i = 0; i < add && inserted < 1; i++) {
          if (db.insertPairsPrize) {
            await db.insertPairsPrize(wallet, prizeId);
            wonPrizeId = prizeId;
            inserted++;
          }
        }
      }
    }
    await db.savePairsState(wallet, state);
    if (wonPrizeId) {
      try {
        const discordNotify = require('./lib/discord-notify');
        await discordNotify.pairsWin({ wallet: wallet, prizeId: wonPrizeId });
      } catch (e) { /* never block play on Discord */ }
    }
    res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
});

// ——— Discord user by ID (for team section; requires bot token) ———
const DISCORD_BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;
if (!DISCORD_BOT_TOKEN) {
  console.warn('DISCORD_BOT_TOKEN not set — Team section will show placeholder avatars. Add a Bot token from Discord Developer Portal to fetch Discord usernames and avatars.');
}
app.get('/api/discord/user/:id', async function (req, res) {
  const id = req.params.id;
  if (!id || !DISCORD_BOT_TOKEN) {
    return res.status(503).json({ error: 'Discord bot not configured' });
  }
  try {
    const userRes = await axios.get('https://discord.com/api/v10/users/' + encodeURIComponent(id), {
      headers: { Authorization: 'Bot ' + DISCORD_BOT_TOKEN },
      validateStatus: () => true,
    });
    if (userRes.status !== 200 || !userRes.data.id) {
      if (userRes.status === 401) {
        console.warn('Discord API 401 for user ' + id + ' — check DISCORD_BOT_TOKEN is correct and has no extra spaces/quotes.');
      } else if (userRes.status === 404) {
        console.warn('Discord API 404 for user ' + id + ' — user ID may be wrong or bot cannot see this user.');
      } else {
        console.warn('Discord API returned ' + userRes.status + ' for user ' + id);
      }
      return res.status(404).json({ error: 'User not found' });
    }
    const u = userRes.data;
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({
      id: u.id,
      username: u.username,
      global_name: u.global_name || u.username,
      avatar: u.avatar,
      discriminator: u.discriminator,
    });
  } catch (err) {
    console.warn('Discord user fetch error', err.message);
    res.status(500).json({ error: 'Failed to fetch' });
  }
});

// ——— Live prices (Jupiter): SOL + Blunana USD; cache 60s ———
const SOL_MINT = 'So11111111111111111111111111111111111111112';
let pricesCache = { data: null, ts: 0 };
const PRICES_CACHE_MS = 60 * 1000;

function parseJupiterPrices(data) {
  const out = { solUsd: null, blunanaUsd: null, blunanaPerSol: null };
  if (!data || typeof data !== 'object') return out;
  const d = typeof data.data === 'object' && data.data !== null ? data.data : data;
  const sol = d[SOL_MINT];
  const blunana = d[BLUNANA_TOKEN_MINT];
  const solP = sol?.price ?? sol?.usdPrice;
  const bluP = blunana?.price ?? blunana?.usdPrice;
  if (solP != null) out.solUsd = Number(solP);
  if (bluP != null) {
    out.blunanaUsd = Number(bluP);
    if (out.solUsd && out.solUsd > 0) out.blunanaPerSol = out.blunanaUsd / out.solUsd;
  }
  return out;
}

app.get('/api/prices', async function (req, res) {
  res.json(await getPrices());
});

async function getPrices() {
  const now = Date.now();
  if (pricesCache.data && now - pricesCache.ts < PRICES_CACHE_MS) {
    return pricesCache.data;
  }
  const out = { solUsd: null, blunanaUsd: null, blunanaPerSol: null };
  const ids = [SOL_MINT, BLUNANA_TOKEN_MINT].join(',');
  const urls = [
    'https://api.jup.ag/price/v3?ids=' + encodeURIComponent(ids),
    'https://lite-api.jup.ag/price/v3?ids=' + encodeURIComponent(ids),
  ];
  for (const url of urls) {
    try {
      const r = await axios.get(url, {
        timeout: 8000,
        validateStatus: () => true,
        headers: { Accept: 'application/json' },
      });
      if (r.status === 200 && r.data) {
        const parsed = parseJupiterPrices(r.data);
        if (parsed.solUsd != null) out.solUsd = parsed.solUsd;
        if (parsed.blunanaUsd != null) out.blunanaUsd = parsed.blunanaUsd;
        if (parsed.blunanaPerSol != null) out.blunanaPerSol = parsed.blunanaPerSol;
        if (out.blunanaUsd != null) break;
      }
    } catch (e) {
      console.warn('Prices fetch failed', url, e.message);
    }
  }
  // Fallback: DexScreener token-pairs if Jupiter didn't return Blunana price
  if (out.blunanaUsd == null) {
    try {
      const dsRes = await axios.get(
        'https://api.dexscreener.com/token-pairs/v1/solana/' + encodeURIComponent(BLUNANA_TOKEN_MINT),
        { timeout: 6000, validateStatus: () => true, headers: { Accept: 'application/json' } }
      );
      if (dsRes.status === 200 && Array.isArray(dsRes.data) && dsRes.data.length > 0) {
        const priceUsd = dsRes.data[0].priceUsd;
        if (priceUsd != null && priceUsd !== '') {
          out.blunanaUsd = Number(priceUsd);
          if (out.solUsd != null && out.solUsd > 0) out.blunanaPerSol = out.blunanaUsd / out.solUsd;
        }
      }
    } catch (e) {
      console.warn('DexScreener fallback failed', e.message);
    }
  }
  if (out.solUsd != null && out.blunanaUsd != null && out.blunanaPerSol == null && out.solUsd > 0) {
    out.blunanaPerSol = out.blunanaUsd / out.solUsd;
  }
  // Enrich with DexScreener: 24h change, liquidity, volume, market cap (DEXTools-style)
  try {
    const dsRes = await axios.get(
      'https://api.dexscreener.com/token-pairs/v1/solana/' + encodeURIComponent(BLUNANA_TOKEN_MINT),
      { timeout: 6000, validateStatus: () => true, headers: { Accept: 'application/json' } }
    );
    if (dsRes.status === 200 && Array.isArray(dsRes.data) && dsRes.data.length > 0) {
      const pairs = dsRes.data.filter(function (p) {
        return p.priceUsd != null && p.priceUsd !== '' && (p.liquidity?.usd ?? 0) > 0;
      });
      const best = pairs.sort(function (a, b) { return (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0); })[0];
      if (best) {
        if (out.blunanaUsd == null && best.priceUsd != null) {
          out.blunanaUsd = Number(best.priceUsd);
          if (out.solUsd != null && out.solUsd > 0) out.blunanaPerSol = out.blunanaUsd / out.solUsd;
        }
        const pc = best.priceChange;
        if (pc != null && typeof pc.h24 === 'number') out.priceChange24h = pc.h24;
        if (best.liquidity?.usd != null) out.liquidityUsd = Number(best.liquidity.usd);
        if (best.volume?.h24 != null) out.volume24hUsd = Number(best.volume.h24);
        if (best.marketCap != null) out.marketCapUsd = Number(best.marketCap);
        if (best.fdv != null) out.fdvUsd = Number(best.fdv);
      }
    }
  } catch (e) {
    console.warn('DexScreener enrichment failed', e.message);
  }
  pricesCache = { data: out, ts: now };
  return out;
}

// ——— OHLC chart: Birdeye (optional key) → GeckoTerminal pool candles (no key) ———
const BIRDEYE_API_KEY = process.env.BIRDEYE_API_KEY;
const OHLC_CACHE_MS = 2 * 60 * 1000;
let ohlcCache = { data: null, ts: 0 };

const GECKO_TERMINAL_API = 'https://api.geckoterminal.com/api/v2';
const GECKO_HEADERS = { Accept: 'application/json;version=20230203' };
const GECKO_AGG_BY_TYPE = {
  '1m': 1,
  '3m': 3,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 60,
  '2h': 120,
  '4h': 240,
  '6h': 360,
  '8h': 480,
  '12h': 720,
  '1d': 1440,
};

async function geckoPrimaryPoolAddress(tokenMint) {
  const r = await axios.get(
    `${GECKO_TERMINAL_API}/networks/solana/tokens/${encodeURIComponent(tokenMint)}/pools`,
    { headers: GECKO_HEADERS, timeout: 12000, validateStatus: () => true }
  );
  const rows = r.data?.data;
  if (!Array.isArray(rows) || !rows.length) return null;
  const sorted = [...rows].sort(function (a, b) {
    return Number(b.attributes?.reserve_in_usd || 0) - Number(a.attributes?.reserve_in_usd || 0);
  });
  return sorted[0]?.attributes?.address || null;
}

async function fetchGeckoOhlcvUsd(poolAddress, aggregateMinutes) {
  const r = await axios.get(
    `${GECKO_TERMINAL_API}/networks/solana/pools/${encodeURIComponent(poolAddress)}/ohlcv/minute`,
    {
      params: { aggregate: aggregateMinutes, limit: 500 },
      headers: GECKO_HEADERS,
      timeout: 15000,
      validateStatus: () => true,
    }
  );
  const list = r.data?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(list) || !list.length) return [];
  return list.map(function (row) {
    return {
      unix_time: row[0],
      o: row[1],
      h: row[2],
      l: row[3],
      c: row[4],
    };
  });
}

app.get('/api/blunana-ohlc', async function (req, res) {
  const type = (req.query.type || '15m').toLowerCase().replace(/\s/g, '');
  const validType = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d'].includes(type) ? type : '15m';
  const aggregateMin = GECKO_AGG_BY_TYPE[validType] || 15;

  if (!BLUNANA_TOKEN_MINT) {
    return res.json({
      success: false,
      data: { items: [] },
      message: 'Set BLUNANA_TOKEN_MINT in server .env to your SPL token mint.',
    });
  }

  const cacheKey = validType;
  if (ohlcCache.data && ohlcCache.type === cacheKey && Date.now() - ohlcCache.ts < OHLC_CACHE_MS) {
    return res.json(ohlcCache.data);
  }

  if (BIRDEYE_API_KEY) {
    const timeTo = Math.floor(Date.now() / 1000);
    const timeFrom = timeTo - 7 * 24 * 60 * 60;
    try {
      const r = await axios.get(
        'https://public-api.birdeye.so/defi/v3/ohlcv',
        {
          params: {
            address: BLUNANA_TOKEN_MINT,
            type: validType,
            time_from: timeFrom,
            time_to: timeTo,
            currency: 'usd',
          },
          timeout: 15000,
          validateStatus: () => true,
          headers: {
            'X-API-KEY': BIRDEYE_API_KEY,
            Accept: 'application/json',
          },
        }
      );
      if (r.status === 200 && r.data?.data?.items && r.data.data.items.length > 0) {
        const payload = { success: true, source: 'birdeye', data: { items: r.data.data.items }, message: '' };
        ohlcCache = { data: payload, ts: Date.now(), type: cacheKey };
        return res.json(payload);
      }
    } catch (e) {
      console.warn('Birdeye OHLC failed', e.message);
    }
  }

  try {
    let poolAddr = DEXSCREENER_PAIR_ADDRESS || null;
    if (!poolAddr) poolAddr = await geckoPrimaryPoolAddress(BLUNANA_TOKEN_MINT);
    if (!poolAddr) {
      return res.json({
        success: false,
        data: { items: [] },
        message:
          'No OHLC pool found. Set BLUNANA_TOKEN_MINT to the SPL token mint, or set DEXSCREENER_PAIR_ADDRESS to the pair id from dexscreener.com/solana/…',
      });
    }
    const items = await fetchGeckoOhlcvUsd(poolAddr, aggregateMin);
    if (!items.length) {
      return res.json({
        success: false,
        data: { items: [] },
        message: 'GeckoTerminal returned no candles for this pool.',
      });
    }
    const payload = { success: true, source: 'geckoterminal', data: { items }, message: '' };
    ohlcCache = { data: payload, ts: Date.now(), type: cacheKey };
    res.json(payload);
  } catch (e) {
    console.warn('GeckoTerminal OHLC failed', e.message);
    res.json({ success: false, data: { items: [] }, message: e.message || 'OHLC fetch failed' });
  }
});

// ——— Verify: wallet's Blunana balance + NFT count per collection ———
app.get('/api/verify', async function (req, res) {
  const wallet = (req.query.wallet || '').trim();
  if (!wallet) {
    return res.status(400).json({ error: 'Missing wallet' });
  }

  const out = {
    blunana: 0,
    blunanaFormatted: '0',
    mnk3ysCount: 0,
    zmb3ysCount: 0,
    blunanasCount: 0,
    totalNfts: 0,
  };

  if (!HELIUS_API_KEY) {
    return res.json(out);
  }

  try {
    // 1) Blunana token balance — Helius getTokenAccounts(owner, mint)
    const tokenRes = await axios.post(
      `${HELIUS_RPC}/?api-key=${HELIUS_API_KEY}`,
      {
        jsonrpc: '2.0',
        id: '1',
        method: 'getTokenAccounts',
        params: {
          owner: wallet,
          mint: BLUNANA_TOKEN_MINT,
          limit: 10,
        },
      },
      { timeout: 10000, validateStatus: () => true }
    );
    const tokenAccounts = tokenRes.data?.result?.token_accounts || [];
    let totalRaw = 0;
    for (const acc of tokenAccounts) {
      totalRaw += Number(acc.amount || 0);
    }
    out.blunana = totalRaw / Math.pow(10, BLUNANA_DECIMALS);
    out.blunanaFormatted = formatTokenAmount(out.blunana);

    // 2) NFT counts per collection — getAssetsByOwner, filter by grouping.collection
    const mnk3ysMint = COLLECTIONS.find((c) => c.slug === 'mnk3ys')?.collectionMint;
    const zmb3ysMint = COLLECTIONS.find((c) => c.slug === 'zmb3ys')?.collectionMint;
    const blunanasMint = COLLECTIONS.find((c) => c.slug === 'blunanas')?.collectionMint;
    if (mnk3ysMint || zmb3ysMint || blunanasMint) {
      let page = 1;
      let hasMore = true;
      while (hasMore) {
        const assetsRes = await axios.post(
          `${HELIUS_RPC}/?api-key=${HELIUS_API_KEY}`,
          {
            jsonrpc: '2.0',
            id: '1',
            method: 'getAssetsByOwner',
            params: {
              ownerAddress: wallet,
              page,
              limit: 1000,
              options: { showUnverifiedCollections: true },
            },
          },
          { timeout: 15000, validateStatus: () => true }
        );
        const items = assetsRes.data?.result?.items || [];
        for (const item of items) {
          const group = item.grouping?.find((g) => g.group_key === 'collection');
          const colVal = group?.group_value;
          if (colVal === mnk3ysMint) out.mnk3ysCount++;
          if (colVal === zmb3ysMint) out.zmb3ysCount++;
          if (colVal === blunanasMint) out.blunanasCount++;
        }
        hasMore = items.length === 1000;
        page++;
        if (page > 20) break;
      }
      out.totalNfts = out.mnk3ysCount + out.zmb3ysCount + out.blunanasCount;
    }
  } catch (e) {
    console.warn('Verify failed', e.message);
  }

  res.json(out);
});

// ——— Collections (Magic Eden stats + optional Helius DAS) ———
app.get('/api/collections', async function (req, res) {
  // Pre-fetch Blunanas from ME so we don't hit rate limit after mnk3ys/zmb3ys (same as other collections: ME then Helius)
  const blunanasCol = COLLECTIONS.find((c) => c.slug === 'blunanas');
  let blunanasMeMeta = null;
  let blunanasMeHolderStats = null;
  let blunanasHeliusFirstPage = null;
  if (blunanasCol) {
    const settled = await Promise.allSettled([
      axios.get(`${ME_BASE}/collections/blunanas`, { timeout: 10000, validateStatus: () => true }),
      axios.get(`${ME_BASE}/collections/blunanas/holder_stats`, { timeout: 8000, validateStatus: () => true }),
      HELIUS_API_KEY && blunanasCol.collectionMint
        ? axios.post(
            `${HELIUS_RPC}/?api-key=${HELIUS_API_KEY}`,
            {
              jsonrpc: '2.0',
              id: '1',
              method: 'getAssetsByGroup',
              params: {
                groupKey: 'collection',
                groupValue: blunanasCol.collectionMint,
                page: 1,
                limit: 1000,
                options: { showUnverifiedCollections: true, showCollectionMetadata: true },
              },
            },
            { timeout: 15000, validateStatus: () => true }
          )
        : Promise.resolve(null),
    ]);
    if (settled[0]?.status === 'fulfilled' && settled[0].value?.status === 200 && settled[0].value?.data) blunanasMeMeta = settled[0].value.data;
    if (settled[1]?.status === 'fulfilled' && settled[1].value?.status === 200 && settled[1].value?.data) blunanasMeHolderStats = settled[1].value.data;
    const heliusData = settled[2]?.status === 'fulfilled' && settled[2].value?.data ? settled[2].value.data : null;
    blunanasHeliusFirstPage = heliusData?.result ?? heliusData;
  }

  const results = [];
  for (const col of COLLECTIONS) {
    const out = {
      symbol: col.slug,
      name: col.name,
      description: null,
      image: null,
      animationUrl: null,
      supply: null,
      listedCount: null,
      floorPrice: null,
      floorPriceSol: null,
      volumeAll: null,
      volumeAllSol: null,
      avgPrice24hr: null,
      avgPrice24hrSol: null,
      marketplaceUrl: `https://magiceden.io/marketplace/${col.slug}`,
      orbisUrl: col.slug === 'mnk3ys' || col.slug === 'zmb3ys'
        ? `https://www.orbisonsol.io/marketplace/${col.slug}`
        : null,
    };

    // Blunanas: use known collection image; apply pre-fetched ME metadata and holder_stats
    const BLUNANAS_IMAGE = 'https://img-cdn.magiceden.dev/rs:fill:400:0:0/plain/https%3A%2F%2Fcreator-hub-prod.s3.us-east-2.amazonaws.com%2Fblunanas_pfp_1721931688406.png';
    if (col.slug === 'blunanas') {
      out.image = BLUNANAS_IMAGE;
    }
    if (col.slug === 'blunanas' && (blunanasMeMeta || blunanasMeHolderStats || blunanasHeliusFirstPage)) {
      const m = blunanasMeMeta;
      if (m) {
        const raw = m;
        const meta = Array.isArray(raw) ? raw[0] : (raw?.data ?? raw);
        if (meta && typeof meta === 'object') {
          if (meta.name) out.name = meta.name;
          if (meta.description) out.description = meta.description;
          const meImage = meta.image || meta.imageURI || meta.image_url || meta.collectionImage || meta.banner_image || meta.banner || meta.logo || meta.thumbnail || meta.icon
            || (meta.images && (meta.images[0] || meta.images?.banner || meta.images?.logo || (Array.isArray(meta.images) ? meta.images[0] : null)));
          if (meImage) {
            const imgStr = typeof meImage === 'string' ? meImage : (meImage?.url || meImage?.href || meImage?.link || null);
            if (imgStr && typeof imgStr === 'string') out.image = imgStr.trim();
          }
          if (meta.animation_url || meta.animationUrl) out.animationUrl = meta.animation_url || meta.animationUrl;
          if (meta.totalSupply != null) out.supply = meta.totalSupply;
          if (meta.supply != null && out.supply == null) out.supply = meta.supply;
        }
      }
      if (blunanasMeHolderStats && out.supply == null && blunanasMeHolderStats.totalSupply != null) out.supply = blunanasMeHolderStats.totalSupply;
      const items = blunanasHeliusFirstPage?.items || [];
      if (items.length > 0 && !out.image) {
        const first = items[0];
        const imgUri = first?.content?.links?.image || first?.content?.files?.[0]?.uri || first?.content?.files?.[0]?.cdn_uri || first?.content?.metadata?.image;
        if (imgUri && typeof imgUri === 'string') out.image = imgUri.trim();
      }
      out.image = BLUNANAS_IMAGE;
    }

    try {
      const statsRes = await axios.get(`${ME_BASE}/collections/${col.slug}/stats`, {
        timeout: 8000,
        validateStatus: () => true,
      });
      if (statsRes.status === 200 && statsRes.data) {
        const s = statsRes.data;
        if (s.totalSupply != null || s.supply != null) out.supply = s.totalSupply != null ? s.totalSupply : s.supply;
        const statsImg = s.image || s.imageURI || s.collectionImage;
        if (!out.image && statsImg && typeof statsImg === 'string') out.image = statsImg.trim();
        out.listedCount = s.listedCount != null ? s.listedCount : null;
        out.floorPrice = s.floorPrice != null ? s.floorPrice : null;
        // ME returns floor in lamports (large integer). If we get a small number, it may already be in SOL.
        const fp = out.floorPrice;
        const floorSol = fp != null
          ? (fp >= 1000 ? fp / LAMPORTS_PER_SOL : Number(fp))
          : null;
        out.floorPriceSol = floorSol != null && !isNaN(floorSol) ? floorSol.toFixed(4) : null;
        out.volumeAll = s.volumeAll != null ? s.volumeAll : null;
        out.volumeAllSol = out.volumeAll != null ? (out.volumeAll / LAMPORTS_PER_SOL).toFixed(2) : null;
        out.avgPrice24hr = s.avgPrice24hr != null ? s.avgPrice24hr : null;
        out.avgPrice24hrSol = out.avgPrice24hr != null ? (out.avgPrice24hr / LAMPORTS_PER_SOL).toFixed(4) : null;
      }
    } catch (e) {
      console.warn('ME stats failed for', col.slug, e.message);
    }

    // Magic Eden: collection metadata (name, description, image, supply) — same as other collections. Blunanas already applied from pre-fetch.
    if (col.slug !== 'blunanas') {
      try {
        const metaRes = await axios.get(`${ME_BASE}/collections/${col.slug}`, {
          timeout: 10000,
          validateStatus: () => true,
        });
        if (metaRes.status === 200 && metaRes.data) {
          const raw = metaRes.data;
          const m = Array.isArray(raw) ? raw[0] : (raw?.data ?? raw);
          if (m && typeof m === 'object') {
            if (m.name) out.name = m.name;
            if (m.description) out.description = m.description;
            const meImage = m.image || m.imageURI || m.image_url || m.collectionImage || m.banner_image || m.banner || m.logo || m.thumbnail || m.icon
              || (m.images && (m.images[0] || m.images.banner || m.images.logo || (Array.isArray(m.images) ? m.images[0] : null)));
            if (meImage) {
              const imgStr = typeof meImage === 'string' ? meImage : (meImage?.url || meImage?.href || meImage?.link || null);
              if (imgStr && typeof imgStr === 'string') out.image = imgStr.trim();
            }
            if (m.animation_url || m.animationUrl) out.animationUrl = m.animation_url || m.animationUrl;
            if (m.totalSupply != null) out.supply = m.totalSupply;
            if (m.supply != null && out.supply == null) out.supply = m.supply;
          }
        }
      } catch (e) {
        // ignore
      }
    }

    // Helius DAS: supply by pagination; image from first item when ME didn't provide one. Always showUnverifiedCollections so cNFTs (Blunanas) are included.
    if (HELIUS_API_KEY && col.collectionMint) {
      const groupValue = col.slug === 'blunanas' && process.env.BLUNANANAS_TREE_ID
        ? process.env.BLUNANANAS_TREE_ID
        : col.collectionMint;
      try {
        let page = 1;
        let totalItems = 0;
        let hasMore = true;
        while (hasMore) {
          const heliusRes = await axios.post(
            `${HELIUS_RPC}/?api-key=${HELIUS_API_KEY}`,
            {
              jsonrpc: '2.0',
              id: '1',
              method: 'getAssetsByGroup',
              params: {
                groupKey: 'collection',
                groupValue,
                page,
                limit: 1000,
                options: {
                  showCollectionMetadata: page === 1,
                  showUnverifiedCollections: true,
                },
              },
            },
            { timeout: 15000, validateStatus: () => true }
          );
          const data = heliusRes.data?.result;
          const items = data?.items || [];
          totalItems += items.length;
          if (page === 1 && items.length > 0 && !out.image) {
            const first = items[0];
            const meta = first?.grouping?.find((g) => g.group_key === 'collection')?.collection_metadata;
            if (meta?.image) out.image = meta.image;
            if (!out.image) {
              const imgUri = first?.content?.files?.[0]?.uri || first?.content?.files?.[0]?.cdn_uri
                || first?.content?.links?.image || first?.content?.metadata?.image;
              if (imgUri) out.image = imgUri;
            }
          }
          hasMore = items.length === 1000;
          page += 1;
          if (page > 50) break;
        }
        if (totalItems > 0) out.supply = totalItems;
        // Blunanas: if still no supply, get from ME holder_stats (totalSupply)
        if (col.slug === 'blunanas' && out.supply == null) {
          try {
            const meHolderRes = await axios.get(`${ME_BASE}/collections/blunanas/holder_stats`, { timeout: 8000, validateStatus: () => true });
            if (meHolderRes.status === 200 && meHolderRes.data?.totalSupply != null) out.supply = meHolderRes.data.totalSupply;
          } catch (e2) { /* ignore */ }
        }
        // Blunanas cNFTs: if collection group returned 0, try groupKey 'tree' with same mint (tree id)
        if (col.slug === 'blunanas' && totalItems === 0 && col.collectionMint) {
          try {
            let page2 = 1;
            let total2 = 0;
            while (true) {
              const res2 = await axios.post(
                `${HELIUS_RPC}/?api-key=${HELIUS_API_KEY}`,
                {
                  jsonrpc: '2.0',
                  id: '1',
                  method: 'getAssetsByGroup',
                  params: {
                    groupKey: 'tree',
                    groupValue: col.collectionMint,
                    page: page2,
                    limit: 1000,
                    options: { showUnverifiedCollections: true, showCollectionMetadata: page2 === 1 },
                  },
                },
                { timeout: 15000, validateStatus: () => true }
              );
              const items2 = res2.data?.result?.items || [];
              total2 += items2.length;
              if (page2 === 1 && items2.length > 0 && !out.image) {
                const first = items2[0];
                const imgUri = first?.content?.files?.[0]?.uri || first?.content?.files?.[0]?.cdn_uri || first?.content?.metadata?.image;
                if (imgUri) out.image = imgUri;
              }
              if (items2.length < 1000) break;
              page2++;
              if (page2 > 50) break;
            }
            if (total2 > 0) out.supply = total2;
          } catch (e2) {
            // ignore
          }
        }
      } catch (e) {
        console.warn('Helius DAS failed for', col.slug, e.message);
      }
    }

    results.push(out);
  }
  res.json({ collections: results });
});

// ——— Holders table (token + NFT by collection), filter/sort by total | token | mnk3ys | zmb3ys | nfts ———
// Decode owner (32 bytes) + amount (8 bytes LE) from getProgramAccounts dataSlice(32, 40)
function decodeTokenAccountOwnerAndAmount(dataBase64) {
  if (!dataBase64) return null;
  try {
    const buf = Buffer.from(dataBase64, 'base64');
    if (buf.length < 40) return null;
    const owner = bs58.encode(buf.slice(0, 32));
    const amount = buf.readBigUInt64LE(32);
    return { owner, amount: Number(amount) };
  } catch (e) {
    return null;
  }
}

// Map of owner wallet -> NFT count for one collection (Helius DAS getAssetsByGroup, paginated)
async function fetchCollectionOwnerCounts(groupValue, label) {
  const owners = new Map();
  let page = 1;
  while (page <= 50) {
    try {
      const dasRes = await axios.post(
        `${HELIUS_RPC}/?api-key=${HELIUS_API_KEY}`,
        {
          jsonrpc: '2.0',
          id: '1',
          method: 'getAssetsByGroup',
          params: {
            groupKey: 'collection',
            groupValue,
            page,
            limit: 1000,
            options: { showUnverifiedCollections: true },
          },
        },
        { timeout: 15000, validateStatus: () => true }
      );
      const items = dasRes.data?.result?.items || [];
      for (const item of items) {
        const owner = item.ownership?.owner;
        if (owner && !item.burnt) owners.set(owner, (owners.get(owner) || 0) + 1);
      }
      if (items.length < 1000) break;
      page++;
    } catch (e) {
      console.warn('Holders NFT fetch failed for', label, e.message);
      break;
    }
  }
  return owners;
}

// ——— Collection stats for Preview 2: unique holders (Helius) + staked counts from each staking site ———
const TTCC_STAKING_URL = 'https://new-ttcc-server-production.up.railway.app/getStakingProps';
const TTCC_PROJECT_ID = 'IJRlvSCfMaGvu0VLYg0Q';
const GOTM_ZMB3YS_STATS_URL = 'https://orbis-collection-data.support-0d3.workers.dev/89QfJ6BbhNNyHKZ9fa9W/staking-stats.json';
const COLLECTION_STATS_TTL_MS = 10 * 60 * 1000;
let collectionStatsCache = null;

async function fetchMnk3ysStaking() {
  const r = await axios.post(TTCC_STAKING_URL, { project: TTCC_PROJECT_ID, showHashlist: true, version: 2 }, { timeout: 15000 });
  const props = JSON.parse(require('zlib').gunzipSync(Buffer.from(r.data.result, 'base64')).toString());
  const col = (props.collections || []).find((c) => String(c.name).toUpperCase() === 'MNK3YS');
  if (!col || col.staked == null) return null;
  return { staked: col.staked, supply: Array.isArray(col.hashlist) ? col.hashlist.length : null };
}

async function fetchZmb3ysStaking() {
  const r = await axios.get(GOTM_ZMB3YS_STATS_URL, { params: { t: Date.now() }, timeout: 15000 });
  if (r.data?.totalStaked == null) return null;
  return { staked: r.data.totalStaked, supply: r.data.supply ?? null };
}

async function buildCollectionStats() {
  const holderCount = async (slug) => {
    const mint = COLLECTIONS.find((c) => c.slug === slug)?.collectionMint;
    if (!HELIUS_API_KEY || !mint) return { holders: null, supply: null };
    const owners = await fetchCollectionOwnerCounts(mint, slug);
    let supply = 0;
    for (const n of owners.values()) supply += n;
    return { holders: owners.size || null, supply: supply || null };
  };
  const [mH, zH, mS, zS] = await Promise.allSettled([
    holderCount('mnk3ys'),
    holderCount('zmb3ys'),
    fetchMnk3ysStaking(),
    fetchZmb3ysStaking(),
  ]);
  const combine = (h, s) => {
    const hv = h.status === 'fulfilled' ? h.value : {};
    const sv = s.status === 'fulfilled' && s.value ? s.value : {};
    const supply = sv.supply || hv.supply || null;
    const staked = sv.staked ?? null;
    return {
      holders: hv.holders ?? null,
      staked,
      supply,
      stakedPct: staked != null && supply ? Math.round((staked / supply) * 100) : null,
    };
  };
  return { mnk3ys: combine(mH, mS), zmb3ys: combine(zH, zS), updatedAt: new Date().toISOString() };
}

async function getCollectionStats() {
  if (!collectionStatsCache || Date.now() - collectionStatsCache.at > COLLECTION_STATS_TTL_MS) {
    collectionStatsCache = { at: Date.now(), data: await buildCollectionStats() };
  }
  return collectionStatsCache.data;
}

app.get('/api/collection-stats', async function (req, res) {
  try {
    const data = await getCollectionStats();
    res.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=86400');
    res.json(data);
  } catch (e) {
    console.warn('collection-stats failed', e.message);
    res.status(500).json({ error: 'stats unavailable' });
  }
});

// ——— Preview 2: live collection stats (holders refresh every 10 min; staked, floor and listings every minute) ———
const COLLECTION_LIVE_TTL_MS = 60 * 1000;
let collectionLiveCache = null;

async function fetchMeCollectionStats(slug) {
  const r = await axios.get(`${ME_BASE}/collections/${slug}/stats`, { timeout: 8000, validateStatus: () => true });
  if (r.status !== 200 || !r.data) return {};
  const fp = r.data.floorPrice;
  return {
    floorSol: fp == null ? null : fp >= 1000 ? fp / LAMPORTS_PER_SOL : Number(fp),
    listed: r.data.listedCount ?? null,
  };
}

async function buildCollectionLive() {
  const [base, mS, zS, mMe, zMe] = await Promise.allSettled([
    getCollectionStats(),
    fetchMnk3ysStaking(),
    fetchZmb3ysStaking(),
    fetchMeCollectionStats('mnk3ys'),
    fetchMeCollectionStats('zmb3ys'),
  ]);
  const value = (p) => (p.status === 'fulfilled' && p.value ? p.value : {});
  const combine = (slug, s, me) => {
    const b = value(base)[slug] || {};
    const sv = value(s);
    const mv = value(me);
    const supply = sv.supply || b.supply || null;
    const staked = sv.staked ?? b.staked ?? null;
    return {
      holders: b.holders ?? null,
      staked,
      supply,
      stakedPct: staked != null && supply ? Math.round((staked / supply) * 100) : null,
      floorSol: mv.floorSol ?? null,
      listed: mv.listed ?? null,
    };
  };
  return { mnk3ys: combine('mnk3ys', mS, mMe), zmb3ys: combine('zmb3ys', zS, zMe), updatedAt: new Date().toISOString() };
}

app.get('/api/collection-live', async function (req, res) {
  try {
    if (!collectionLiveCache || Date.now() - collectionLiveCache.at > COLLECTION_LIVE_TTL_MS) {
      collectionLiveCache = { at: Date.now(), data: await buildCollectionLive() };
    }
    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=600');
    res.json(collectionLiveCache.data);
  } catch (e) {
    console.warn('collection-live failed', e.message);
    res.status(500).json({ error: 'stats unavailable' });
  }
});

// ——— Preview 2: per-collection holders (merged by Discord) and rarity checker ———
const TOOL_COLLECTIONS = { mnk3ys: 'MNK3Y', zmb3ys: 'ZMB3Y' };
const HOLDERS_TTL_MS = 10 * 60 * 1000;
const holdersCache = {};
const rarityData = {};

async function fetchMeFloorSol(slug) {
  const r = await axios.get(`${ME_BASE}/collections/${slug}/stats`, { timeout: 8000, validateStatus: () => true });
  const fp = r.status === 200 ? r.data?.floorPrice : null;
  if (fp == null) return null;
  return fp >= 1000 ? fp / LAMPORTS_PER_SOL : Number(fp);
}

/** Merges wallet → amount into one row per linked Discord account (unlinked wallets stay separate), largest first. */
async function mergeHoldersByDiscord(owners, label) {
  let walletToDiscord = new Map();
  let discordNames = new Map();
  if (db.getPool()) {
    try {
      walletToDiscord = await db.getAllWalletToDiscord();
      discordNames = await db.getDiscordUsernames([...new Set(walletToDiscord.values())]);
    } catch (e) {
      console.warn(`${label} holders: Discord lookup failed`, e.message);
    }
  }
  const rows = new Map();
  let total = 0;
  for (const [wallet, count] of owners) {
    total += count;
    const discordId = walletToDiscord.get(wallet.toLowerCase()) || null;
    const key = discordId || wallet;
    let row = rows.get(key);
    if (!row) {
      row = { discordName: discordId ? discordNames.get(discordId) || null : null, wallet: discordId ? null : wallet, walletCount: 0, count: 0 };
      rows.set(key, row);
    }
    row.count += count;
    row.walletCount += 1;
  }
  return { holders: [...rows.values()].sort((a, b) => b.count - a.count), total };
}

async function buildCollectionHolders(slug) {
  const [owners, floorSol] = await Promise.all([
    getOwners(slug),
    fetchMeFloorSol(slug).catch(() => null),
  ]);
  const { holders, total } = await mergeHoldersByDiscord(owners, slug);
  return { holders, supply: total, floorSol, updatedAt: new Date().toISOString() };
}

/** Blunana balance per owner wallet, from every SPL token account for the mint. */
async function fetchBlunanaTokenBalances() {
  const gpaRes = await axios.post(
    `${HELIUS_RPC}/?api-key=${HELIUS_API_KEY}`,
    {
      jsonrpc: '2.0',
      id: '1',
      method: 'getProgramAccounts',
      params: [
        TOKEN_PROGRAM_ID,
        {
          encoding: 'base64',
          commitment: 'confirmed',
          filters: [
            { dataSize: 165 },
            { memcmp: { offset: 0, bytes: BLUNANA_TOKEN_MINT } },
          ],
          dataSlice: { offset: 32, length: 40 },
        },
      ],
    },
    { timeout: 30000, validateStatus: () => true }
  );
  const balances = new Map();
  for (const item of gpaRes.data?.result || []) {
    const data = item.account?.data;
    if (!data) continue;
    const decoded = decodeTokenAccountOwnerAndAmount(Array.isArray(data) ? data[0] : data);
    if (!decoded || decoded.amount === 0) continue;
    balances.set(decoded.owner, (balances.get(decoded.owner) || 0) + decoded.amount / Math.pow(10, BLUNANA_DECIMALS));
  }
  return balances;
}

async function buildBlunanaHolders() {
  const [balances, prices] = await Promise.all([getOwners('blunana'), getPrices().catch(() => ({}))]);
  if (!balances.size) throw new Error('No token accounts returned');
  const { holders, total } = await mergeHoldersByDiscord(balances, 'blunana');
  return {
    holders,
    totalHeld: total,
    priceUsd: prices.blunanaUsd ?? null,
    priceSol: prices.blunanaPerSol ?? null,
    updatedAt: new Date().toISOString(),
  };
}

/** Raw wallet → amount per holding, shared by the per-collection tables and the holder portal. */
const ownersCache = {};
const OWNER_FETCHERS = {
  mnk3ys: () => fetchCollectionOwnerCounts(COLLECTIONS.find((c) => c.slug === 'mnk3ys')?.collectionMint, 'mnk3ys'),
  zmb3ys: () => fetchCollectionOwnerCounts(COLLECTIONS.find((c) => c.slug === 'zmb3ys')?.collectionMint, 'zmb3ys'),
  blunanas: () => fetchCollectionOwnerCounts(
    COLLECTIONS.find((c) => c.slug === 'blunanas')?.collectionMint || '9KRbzF8b4T9c3TVxpkfajgcJTxmoXaPCtJDv4Pp9wtwX',
    'blunanas'
  ),
  blunana: fetchBlunanaTokenBalances,
};

async function getOwners(key) {
  const cached = ownersCache[key];
  if (cached && Date.now() - cached.at < HOLDERS_TTL_MS) return cached.promise;
  const promise = OWNER_FETCHERS[key]();
  ownersCache[key] = { at: Date.now(), promise };
  promise.catch(() => { if (ownersCache[key]?.promise === promise) delete ownersCache[key]; });
  return promise;
}

const HOLDER_BUILDERS = {
  mnk3ys: () => buildCollectionHolders('mnk3ys'),
  zmb3ys: () => buildCollectionHolders('zmb3ys'),
  blunana: buildBlunanaHolders,
};

const holdersHandler = (slug) => async function (req, res) {
  if (!HELIUS_API_KEY) return res.status(503).json({ error: 'Holders unavailable' });
  try {
    const cached = holdersCache[slug];
    if (!cached || Date.now() - cached.at > HOLDERS_TTL_MS) {
      holdersCache[slug] = { at: Date.now(), data: await HOLDER_BUILDERS[slug]() };
    }
    res.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=86400');
    res.json(holdersCache[slug].data);
  } catch (e) {
    console.warn(`${slug} holders failed`, e.message);
    res.status(500).json({ error: 'Holders unavailable' });
  }
};

// Static requires so Vercel's file tracing bundles the JSON
const RARITY_FILES = {
  mnk3ys: () => require('./lib/mnk3ys-rarity.json'),
  zmb3ys: () => require('./lib/zmb3ys-rarity.json'),
};

function getRarityData(slug) {
  if (!rarityData[slug]) {
    const data = RARITY_FILES[slug]();
    data.rankByMint = {};
    for (const [r, m] of Object.entries(data.ranks)) data.rankByMint[m] = Number(r);
    rarityData[slug] = data;
  }
  return rarityData[slug];
}

const rarityHandler = (slug) => async function (req, res) {
  const rarity = getRarityData(slug);
  const label = TOOL_COLLECTIONS[slug];
  let mint;
  if (req.query.number != null) {
    const number = parseInt(req.query.number, 10);
    mint = rarity.numbers[number];
    if (!mint) return res.status(404).json({ error: `${label} #${number} not found — it may be burnt` });
  } else {
    const r = parseInt(req.query.rank, 10) || 1;
    mint = rarity.ranks[r];
    if (!mint) return res.status(404).json({ error: `No ${label} holds rank ${r} — it may be burnt` });
  }
  const rank = rarity.rankByMint[mint] || null;
  try {
    const [assetR, listingR] = await Promise.allSettled([
      axios.post(
        `${HELIUS_RPC}/?api-key=${HELIUS_API_KEY}`,
        { jsonrpc: '2.0', id: '1', method: 'getAsset', params: { id: mint } },
        { timeout: 12000, validateStatus: () => true }
      ),
      axios.get(`${ME_BASE}/tokens/${mint}/listings`, { timeout: 8000, validateStatus: () => true }),
    ]);
    const asset = assetR.status === 'fulfilled' ? assetR.value.data?.result : null;
    const listings = listingR.status === 'fulfilled' && Array.isArray(listingR.value.data) ? listingR.value.data : [];
    const listing = listings[0] || null;
    const owner = listing?.seller || asset?.ownership?.owner || null;

    let ownerDiscord = null;
    if (owner && db.getPool()) {
      try {
        const discordId = await db.getDiscordByWallet(owner);
        if (discordId) ownerDiscord = (await db.getDiscordUsernames([discordId])).get(discordId) || null;
      } catch (e) {
        console.warn('rarity: Discord lookup failed', e.message);
      }
    }

    const attributes = (asset?.content?.metadata?.attributes || [])
      .filter((t) => !/^rarity rank$/i.test(t.trait_type))
      .map((t) => ({ type: t.trait_type, value: t.value, pct: rarity.traitPct[t.trait_type]?.[t.value] ?? null }));

    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
    res.json({
      rank,
      supply: rarity.supply,
      mint,
      name: asset?.content?.metadata?.name || null,
      image: asset?.content?.links?.image || null,
      attributes,
      owner,
      ownerDiscord,
      listing: listing ? { priceSol: listing.price, url: `https://magiceden.io/item-details/${mint}` } : null,
    });
  } catch (e) {
    console.warn(`${slug} rarity lookup failed`, e.message);
    res.status(500).json({ error: 'Lookup failed' });
  }
};

for (const slug of Object.keys(TOOL_COLLECTIONS)) {
  app.get(`/api/${slug}-holders`, holdersHandler(slug));
  app.get(`/api/${slug}-rarity`, rarityHandler(slug));
}
app.get('/api/blunana-holders', holdersHandler('blunana'));

// ——— Preview 2 holder portal: combined holders table and the signed-in user's holdings ———
const PORTAL_KEYS = ['mnk3ys', 'zmb3ys', 'blunanas', 'blunana'];
let portalCache = null;

async function getPortalMarket() {
  const [mnk3ysFloor, zmb3ysFloor, prices] = await Promise.all([
    fetchMeFloorSol('mnk3ys').catch(() => null),
    fetchMeFloorSol('zmb3ys').catch(() => null),
    getPrices().catch(() => ({})),
  ]);
  return {
    solUsd: prices.solUsd ?? null,
    unitSol: { mnk3ys: mnk3ysFloor, zmb3ys: zmb3ysFloor, blunanas: null, blunana: prices.blunanaPerSol ?? null },
  };
}

function portalValue(amounts, market) {
  let sol = 0;
  for (const key of PORTAL_KEYS) sol += (amounts[key] || 0) * (market.unitSol[key] || 0);
  return { valueSol: sol, valueUsd: market.solUsd != null ? sol * market.solUsd : null };
}

async function buildPortalRaw() {
  const [maps, market] = await Promise.all([
    Promise.all(PORTAL_KEYS.map((k) => getOwners(k).catch(() => new Map()))),
    getPortalMarket(),
  ]);
  const byWallet = new Map();
  PORTAL_KEYS.forEach((key, i) => {
    for (const [wallet, amount] of maps[i]) {
      let w = byWallet.get(wallet);
      if (!w) byWallet.set(wallet, (w = {}));
      w[key] = (w[key] || 0) + amount;
    }
  });
  return { byWallet, market, updatedAt: new Date().toISOString() };
}

async function getPortalRaw() {
  if (!portalCache || Date.now() - portalCache.at > HOLDERS_TTL_MS) {
    const promise = buildPortalRaw();
    portalCache = { at: Date.now(), promise };
    promise.catch(() => { if (portalCache?.promise === promise) portalCache = null; });
  }
  return portalCache.promise;
}

/** One row per linked Discord account (unlinked wallets stay separate); read per request so new links show straight away. */
async function mergePortalRows(byWallet, market) {
  let walletToDiscord = new Map();
  let discordNames = new Map();
  if (db.getPool()) {
    try {
      walletToDiscord = await db.getAllWalletToDiscord();
      discordNames = await db.getDiscordUsernames([...new Set(walletToDiscord.values())]);
    } catch (e) {
      console.warn('portal holders: Discord lookup failed', e.message);
    }
  }
  const rows = new Map();
  for (const [wallet, amounts] of byWallet) {
    const discordId = walletToDiscord.get(wallet.toLowerCase()) || null;
    const key = discordId || wallet;
    let row = rows.get(key);
    if (!row) {
      row = { discordName: discordId ? discordNames.get(discordId) || null : null, wallet: discordId ? null : wallet, walletCount: 0 };
      PORTAL_KEYS.forEach((k) => { row[k] = 0; });
      rows.set(key, row);
    }
    row.walletCount += 1;
    PORTAL_KEYS.forEach((k) => { row[k] += amounts[k] || 0; });
  }
  const holders = [...rows.values()].map((row) => Object.assign(row, portalValue(row, market)));
  holders.sort((a, b) => b.valueSol - a.valueSol);
  return holders;
}

/** Live balances for one wallet, straight from Helius (bypasses the 10-minute holder cache). */
async function fetchWalletAmounts(wallet) {
  const rpc = `${HELIUS_RPC}/?api-key=${HELIUS_API_KEY}`;
  const mints = {
    mnk3ys: COLLECTIONS.find((c) => c.slug === 'mnk3ys')?.collectionMint,
    zmb3ys: COLLECTIONS.find((c) => c.slug === 'zmb3ys')?.collectionMint,
    blunanas: COLLECTIONS.find((c) => c.slug === 'blunanas')?.collectionMint || '9KRbzF8b4T9c3TVxpkfajgcJTxmoXaPCtJDv4Pp9wtwX',
  };
  const out = { mnk3ys: 0, zmb3ys: 0, blunanas: 0, blunana: 0 };
  const tokenRes = await axios.post(
    rpc,
    { jsonrpc: '2.0', id: '1', method: 'getTokenAccounts', params: { owner: wallet, mint: BLUNANA_TOKEN_MINT, limit: 10 } },
    { timeout: 10000 }
  );
  for (const acc of tokenRes.data?.result?.token_accounts || []) out.blunana += Number(acc.amount || 0) / Math.pow(10, BLUNANA_DECIMALS);
  for (let page = 1; page <= 20; page++) {
    const r = await axios.post(
      rpc,
      { jsonrpc: '2.0', id: '1', method: 'getAssetsByOwner', params: { ownerAddress: wallet, page, limit: 1000, options: { showUnverifiedCollections: true } } },
      { timeout: 15000 }
    );
    const items = r.data?.result?.items || [];
    for (const item of items) {
      if (item.burnt) continue;
      const col = item.grouping?.find((g) => g.group_key === 'collection')?.group_value;
      for (const key of ['mnk3ys', 'zmb3ys', 'blunanas']) if (col && col === mints[key]) out[key]++;
    }
    if (items.length < 1000) break;
  }
  return out;
}

app.get('/api/portal-holders', async function (req, res) {
  if (!HELIUS_API_KEY) return res.status(503).json({ error: 'Holders unavailable' });
  try {
    const { byWallet, market, updatedAt } = await getPortalRaw();
    const holders = await mergePortalRows(byWallet, market);
    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=600');
    res.json({ holders, market, updatedAt });
  } catch (e) {
    console.warn('portal holders failed', e.message);
    res.status(500).json({ error: 'Holders unavailable' });
  }
});

app.get('/api/portal-me', async function (req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const user = req.session?.discord;
  if (!user) return res.status(401).json({ error: 'Not signed in' });
  if (!HELIUS_API_KEY) return res.status(503).json({ error: 'Holdings unavailable' });
  try {
    const linked = db.getPool() ? await db.getWalletsByDiscord(user.id).catch(() => []) : [];
    const wanted = new Set(linked.map((w) => w.toLowerCase()));
    const connected = String(req.query.wallet || '').trim();
    const fresh = req.query.fresh === '1';

    const { byWallet, market, updatedAt } = await getPortalRaw();
    // Linked wallets are stored lowercased; recover the real address from the holder data or the connected wallet
    const real = new Map();
    for (const wallet of byWallet.keys()) {
      if (wanted.has(wallet.toLowerCase())) real.set(wallet.toLowerCase(), wallet);
    }
    if (connected && wanted.has(connected.toLowerCase())) real.set(connected.toLowerCase(), connected);

    const totals = {};
    PORTAL_KEYS.forEach((k) => { totals[k] = 0; });
    const wallets = await Promise.all([...wanted].map(async (lower) => {
      const address = real.get(lower) || null;
      let amounts = address ? byWallet.get(address) || {} : {};
      if (fresh && address) {
        try {
          amounts = await fetchWalletAmounts(address);
          if (PORTAL_KEYS.some((k) => amounts[k] > 0)) byWallet.set(address, amounts);
          else byWallet.delete(address);
        } catch (e) {
          console.warn('portal me: live lookup failed', e.message);
        }
      }
      PORTAL_KEYS.forEach((k) => { totals[k] += amounts[k] || 0; });
      return { wallet: address || lower, linked: true };
    }));
    const holdings = PORTAL_KEYS.map((key) => {
      const amount = totals[key];
      const unitSol = market.unitSol[key];
      const valueSol = unitSol != null ? amount * unitSol : null;
      return { key, amount, unitSol, valueSol, valueUsd: valueSol != null && market.solUsd != null ? valueSol * market.solUsd : null };
    });
    res.json({
      user: { id: user.id, name: user.global_name || user.username, avatar: user.avatar || null },
      wallets,
      holdings,
      total: portalValue(totals, market),
      solUsd: market.solUsd,
      updatedAt: fresh ? new Date().toISOString() : updatedAt,
    });
  } catch (e) {
    console.warn('portal me failed', e.message);
    res.status(500).json({ error: 'Holdings unavailable' });
  }
});

app.post('/api/wallets-unlink', express.json(), async function (req, res) {
  const user = req.session?.discord;
  if (!user) return res.status(401).json({ error: 'Not signed in' });
  const wallet = String(req.body?.wallet || '').trim();
  if (!wallet) return res.status(400).json({ error: 'Missing wallet' });
  if (!db.getPool()) return res.status(503).json({ error: 'Database unavailable' });
  try {
    const removed = await db.unlinkWallet(user.id, wallet);
    res.json({ ok: true, removed });
  } catch (e) {
    console.warn('wallet unlink failed', e.message);
    res.status(500).json({ error: 'Unlink failed' });
  }
});

app.get('/api/holders', async function (req, res) {
  const sortBy = (req.query.sort || 'total').toLowerCase();
  const validSort = ['total', 'token', 'mnk3ys', 'zmb3ys', 'blunanas', 'nfts'].includes(sortBy) ? sortBy : 'total';

  const holderMap = new Map(); // wallet -> { tokenBalance, tokenBalanceFormatted, mnk3ysCount, zmb3ysCount, blunanasCount }

  function getOrCreate(wallet) {
    if (!holderMap.has(wallet)) {
      holderMap.set(wallet, {
        wallet,
        tokenBalance: 0,
        tokenBalanceFormatted: '0',
        mnk3ysCount: 0,
        zmb3ysCount: 0,
        blunanasCount: 0,
      });
    }
    return holderMap.get(wallet);
  }

  // 1) Token holders (Blunana) via getProgramAccounts — all SPL token accounts for this mint
  if (HELIUS_API_KEY) {
    try {
      const gpaRes = await axios.post(
        `${HELIUS_RPC}/?api-key=${HELIUS_API_KEY}`,
        {
          jsonrpc: '2.0',
          id: '1',
          method: 'getProgramAccounts',
          params: [
            TOKEN_PROGRAM_ID,
            {
              encoding: 'base64',
              commitment: 'confirmed',
              filters: [
                { dataSize: 165 },
                { memcmp: { offset: 0, bytes: BLUNANA_TOKEN_MINT } },
              ],
              dataSlice: { offset: 32, length: 40 },
            },
          ],
        },
        { timeout: 30000, validateStatus: () => true }
      );
      const accounts = gpaRes.data?.result || [];
      const decimals = BLUNANA_DECIMALS;
      for (const item of accounts) {
        const data = item.account?.data;
        if (!data) continue;
        const decoded = decodeTokenAccountOwnerAndAmount(Array.isArray(data) ? data[0] : data);
        if (!decoded || decoded.amount === 0) continue;
        const raw = decoded.amount / Math.pow(10, decimals);
        const h = getOrCreate(decoded.owner);
        h.tokenBalance += raw;
        h.tokenBalanceFormatted = formatTokenAmount(h.tokenBalance);
      }
    } catch (e) {
      console.warn('Holders token fetch failed', e.message);
    }

    // 2) NFT owner counts per collection (getAssetsByGroup paginate, aggregate by owner). showUnverifiedCollections for cNFTs (Blunanas).
    for (let c = 0; c < COLLECTIONS.length; c++) {
      const col = COLLECTIONS[c];
      const key = col.slug === 'mnk3ys' ? 'mnk3ysCount' : col.slug === 'zmb3ys' ? 'zmb3ysCount' : col.slug === 'blunanas' ? 'blunanasCount' : null;
      if (!key || !col.collectionMint) continue;
      const groupValue = col.slug === 'blunanas' && process.env.BLUNANANAS_TREE_ID
        ? process.env.BLUNANANAS_TREE_ID
        : col.collectionMint;
      const ownerCounts = await fetchCollectionOwnerCounts(groupValue, col.slug);
      let totalFetched = 0;
      for (const [owner, count] of ownerCounts) {
        const h = getOrCreate(owner);
        h[key] = (h[key] || 0) + count;
        totalFetched += count;
      }
      // Blunanas cNFTs: if collection group returned 0, try groupKey 'tree'
      if (col.slug === 'blunanas' && totalFetched === 0 && col.collectionMint) {
        let page2 = 1;
        while (true) {
          try {
            const res2 = await axios.post(
              `${HELIUS_RPC}/?api-key=${HELIUS_API_KEY}`,
              {
                jsonrpc: '2.0',
                id: '1',
                method: 'getAssetsByGroup',
                params: {
                  groupKey: 'tree',
                  groupValue: col.collectionMint,
                  page: page2,
                  limit: 1000,
                  options: { showUnverifiedCollections: true },
                },
              },
              { timeout: 15000, validateStatus: () => true }
            );
            const items2 = res2.data?.result?.items || [];
            for (const item of items2) {
              const owner = item.ownership?.owner;
              if (owner) {
                const h = getOrCreate(owner);
                h[key] = (h[key] || 0) + 1;
              }
            }
            if (items2.length < 1000) break;
            page2++;
            if (page2 > 50) break;
          } catch (e2) {
            break;
          }
        }
      }
    }
  }

  // Blunanas: if Helius returned 0 holders, use Magic Eden holder_stats (topHolders: { owner, tokens })
  const blunanasKey = 'blunanasCount';
  const anyBlunanasFromHelius = Array.from(holderMap.values()).some((h) => (h[blunanasKey] || 0) > 0);
  if (!anyBlunanasFromHelius) {
    try {
      const meHolderRes = await axios.get(`${ME_BASE}/collections/blunanas/holder_stats`, {
        timeout: 12000,
        validateStatus: () => true,
      });
      if (meHolderRes.status === 200 && meHolderRes.data) {
        const data = meHolderRes.data?.data ?? meHolderRes.data;
        const holdersList = data?.topHolders ?? data?.holders ?? (Array.isArray(data) ? data : null);
        if (holdersList && Array.isArray(holdersList)) {
          for (const row of holdersList) {
            const owner = row.owner ?? row.wallet ?? row.address ?? row.holder;
            const count = typeof row.tokens === 'number' ? row.tokens : (typeof row.count === 'number' ? row.count : (typeof row.balance === 'number' ? row.balance : 1));
            if (owner) {
              const h = getOrCreate(owner);
              h[blunanasKey] = (h[blunanasKey] || 0) + count;
            }
          }
        }
      }
    } catch (e) {
      console.warn('ME holder_stats failed for blunanas', e.message);
    }
  }

  let list = Array.from(holderMap.values()).map(function (h) {
    const totalNfts = (h.mnk3ysCount || 0) + (h.zmb3ysCount || 0) + (h.blunanasCount || 0);
    return {
      wallet: h.wallet,
      tokenBalance: h.tokenBalance,
      tokenBalanceFormatted: h.tokenBalanceFormatted,
      mnk3ysCount: h.mnk3ysCount || 0,
      zmb3ysCount: h.zmb3ysCount || 0,
      blunanasCount: h.blunanasCount || 0,
      totalNfts,
      totalScore: (h.tokenBalance || 0) / 1e6 + totalNfts * 10,
    };
  });

  // Aggregate by Discord when DB is available: one row per Discord user, show Discord name
  if (db.getAllWalletToDiscord && db.getDiscordUsernames) {
    const walletToDiscord = await db.getAllWalletToDiscord();
    const discordIds = [...new Set(walletToDiscord.values())];
    const discordNames = await db.getDiscordUsernames(discordIds);
    const byDiscord = new Map(); // key (discordId or wallet) -> merged holder
    for (const h of list) {
      const dId = walletToDiscord.get(h.wallet.toLowerCase());
      const key = dId || h.wallet;
      const existing = byDiscord.get(key);
      if (existing) {
        existing.tokenBalance += h.tokenBalance;
        existing.tokenBalanceFormatted = formatTokenAmount(existing.tokenBalance);
        existing.mnk3ysCount += h.mnk3ysCount || 0;
        existing.zmb3ysCount += h.zmb3ysCount || 0;
        existing.blunanasCount += h.blunanasCount || 0;
        existing.totalNfts = existing.mnk3ysCount + existing.zmb3ysCount + existing.blunanasCount;
        existing.totalScore = existing.tokenBalance / 1e6 + existing.totalNfts * 10;
        existing.walletCount = (existing.walletCount || 1) + 1;
      } else {
        const totalNfts = (h.mnk3ysCount || 0) + (h.zmb3ysCount || 0) + (h.blunanasCount || 0);
        byDiscord.set(key, {
          displayName: dId ? (discordNames.get(dId) || 'Discord user') : h.wallet.slice(0, 4) + '…' + h.wallet.slice(-4),
          wallet: dId ? null : h.wallet,
          discordId: dId || null,
          walletCount: 1,
          tokenBalance: h.tokenBalance,
          tokenBalanceFormatted: h.tokenBalanceFormatted,
          mnk3ysCount: h.mnk3ysCount || 0,
          zmb3ysCount: h.zmb3ysCount || 0,
          blunanasCount: h.blunanasCount || 0,
          totalNfts,
          totalScore: (h.tokenBalance || 0) / 1e6 + totalNfts * 10,
        });
      }
    }
    list = Array.from(byDiscord.values()).map(function (o) {
      const { displayName, wallet, discordId, walletCount, ...rest } = o;
      return { displayName, wallet, discordId, walletCount: walletCount || 1, ...rest };
    });
  } else {
    list = list.map(function (h) {
      const totalNfts = (h.mnk3ysCount || 0) + (h.zmb3ysCount || 0) + (h.blunanasCount || 0);
      return {
        displayName: h.wallet.slice(0, 4) + '…' + h.wallet.slice(-4),
        wallet: h.wallet,
        discordId: null,
        walletCount: 1,
        ...h,
      };
    });
  }

  if (validSort === 'token') list.sort((a, b) => b.tokenBalance - a.tokenBalance);
  else if (validSort === 'mnk3ys') list.sort((a, b) => b.mnk3ysCount - a.mnk3ysCount);
  else if (validSort === 'zmb3ys') list.sort((a, b) => b.zmb3ysCount - a.zmb3ysCount);
  else if (validSort === 'blunanas') list.sort((a, b) => b.blunanasCount - a.blunanasCount);
  else if (validSort === 'nfts') list.sort((a, b) => b.totalNfts - a.totalNfts);
  else list.sort((a, b) => b.totalScore - a.totalScore);

  res.json({ holders: list, sort: validSort });
});

function formatTokenAmount(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(2) + 'K';
  if (n >= 1) return n.toFixed(2);
  return n.toFixed(4);
}

// On Vercel, do not listen; the app is used by api/[[...path]].js
if (process.env.VERCEL !== '1') {
  app.listen(PORT, function () {
    console.log('Mnk3ys server at http://localhost:' + PORT);
    if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET) {
      console.log('Discord login disabled: set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET in .env');
    } else {
      console.log('Discord redirect URI for Dev Portal:', REDIRECT_URI);
    }
  });
}

module.exports = app;
