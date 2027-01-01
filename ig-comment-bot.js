'use strict';

const fs = require('fs');
const path = require('path');
const { ROOT_DIR, DEFAULT_BASE_URL, loadEnvFile, loadFeed } = require('./build-site');

const GRAPH_BASE = 'https://graph.facebook.com/v22.0';
const STATE_FILE = path.join(ROOT_DIR, '.lootera-posted-deals.json');
const KEYWORD_RE = /\b(link|deal|deals|price|buy|dm|info|loot|send|where)\b/i;

function tokenizeForMatch(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 4 && !['amazon', 'india', 'deals', 'loot', 'link', 'comment', 'price', 'drop', 'save', 'live', 'telegram', 'with', 'from', 'this', 'that', 'your'].includes(w));
}

function findMatchingDealForCaption(caption, feed) {
  if (!caption || !Array.isArray(feed) || !feed.length) return null;
  const capTokens = new Set(tokenizeForMatch(caption));
  if (!capTokens.size) return null;

  let best = null;
  let bestScore = 0;
  for (const deal of feed) {
    if (!deal || !deal.affiliateUrl || !deal.title) continue;
    const titleTokens = tokenizeForMatch(deal.title);
    let hits = 0;
    for (const t of titleTokens) {
      if (capTokens.has(t)) hits++;
    }
    if (deal.dealPrice && caption.includes(String(Math.round(deal.dealPrice)))) hits += 2;
    if (hits > bestScore) {
      bestScore = hits;
      best = deal;
    }
  }
  return bestScore >= 3 ? best : null;
}

function loadStateSafe() {
  try {
    if (fs.existsSync(STATE_FILE)) return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch (e) {}
  return { postedIds: [], categoryIndex: 0, recentCuelinksBrands: [], postedSocialIds: [], postedReelIds: [], repliedIgCommentIds: [] };
}

function saveStateSafe(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
}

async function graphRequest(endpoint, { method = 'GET', token, body } = {}) {
  const sep = endpoint.includes('?') ? '&' : '?';
  const url = `${GRAPH_BASE}/${endpoint.replace(/^\/+/, '')}${method === 'GET' ? `${sep}access_token=${encodeURIComponent(token)}` : ''}`;
  const opts = { method, headers: {} };
  if (method !== 'GET') {
    opts.headers['Content-Type'] = 'application/json';
    opts.headers['Authorization'] = `Bearer ${token}`;
    if (body) opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, json };
}

async function runIgCommentBot() {
  loadEnvFile();
  const igUserId = String(process.env.IG_USER_ID || '').trim();
  const token = String(process.env.IG_ACCESS_TOKEN || '').trim();
  const siteUrl = String(process.env.SITE_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '') + '/';

  if (!igUserId || !token) {
    console.log('ℹ️ IG comment bot skipped: IG_USER_ID or IG_ACCESS_TOKEN not set.');
    return { skipped: true, replied: 0 };
  }

  const state = loadStateSafe();
  const repliedSet = new Set(Array.isArray(state.repliedIgCommentIds) ? state.repliedIgCommentIds : []);

  const mediaRes = await graphRequest(`${igUserId}/media?fields=id,caption,media_type&limit=10`, { token });
  if (!mediaRes.ok || !Array.isArray(mediaRes.json.data)) {
    console.warn(`⚠️ IG media fetch failed (${mediaRes.status}): ${JSON.stringify(mediaRes.json).slice(0, 200)}`);
    return { skipped: false, replied: 0, error: mediaRes.json };
  }

  const fallbackDmText = [
    `Here are today's live Loot-era deals (updated hourly) 👇`,
    `🛒 Live Deals Site: ${siteUrl}`,
    `⚡ 24×7 Instant Telegram Alerts: https://t.me/loot_era_deals`
  ].join('\n');

  const feed = loadFeed();
  let repliedCount = 0;

  for (const item of mediaRes.json.data) {
    const commentsRes = await graphRequest(`${item.id}/comments?fields=id,text,username,from&limit=25`, { token });
    if (!commentsRes.ok || !Array.isArray(commentsRes.json.data)) continue;

    const matchedDeal = findMatchingDealForCaption(item.caption, feed);
    const dmText = matchedDeal
      ? [
          `🔥 Here's your direct deal link:`,
          `${String(matchedDeal.title || '').slice(0, 75)}`,
          `👉 ${matchedDeal.affiliateUrl}`,
          ``,
          `🛒 More live deals: ${siteUrl}`,
          `⚡ 24×7 Telegram Alerts: https://t.me/loot_era_deals`
        ].join('\n')
      : fallbackDmText;

    for (const c of commentsRes.json.data) {
      if (!c || !c.id || repliedSet.has(c.id)) continue;
      if (String(c.username || '').toLowerCase() === 'loot_era_deals') continue;
      if (!KEYWORD_RE.test(String(c.text || ''))) continue;

      const dmRes = await graphRequest(`${igUserId}/messages`, {
        method: 'POST',
        token,
        body: {
          recipient: { comment_id: c.id },
          message: { text: dmText }
        }
      });

      const pubRes = await graphRequest(`${c.id}/replies`, {
        method: 'POST',
        token,
        body: { message: 'Sent to your DM! 📩🔥 Check your message requests if needed.' }
      });

      if (dmRes.ok || pubRes.ok) {
        repliedSet.add(c.id);
        repliedCount++;
        console.log(`✅ Replied to @${c.username || 'user'} (${c.id}) — DM:${dmRes.ok ? 'ok' : dmRes.status}, Public:${pubRes.ok ? 'ok' : pubRes.status}`);
      } else {
        console.warn(`⚠️ Failed to reply to comment ${c.id}: DM=${dmRes.status} Public=${pubRes.status}`);
      }
    }
  }

  if (repliedCount > 0) {
    state.repliedIgCommentIds = [...repliedSet].slice(-200);
    saveStateSafe(state);
  }

  console.log(`💬 IG comment-to-DM scan complete: ${mediaRes.json.data.length} posts checked, ${repliedCount} new replies sent.`);
  return { skipped: false, postsChecked: mediaRes.json.data.length, replied: repliedCount };
}

if (require.main === module) {
  runIgCommentBot().catch(err => {
    console.error('❌ IG comment bot error:', err.message);
    process.exit(0); // Never fail main autopilot workflow on transient IG API errors
  });
}

module.exports = { runIgCommentBot };
