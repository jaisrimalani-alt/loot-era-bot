'use strict';

const fs = require('fs');
const path = require('path');

const ROOT_DIR = __dirname;
const FEED_FILE = path.join(ROOT_DIR, '.lootera-deals-feed.json');
const SITE_DIR = path.join(ROOT_DIR, 'site');
const ASSET_LOGO = path.join(ROOT_DIR, 'assets', 'logo.jpg');
const DEFAULT_BASE_URL = 'https://jaisrimalani-alt.github.io/loot-era-deals';
const DEFAULT_TG_URL = 'https://t.me/loot_era_deals';
const MAX_FEED_ITEMS = 80;

function loadEnvFile(envPath = path.join(ROOT_DIR, '.env')) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

function formatInr(num) {
  const n = Number(num);
  if (!Number.isFinite(n)) return '₹0';
  return '₹' + Math.round(n).toLocaleString('en-IN');
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function prettifySourceName(name) {
  const clean = String(name || 'Offer').trim();
  if (!clean) return 'Offer';
  if (clean.toLowerCase() === 'amazon.in') return 'Amazon.in';
  if (clean === clean.toUpperCase() && /[A-Z]/.test(clean)) {
    return clean
      .toLowerCase()
      .replace(/\b\w/g, ch => ch.toUpperCase());
  }
  return clean;
}

function safeHttpUrl(url) {
  try {
    let cleaned = String(url || '').trim();
    while (/&amp;/i.test(cleaned)) cleaned = cleaned.replace(/&amp;/gi, '&');
    const u = new URL(cleaned);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
  } catch (e) {}
  return '';
}

function cleanDescriptionText(text, maxLen = 125) {
  const spaced = String(text || '')
    .replace(/([.!?])([A-Za-z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
  if (spaced.length <= maxLen) return spaced;
  const sliced = spaced.slice(0, maxLen).replace(/\s+\S*$/, '');
  return (sliced || spaced.slice(0, maxLen)).trim() + '…';
}

function loadFeed() {
  try {
    if (fs.existsSync(FEED_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(FEED_FILE, 'utf8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {}
  return [];
}

function saveFeed(deals) {
  const trimmed = (Array.isArray(deals) ? deals : []).slice(0, MAX_FEED_ITEMS);
  fs.writeFileSync(FEED_FILE, JSON.stringify(trimmed, null, 2) + '\n', 'utf8');
  return trimmed;
}

function normalizeFeedDeal(raw) {
  if (!raw || !raw.id || !raw.title) return null;
  const dealPrice = Number(raw.dealPrice);
  const mrp = Number(raw.mrp);
  const discountPct = Number(raw.discountPct);
  const savings = Number(raw.savings);

  return {
    id: String(raw.id),
    type: raw.type || (String(raw.id).startsWith('amz:') ? 'amazon' : 'cuelinks'),
    source: prettifySourceName(raw.source || 'Amazon.in'),
    categoryName: String(raw.categoryName || 'Top Deals').trim(),
    title: String(raw.title).trim(),
    description: raw.description ? String(raw.description).trim() : '',
    dealPrice: Number.isFinite(dealPrice) && dealPrice > 0 ? Math.round(dealPrice) : null,
    mrp: Number.isFinite(mrp) && mrp > 0 ? Math.round(mrp) : null,
    savings: Number.isFinite(savings) && savings > 0 ? Math.round(savings) : null,
    discountPct: Number.isFinite(discountPct) && discountPct > 0 ? Math.round(discountPct) : null,
    rating: Number.isFinite(Number(raw.rating)) && Number(raw.rating) > 0 ? Number(raw.rating) : null,
    reviewCount: raw.reviewCount ? String(raw.reviewCount).replace(/[()]/g, '').trim() : '',
    couponCode: raw.couponCode ? String(raw.couponCode).trim() : '',
    validTill: raw.validTill ? String(raw.validTill).trim() : '',
    imageUrl: safeHttpUrl(raw.imageUrl),
    affiliateUrl: safeHttpUrl(raw.affiliateUrl),
    postedAt: raw.postedAt || new Date().toISOString()
  };
}

function upsertDealToFeed(rawDeal) {
  const item = normalizeFeedDeal(rawDeal);
  if (!item || !item.affiliateUrl) return loadFeed();
  const existing = loadFeed().filter(d => d && d.id !== item.id);
  const updated = [item, ...existing].slice(0, MAX_FEED_ITEMS);
  return saveFeed(updated);
}

function classifyFilterGroup(deal) {
  const cat = `${deal.categoryName || ''} ${deal.title || ''}`.toLowerCase();
  if (deal.type !== 'amazon') return 'brand';
  if (/electronic|computer|watch|smartphone|mobile|cable|audio|earbud|charger|gadget|camera|laptop/.test(cat)) {
    return 'tech';
  }
  return 'amazon';
}

function buildRssXml(deals, baseUrl, channelUrl, updatedIso) {
  const top30 = deals.slice(0, 30);
  const selfUrl = `${baseUrl}/rss.xml`;
  const logoUrl = `${baseUrl}/logo.jpg`;

  const itemsXml = top30.map(d => {
    const pubDate = new Date(d.postedAt || updatedIso).toUTCString();
    const imgUrl = d.imageUrl || logoUrl;
    const prefix = d.discountPct ? `${d.discountPct}% OFF — ` : '';
    const headline = `${prefix}${d.title}`.slice(0, 140);
    const priceText = d.dealPrice && d.mrp
      ? `Deal Price: ${formatInr(d.dealPrice)} (MRP ${formatInr(d.mrp)}, Save ${formatInr(d.savings || (d.mrp - d.dealPrice))}).`
      : (d.description || 'Verified Indian store offer.');
    const codeText = d.couponCode ? ` Coupon: ${d.couponCode}.` : '';
    const descHtml = `<p><strong>${escapeHtml(d.source)}</strong> | ${escapeHtml(d.categoryName)}</p><p>${escapeHtml(priceText)}${escapeHtml(codeText)}</p><p><a href="${escapeHtml(d.affiliateUrl)}">Grab Deal</a> | <a href="${escapeHtml(channelUrl)}">More live drops on @loot_era_deals</a></p><p><em>Affiliate disclosure: We may earn from qualifying purchases.</em></p>`;

    const safeId = encodeURIComponent(String(d.id || 'deal').replace(/[^a-zA-Z0-9_-]/g, '-'));
    const claimedDealUrl = `${baseUrl}/?deal=${safeId}#deal-${safeId}`;

    return `    <item>
      <title>${escapeXml(headline)}</title>
      <link>${escapeXml(claimedDealUrl)}</link>
      <guid isPermaLink="false">${escapeXml(d.id)}-${escapeXml(d.postedAt || '')}</guid>
      <pubDate>${escapeXml(pubDate)}</pubDate>
      <category>${escapeXml(d.categoryName || d.source)}</category>
      <description><![CDATA[${descHtml}]]></description>
      <enclosure url="${escapeXml(imgUrl)}" type="image/jpeg" />
      <media:content url="${escapeXml(imgUrl)}" medium="image" />
    </item>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>Loot-era — Verified Indian Price Drops &amp; Brand Offers</title>
    <link>${escapeXml(baseUrl)}/</link>
    <atom:link href="${escapeXml(selfUrl)}" rel="self" type="application/rss+xml" />
    <description>24x7 automated Indian loot deals from Amazon.in and top D2C Indian brands. Follow @loot_era_deals on Telegram.</description>
    <language>en-IN</language>
    <lastBuildDate>${escapeXml(new Date(updatedIso).toUTCString())}</lastBuildDate>
    <image>
      <url>${escapeXml(logoUrl)}</url>
      <title>Loot-era Deals</title>
      <link>${escapeXml(baseUrl)}/</link>
    </image>
${itemsXml}
  </channel>
</rss>
`;
}

function buildSitemapXml(baseUrl, updatedIso) {
  const lastmod = String(updatedIso).slice(0, 10);
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${escapeXml(baseUrl)}/</loc>
    <lastmod>${escapeXml(lastmod)}</lastmod>
    <changefreq>hourly</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${escapeXml(baseUrl)}/rss.xml</loc>
    <lastmod>${escapeXml(lastmod)}</lastmod>
    <changefreq>hourly</changefreq>
    <priority>0.6</priority>
  </url>
</urlset>
`;
}

function renderCardHtml(deal) {
  const isAmz = deal.type === 'amazon';
  const group = classifyFilterGroup(deal);
  const disc = deal.discountPct || 0;
  const badgeText = disc >= 70 ? `🚨 ${disc}% OFF` : disc > 0 ? `🔥 ${disc}% OFF` : `🏷️ BRAND OFFER`;
  const badgeClass = disc >= 70 ? 'badge-mega' : disc > 0 ? 'badge-drop' : 'badge-brand';

  const mediaHtml = deal.imageUrl
    ? `<div class="card-media"><img src="${escapeHtml(deal.imageUrl)}" alt="${escapeHtml(deal.title)}" loading="lazy" referrerpolicy="no-referrer" /></div>`
    : `<div class="card-media card-media-brand"><div class="brand-emblem">${escapeHtml(deal.source)}</div><span>Verified Store Offer</span></div>`;

  let pricingHtml = '';
  if (deal.dealPrice && deal.mrp) {
    const saved = deal.savings || Math.max(0, deal.mrp - deal.dealPrice);
    pricingHtml = `
      <div class="price-row">
        <span class="deal-price">${escapeHtml(formatInr(deal.dealPrice))}</span>
        <span class="mrp-price">${escapeHtml(formatInr(deal.mrp))}</span>
        ${saved > 0 ? `<span class="save-pill">Save ${escapeHtml(formatInr(saved))}</span>` : ''}
      </div>`;
  } else if (deal.couponCode) {
    pricingHtml = `
      <div class="coupon-row">
        <span class="coupon-label">Code:</span>
        <button type="button" class="copy-code-btn" data-code="${escapeHtml(deal.couponCode)}">${escapeHtml(deal.couponCode)} 📋</button>
      </div>`;
  } else {
    pricingHtml = `<div class="offer-subtext">${escapeHtml(cleanDescriptionText(deal.description || 'Verified discount offer open for Indian shoppers.', 120))}</div>`;
  }

  const metaBits = [];
  if (deal.rating) {
    metaBits.push(`⭐ ${deal.rating.toFixed(1)}★${deal.reviewCount ? ` (${deal.reviewCount})` : ''}`);
  }
  if (deal.validTill) {
    metaBits.push(`⏳ Till ${deal.validTill}`);
  }
  const ctaLabel = isAmz ? 'Grab Deal on Amazon.in →' : `Claim on ${deal.source} →`;
  const searchHaystack = `${deal.title} ${deal.source} ${deal.categoryName} ${deal.couponCode || ''}`.toLowerCase();
  const waShareText = [
    disc > 0 ? `🔥 ${disc}% OFF: ${deal.title}` : `🏷️ ${deal.source}: ${deal.title}`,
    deal.dealPrice && deal.mrp ? `Deal: ${formatInr(deal.dealPrice)} (MRP ${formatInr(deal.mrp)})` : '',
    deal.affiliateUrl,
    'More live drops: https://t.me/loot_era_deals'
  ].filter(Boolean).join('\n');
  const waHref = `https://wa.me/?text=${encodeURIComponent(waShareText)}`;

  return `
    <article class="deal-card" data-group="${escapeHtml(group)}" data-discount="${disc}" data-search="${escapeHtml(searchHaystack)}">
      <div class="card-badges">
        <span class="badge ${badgeClass}">${escapeHtml(badgeText)}</span>
        <span class="source-pill">${escapeHtml(deal.source)}</span>
      </div>
      <a class="card-media-link" href="${escapeHtml(deal.affiliateUrl)}" target="_blank" rel="sponsored noopener noreferrer">
        ${mediaHtml}
      </a>
      <div class="card-body">
        <div class="cat-row">
          <span class="cat-tag">${escapeHtml(deal.categoryName)}</span>
          <time class="time-tag" datetime="${escapeHtml(deal.postedAt)}">${escapeHtml(String(deal.postedAt).slice(0, 10))}</time>
        </div>
        <h2 class="deal-title">
          <a href="${escapeHtml(deal.affiliateUrl)}" target="_blank" rel="sponsored noopener noreferrer">${escapeHtml(deal.title)}</a>
        </h2>
        ${pricingHtml}
        ${metaBits.length ? `<div class="meta-line">${escapeHtml(metaBits.join('  •  '))}</div>` : ''}
        <div class="card-actions">
          <a class="cta-btn" href="${escapeHtml(deal.affiliateUrl)}" target="_blank" rel="sponsored noopener noreferrer">${escapeHtml(ctaLabel)}</a>
          <a class="wa-btn" href="${escapeHtml(waHref)}" target="_blank" rel="noopener noreferrer" title="Share on WhatsApp">📲</a>
        </div>
      </div>
    </article>`;
}

function buildIndexHtml(deals, baseUrl, channelUrl, updatedIso) {
  const bestDiscount = deals.reduce((max, d) => Math.max(max, Number(d.discountPct) || 0), 0);
  const logoUrl = `${baseUrl}/logo.jpg`;
  const gscVerification = String(process.env.GSC_SITE_VERIFICATION || 'TCyhPs6LyEGt_MNRZGUr1jXXjcToarafrsC6hjjUe2s').trim();
  const cardsHtml = deals.length
    ? deals.map(renderCardHtml).join('\n')
    : '<p class="empty-msg">Live deals are updating shortly — join <a href="https://t.me/loot_era_deals">@loot_era_deals</a> for instant drops.</p>';

  const structuredData = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: 'Loot-era Verified Indian Deals & Price Drops',
    url: `${baseUrl}/`,
    numberOfItems: Math.min(deals.length, 20),
    itemListElement: deals.slice(0, 20).map((d, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: d.title,
      url: d.affiliateUrl
    }))
  };

  return `<!DOCTYPE html>
<html lang="en-IN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  ${gscVerification ? `<meta name="google-site-verification" content="${escapeHtml(gscVerification)}" />` : ''}
  <meta name="p:domain_verify" content="059b8b1bfcbfa14cfc109ca8edea72e4" />
  <title>Loot-era Deals — Verified Indian Amazon.in Price Drops &amp; Brand Offers</title>
  <meta name="description" content="Live 24x7 Indian loot deals tracker: up to ${bestDiscount || 90}% OFF on Amazon.in bestsellers, electronics price drops &amp; D2C brand coupons. Join @loot_era_deals on Telegram." />
  <link rel="canonical" href="${escapeHtml(baseUrl)}/" />
  <link rel="alternate" type="application/rss+xml" title="Loot-era Deals RSS Feed" href="${escapeHtml(baseUrl)}/rss.xml" />
  <link rel="icon" type="image/jpeg" href="./logo.jpg" />
  <meta property="og:type" content="website" />
  <meta property="og:title" content="Loot-era Deals — Verified Indian Price Drops (Up to ${bestDiscount || 90}% OFF)" />
  <meta property="og:description" content="Auto-verified Amazon.in price drops &amp; Indian store offers updated every 15 minutes." />
  <meta property="og:url" content="${escapeHtml(baseUrl)}/" />
  <meta property="og:image" content="${escapeHtml(logoUrl)}" />
  <meta name="twitter:card" content="summary_large_image" />
  <script type="application/ld+json">${JSON.stringify(structuredData).replace(/</g, '\\u003c')}</script>
  <style>
    :root {
      --bg: #070d1d;
      --surface: #0f172a;
      --surface-2: #16203a;
      --border: rgba(255, 255, 255, 0.09);
      --gold: #f5b700;
      --gold-soft: rgba(245, 183, 0, 0.14);
      --emerald: #10b981;
      --red: #ef4444;
      --text: #f8fafc;
      --muted: #94a3b8;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      background: radial-gradient(circle at top center, #142247 0%, var(--bg) 52%);
      color: var(--text);
      line-height: 1.5;
    }
    a { color: inherit; text-decoration: none; }
    .wrap { max-width: 1180px; margin: 0 auto; padding: 0 18px; }
    .topbar {
      position: sticky;
      top: 0;
      z-index: 40;
      backdrop-filter: blur(12px);
      background: rgba(7, 13, 29, 0.88);
      border-bottom: 1px solid var(--border);
    }
    .topbar-inner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding: 12px 0;
      flex-wrap: wrap;
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .brand img {
      width: 44px;
      height: 44px;
      border-radius: 12px;
      object-fit: cover;
      border: 1.5px solid rgba(245, 183, 0, 0.45);
    }
    .brand-name { font-size: 1.15rem; font-weight: 800; letter-spacing: -0.02em; }
    .brand-sub { font-size: 0.78rem; color: var(--muted); }
    .top-actions { display: flex; align-items: center; gap: 10px; }
    .btn-tg {
      background: linear-gradient(135deg, #f5b700, #ff8c00);
      color: #0b132b;
      font-weight: 800;
      font-size: 0.9rem;
      padding: 10px 16px;
      border-radius: 10px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      box-shadow: 0 6px 20px rgba(245, 183, 0, 0.25);
    }
    .btn-rss {
      border: 1px solid var(--border);
      background: var(--surface-2);
      color: var(--text);
      font-weight: 600;
      font-size: 0.85rem;
      padding: 10px 13px;
      border-radius: 10px;
    }
    .hero { padding: 28px 0 18px; }
    .hero-card {
      background: linear-gradient(135deg, rgba(22, 32, 58, 0.95), rgba(15, 23, 42, 0.95));
      border: 1px solid rgba(245, 183, 0, 0.22);
      border-radius: 18px;
      padding: 24px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 20px;
      flex-wrap: wrap;
    }
    .live-pill {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      background: rgba(16, 185, 129, 0.14);
      color: #34d399;
      border: 1px solid rgba(16, 185, 129, 0.35);
      font-size: 0.78rem;
      font-weight: 700;
      padding: 4px 10px;
      border-radius: 999px;
      margin-bottom: 10px;
    }
    .hero h1 {
      margin: 0 0 8px;
      font-size: clamp(1.5rem, 3vw, 2.15rem);
      line-height: 1.2;
      letter-spacing: -0.02em;
    }
    .hero p { margin: 0; color: var(--muted); max-width: 650px; font-size: 0.96rem; }
    .stats { display: flex; gap: 12px; flex-wrap: wrap; }
    .stat-box {
      background: rgba(7, 13, 29, 0.65);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 12px 16px;
      min-width: 118px;
      text-align: center;
    }
    .stat-val { font-size: 1.3rem; font-weight: 800; color: var(--gold); }
    .stat-lbl { font-size: 0.74rem; color: var(--muted); }
    .controls {
      display: flex;
      gap: 12px;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      margin: 18px 0 22px;
    }
    .tabs { display: flex; gap: 8px; flex-wrap: wrap; }
    .tab-btn {
      background: var(--surface);
      color: var(--muted);
      border: 1px solid var(--border);
      border-radius: 999px;
      padding: 8px 14px;
      font-size: 0.85rem;
      font-weight: 600;
      cursor: pointer;
    }
    .tab-btn.active {
      background: var(--gold);
      color: #0b132b;
      border-color: var(--gold);
      font-weight: 800;
    }
    .search-input {
      background: var(--surface);
      border: 1px solid var(--border);
      color: var(--text);
      border-radius: 10px;
      padding: 10px 14px;
      min-width: 240px;
      font-size: 0.9rem;
      outline: none;
    }
    .search-input:focus { border-color: var(--gold); }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(285px, 1fr));
      gap: 18px;
      padding-bottom: 36px;
    }
    .deal-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 16px;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      position: relative;
      transition: transform 0.16s ease, border-color 0.16s ease;
    }
    .deal-card:hover {
      transform: translateY(-2px);
      border-color: rgba(245, 183, 0, 0.45);
    }
    .card-badges {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 12px 12px 0;
      gap: 8px;
    }
    .badge {
      font-size: 0.76rem;
      font-weight: 800;
      padding: 4px 10px;
      border-radius: 999px;
    }
    .badge-mega { background: rgba(239, 68, 68, 0.18); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.4); }
    .badge-drop { background: rgba(16, 185, 129, 0.16); color: #6ee7b7; border: 1px solid rgba(16, 185, 129, 0.35); }
    .badge-brand { background: var(--gold-soft); color: var(--gold); border: 1px solid rgba(245, 183, 0, 0.35); }
    .source-pill { font-size: 0.75rem; color: var(--muted); font-weight: 600; }
    .card-media {
      margin: 10px 12px 0;
      height: 185px;
      background: #ffffff;
      border-radius: 12px;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 12px;
      overflow: hidden;
    }
    .card-media img { max-width: 100%; max-height: 100%; object-fit: contain; }
    .card-media-brand {
      background: linear-gradient(135deg, #162344, #0d152b);
      border: 1px dashed rgba(245, 183, 0, 0.35);
      flex-direction: column;
      gap: 6px;
      text-align: center;
    }
    .brand-emblem { font-size: 1.5rem; font-weight: 900; color: var(--gold); }
    .card-media-brand span { font-size: 0.8rem; color: var(--muted); }
    .card-body { padding: 14px; display: flex; flex-direction: column; flex: 1; gap: 9px; }
    .cat-row { display: flex; justify-content: space-between; font-size: 0.75rem; color: var(--muted); }
    .deal-title {
      margin: 0;
      font-size: 0.98rem;
      font-weight: 700;
      line-height: 1.38;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .price-row { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; margin-top: 2px; }
    .deal-price { font-size: 1.4rem; font-weight: 900; color: #fff; }
    .mrp-price { font-size: 0.9rem; color: var(--muted); text-decoration: line-through; }
    .save-pill {
      margin-left: auto;
      background: rgba(16, 185, 129, 0.15);
      color: #34d399;
      font-size: 0.74rem;
      font-weight: 700;
      padding: 3px 8px;
      border-radius: 6px;
    }
    .offer-subtext { font-size: 0.84rem; color: #cbd5e1; }
    .coupon-row { display: flex; align-items: center; gap: 8px; }
    .coupon-label { font-size: 0.8rem; color: var(--muted); }
    .copy-code-btn {
      background: var(--gold-soft);
      color: var(--gold);
      border: 1px dashed rgba(245, 183, 0, 0.55);
      border-radius: 8px;
      padding: 5px 10px;
      font-weight: 800;
      cursor: pointer;
      font-size: 0.84rem;
    }
    .meta-line { font-size: 0.8rem; color: var(--muted); }
    .card-actions {
      margin-top: auto;
      display: flex;
      gap: 8px;
      align-items: stretch;
    }
    .cta-btn {
      flex: 1;
      text-align: center;
      background: var(--surface-2);
      border: 1px solid rgba(245, 183, 0, 0.35);
      color: var(--gold);
      font-weight: 800;
      font-size: 0.88rem;
      padding: 11px 12px;
      border-radius: 10px;
    }
    .cta-btn:hover { background: var(--gold); color: #0b132b; }
    .wa-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 0 13px;
      border-radius: 10px;
      background: rgba(16, 185, 129, 0.14);
      border: 1px solid rgba(16, 185, 129, 0.4);
      font-size: 1rem;
    }
    .wa-btn:hover { background: rgba(16, 185, 129, 0.28); }
    footer {
      border-top: 1px solid var(--border);
      padding: 26px 0 42px;
      color: var(--muted);
      font-size: 0.82rem;
    }
    .footer-inner { display: flex; flex-direction: column; gap: 8px; }
    .hidden { display: none !important; }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="wrap topbar-inner">
      <a class="brand" href="./">
        <img src="./logo.jpg" alt="Loot-era logo" />
        <div>
          <div class="brand-name">Loot-era Deals</div>
          <div class="brand-sub">Verified Indian Price Drops • @loot_era_deals</div>
        </div>
      </a>
      <div class="top-actions">
        <a class="btn-rss" href="./whatsapp.html">📲 WhatsApp Share</a>
        <a class="btn-rss" href="./rss.xml">RSS Feed</a>
        <a class="btn-tg" href="${escapeHtml(channelUrl)}" target="_blank" rel="noopener">⚡ Join Telegram Channel</a>
      </div>
    </div>
  </header>

  <main class="wrap">
    <section class="hero">
      <div class="hero-card">
        <div>
          <div class="live-pill">● Live Tracker • Refreshed Every 15 Minutes</div>
          <h1>India’s Auto-Verified Loot Deals &amp; Price Drops</h1>
          <p>Real-time Amazon.in price crashes and verified Indian brand offers — checked automatically against real MRP before posting. Get instant alerts in Telegram before deals sell out.</p>
        </div>
        <div class="stats">
          <div class="stat-box">
            <div class="stat-val">${deals.length}</div>
            <div class="stat-lbl">Tracked Deals</div>
          </div>
          <div class="stat-box">
            <div class="stat-val">${bestDiscount || 90}%</div>
            <div class="stat-lbl">Top Discount</div>
          </div>
          <div class="stat-box">
            <div class="stat-val">24×7</div>
            <div class="stat-lbl">Zero-Spam Alerts</div>
          </div>
        </div>
      </div>
    </section>

    <section class="controls">
      <div class="tabs" id="filterTabs">
        <button class="tab-btn active" data-filter="all">All Deals</button>
        <button class="tab-btn" data-filter="mega">🚨 70%+ Mega Loot</button>
        <button class="tab-btn" data-filter="tech">⚡ Tech &amp; Watches</button>
        <button class="tab-btn" data-filter="amazon">🛒 All Amazon.in</button>
        <button class="tab-btn" data-filter="brand">🏷️ Brand Coupons</button>
      </div>
      <input class="search-input" id="searchInput" type="search" placeholder="Search brands, phones, watches..." aria-label="Search deals" />
    </section>

    <section class="grid" id="dealsGrid">
${cardsHtml}
    </section>
  </main>

  <footer>
    <div class="wrap footer-inner">
      <div><strong>Disclosure:</strong> As an Amazon Associate, Loot-era (<code>@loot_era_deals</code>) earns from qualifying purchases. Brand offers are powered by verified Indian affiliate networks. Product prices and availability are accurate as of the post timestamp and may change rapidly.</div>
      <div>Last updated: <time datetime="${escapeHtml(updatedIso)}">${escapeHtml(new Date(updatedIso).toUTCString())}</time> • <a href="${escapeHtml(channelUrl)}" target="_blank" rel="noopener" style="color:var(--gold);text-decoration:underline;">Join @loot_era_deals on Telegram</a> • <a href="./rss.xml" style="color:var(--gold);text-decoration:underline;">RSS</a> • <a href="./deals.json" style="color:var(--gold);text-decoration:underline;">JSON</a></div>
    </div>
  </footer>

  <script>
    (function () {
      var activeFilter = 'all';
      var query = '';
      var cards = Array.prototype.slice.call(document.querySelectorAll('.deal-card'));
      var tabs = Array.prototype.slice.call(document.querySelectorAll('.tab-btn'));
      var search = document.getElementById('searchInput');

      function applyFilters() {
        cards.forEach(function (card) {
          var group = card.getAttribute('data-group');
          var disc = Number(card.getAttribute('data-discount') || '0');
          var hay = card.getAttribute('data-search') || '';
          var matchTab =
            activeFilter === 'all' ||
            (activeFilter === 'mega' && disc >= 70) ||
            (activeFilter === 'amazon' && group !== 'brand') ||
            (activeFilter === group);
          var matchSearch = !query || hay.indexOf(query) !== -1;
          card.classList.toggle('hidden', !(matchTab && matchSearch));
        });
      }

      tabs.forEach(function (btn) {
        btn.addEventListener('click', function () {
          tabs.forEach(function (b) { b.classList.remove('active'); });
          btn.classList.add('active');
          activeFilter = btn.getAttribute('data-filter');
          applyFilters();
        });
      });

      if (search) {
        search.addEventListener('input', function () {
          query = search.value.trim().toLowerCase();
          applyFilters();
        });
      }

      document.querySelectorAll('.copy-code-btn').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var code = btn.getAttribute('data-code') || '';
          if (navigator.clipboard && code) {
            navigator.clipboard.writeText(code).then(function () {
              btn.textContent = code + ' ✅ Copied!';
              setTimeout(function () { btn.textContent = code + ' 📋'; }, 1800);
            });
          }
        });
      });
    })();
  </script>
</body>
</html>
`;
}

function buildWhatsAppQueueHtml(deals, updatedIso) {
  const top15 = deals.slice(0, 15);
  const rows = top15.map(d => {
    const disc = Number(d.discountPct || 0);
    const header = disc >= 70
      ? `🚨 *${disc}% OFF MEGA LOOT*`
      : disc > 0
        ? `🔥 *${disc}% OFF PRICE DROP*`
        : `🏷️ *${d.source.toUpperCase()} OFFER*`;
    const price = d.dealPrice && d.mrp ? `\n💰 *Deal:* ${formatInr(d.dealPrice)} (~${formatInr(d.mrp)}~)` : (d.couponCode ? `\n🎟️ *Code:* ${d.couponCode}` : '');
    const msg = `${header}\n*${d.title}*${price}\n👉 ${d.affiliateUrl}\n⚡ More drops: https://t.me/loot_era_deals\n_Affiliate link — prices change fast._`;
    const waHref = `https://wa.me/?text=${encodeURIComponent(msg)}`;
    return `
      <div class="wa-item">
        <div class="wa-meta">${escapeHtml(d.source)} • ${escapeHtml(d.categoryName)} ${disc ? `• ${disc}% OFF` : ''}</div>
        <pre class="wa-pre">${escapeHtml(msg)}</pre>
        <div class="wa-actions">
          <button type="button" class="copy-wa-btn" data-text="${escapeHtml(msg)}">📋 Copy for WhatsApp Channel</button>
          <a class="open-wa-btn" href="${escapeHtml(waHref)}" target="_blank" rel="noopener">📲 Open in WhatsApp</a>
        </div>
      </div>`;
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="en-IN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Loot-era — WhatsApp Channel Broadcast Queue</title>
  <meta name="robots" content="noindex,nofollow" />
  <style>
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:#070d1d; color:#f8fafc; padding:18px; }
    .wrap { max-width:760px; margin:0 auto; }
    h1 { font-size:1.35rem; margin:0 0 6px; color:#f5b700; }
    p { color:#94a3b8; font-size:0.9rem; margin:0 0 18px; }
    a.back { color:#93c5fd; font-size:0.86rem; display:inline-block; margin-bottom:14px; }
    .wa-item { background:#0f172a; border:1px solid rgba(255,255,255,0.1); border-radius:14px; padding:14px; margin-bottom:14px; }
    .wa-meta { font-size:0.78rem; color:#94a3b8; margin-bottom:8px; }
    .wa-pre { white-space:pre-wrap; word-break:break-word; font-family:inherit; background:#070d1d; padding:12px; border-radius:10px; border:1px solid rgba(255,255,255,0.08); margin:0 0 10px; font-size:0.88rem; line-height:1.45; }
    .wa-actions { display:flex; gap:10px; flex-wrap:wrap; }
    .copy-wa-btn, .open-wa-btn { border:0; border-radius:10px; padding:10px 14px; font-weight:700; font-size:0.85rem; cursor:pointer; text-decoration:none; }
    .copy-wa-btn { background:#f5b700; color:#0b132b; }
    .open-wa-btn { background:#10b981; color:#062319; }
  </style>
</head>
<body>
  <div class="wrap">
    <a class="back" href="./">← Back to Live Deals Site</a>
    <h1>📲 WhatsApp Channel 1-Tap Broadcast Queue</h1>
    <p>Updated ${escapeHtml(new Date(updatedIso).toUTCString())}. Tap Copy and paste into your WhatsApp Channel, or tap Open in WhatsApp on mobile.</p>
    ${rows}
  </div>
  <script>
    document.querySelectorAll('.copy-wa-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var txt = btn.getAttribute('data-text') || '';
        if (navigator.clipboard && txt) {
          navigator.clipboard.writeText(txt).then(function () {
            btn.textContent = '✅ Copied!';
            setTimeout(function () { btn.textContent = '📋 Copy for WhatsApp Channel'; }, 1600);
          });
        }
      });
    });
  </script>
</body>
</html>
`;
}

function buildSite(options = {}) {
  const baseUrl = String(options.baseUrl || process.env.SITE_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const channelUrl = String(options.channelUrl || DEFAULT_TG_URL);
  const updatedIso = new Date().toISOString();
  const rawDeals = loadFeed();
  const deals = rawDeals.map(normalizeFeedDeal).filter(Boolean);

  if (!fs.existsSync(SITE_DIR)) fs.mkdirSync(SITE_DIR, { recursive: true });
  fs.writeFileSync(path.join(SITE_DIR, '.nojekyll'), '', 'utf8');

  if (fs.existsSync(ASSET_LOGO)) {
    fs.copyFileSync(ASSET_LOGO, path.join(SITE_DIR, 'logo.jpg'));
  }

  fs.writeFileSync(path.join(SITE_DIR, 'deals.json'), JSON.stringify({ updatedAt: updatedIso, count: deals.length, deals }, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(SITE_DIR, 'rss.xml'), buildRssXml(deals, baseUrl, channelUrl, updatedIso), 'utf8');
  fs.writeFileSync(path.join(SITE_DIR, 'sitemap.xml'), buildSitemapXml(baseUrl, updatedIso), 'utf8');
  fs.writeFileSync(path.join(SITE_DIR, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${baseUrl}/sitemap.xml\n`, 'utf8');
  fs.writeFileSync(path.join(SITE_DIR, 'index.html'), buildIndexHtml(deals, baseUrl, channelUrl, updatedIso), 'utf8');
  fs.writeFileSync(path.join(SITE_DIR, 'whatsapp.html'), buildWhatsAppQueueHtml(deals, updatedIso), 'utf8');

  return { siteDir: SITE_DIR, dealCount: deals.length, baseUrl };
}

if (require.main === module) {
  loadEnvFile();
  const res = buildSite();
  console.log(`🌐 Built SEO site (${res.dealCount} deals) in ${res.siteDir}`);
}

module.exports = {
  ROOT_DIR,
  FEED_FILE,
  SITE_DIR,
  DEFAULT_BASE_URL,
  loadEnvFile,
  formatInr,
  escapeHtml,
  escapeXml,
  prettifySourceName,
  loadFeed,
  saveFeed,
  upsertDealToFeed,
  buildSite
};
