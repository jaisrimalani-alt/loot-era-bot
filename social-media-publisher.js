'use strict';

const fs = require('fs');
const path = require('path');
const {
  ROOT_DIR,
  DEFAULT_BASE_URL,
  loadEnvFile,
  loadFeed,
  formatInr,
  prettifySourceName
} = require('./build-site');
const { generateReelsPack } = require('./generate-reels-pack');

const FB_GRAPH_BASE = 'https://graph.facebook.com/v22.0';
const YT_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const YT_UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';
const STATE_FILE = path.join(ROOT_DIR, '.lootera-posted-deals.json');
const META_FILE = path.join(ROOT_DIR, 'reels-output', '.reels-latest-meta.json');

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getPublishingConfig() {
  return {
    youtube: Boolean(process.env.YT_CLIENT_ID && process.env.YT_CLIENT_SECRET && process.env.YT_REFRESH_TOKEN),
    instagram: Boolean(process.env.IG_USER_ID && process.env.IG_ACCESS_TOKEN),
    ownerTelegram: Boolean(process.env.OWNER_TELEGRAM_CHAT_ID && process.env.TELEGRAM_BOT_TOKEN)
  };
}

function buildWhatsAppText(deal) {
  if (!deal || !deal.affiliateUrl) return '';
  const disc = Number(deal.discountPct || 0);
  const src = prettifySourceName(deal.source || 'Amazon.in');
  const header = disc >= 70
    ? `🚨 *${disc}% OFF MEGA LOOT*`
    : disc > 0
      ? `🔥 *${disc}% OFF PRICE DROP*`
      : `🏷️ *${src.toUpperCase()} OFFER*`;

  const lines = [header, `*${String(deal.title || '').trim()}*`];
  if (deal.dealPrice && deal.mrp) {
    const saved = deal.savings || Math.max(0, deal.mrp - deal.dealPrice);
    lines.push(`💰 *Deal:* ${formatInr(deal.dealPrice)} (~${formatInr(deal.mrp)}~)${saved > 0 ? ` • Save ${formatInr(saved)}` : ''}`);
  } else if (deal.couponCode) {
    lines.push(`🎟️ *Code:* ${deal.couponCode}`);
  }
  lines.push(`👉 ${deal.affiliateUrl}`);
  lines.push(`⚡ More verified drops: https://t.me/loot_era_deals`);
  lines.push(`_Affiliate link — prices subject to change._`);
  return lines.join('\n');
}

function buildYouTubeSnippetPayload(deal, ytTitle, pinnedComment) {
  const cleanTitle = String(ytTitle || `${deal.discountPct || ''}% OFF Deal #shorts`).slice(0, 100);
  const description = [
    pinnedComment || `${deal.title}\nGrab Deal: ${deal.affiliateUrl}`,
    '',
    'More verified Indian deals & site feed: https://jaisrimalani-alt.github.io/loot-era-deals/',
    '#shorts #lootdeals #indiadeals #amazonindia'
  ].join('\n');

  return {
    snippet: {
      title: cleanTitle,
      description: description.slice(0, 4800),
      tags: ['shorts', 'indiadeals', 'amazonindia', 'lootdeals', 'discounts', 'dealsindia'],
      categoryId: '22',
      defaultLanguage: 'en'
    },
    status: {
      privacyStatus: process.env.YT_PRIVACY_STATUS || 'public',
      selfDeclaredMadeForKids: false
    }
  };
}

async function getYouTubeAccessToken() {
  const body = new URLSearchParams({
    client_id: process.env.YT_CLIENT_ID,
    client_secret: process.env.YT_CLIENT_SECRET,
    refresh_token: process.env.YT_REFRESH_TOKEN,
    grant_type: 'refresh_token'
  });
  const res = await fetch(YT_TOKEN_URL, { method: 'POST', body });
  const json = await res.json();
  if (!res.ok || !json.access_token) {
    throw new Error(`YouTube OAuth failed: ${json.error_description || json.error || res.status}`);
  }
  return json.access_token;
}

