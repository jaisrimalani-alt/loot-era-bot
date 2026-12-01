'use strict';

const { formatInr, prettifySourceName } = require('./build-site');
const { publishInstagramPhoto } = require('./social-media-publisher');

const DEFAULT_TG_URL = 'https://t.me/loot_era_deals';
const BSKY_SERVICE = 'https://bsky.social';
const FB_GRAPH_BASE = 'https://graph.facebook.com/v20.0';
const IG_FEED_COOLDOWN_MS = 4 * 60 * 60 * 1000;

function getConfiguredChannels() {
  return {
    bluesky: Boolean(process.env.BLUESKY_HANDLE && process.env.BLUESKY_APP_PASSWORD),
    facebook: Boolean(process.env.FB_PAGE_ID && process.env.FB_PAGE_TOKEN),
    instagram: Boolean(process.env.IG_USER_ID && process.env.IG_ACCESS_TOKEN),
    discord: Boolean(process.env.DISCORD_WEBHOOK_URL)
  };
}

function shouldCrossPost(deal, state) {
  if (!deal || !deal.id || !deal.affiliateUrl) {
    return { ok: false, reason: 'invalid_deal' };
  }
  const posted = Array.isArray(state && state.postedSocialIds) ? state.postedSocialIds : [];
  if (posted.includes(deal.id)) {
    return { ok: false, reason: 'already_posted' };
  }

  const minDisc = Number(process.env.SOCIAL_MIN_DISCOUNT || 50);
  if (deal.type === 'amazon') {
    const disc = Number(deal.discountPct || 0);
    const save = Number(deal.savings || 0);
    if (disc >= minDisc || save >= 5000) return { ok: true };
    return { ok: false, reason: `discount_${disc}_below_${minDisc}` };
  }

  if (process.env.SOCIAL_INCLUDE_CUELINKS === '1') {
    return { ok: true };
  }
  return { ok: false, reason: 'cuelinks_social_disabled' };
}

function computeByteSpan(fullText, startChar, substr) {
  const byteStart = Buffer.byteLength(fullText.slice(0, startChar), 'utf8');
  const byteEnd = byteStart + Buffer.byteLength(substr, 'utf8');
  return { byteStart, byteEnd };
}

function buildBlueskyFacets(text) {
  const facets = [];
  const urlRe = /https?:\/\/[^\s)]+/g;
  for (const m of text.matchAll(urlRe)) {
    facets.push({
      index: computeByteSpan(text, m.index, m[0]),
      features: [{ $type: 'app.bsky.richtext.facet#link', uri: m[0] }]
    });
  }
  const tagRe = /(^|\s)(#[A-Za-z][A-Za-z0-9_]*)/g;
  for (const m of text.matchAll(tagRe)) {
    const tagFull = m[2];
    const startIdx = m.index + m[1].length;
    facets.push({
      index: computeByteSpan(text, startIdx, tagFull),
      features: [{ $type: 'app.bsky.richtext.facet#tag', tag: tagFull.slice(1) }]
    });
  }
  return facets;
}

function truncateChars(str, maxLen) {
  const s = String(str || '').trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, Math.max(0, maxLen - 1)).trimEnd() + '…';
}

function buildSocialCopy(deal, maxChars = 290) {
  const src = prettifySourceName(deal.source);
  const disc = Number(deal.discountPct || 0);
  const header = disc >= 70
    ? `🚨 ${disc}% OFF LOOT DEAL`
    : disc > 0
      ? `🔥 ${disc}% OFF PRICE DROP`
      : `🏷️ ${src.toUpperCase()} OFFER`;

  const priceLine = deal.dealPrice && deal.mrp
    ? `Deal: ${formatInr(deal.dealPrice)} (MRP ${formatInr(deal.mrp)}, Save ${formatInr(deal.savings || (deal.mrp - deal.dealPrice))})`
    : deal.couponCode
      ? `Code: ${deal.couponCode}`
      : 'Verified offer for India';

  const footer = `More alerts: ${DEFAULT_TG_URL}\n#IndiaDeals #LootDeals #AmazonIndia`;
  const overhead = header.length + priceLine.length + footer.length + 10;
  const titleBudget = Math.max(35, maxChars - overhead);
  const shortTitle = truncateChars(deal.title, titleBudget);

  return `${header}\n${shortTitle}\n${priceLine}\n${footer}`;
}

