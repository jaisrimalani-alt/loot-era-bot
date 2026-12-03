'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { execFileSync } = require('child_process');
const {
  ROOT_DIR,
  loadEnvFile,
  loadFeed,
  formatInr,
  escapeHtml,
  prettifySourceName
} = require('./build-site');

const OUT_DIR = path.join(ROOT_DIR, 'reels-output');
const ASSET_LOGO = path.join(ROOT_DIR, 'assets', 'logo.jpg');

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    'google-chrome',
    'chromium',
    'chromium-browser'
  ].filter(Boolean);

  for (const bin of candidates) {
    if (bin.includes('/') && fs.existsSync(bin)) return bin;
    if (!bin.includes('/')) {
      try {
        const resolved = execFileSync('which', [bin], { encoding: 'utf8' }).trim();
        if (resolved) return resolved;
      } catch (e) {}
    }
  }
  return '';
}

function hasFfmpeg() {
  try {
    execFileSync('which', ['ffmpeg'], { stdio: 'ignore' });
    return true;
  } catch (e) {
    return false;
  }
}

function selectTopDealsForReels(limit = 50, skipIds = []) {
  const skipSet = new Set(Array.isArray(skipIds) ? skipIds : []);
  const allAmz = loadFeed().filter(d => d && d.type === 'amazon' && d.imageUrl && d.dealPrice && d.mrp);
  const filtered = allAmz.filter(d => !skipSet.has(d.id));
  const deals = filtered.length ? filtered : allAmz;
  deals.sort((a, b) => {
    const isPermA = String(a.imageUrl).includes('media-amazon.com') ? 100 : 0;
    const isPermB = String(b.imageUrl).includes('media-amazon.com') ? 100 : 0;
    const scoreA = isPermA + (Number(a.discountPct) || 0) + ((Number(a.savings) || 0) >= 5000 ? 35 : 0);
    const scoreB = isPermB + (Number(b.discountPct) || 0) + ((Number(b.savings) || 0) >= 5000 ? 35 : 0);
    return scoreB - scoreA;
  });
  return deals.slice(0, limit);
}