async function uploadYouTubeShort(mp4Path, deal, ytTitle, pinnedComment) {
  if (!mp4Path || !fs.existsSync(mp4Path)) {
    throw new Error('MP4 video missing (ffmpeg required to build YouTube Short)');
  }
  const accessToken = await getYouTubeAccessToken();
  const videoBytes = fs.readFileSync(mp4Path);
  const metaBody = buildYouTubeSnippetPayload(deal, ytTitle, pinnedComment);

  const initRes = await fetch(YT_UPLOAD_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': 'video/mp4',
      'X-Upload-Content-Length': String(videoBytes.length)
    },
    body: JSON.stringify(metaBody)
  });

  const location = initRes.headers.get('location');
  if (!initRes.ok || !location) {
    const errText = await initRes.text().catch(() => '');
    throw new Error(`YouTube upload session init failed (${initRes.status}): ${errText.slice(0, 200)}`);
  }

  const putRes = await fetch(location, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'video/mp4',
      'Content-Length': String(videoBytes.length),
      'Content-Range': `bytes 0-${videoBytes.length - 1}/${videoBytes.length}`
    },
    body: videoBytes
  });
  const putJson = await putRes.json().catch(() => ({}));
  if (!putRes.ok || !putJson.id) {
    throw new Error(`YouTube binary upload failed (${putRes.status}): ${(putJson.error && putJson.error.message) || 'Unknown'}`);
  }
  return {
    platform: 'youtube',
    id: putJson.id,
    url: `https://www.youtube.com/shorts/${putJson.id}`
  };
}

async function pollInstagramContainer(containerId, accessToken, maxAttempts = 24, intervalMs = 4000) {
  for (let i = 0; i < maxAttempts; i++) {
    const res = await fetch(`${FB_GRAPH_BASE}/${encodeURIComponent(containerId)}?fields=status_code,status&access_token=${encodeURIComponent(accessToken)}`);
    const json = await res.json();
    if (!res.ok) {
      throw new Error(`Instagram container poll error: ${(json.error && json.error.message) || res.status}`);
    }
    const code = json.status_code || '';
    if (code === 'FINISHED' || code === 'PUBLISHED') return;
    if (code === 'ERROR' || code === 'EXPIRED') {
      throw new Error(`Instagram media rejected (${code}): ${json.status || 'check media URL & format'}`);
    }
    await sleep(intervalMs);
  }
  throw new Error('Instagram container processing timed out');
}

async function publishInstagramMedia(params) {
  const igUserId = process.env.IG_USER_ID;
  const accessToken = process.env.IG_ACCESS_TOKEN;

  const createBody = new URLSearchParams({ ...params, access_token: accessToken });
  const createRes = await fetch(`${FB_GRAPH_BASE}/${encodeURIComponent(igUserId)}/media`, {
    method: 'POST',
    body: createBody
  });
  const createJson = await createRes.json();
  if (!createRes.ok || !createJson.id) {
    throw new Error(`Instagram container create failed: ${(createJson.error && createJson.error.message) || createRes.status}`);
  }

  await pollInstagramContainer(createJson.id, accessToken);

  const pubBody = new URLSearchParams({
    creation_id: createJson.id,
    access_token: accessToken
  });
  const pubRes = await fetch(`${FB_GRAPH_BASE}/${encodeURIComponent(igUserId)}/media_publish`, {
    method: 'POST',
    body: pubBody
  });
  const pubJson = await pubRes.json();
  if (!pubRes.ok || !pubJson.id) {
    throw new Error(`Instagram publish failed: ${(pubJson.error && pubJson.error.message) || pubRes.status}`);
  }
  return { platform: 'instagram', id: pubJson.id };
}

function publishInstagramPhoto(imageUrl, caption) {
  return publishInstagramMedia({ image_url: imageUrl, caption });
}