function buildBlueskyPostPayload(deal, did = 'did:example:placeholder', thumbBlob = null) {
  const text = buildSocialCopy(deal, 290);
  const facets = buildBlueskyFacets(text);
  const desc = deal.dealPrice && deal.mrp
    ? `Now ${formatInr(deal.dealPrice)} (MRP ${formatInr(deal.mrp)}) on Amazon.in`
    : `Verified Indian offer via Loot-era (@loot_era_deals)`;

  const external = {
    uri: deal.affiliateUrl,
    title: truncateChars(deal.discountPct ? `${deal.discountPct}% OFF: ${deal.title}` : deal.title, 120),
    description: truncateChars(desc, 200)
  };
  if (thumbBlob) external.thumb = thumbBlob;

  return {
    repo: did,
    collection: 'app.bsky.feed.post',
    record: {
      $type: 'app.bsky.feed.post',
      text,
      facets,
      langs: ['en'],
      createdAt: new Date().toISOString(),
      embed: {
        $type: 'app.bsky.embed.external',
        external
      }
    }
  };
}

async function fetchImageBuffer(imageUrl, maxBytes = 950000) {
  if (!imageUrl) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(imageUrl, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    if (!res.ok) return null;
    const contentType = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
    if (!contentType.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > maxBytes) return null;
    return { buffer: buf, contentType };
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function postToBluesky(deal) {
  const identifier = process.env.BLUESKY_HANDLE;
  const password = process.env.BLUESKY_APP_PASSWORD;

  const sessionRes = await fetch(`${BSKY_SERVICE}/xrpc/com.atproto.server.createSession`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password })
  });
  const session = await sessionRes.json();
  if (!sessionRes.ok || !session.accessJwt || !session.did) {
    throw new Error(`Bluesky login failed: ${session.message || sessionRes.status}`);
  }

  let thumbBlob = null;
  const img = await fetchImageBuffer(deal.imageUrl);
  if (img) {
    const uploadRes = await fetch(`${BSKY_SERVICE}/xrpc/com.atproto.repo.uploadBlob`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.accessJwt}`,
        'Content-Type': img.contentType
      },
      body: img.buffer
    });
    const uploaded = await uploadRes.json();
    if (uploadRes.ok && uploaded && uploaded.blob) {
      thumbBlob = uploaded.blob;
    }
  }

  const payload = buildBlueskyPostPayload(deal, session.did, thumbBlob);
  const postRes = await fetch(`${BSKY_SERVICE}/xrpc/com.atproto.repo.createRecord`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${session.accessJwt}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });
  const postJson = await postRes.json();
  if (!postRes.ok || !postJson.uri) {
    throw new Error(`Bluesky post failed: ${postJson.message || postRes.status}`);
  }
  return { platform: 'bluesky', uri: postJson.uri };
}

async function postToFacebookPage(deal) {
  const pageId = process.env.FB_PAGE_ID;
  const accessToken = process.env.FB_PAGE_TOKEN;
  const headline = buildSocialCopy(deal, 420);
  const disclosure = deal.type === 'amazon' ? '\n\n(Paid link / Amazon Associate)' : '';
  const message = `${headline}\n\n👉 Grab Deal: ${deal.affiliateUrl}${disclosure}`;

  if (deal.imageUrl) {
    const photoBody = new URLSearchParams({
      url: deal.imageUrl,
      message,
      access_token: accessToken
    });
    const photoRes = await fetch(`${FB_GRAPH_BASE}/${encodeURIComponent(pageId)}/photos`, {
      method: 'POST',
      body: photoBody
    });
    const photoJson = await photoRes.json();
    if (photoRes.ok && photoJson.id) {
      return { platform: 'facebook', id: photoJson.id };
    }
  }

  const feedBody = new URLSearchParams({
    link: deal.affiliateUrl,
    message,
    access_token: accessToken
  });
  const feedRes = await fetch(`${FB_GRAPH_BASE}/${encodeURIComponent(pageId)}/feed`, {
    method: 'POST',
    body: feedBody
  });
  const feedJson = await feedRes.json();
  if (!feedRes.ok || !feedJson.id) {
    throw new Error(`Facebook Graph error: ${(feedJson.error && feedJson.error.message) || feedRes.status}`);
  }
  return { platform: 'facebook', id: feedJson.id };
}

async function postToDiscord(deal) {
  const webhookUrl = process.env.DISCORD_WEBHOOK_URL;
  const fields = [];
  if (deal.dealPrice && deal.mrp) {
    fields.push(
      { name: 'Deal Price', value: formatInr(deal.dealPrice), inline: true },
      { name: 'MRP', value: `~~${formatInr(deal.mrp)}~~`, inline: true },
      { name: 'Discount', value: `${deal.discountPct || 0}% OFF`, inline: true }
    );
  }
  if (deal.couponCode) {
    fields.push({ name: 'Coupon Code', value: `\`${deal.couponCode}\``, inline: true });
  }

  const embed = {
    title: truncateChars(deal.title, 240),
    url: deal.affiliateUrl,
    color: deal.discountPct >= 70 ? 0xef4444 : 0xf5b700,
    description: `${prettifySourceName(deal.source)} • ${deal.categoryName || 'Top Deals'}\n[Join @loot_era_deals on Telegram](${DEFAULT_TG_URL})`,
    fields,
    footer: {
      text: 'Loot-era • Affiliate links — As an Amazon Associate we earn from qualifying purchases.'
    },
    timestamp: new Date().toISOString()
  };
  if (deal.imageUrl) embed.thumbnail = { url: deal.imageUrl };

  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'Loot-era Deals',
      embeds: [embed]
    })
  });
  if (!res.ok) {
    throw new Error(`Discord webhook failed: HTTP ${res.status}`);
  }
  return { platform: 'discord', status: res.status };
}

