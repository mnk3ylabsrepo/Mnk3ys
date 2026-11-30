'use strict';
/**
 * Fire-and-forget Discord channel posts for pets/pairs activity.
 * Set DISCORD_GAME_WEBHOOK_URL to an Incoming Webhook for the designated channel.
 * Optional DISCORD_GAME_NOTIFY_MENTION (e.g. <@&ROLE_ID> or @here) prefixes each message.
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

async function whoLabel(wallet) {
  const w = String(wallet || '').trim();
  if (!w) return 'Player';
  try {
    if (db.getDiscordByWallet) {
      const id = await db.getDiscordByWallet(w);
      if (id && db.getDiscordUsernames) {
        const names = await db.getDiscordUsernames([id]);
        const name = names && names.get(id);
        if (name) return String(name).slice(0, 32);
      }
    }
  } catch (e) { /* fall through */ }
  return shortWallet(w);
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

async function post(content) {
  const url = String(process.env.DISCORD_GAME_WEBHOOK_URL || '').trim();
  if (!url) return false;
  const mention = String(process.env.DISCORD_GAME_NOTIFY_MENTION || '').trim();
  const text = (mention ? mention + ' ' : '') + String(content || '').slice(0, 1800);
  if (!text.trim()) return false;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 2500) : null;
  try {
    const res = await fetch(url + (url.includes('?') ? '&' : '?') + 'wait=true', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: text,
        allowed_mentions: mention
          ? { parse: ['roles', 'everyone'], users: [] }
          : { parse: [] },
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

/** Non-blocking: schedule notify without delaying the caller unless awaited. */
function notify(content) {
  return post(content);
}

async function petsFeed(opts) {
  const who = await whoLabel(opts && opts.wallet);
  const pet = String((opts && opts.pet) || 'a pet').slice(0, 48);
  const tier = String((opts && opts.tier) || 'Feed').slice(0, 16);
  const amount = commas(opts && opts.amount);
  const token = String((opts && opts.token) || '$BLUNANA');
  return notify('**BLUP3TS** · **' + who + '** fed ' + pet + ' · ' + tier + ' · ' + amount + ' ' + token);
}

async function pairsBuy(opts) {
  const who = await whoLabel(opts && opts.wallet);
  const turns = Number(opts && opts.turns) || 0;
  return notify('**BLUPA1RS** · **' + who + '** bought ' + turns + ' turn' + (turns === 1 ? '' : 's'));
}

async function pairsWin(opts) {
  const who = await whoLabel(opts && opts.wallet);
  return notify('**BLUPA1RS** · **' + who + '** won ' + prizeLabel(opts && opts.prizeId) + '!');
}

async function pairsCollect(opts) {
  const who = await whoLabel(opts && opts.wallet);
  return notify('**BLUPA1RS** · **' + who + '** collected ' + prizeLabel(opts && opts.prizeId));
}

module.exports = {
  notify: notify,
  petsFeed: petsFeed,
  pairsBuy: pairsBuy,
  pairsWin: pairsWin,
  pairsCollect: pairsCollect,
  prizeLabel: prizeLabel,
  whoLabel: whoLabel,
};