function publishInstagramReel(videoUrl, caption) {
  return publishInstagramMedia({
    media_type: 'REELS',
    video_url: videoUrl,
    caption,
    share_to_feed: 'true'
  });
}

async function sendOwnerWhatsAppReadyMessage(item, waText) {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.OWNER_TELEGRAM_CHAT_ID;
  if (!botToken || !chatId) return { skipped: true };

  const caption = `📲 *Forward-Ready WhatsApp / Reels Asset*\n\n${waText}`.slice(0, 1020);
  const mediaPath = item.mp4Path && fs.existsSync(item.mp4Path)
    ? item.mp4Path
    : (item.pngPath && fs.existsSync(item.pngPath) ? item.pngPath : null);

  if (mediaPath) {
    const isVideo = mediaPath.endsWith('.mp4');
    const endpoint = isVideo ? 'sendVideo' : 'sendPhoto';
    const fieldName = isVideo ? 'video' : 'photo';
    const form = new FormData();
    form.append('chat_id', chatId);
    form.append('caption', caption);
    form.append(fieldName, new Blob([fs.readFileSync(mediaPath)]), path.basename(mediaPath));
    const res = await fetch(`https://api.telegram.org/bot${botToken}/${endpoint}`, { method: 'POST', body: form });
    const json = await res.json();
    if (!json.ok) throw new Error(`Telegram owner alert error: ${json.description || res.status}`);
    return { platform: 'owner_telegram', message_id: json.result.message_id };
  }

  const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: caption })
  });
  const json = await res.json();
  if (!json.ok) throw new Error(`Telegram owner alert error: ${json.description || res.status}`);
  return { platform: 'owner_telegram', message_id: json.result.message_id };
}