function shouldPostInstagramFeed(deal, state) {
  if (!deal || deal.type !== 'amazon' || !deal.imageUrl) return false;
  if (Number(deal.discountPct || 0) < Number(process.env.IG_MIN_DISCOUNT || 75)) return false;
  const lastAt = state && state.lastIgFeedAt ? Date.parse(state.lastIgFeedAt) : 0;
  if (Number.isFinite(lastAt) && lastAt > 0 && Date.now() - lastAt < IG_FEED_COOLDOWN_MS) return false;
  return true;
}

async function postToInstagramFeed(deal) {
  const headline = buildSocialCopy(deal, 450);
  const caption = `${headline}\n\n🔗 Live Link in Bio & Telegram: ${DEFAULT_TG_URL}\n#indiadeals #amazonindia #lootdeals #stealdeal #onlineshoppingindia\n\n(Paid affiliate link — prices subject to change.)`;
  return publishInstagramPhoto(deal.imageUrl, caption);
}

async function crossPostDeal(deal, state) {
  const channels = getConfiguredChannels();
  if (!channels.bluesky && !channels.facebook && !channels.instagram && !channels.discord) {
    return { skipped: true, reason: 'no_channels_configured', posted: [] };
  }

  const check = shouldCrossPost(deal, state);
  if (!check.ok) {
    return { skipped: true, reason: check.reason, posted: [] };
  }

  const tasks = [];
  if (channels.bluesky) tasks.push(postToBluesky(deal));
  if (channels.facebook) tasks.push(postToFacebookPage(deal));
  if (channels.instagram && shouldPostInstagramFeed(deal, state)) tasks.push(postToInstagramFeed(deal));
  if (channels.discord) tasks.push(postToDiscord(deal));

  const settled = await Promise.allSettled(tasks);
  const posted = [];
  const errors = [];

  for (const outcome of settled) {
    if (outcome.status === 'fulfilled') {
      posted.push(outcome.value);
      if (outcome.value && outcome.value.platform === 'instagram' && state) {
        state.lastIgFeedAt = new Date().toISOString();
      }
    } else {
      errors.push(outcome.reason ? outcome.reason.message : 'Unknown error');
    }
  }

  if (posted.length > 0 && state) {
    state.postedSocialIds = [...(state.postedSocialIds || []), deal.id].slice(-300);
  }
  return { skipped: false, posted, errors };
}

module.exports = {
  getConfiguredChannels,
  shouldCrossPost,
  shouldPostInstagramFeed,
  buildSocialCopy,
  buildBlueskyFacets,
  buildBlueskyPostPayload,
  crossPostDeal
};