function buildPosterHtml(deal, logoDataUri) {
  const disc = Number(deal.discountPct || 0);
  const saved = deal.savings || Math.max(0, (deal.mrp || 0) - (deal.dealPrice || 0));
  const pill = disc >= 75 ? `🚨 MEGA LOOT • ${disc}% OFF` : `🔥 PRICE DROP • ${disc}% OFF`;
  const ratingLine = deal.rating
    ? `⭐ ${Number(deal.rating).toFixed(1)} ★ ${deal.reviewCount ? `(${deal.reviewCount} reviews)` : ''} on Amazon.in`
    : '✅ Verified Price Drop on Amazon.in';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1080px;
    height: 1920px;
    overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    background: radial-gradient(circle at 50% 18%, #1d356e 0%, #0b132b 48%, #050914 100%);
    color: #f8fafc;
  }
  .frame {
    width: 1080px;
    height: 1920px;
    padding: 135px 70px 250px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    align-items: center;
    text-align: center;
  }
  .brand-bar {
    display: flex;
    align-items: center;
    gap: 18px;
    background: rgba(255, 255, 255, 0.07);
    border: 2px solid rgba(245, 183, 0, 0.35);
    padding: 14px 28px;
    border-radius: 999px;
  }
  .brand-bar img {
    width: 56px;
    height: 56px;
    border-radius: 14px;
    object-fit: cover;
  }
  .brand-bar span {
    font-size: 30px;
    font-weight: 800;
    letter-spacing: 0.02em;
    color: #ffd166;
  }
  .mega-pill {
    background: linear-gradient(135deg, #ef4444, #f97316);
    color: #ffffff;
    font-size: 46px;
    font-weight: 900;
    letter-spacing: 0.02em;
    padding: 20px 44px;
    border-radius: 999px;
    box-shadow: 0 18px 45px rgba(239, 68, 68, 0.45);
  }
  .stage {
    width: 900px;
    height: 670px;
    background: #ffffff;
    border-radius: 42px;
    padding: 46px;
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 32px 80px rgba(0, 0, 0, 0.55), 0 0 0 4px rgba(245, 183, 0, 0.4);
  }
  .stage img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
  }
  .cat {
    font-size: 28px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.1em;
    color: #93c5fd;
  }
  .title {
    font-size: 42px;
    font-weight: 800;
    line-height: 1.25;
    max-width: 920px;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
    color: #ffffff;
  }
  .price-box {
    width: 900px;
    background: rgba(15, 23, 42, 0.92);
    border: 3px solid rgba(245, 183, 0, 0.45);
    border-radius: 34px;
    padding: 34px 40px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
  }
  .price-main {
    display: flex;
    align-items: baseline;
    gap: 28px;
    flex-wrap: wrap;
    justify-content: center;
  }
  .deal-price {
    font-size: 106px;
    font-weight: 900;
    color: #ffd166;
    line-height: 1;
  }
  .mrp {
    font-size: 46px;
    color: #94a3b8;
    text-decoration: line-through;
    font-weight: 700;
  }
  .save-badge {
    background: rgba(16, 185, 129, 0.2);
    border: 2px solid #10b981;
    color: #6ee7b7;
    font-size: 32px;
    font-weight: 800;
    padding: 10px 28px;
    border-radius: 999px;
  }
  .rating {
    font-size: 28px;
    color: #e2e8f0;
    font-weight: 600;
  }
  .cta {
    width: 900px;
    background: linear-gradient(135deg, #f5b700, #ff8c00);
    color: #0b132b;
    border-radius: 26px;
    padding: 26px 34px;
    box-shadow: 0 20px 50px rgba(245, 183, 0, 0.35);
  }
  .cta-top {
    font-size: 36px;
    font-weight: 900;
  }
  .cta-sub {
    font-size: 26px;
    font-weight: 700;
    opacity: 0.9;
    margin-top: 4px;
  }
  .disc {
    font-size: 20px;
    color: #64748b;
  }
</style>
</head>
<body>
  <div class="frame">
    <div class="brand-bar">
      ${logoDataUri ? `<img src="${logoDataUri}" alt="Loot-era" />` : ''}
      <span>@loot_era_deals • Verified Price Drop</span>
    </div>
    <div class="mega-pill">${escapeHtml(pill)}</div>
    <div class="stage">
      <img src="${escapeHtml(deal.imageUrl)}" alt="${escapeHtml(deal.title)}" />
    </div>
    <div class="cat">${escapeHtml(deal.categoryName || 'Top Deal')} • ${escapeHtml(prettifySourceName(deal.source))}</div>
    <h1 class="title">${escapeHtml(deal.title)}</h1>
    <div class="price-box">
      <div class="price-main">
        <span class="deal-price">${escapeHtml(formatInr(deal.dealPrice))}</span>
        <span class="mrp">${escapeHtml(formatInr(deal.mrp))}</span>
      </div>
      ${saved > 0 ? `<div class="save-badge">YOU SAVE ${escapeHtml(formatInr(saved))} (${disc}% OFF)</div>` : ''}
      <div class="rating">${escapeHtml(ratingLine)}</div>
    </div>
    <div class="cta">
      <div class="cta-top">LINK IN BIO &amp; PINNED COMMENT 👇</div>
      <div class="cta-sub">Join Telegram: t.me/loot_era_deals for 24×7 Loot Alerts</div>
    </div>
    <div class="disc">Affiliate Offer • Prices &amp; stock verified at time of post and may change rapidly</div>
  </div>
</body>
</html>
`;
}

function buildCaptionTexts(deal) {
  const disc = Number(deal.discountPct || 0);
  const suffix = ` at ${formatInr(deal.dealPrice)} 😱 #shorts #lootdeals`;
  const prefix = `${disc}% OFF! `;
  const titleBudget = Math.max(20, 99 - prefix.length - suffix.length);
  const rawTitle = String(deal.title || '').replace(/\s+/g, ' ').trim();
  const shortName = rawTitle.length <= titleBudget
    ? rawTitle
    : (rawTitle.slice(0, titleBudget).replace(/\s+\S*$/, '') || rawTitle.slice(0, titleBudget)).trim();
  const ytTitle = `${prefix}${shortName}${suffix}`;
  const pinnedComment = [
    `🛒 Direct Deal Link: ${deal.affiliateUrl}`,
    `⚡ Get 24×7 instant price-drop alerts before stock ends: https://t.me/loot_era_deals`,
    `(As an Amazon Associate I earn from qualifying purchases. Price verified at posting time: ${formatInr(deal.dealPrice)} vs MRP ${formatInr(deal.mrp)}.)`
  ].join('\n');

  const igCaption = [
    `🚨 ${disc}% OFF PRICE DROP — ${shortName}`,
    ``,
    `💰 Deal Price: ${formatInr(deal.dealPrice)} (MRP ${formatInr(deal.mrp)})`,
    `⭐ ${deal.rating ? `${deal.rating}★ on Amazon.in` : 'Top Rated on Amazon.in'}`,
    ``,
    `👇 Grab live link on our Telegram @loot_era_deals or https://jaisrimalani-alt.github.io/loot-era-deals/`,
    ``,
    `Disclosure: Paid affiliate link. Prices change fast.`,
    `#indiadeals #amazonindia #lootdeals #stealdeal #budgetshopping #smartshopping #onlineshoppingindia #lootera`
  ].join('\n');

  return { ytTitle, pinnedComment, igCaption };
}

function buildCaptionBlock(deal, idx, fileBase) {
  const { ytTitle, pinnedComment, igCaption } = buildCaptionTexts(deal);

  return [
    `==================================================`,
    `ASSET #${idx + 1}: ${fileBase}.png`,
    `YouTube Shorts Title:`,
    ytTitle,
    ``,
    `YouTube Pinned Comment:`,
    pinnedComment,
    ``,
    `Instagram Reels / Facebook Reels Caption:`,
    igCaption,
    ``
  ].join('\n');
}

async function fetchAsDataUri(imageUrl) {
  if (!imageUrl) return '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(imageUrl, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    if (!res.ok) return '';
    const ct = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
    if (!ct.startsWith('image/')) return '';
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) return '';
    return `data:${ct};base64,${buf.toString('base64')}`;
  } catch (e) {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

async function generateReelsPack(countOrOpts = 3) {
  const opts = typeof countOrOpts === 'object' && countOrOpts !== null ? countOrOpts : { count: countOrOpts };
  const count = Math.max(1, Number(opts.count) || 3);
  const skipIds = Array.isArray(opts.skipIds) ? opts.skipIds : [];
  const stageSite = Boolean(opts.stageSite);

  const candidates = selectTopDealsForReels(50, skipIds);
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const existing of fs.readdirSync(OUT_DIR)) {
    if (existing.startsWith('reel-')) {
      fs.unlinkSync(path.join(OUT_DIR, existing));
    }
  }

  const chromeBin = findChromeBinary();
  const ffmpegAvailable = hasFfmpeg();
  const logoDataUri = fs.existsSync(ASSET_LOGO)
    ? `data:image/jpeg;base64,${fs.readFileSync(ASSET_LOGO).toString('base64')}`
    : '';

  const captionBlocks = [];
  const generated = [];

  for (const deal of candidates) {
    if (generated.length >= count) break;
    const inlineImg = await fetchAsDataUri(deal.imageUrl);
    if (!inlineImg) continue;

    const idx = generated.length;
    const cleanId = String(deal.id || `deal-${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    const fileBase = `reel-${idx + 1}-${cleanId}`;
    const htmlPath = path.join(OUT_DIR, `${fileBase}.html`);
    const pngPath = path.join(OUT_DIR, `${fileBase}.png`);
    const mp4Path = path.join(OUT_DIR, `${fileBase}.mp4`);

    fs.writeFileSync(htmlPath, buildPosterHtml({ ...deal, imageUrl: inlineImg }, logoDataUri), 'utf8');

    let pngCreated = false;
    if (chromeBin) {
      const chromeProfile = path.join(os.tmpdir(), 'lootera-chrome-headless');
      if (!fs.existsSync(chromeProfile)) fs.mkdirSync(chromeProfile, { recursive: true });
      execFileSync(chromeBin, [
        '--headless=new',
        '--no-sandbox',
        '--hide-scrollbars',
        '--run-all-compositor-stages-before-draw',
        '--force-device-scale-factor=1',
        '--virtual-time-budget=4500',
        `--user-data-dir=${chromeProfile}`,
        '--window-size=1080,1920',
        `--screenshot=${pngPath}`,
        pathToFileURL(htmlPath).href
      ], { stdio: 'pipe' });
      pngCreated = fs.existsSync(pngPath);
    }

    let mp4Created = false;
    if (pngCreated && ffmpegAvailable) {
      execFileSync('ffmpeg', [
        '-y',
        '-i', pngPath,
        '-f', 'lavfi',
        '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100',
        '-t', '7',
        '-vf', "zoompan=z='min(zoom+0.0008,1.10)':d=210:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1080x1920:fps=30,format=yuv420p",
        '-c:v', 'libx264',
        '-profile:v', 'high',
        '-level', '4.0',
        '-pix_fmt', 'yuv420p',
        '-g', '60',
        '-r', '30',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-ar', '44100',
        '-movflags', '+faststart',
        '-shortest',
        mp4Path
      ], { stdio: 'ignore' });
      mp4Created = fs.existsSync(mp4Path);
    }

    const captions = buildCaptionTexts(deal);
    captionBlocks.push(buildCaptionBlock(deal, idx, fileBase));
    generated.push({
      id: deal.id,
      title: deal.title,
      discountPct: deal.discountPct,
      deal,
      ...captions,
      htmlPath,
      pngPath: pngCreated ? pngPath : null,
      mp4Path: mp4Created ? mp4Path : null
    });
  }

  const captionsPath = path.join(OUT_DIR, 'captions.txt');
  fs.writeFileSync(captionsPath, captionBlocks.join('\n'), 'utf8');

  if (stageSite && generated[0]) {
    const mediaDir = path.join(ROOT_DIR, 'site', 'media');
    if (!fs.existsSync(mediaDir)) fs.mkdirSync(mediaDir, { recursive: true });
    if (generated[0].pngPath) fs.copyFileSync(generated[0].pngPath, path.join(mediaDir, 'reel-latest.png'));
    if (generated[0].mp4Path) fs.copyFileSync(generated[0].mp4Path, path.join(mediaDir, 'reel-latest.mp4'));
  }

  return {
    outDir: OUT_DIR,
    chromeFound: Boolean(chromeBin),
    ffmpegFound: ffmpegAvailable,
    captionsPath,
    items: generated
  };
}

if (require.main === module) {
  loadEnvFile();
  const countArg = process.argv.find(a => a.startsWith('--count='));
  const count = countArg ? Math.max(1, Number(countArg.split('=')[1]) || 3) : 3;
  const stageSite = process.argv.includes('--stage-site');
  generateReelsPack({ count, stageSite })
    .then(res => {
      console.log(`🎬 Generated ${res.items.length} vertical 1080x1920 deal promo assets in ${res.outDir}`);
      for (const item of res.items) {
        console.log(`   • [${item.discountPct}% OFF] ${item.mp4Path || item.pngPath || item.htmlPath}`);
      }
      console.log(`📝 Ready-to-paste titles & captions: ${res.captionsPath}`);
    })
    .catch(err => {
      console.error('❌ Reels generation error:', err.message);
      process.exit(1);
    });
}

module.exports = { generateReelsPack, selectTopDealsForReels, buildCaptionTexts };