function loadStateSafe() {
  try {
    if (fs.existsSync(STATE_FILE)) return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch (e) {}
  return { postedIds: [], categoryIndex: 0, recentCuelinksBrands: [], postedSocialIds: [], postedReelIds: [] };
}

function saveStateSafe(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
}

async function prepareDailyReel(opts = {}) {
  const state = loadStateSafe();
  const requestedTier = opts.tier || 'auto';
  const resolvedTier = requestedTier === 'hero' || requestedTier === 'standard'
    ? requestedTier
    : (new Date().getUTCHours() >= 13 ? 'hero' : 'standard');

  const res = await generateReelsPack({
    count: 1,
    skipIds: state.postedReelIds || [],
    stageSite: true,
    tier: resolvedTier
  });
  const top = res.items[0];
  if (!top) {
    console.log('No eligible Amazon deal with reachable image found for daily Reel.');
    return null;
  }
  const waText = buildWhatsAppText(top.deal);
  const meta = {
    preparedAt: new Date().toISOString(),
    id: top.id,
    tier: top.tier || resolvedTier,
    renderMode: top.renderMode || 'unknown',
    ytTitle: top.ytTitle,
    pinnedComment: top.pinnedComment,
    igCaption: top.igCaption,
    waText,
    pngPath: top.pngPath,
    mp4Path: top.mp4Path,
    deal: top.deal
  };
  fs.writeFileSync(META_FILE, JSON.stringify(meta, null, 2), 'utf8');
  console.log(`🎬 Prepared daily Reel (${top.id} • ${meta.tier} • ${meta.renderMode}): ${top.mp4Path || top.pngPath}`);
  return meta;
}

async function waitForPublicUrl(url, maxWaitMs = 90000) {
  const started = Date.now();
  while (Date.now() - started < maxWaitMs) {
    try {
      const res = await fetch(url, { method: 'HEAD' });
      if (res.ok) return true;
    } catch (e) {}
    await sleep(6000);
  }
  return false;
}

async function publishDailyReel() {
  const cfg = getPublishingConfig();
  let meta = fs.existsSync(META_FILE) ? JSON.parse(fs.readFileSync(META_FILE, 'utf8')) : null;
  if (!meta) {
    meta = await prepareDailyReel();
  }
  if (!meta) return { skipped: true, reason: 'no_reel_generated' };

  const results = [];
  const errors = [];

  if (cfg.youtube) {
    try {
      const yt = await uploadYouTubeShort(meta.mp4Path, meta.deal, meta.ytTitle, meta.pinnedComment);
      results.push(yt);
      console.log(`✅ YouTube Short uploaded: ${yt.url}`);
    } catch (e) {
      errors.push(e.message);
      console.warn(`⚠️ YouTube Short upload skipped/failed: ${e.message}`);
    }
  } else {
    console.log('ℹ️ YouTube upload skipped: YT_CLIENT_ID / YT_CLIENT_SECRET / YT_REFRESH_TOKEN not set.');
  }

  if (cfg.instagram) {
    try {
      const baseUrl = String(process.env.SITE_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
      const publicMp4 = `${baseUrl}/media/reel-latest.mp4`;
      const ready = await waitForPublicUrl(publicMp4, 60000);
      if (ready && meta.mp4Path) {
        const ig = await publishInstagramReel(publicMp4, meta.igCaption);
        results.push(ig);
        console.log(`✅ Instagram Reel published (media id: ${ig.id})`);
      } else if (meta.deal && meta.deal.imageUrl) {
        const ig = await publishInstagramPhoto(meta.deal.imageUrl, meta.igCaption);
        results.push(ig);
        console.log(`✅ Instagram Photo post published (media id: ${ig.id})`);
      }
    } catch (e) {
      errors.push(e.message);
      console.warn(`⚠️ Instagram Reel/Post skipped/failed: ${e.message}`);
    }
  } else {
    console.log('ℹ️ Instagram publishing skipped: IG_USER_ID / IG_ACCESS_TOKEN not set.');
  }

  if (cfg.ownerTelegram) {
    try {
      const tg = await sendOwnerWhatsAppReadyMessage(meta, meta.waText);
      results.push(tg);
      console.log(`✅ Sent forward-ready WhatsApp & Reel asset to OWNER_TELEGRAM_CHAT_ID.`);
    } catch (e) {
      errors.push(e.message);
      console.warn(`⚠️ Owner Telegram push failed: ${e.message}`);
    }
  }

  if (results.length > 0 && meta.id) {
    const state = loadStateSafe();
    const prev = Array.isArray(state.postedReelIds) ? state.postedReelIds : [];
    state.postedReelIds = [...prev.filter(id => id !== meta.id), meta.id].slice(-60);
    saveStateSafe(state);
  }

  return { results, errors };
}

function printWhatsAppDigest(count = 5) {
  const deals = loadFeed().slice(0, count);
  console.log(`\n📲 TOP ${deals.length} WHATSAPP CHANNEL / STATUS POSTS (Copy & Paste)\n`);
  for (let i = 0; i < deals.length; i++) {
    console.log(`--- DEAL #${i + 1} ---`);
    console.log(buildWhatsAppText(deals[i]));
    console.log('');
  }
}

if (require.main === module) {
  loadEnvFile();
  const args = process.argv.slice(2);
  (async () => {
    if (args.includes('--whatsapp')) {
      printWhatsAppDigest(5);
      return;
    }
    if (args.includes('--prepare-daily')) {
      const tier = args.includes('--hero')
        ? 'hero'
        : args.includes('--standard')
          ? 'standard'
          : 'auto';
      await prepareDailyReel({ tier });
      return;
    }
    if (args.includes('--publish-daily')) {
      await publishDailyReel();
      return;
    }
    printWhatsAppDigest(5);
  })().catch(err => {
    console.error('❌ Social Publisher Error:', err.message);
    process.exit(1);
  });
}

module.exports = {
  getPublishingConfig,
  buildWhatsAppText,
  buildYouTubeSnippetPayload,
  uploadYouTubeShort,
  publishInstagramPhoto,
  publishInstagramReel,
  prepareDailyReel,
  publishDailyReel
};
