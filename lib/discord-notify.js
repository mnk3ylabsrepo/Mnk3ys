'use strict';
/**
 * Fire-and-forget Discord channel posts for pets/pairs activity.
 * Set DISCORD_GAME_WEBHOOK_URL to an Incoming Webhook for the designated channel.
 * Optional DISCORD_GAME_NOTIFY_MENTION (e.g. <@&ROLE_ID> or @here) prefixes each message.
 * Linked wallets show as Discord mentions (@username); unknown wallets stay shortened.
 */
const db = require('../db');

function shortWallet(w) {
  const s = String(w || '');
  return s.length > 12 ? s.slice(0, 4) + '…' + s.slice(-4) : s || 'Player';
}

function commas(n) {
  const x = Math.round(Number(n) || 0);
  try { return x.toLocaleString('en-US'); } catch (e) { return String(x); }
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

/**
 * Resolve a wallet to a Discord display label.
 * Prefer a real @mention (renders as current Discord username in-channel).
 * Fall back to stored username text, then short wallet.
 */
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

  // Mention chip always shows the live Discord name in the channel.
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

async function post(content, mentionUserIds) {
  const url = String(process.env.DISCORD_GAME_WEBHOOK_URL || '').trim();
  if (!url) return false;
  const mention = String(process.env.DISCORD_GAME_NOTIFY_MENTION || '').trim();
  const text = (mention ? mention + ' ' : '') + String(content || '').slice(0, 1800);
  if (!text.trim()) return false;
  const users = Array.isArray(mentionUserIds)
    ? mentionUserIds.map(String).filter(Boolean).slice(0, 10)
    : [];
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 2500) : null;
  try {
    const res = await fetch(url + (url.includes('?') ? '&' : '?') + 'wait=true', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: text,
        allowed_mentions: {
          parse: mention ? ['roles', 'everyone'] : [],
          users: users,
        },
      }),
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

function notify(content, mentionUserIds) {
  return post(content, mentionUserIds);
}

async function petsFeed(opts) {
  const who = await resolvePlayer(opts && opts.wallet);
  const pet = String((opts && opts.pet) || 'a pet').slice(0, 48);
  const tier = String((opts && opts.tier) || 'Feed').slice(0, 16);
  const amount = commas(opts && opts.amount);
  const token = String((opts && opts.token) || '$BLUNANA');
  return notify(
    '**BLUP3TS** · ' + who.label + ' fed ' + pet + ' · ' + tier + ' · ' + amount + ' ' + token,
    who.mentionIds
  );
}

async function pairsBuy(opts) {
  const who = await resolvePlayer(opts && opts.wallet);
  const turns = Number(opts && opts.turns) || 0;
  return notify(
    '**BLUPA1RS** · ' + who.label + ' bought ' + turns + ' turn' + (turns === 1 ? '' : 's'),
    who.mentionIds
  );
}

async function pairsWin(opts) {
  const who = await resolvePlayer(opts && opts.wallet);
  return notify(
    '**BLUPA1RS** · ' + who.label + ' won ' + prizeLabel(opts && opts.prizeId) + '!',
    who.mentionIds
  );
}

async function pairsCollect(opts) {
  const who = await resolvePlayer(opts && opts.wallet);
  return notify(
    '**BLUPA1RS** · ' + who.label + ' collected ' + prizeLabel(opts && opts.prizeId),
    who.mentionIds
  );
}

async function whoLabel(wallet) {
  const who = await resolvePlayer(wallet);
  return who.username || who.label;
}

module.exports = {
  notify: notify,
  petsFeed: petsFeed,
  pairsBuy: pairsBuy,
  pairsWin: pairsWin,
  pairsCollect: pairsCollect,
  prizeLabel: prizeLabel,
  whoLabel: whoLabel,
  resolvePlayer: resolvePlayer,
};
