'use strict';
/**
 * Fire-and-forget Discord channel embeds for pets/pairs activity.
 * Set DISCORD_GAME_WEBHOOK_URL to an Incoming Webhook for the designated channel.
 * Optional DISCORD_GAME_NOTIFY_MENTION (e.g. <@&ROLE_ID> or @here) prefixes each post.
 */
const db = require('../db');

const SITE = String(process.env.SITE_URL || process.env.BASE_URL || 'https://www.mnk3ylabs.com').replace(/\/$/, '');
const LOGO_URL = SITE + '/assets/preview2/gorilla-logo.png';
const BLUNANA_IMG = 'https://ipfs.io/ipfs/QmTKRAZEcTfDeVDt8hebrCv27DctYghtdfXRMc9FRA6NU3';
const COLOR_PETS = 0xf5c542;
const COLOR_PAIRS = 0x5b8cff;

function shortWallet(w) {
  const s = String(w || '');
  return s.length > 12 ? s.slice(0, 4) + '…' + s.slice(-4) : s || 'Player';
}

function commas(n) {
  const x = Math.round(Number(n) || 0);
  try { return x.toLocaleString('en-US'); } catch (e) { return String(x); }
}

function httpsUrl(v) {
  const s = String(v || '').trim();
  if (!/^https:\/\//i.test(s) || /[\s<>]/.test(s)) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' ? s.slice(0, 500) : null;
  } catch (e) {
    return null;
  }
}

function nameFromMap(names, discordId) {
  if (!names || !discordId) return '';
  const id = String(discordId);
  const raw = names.get(id) || names.get(discordId) || '';
  return String(raw || '').trim();
}

async function fetchUsernameFromBot(discordId) {
  const token = String(process.env.DISCORD_BOT_TOKEN || '').trim();
  if (!token || !discordId) return '';
  try {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 2000) : null;
    try {
      const res = await fetch('https://discord.com/api/v10/users/' + encodeURIComponent(String(discordId)), {
        headers: { Authorization: 'Bot ' + token },
        signal: ctrl ? ctrl.signal : undefined,
      });
      if (!res.ok) return '';
      const u = await res.json();
      const name = String((u && (u.global_name || u.username)) || '').trim();
      if (name && db.upsertUser) {
        db.upsertUser(String(discordId), name, u.avatar || null).catch(function () {});
      }
      return name;
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch (e) {
    return '';
  }
}

async function resolvePlayer(wallet) {
  const w = String(wallet || '').trim();
  if (!w) return { label: 'Player', mentionIds: [] };
  let discordId = null;
  try {
    if (db.getDiscordByWallet) {
      discordId = await db.getDiscordByWallet(w);
      if (discordId != null) discordId = String(discordId);
    }
  } catch (e) {
    discordId = null;
  }
  if (!discordId) {
    return { label: shortWallet(w), mentionIds: [] };
  }

  let username = '';
  try {
    if (db.getDiscordUsernames) {
      const names = await db.getDiscordUsernames([discordId]);
      username = nameFromMap(names, discordId);
    }
  } catch (e) { /* ignore */ }
  if (!username) {
    username = await fetchUsernameFromBot(discordId);
  }

  return {
    label: '<@' + discordId + '>',
    mentionIds: [discordId],
    username: username || null,
  };
}

function prizeLabel(prizeId) {
  const id = String(prizeId || '').trim().toLowerCase();
  if (!id) return 'a prize';
  if (id === 'mnk3ys') return 'a MNK3YS NFT';
  if (id === 'zmb3ys') return 'a ZMB3YS NFT';
  const m = id.match(/^(\d+)k$/);
  if (m) return commas(Number(m[1]) * 1000) + ' $BLUNANA';
  if (/^\d+$/.test(id)) return commas(id) + ' $BLUNANA';
  return id;
}

function prizeImage(prizeId) {
  const id = String(prizeId || '').trim().toLowerCase();
  if (id === 'mnk3ys' || id === 'zmb3ys') return null;
  if (/^\d+k$/.test(id) || /^\d+$/.test(id)) return BLUNANA_IMG;
  return null;
}

async function postEmbed(embed, mentionUserIds) {
  const url = String(process.env.DISCORD_GAME_WEBHOOK_URL || '').trim();
  if (!url || !embed) return false;
  const mention = String(process.env.DISCORD_GAME_NOTIFY_MENTION || '').trim();
  const users = Array.isArray(mentionUserIds)
    ? mentionUserIds.map(String).filter(Boolean).slice(0, 10)
    : [];
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 2500) : null;
  try {
    const payload = {
      embeds: [embed],
      allowed_mentions: {
        parse: mention ? ['roles', 'everyone'] : [],
        users: users,
      },
    };
    if (mention) payload.content = mention;
    const res = await fetch(url + (url.includes('?') ? '&' : '?') + 'wait=true', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl ? ctrl.signal : undefined,
    });
    if (!res.ok) {
      const body = await res.text().catch(function () { return ''; });
      console.warn('[discord-notify] HTTP', res.status, body.slice(0, 200));
      return false;
    }
    return true;
  } catch (e) {
    console.warn('[discord-notify]', e && e.message ? e.message : e);
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function withLogo(embed, imageUrl) {
  const out = Object.assign({ thumbnail: { url: LOGO_URL } }, embed);
  const img = httpsUrl(imageUrl);
  if (img) out.image = { url: img };
  return out;
}

async function petsFeed(opts) {
  const who = await resolvePlayer(opts && opts.wallet);
  const pet = String((opts && opts.pet) || 'a pet').slice(0, 48);
  const tier = String((opts && opts.tier) || 'Feed').slice(0, 16);
  const amount = commas(opts && opts.amount);
  const token = String((opts && opts.token) || '$BLUNANA');
  return postEmbed(withLogo({
    title: 'BLUP3TS',
    description: who.label + ' fed **' + pet + '**',
    color: COLOR_PETS,
    fields: [
      { name: 'Feed', value: tier, inline: true },
      { name: 'Amount', value: amount + ' ' + token, inline: true },
    ],
    timestamp: new Date().toISOString(),
  }, opts && opts.image), who.mentionIds);
}

async function pairsBuy(opts) {
  const who = await resolvePlayer(opts && opts.wallet);
  const turns = Number(opts && opts.turns) || 0;
  return postEmbed(withLogo({
    title: 'BLUPA1RS',
    description: who.label + ' bought **' + turns + ' turn' + (turns === 1 ? '' : 's') + '**',
    color: COLOR_PAIRS,
    timestamp: new Date().toISOString(),
  }, null), who.mentionIds);
}

async function pairsWin(opts) {
  const who = await resolvePlayer(opts && opts.wallet);
  const prize = prizeLabel(opts && opts.prizeId);
  return postEmbed(withLogo({
    title: 'BLUPA1RS',
    description: who.label + ' won **' + prize + '**!',
    color: COLOR_PAIRS,
    timestamp: new Date().toISOString(),
  }, prizeImage(opts && opts.prizeId)), who.mentionIds);
}

async function pairsCollect(opts) {
  const who = await resolvePlayer(opts && opts.wallet);
  const prize = prizeLabel(opts && opts.prizeId);
  return postEmbed(withLogo({
    title: 'BLUPA1RS',
    description: who.label + ' collected **' + prize + '**',
    color: COLOR_PAIRS,
    timestamp: new Date().toISOString(),
  }, prizeImage(opts && opts.prizeId)), who.mentionIds);
}

async function whoLabel(wallet) {
  const who = await resolvePlayer(wallet);
  return who.username || who.label;
}

module.exports = {
  petsFeed: petsFeed,
  pairsBuy: pairsBuy,
  pairsWin: pairsWin,
  pairsCollect: pairsCollect,
  prizeLabel: prizeLabel,
  whoLabel: whoLabel,
  resolvePlayer: resolvePlayer,
  LOGO_URL: LOGO_URL,
};
