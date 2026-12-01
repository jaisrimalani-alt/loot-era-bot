/**
 * Loot-era ⚡ Verified Indian Deals Engine (@loot_era_deals)
 * Zero-dependency Node.js v20+ runner (synced with indian-loot-deals-n8n-workflow.json)
 *
 * Sources:
 *   1. Amazon.in Verified Price Drops (Bestsellers & Movers across Indian categories, >=35% OFF, with Photo, MRP, Deal Price & Rating)
 *   2. Cuelinks API v3 Indian Retail Offers (filtered strictly to open/approved, India-only, social-media-allowed brands)
 *
 * Usage:
 *   node run-lootera-now.js          -> Posts up to 2 verified deals immediately
 *   node run-lootera-now.js --daemon -> Runs automatically every 15 minutes
 */

const fs = require('fs');
const path = require('path');

// Load local .env automatically (without external dotenv dependency)
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
    }
  }
}

const AMAZON_ASSOCIATE_TAG = process.env.AMAZON_ASSOCIATE_TAG || 'looteradea0b5-21';
const CUELINKS_CID = process.env.CUELINKS_CID || '335927';
const CUELINKS_API_KEY = process.env.CUELINKS_API_KEY || '';
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHANNEL = process.env.TELEGRAM_CHANNEL || '@loot_era_deals';
const STATE_FILE = path.join(__dirname, '.lootera-posted-deals.json');
const MAX_DEALS_PER_RUN = 2;

if (!TELEGRAM_BOT_TOKEN) {
  console.error('❌ Missing TELEGRAM_BOT_TOKEN in .env or environment.');
  process.exit(1);
}

const AMAZON_CATEGORY_URLS = [
  { name: 'Electronics', dept: 'electronics', url: 'https://www.amazon.in/gp/bestsellers/electronics' },
  { name: 'Computers & Accessories', dept: 'computers', url: 'https://www.amazon.in/gp/bestsellers/computers' },
  { name: 'Home & Kitchen', dept: 'kitchen', url: 'https://www.amazon.in/gp/bestsellers/kitchen' },
  { name: 'Beauty & Grooming', dept: 'beauty', url: 'https://www.amazon.in/gp/bestsellers/beauty' },
  { name: 'Watches', dept: 'watches', url: 'https://www.amazon.in/gp/bestsellers/watches' },
  { name: 'Shoes & Bags', dept: 'shoes', url: 'https://www.amazon.in/gp/bestsellers/shoes' },
  { name: 'Home Improvement', dept: 'home-improvement', url: 'https://www.amazon.in/gp/bestsellers/home-improvement' },
  { name: 'Health & Personal Care', dept: 'hpc', url: 'https://www.amazon.in/gp/bestsellers/hpc' }
];

const USER_AGENTS = [
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'
];

const { upsertDealToFeed, buildSite } = require('./build-site');
const { crossPostDeal } = require('./cross-post');

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      if (Array.isArray(parsed)) {
        return { postedIds: parsed, categoryIndex: 0, recentCuelinksBrands: [], postedSocialIds: [], postedReelIds: [], lastIgFeedAt: null };
      }
      return {
        postedIds: Array.isArray(parsed.postedIds) ? parsed.postedIds : [],
        categoryIndex: Number.isInteger(parsed.categoryIndex) ? parsed.categoryIndex : 0,
        recentCuelinksBrands: Array.isArray(parsed.recentCuelinksBrands) ? parsed.recentCuelinksBrands : [],
        postedSocialIds: Array.isArray(parsed.postedSocialIds) ? parsed.postedSocialIds : [],
        postedReelIds: Array.isArray(parsed.postedReelIds) ? parsed.postedReelIds : [],
        lastIgFeedAt: parsed.lastIgFeedAt || null
      };
    }
  } catch (e) {}
  return { postedIds: [], categoryIndex: 0, recentCuelinksBrands: [], postedSocialIds: [], postedReelIds: [], lastIgFeedAt: null };
}

function saveState(state) {
  const payload = {
    postedIds: state.postedIds.slice(-600),
    categoryIndex: state.categoryIndex,
    recentCuelinksBrands: (state.recentCuelinksBrands || []).slice(-6),
    postedSocialIds: (state.postedSocialIds || []).slice(-300),
    postedReelIds: (state.postedReelIds || []).slice(-60),
    lastIgFeedAt: state.lastIgFeedAt || null
  };
  fs.writeFileSync(STATE_FILE, JSON.stringify(payload, null, 2), 'utf8');
}

function escapeHtml(str) {
  return (str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodeHtml(str) {
  return (str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#8377;/g, '₹')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseInrNumber(str) {
  if (!str) return 0;
  const cleaned = str.replace(/[^\d.]/g, '');
  const val = parseFloat(cleaned);
  return Number.isFinite(val) ? Math.round(val) : 0;
}

function formatInr(num) {
  return `₹${Number(num).toLocaleString('en-IN')}`;
}

function isAmazonCaptcha(html) {
  return /Type the characters you see|Enter the characters you see|validateCaptcha/i.test(html);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function mergeCookies(res, cookieMap) {
  const setCookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
  for (const raw of setCookies) {
    const pair = String(raw || '').split(';')[0];
    const eq = pair.indexOf('=');
    if (eq > 0) {
      cookieMap.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }
}

function buildAmazonHeaders(userAgent, cookieMap, referer = 'https://www.amazon.in/') {
  const headers = {
    'User-Agent': userAgent,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'en-IN,en;q=0.9',
    'Referer': referer,
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'same-origin'
  };
  if (cookieMap.size > 0) {
    headers['Cookie'] = [...cookieMap.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  return headers;
}

function buildAmazonDealObject({ asin, categoryName, title, dealPrice, mrp, discountPct, rating, reviewCount, imageUrl }) {
  if (!title || title.length < 6) return { deal: null, reason: 'no_title' };
  if (dealPrice <= 0 || mrp <= dealPrice) return { deal: null, reason: 'no_mrp' };

  const computedPct = Math.round(((mrp - dealPrice) / mrp) * 100);
  const pct = discountPct > 0 ? discountPct : computedPct;

  // Enforce strict deal threshold so only genuine big discounts are posted
  const minDiscount = dealPrice >= 5000 ? 25 : 40;
  if (pct < minDiscount || pct > 95) return { deal: null, reason: 'low_discount' };

  return {
    deal: {
      id: `amz:${asin}`,
      source: 'Amazon.in',
      categoryName,
      asin,
      title: title.length > 140 ? `${title.slice(0, 137)}...` : title,
      dealPrice,
      mrp,
      discountPct: pct,
      savings: mrp - dealPrice,
      rating: rating ? rating.replace(' out of 5 stars', '★') : '',
      reviewCount: (reviewCount || '').replace(/^\((.*)\)$/, '$1').trim(),
      imageUrl: imageUrl || null,
      affiliateUrl: `https://www.amazon.in/dp/${asin}?tag=${AMAZON_ASSOCIATE_TAG}`
    },
    reason: 'matched'
  };
}

function extractHighestSrcsetUrl(block) {
  const srcset = block.match(/class="s-image"[^>]*srcset="([^"]+)"/i)?.[1] || '';
  const urls = srcset
    .split(',')
    .map(part => part.trim().split(/\s+/)[0])
    .filter(url => url.startsWith('https://'));
  if (urls.length > 0) return urls[urls.length - 1];
  return block.match(/class="s-image"[^>]*src="(https:[^"]+)"/i)?.[1] || null;
}

function parseAmazonSearchDeal(html, categoryName, postedIds) {
  const cardHeaders = [...html.matchAll(/data-asin="([A-Z0-9]{10})"[^>]{0,120}data-index="(\d+)"/g)];
  const reasons = {};
  const candidates = [];

  for (let i = 0; i < cardHeaders.length; i++) {
    const asin = cardHeaders[i][1];
    if (postedIds.includes(`amz:${asin}`)) {
      reasons.already_posted = (reasons.already_posted || 0) + 1;
      continue;
    }

    const start = cardHeaders[i].index;
    const end = i + 1 < cardHeaders.length ? Math.min(cardHeaders[i + 1].index, start + 15000) : start + 15000;
    const block = html.slice(start, end);

    if (/AdHolder|Sponsored Ad/i.test(block.slice(0, 3000))) {
      reasons.sponsored = (reasons.sponsored || 0) + 1;
      continue;
    }

    const title = decodeHtml(
      block.match(/<h2[^>]*aria-label="([^"]+)"/i)?.[1]
      || block.match(/<h2[^>]*>[\s\S]*?<span[^>]*>([^<]+)<\/span>/i)?.[1]
    );
    const priceStr = block.match(/class="a-price"[^>]*data-a-size="(?:xl|l|medium|b)"[^>]*>\s*<span class="a-offscreen">([^<]+)</i)?.[1]
      || block.match(/class="a-price"[^>]*>\s*<span class="a-offscreen">([^<]+)</i)?.[1];
    const mrpStr = block.match(/data-a-strike="true"[^>]*>\s*<span class="a-offscreen">([^<]+)</i)?.[1]
      || block.match(/class="a-price a-text-price"[^>]*>\s*<span class="a-offscreen">([^<]+)</i)?.[1];

    const dealPrice = parseInrNumber(priceStr);
    const mrp = parseInrNumber(mrpStr);
    const badgePct = parseInt(block.match(/\((\d+)%\s*off\)/i)?.[1] || '0', 10) || 0;
    const ratingText = decodeHtml(
      block.match(/aria-label="([\d.]+ out of 5 stars)/i)?.[1]
      || block.match(/class="a-icon-alt">([\d.]+ out of 5 stars)<\/span>/i)?.[1]
      || ''
    );
    const ratingNum = parseFloat(ratingText) || 0;
    if (ratingNum > 0 && ratingNum < 3.7) {
      reasons.low_rating = (reasons.low_rating || 0) + 1;
      continue;
    }

    const reviewCount = decodeHtml(
      block.match(/aria-label="([\d,]+)\s+ratings"/i)?.[1]
      || block.match(/class="a-size-small puis-normal-weight-text[^"]*">\(([\d.,K+]+)\)<\/span>/i)?.[1]
      || ''
    );

    const { deal, reason } = buildAmazonDealObject({
      asin,
      categoryName,
      title,
      dealPrice,
      mrp,
      discountPct: badgePct,
      rating: ratingText,
      reviewCount,
      imageUrl: extractHighestSrcsetUrl(block)
    });

    reasons[reason] = (reasons[reason] || 0) + 1;
    if (deal) {
      candidates.push({ deal, ratingNum });
    }
  }

  // Prefer strongly rated deals first when multiple organic discounts qualify
  candidates.sort((a, b) => (b.ratingNum >= 3.8 ? 1 : 0) - (a.ratingNum >= 3.8 ? 1 : 0) || b.deal.discountPct - a.deal.discountPct);
  return {
    deal: candidates[0]?.deal || null,
    totalCards: cardHeaders.length,
    reasons
  };
}

async function fetchAmazonSearchDeal(cat, state, cookieMap, userAgent) {
  const searchUrl = `https://www.amazon.in/s?i=${encodeURIComponent(cat.dept)}&rh=p_n_pct-off-with-tax%3A2665402031&s=popularity-rank`;
  try {
    const res = await fetch(searchUrl, {
      headers: buildAmazonHeaders(userAgent, cookieMap, 'https://www.amazon.in/'),
      signal: AbortSignal.timeout(9000)
    });
    mergeCookies(res, cookieMap);
    if (!res.ok) {
      console.log(`[Amazon.in Search] ${cat.name}: HTTP ${res.status}`);
      return null;
    }
    const html = await res.text();
    if (isAmazonCaptcha(html)) {
      console.log(`[Amazon.in Search] ${cat.name}: CAPTCHA`);
      return null;
    }
    const { deal, totalCards, reasons } = parseAmazonSearchDeal(html, cat.name, state.postedIds);
    if (deal) {
      console.log(`[Amazon.in Search] ${cat.name}: HTTP ${res.status}, ${totalCards} cards -> matched ${deal.asin} (${deal.discountPct}% OFF)`);
      return deal;
    }
    console.log(`[Amazon.in Search] ${cat.name}: HTTP ${res.status}, ${totalCards} cards -> ${JSON.stringify(reasons)}`);
  } catch (e) {
    console.log(`[Amazon.in Search] ${cat.name}: fetch error (${e.message})`);
  }
  return null;
}

async function fetchAmazonProductDetails(asin, categoryName, cookieMap, userAgent, referer) {
  let res;
  try {
    res = await fetch(`https://www.amazon.in/dp/${asin}`, {
      headers: buildAmazonHeaders(userAgent, cookieMap, referer),
      signal: AbortSignal.timeout(9000)
    });
    mergeCookies(res, cookieMap);
  } catch (e) {
    return { deal: null, reason: 'timeout_or_net' };
  }
  if (!res.ok) return { deal: null, reason: `http_${res.status}` };

  const html = await res.text();
  if (isAmazonCaptcha(html)) {
    return { deal: null, reason: 'captcha' };
  }

  const rawTitle = html.match(/id="productTitle"[^>]*>([\s\S]*?)<\/span>/i)?.[1];
  const title = decodeHtml(rawTitle);

  // Prefer core price block over recommended/related carousel prices
  const coreBlock = html.match(/id="corePriceDisplay_desktop_feature_div"[\s\S]{0,15000}/i)?.[0]
    || html.match(/id="corePrice_feature_div"[\s\S]{0,10000}/i)?.[0]
    || html;

  const priceStr = coreBlock.match(/priceToPay[\s\S]{0,600}?a-price-whole[^>]*>([^<]+)</i)?.[1]
    || coreBlock.match(/class="a-price-whole"[^>]*>([^<]+)</i)?.[1];
  const mrpStr = coreBlock.match(/basisPrice[\s\S]{0,600}?a-offscreen[^>]*>([^<]+)</i)?.[1]
    || coreBlock.match(/M\.R\.P\.[\s\S]{0,400}?a-offscreen[^>]*>([^<]+)</i)?.[1];
  const pctStr = coreBlock.match(/savingsPercentage[^>]*>\s*([^<]+)/i)?.[1];

  const rating = decodeHtml(html.match(/id="acrPopover"[^>]*title="([^"]+)"/i)?.[1] || '');
  const reviewCount = decodeHtml(html.match(/id="acrCustomerReviewText"[^>]*>([^<]+)</i)?.[1] || '');
  const imageUrl = html.match(/"hiRes":"(https:\/\/m\.media-amazon\.com\/images\/I\/[^"]+)"/)?.[1]
    || html.match(/"large":"(https:\/\/m\.media-amazon\.com\/images\/I\/[^"]+)"/)?.[1]
    || html.match(/id="landingImage"[^>]*src="(https:[^"]+)"/i)?.[1]
    || null;

  return buildAmazonDealObject({
    asin,
    categoryName,
    title,
    dealPrice: parseInrNumber(priceStr),
    mrp: parseInrNumber(mrpStr),
    discountPct: parseInt((pctStr || '').replace(/[^\d]/g, ''), 10) || 0,
    rating,
    reviewCount,
    imageUrl
  });
}

async function fetchAmazonBestsellersDeal(cat, state, cookieMap, userAgent, dpBudget) {
  try {
    const res = await fetch(cat.url, {
      headers: buildAmazonHeaders(userAgent, cookieMap, 'https://www.amazon.in/'),
      signal: AbortSignal.timeout(9000)
    });
    mergeCookies(res, cookieMap);
    if (!res.ok) {
      console.log(`[Amazon.in Bestsellers] ${cat.name}: HTTP ${res.status}`);
      return null;
    }

    const html = await res.text();
    if (isAmazonCaptcha(html)) {
      console.log(`[Amazon.in Bestsellers] ${cat.name}: CAPTCHA on bestsellers page`);
      return null;
    }

    const asins = [...new Set([...html.matchAll(/\/dp\/([A-Z0-9]{10})/g)].map(m => m[1]))];
    const candidates = asins.filter(a => !state.postedIds.includes(`amz:${a}`));
    const reasons = {};

    for (const asin of candidates.slice(0, 6)) {
      if (dpBudget.remaining <= 0) {
        reasons.budget_exhausted = (reasons.budget_exhausted || 0) + 1;
        break;
      }
      dpBudget.remaining--;
      await sleep(450);

      const { deal, reason } = await fetchAmazonProductDetails(asin, cat.name, cookieMap, userAgent, cat.url);
      reasons[reason] = (reasons[reason] || 0) + 1;
      if (deal) {
        console.log(`[Amazon.in Bestsellers] ${cat.name}: HTTP ${res.status}, ${asins.length} ASINs -> matched ${asin} (${deal.discountPct}% OFF)`);
        return deal;
      }
    }
    console.log(`[Amazon.in Bestsellers] ${cat.name}: HTTP ${res.status}, ${asins.length} ASINs (${candidates.length} new) -> ${JSON.stringify(reasons)}`);
  } catch (e) {
    console.log(`[Amazon.in Bestsellers] ${cat.name}: fetch error (${e.message})`);
  }
  return null;
}

async function fetchOneAmazonDeal(state) {
  const totalCats = AMAZON_CATEGORY_URLS.length;
  const cookieMap = new Map();
  const dpBudget = { remaining: 14 };

  for (let offset = 0; offset < 4; offset++) {
    const idx = (state.categoryIndex + offset) % totalCats;
    const cat = AMAZON_CATEGORY_URLS[idx];
    const userAgent = USER_AGENTS[idx % USER_AGENTS.length];

    // Primary: zero-/dp/ fetch discounted search feed (no individual product CAPTCHAs)
    const searchDeal = await fetchAmazonSearchDeal(cat, state, cookieMap, userAgent);
    if (searchDeal) {
      state.categoryIndex = (idx + 1) % totalCats;
      return searchDeal;
    }

    // Fallback: Bestsellers + cookie-carrying /dp/ASIN inspection
    const bsDeal = await fetchAmazonBestsellersDeal(cat, state, cookieMap, userAgent, dpBudget);
    if (bsDeal) {
      state.categoryIndex = (idx + 1) % totalCats;
      return bsDeal;
    }
  }
  state.categoryIndex = (state.categoryIndex + 1) % totalCats;
  return null;
}

async function fetchOneCuelinksDeal(state) {
  if (!CUELINKS_API_KEY) {
    console.log('[Cuelinks] Skipped: CUELINKS_API_KEY not set');
    return null;
  }

  try {
    const offersRes = await fetch(
      `https://developers.cuelinks.com/pub_api/v3/offers?channel_id=${encodeURIComponent(CUELINKS_CID)}&per_page=100`,
      {
        headers: { 'Authorization': `Token ${CUELINKS_API_KEY}`, 'Accept': 'application/json' },
        signal: AbortSignal.timeout(10000)
      }
    );
    if (!offersRes.ok) {
      console.log(`[Cuelinks] Offers API HTTP ${offersRes.status}`);
      return null;
    }

    const offersJson = await offersRes.json();
    const offers = offersJson.data || [];
    const campaignCache = new Map();

    // Filter out USD/foreign-currency, overseas (- US/- UK) & SaaS offers before checking campaign permissions
    const foreignCurrencyRegex = /(\$\s*\d|\d\s*\$|\b(?:usd|us\s*dollars?|eur|euro|euros|gbp|cad|aud|sgd|aed|bfcm)\b|[€£¥]|\s+-\s+(?:us|usa|uk|eu|ca|au)\b)/i;
    const rejectRegex = /\b(annual plan|transcripts|saas|hosting|domain|vpn|b2b|doba|skillshare|veed|coursera|capcut)\b|free shipping/i;
    const retailSignalRegex = /\b(off|flat|save|rs\.?|₹|code|sale|discount|deal|cashback|free\s+(?:mini|gift))\b/i;
    const recentBrandSet = new Set((state.recentCuelinksBrands || []).map(b => String(b).toLowerCase()));
    let fallbackOffer = null;

    for (const offer of offers) {
      const offerKey = `cue:${offer.id}`;
      if (state.postedIds.includes(offerKey)) continue;

      const title = decodeHtml(offer.title);
      const desc = decodeHtml(offer.description).replace(/([.!?])([A-Za-z])/g, '$1 $2');
      const offerText = `${title} ${desc} ${offer.campaign_name || ''} ${offer.coupon_code || ''}`;
      if (!title || foreignCurrencyRegex.test(offerText) || rejectRegex.test(offerText)) continue;
      if (!retailSignalRegex.test(`${title} ${offer.percent_off || ''}`) && !offer.coupon_code) continue;

      // Verify campaign is active, India-focused, open/approved, and Telegram-friendly
      let camp = campaignCache.get(offer.campaign_id);
      if (camp === undefined) {
        camp = null;
        try {
          const campRes = await fetch(
            `https://developers.cuelinks.com/pub_api/v3/campaigns/${offer.campaign_id}`,
            {
              headers: { 'Authorization': `Token ${CUELINKS_API_KEY}`, 'Accept': 'application/json' },
              signal: AbortSignal.timeout(7000)
            }
          );
          if (campRes.ok) {
            const cj = await campRes.json();
            camp = cj.data || null;
          }
        } catch (e) {}
        campaignCache.set(offer.campaign_id, camp);
      }

      if (!camp) continue;
      const isAllowedStatus = camp.access_status === 'open' || camp.access_status === 'approved';
      const countries = camp.countries || [];
      const isIndianBrand = countries.some(c => c.iso === 'IN') && countries.length <= 6;
      if (!isAllowedStatus || !isIndianBrand || !camp.social_media_publishers_allowed) {
        continue;
      }

      const candidate = {
        id: offerKey,
        source: camp.name,
        title,
        description: desc.slice(0, 220),
        couponCode: offer.coupon_code ? String(offer.coupon_code).trim() : null,
        percentOff: offer.percent_off || null,
        endDate: offer.end_date || null,
        affiliateUrl: offer.tracking_url
      };

      if (!recentBrandSet.has(camp.name.toLowerCase())) {
        console.log(`[Cuelinks] Scanned ${offers.length} offers -> matched fresh brand ${camp.name} (offer #${offer.id})`);
        return candidate;
      }
      if (!fallbackOffer) fallbackOffer = candidate;
    }

    if (fallbackOffer) {
      console.log(`[Cuelinks] Scanned ${offers.length} offers -> fallback brand ${fallbackOffer.source} (${fallbackOffer.id})`);
      return fallbackOffer;
    }
    console.log(`[Cuelinks] Scanned ${offers.length} offers -> 0 new eligible Indian offers`);
  } catch (e) {
    console.error('Cuelinks API warning:', e.message);
  }
  return null;
}

function buildAmazonMessage(deal) {
  const badge = deal.discountPct >= 60
    ? `🚨 <b>MEGA LOOT DEAL — ${deal.discountPct}% OFF!</b> 🚨`
    : `🔥 <b>PRICE DROP — ${deal.discountPct}% OFF!</b> 🔥`;

  const ratingLine = deal.rating
    ? `⭐ <b>${escapeHtml(deal.rating)}</b>${deal.reviewCount ? ` (${escapeHtml(deal.reviewCount)})` : ''}`
    : '';

  return [
    badge,
    '',
    `🛍️ <b>${escapeHtml(deal.title)}</b>`,
    `🏷️ <i>Category: ${escapeHtml(deal.categoryName)}</i>`,
    '',
    `💰 <b>Deal Price: ${formatInr(deal.dealPrice)}</b>  <s>${formatInr(deal.mrp)}</s>`,
    `💸 <b>You Save: ${formatInr(deal.savings)} (${deal.discountPct}% Off)</b>`,
    ratingLine,
    '',
    `👉 <a href="${escapeHtml(deal.affiliateUrl)}"><b>Buy Now on Amazon.in</b></a>`,
    '',
    '⚡ <i>Prices change fast! Pin &amp; unmute @loot_era_deals for verified price drops.</i>'
  ].filter(Boolean).join('\n');
}

function buildCuelinksMessage(offer) {
  const badge = `🏷️ <b>VERIFIED BRAND DEAL — ${escapeHtml(offer.source.toUpperCase())}</b> 🏷️`;
  const couponLine = offer.couponCode
    ? `🎟️ <b>Coupon Code:</b> <code>${escapeHtml(offer.couponCode)}</code> <i>(Tap to copy)</i>`
    : '';
  const validLine = offer.endDate ? `⏳ <i>Valid till ${escapeHtml(offer.endDate)}</i>` : '';

  return [
    badge,
    '',
    `🛍️ <b>${escapeHtml(offer.title)}</b>`,
    offer.description && offer.description !== offer.title ? `\n💡 <i>${escapeHtml(offer.description)}</i>` : '',
    couponLine,
    validLine,
    '',
    `👉 <a href="${escapeHtml(offer.affiliateUrl)}"><b>Claim Offer on ${escapeHtml(offer.source)}</b></a>`,
    '',
    '⚡ <i>Join &amp; Pin @loot_era_deals for verified Indian loot deals!</i>'
  ].filter(Boolean).join('\n');
}

function buildDealReplyMarkup(ctaLabel, dealUrl) {
  const shareUrl = 'https://t.me/share/url?url='
    + encodeURIComponent('https://t.me/loot_era_deals')
    + '&text='
    + encodeURIComponent('Verified Amazon India & Indian brand loot deals (up to 90% OFF) posted every 15 mins!');
  return {
    inline_keyboard: [
      [{ text: ctaLabel, url: dealUrl }],
      [{ text: '⚡ Share @loot_era_deals with Friends', url: shareUrl }]
    ]
  };
}

async function postToTelegram(captionOrText, imageUrl = null, replyMarkup = null) {
  if (imageUrl) {
    try {
      const photoPayload = {
        chat_id: TELEGRAM_CHANNEL,
        photo: imageUrl,
        caption: captionOrText,
        parse_mode: 'HTML'
      };
      if (replyMarkup) photoPayload.reply_markup = replyMarkup;

      const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendPhoto`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(photoPayload)
      });
      const json = await res.json();
      if (json.ok) return json.result;
    } catch (e) {
      // Fallback to sendMessage if Telegram couldn't fetch photo URL
    }
  }

  const msgPayload = {
    chat_id: TELEGRAM_CHANNEL,
    text: captionOrText,
    parse_mode: 'HTML',
    disable_web_page_preview: false
  };
  if (replyMarkup) msgPayload.reply_markup = replyMarkup;

  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(msgPayload)
  });
  const json = await res.json();
  if (!json.ok) {
    throw new Error(`Telegram API Error: ${json.description || 'Unknown error'}`);
  }
  return json.result;
}

async function safePostGrowthHooks(dealRecord, state) {
  try {
    upsertDealToFeed(dealRecord);
  } catch (err) {
    console.warn(`⚠️ Feed update skipped: ${err.message}`);
  }
  try {
    const socialRes = await crossPostDeal(dealRecord, state);
    if (!socialRes.skipped) {
      if (socialRes.posted.length) {
        console.log(`📣 Cross-posted to: ${socialRes.posted.map(p => p.platform).join(', ')}`);
      }
      if (socialRes.errors.length) {
        console.warn(`⚠️ Social cross-post warning: ${socialRes.errors.join(' | ')}`);
      }
      saveState(state);
    }
  } catch (err) {
    console.warn(`⚠️ Social cross-post skipped: ${err.message}`);
  }
}

async function runOnce() {
  if (process.argv.includes('--site-only')) {
    const siteRes = buildSite();
    console.log(`🌐 Site rebuilt (--site-only): ${siteRes.dealCount} deals -> ${siteRes.siteDir}`);
    return;
  }

  console.log(`[${new Date().toLocaleTimeString()}] Scanning verified Amazon.in & Cuelinks Indian deals...`);
  const state = loadState();
  let postedCount = 0;

  // 1. Post 1 verified high-discount Amazon.in product deal (with product image + ₹ price + MRP)
  const amazonDeal = await fetchOneAmazonDeal(state);
  if (amazonDeal && postedCount < MAX_DEALS_PER_RUN) {
    const caption = buildAmazonMessage(amazonDeal);
    const markup = buildDealReplyMarkup(`🛒 Grab Deal (${amazonDeal.discountPct}% OFF)`, amazonDeal.affiliateUrl);
    const tgResult = await postToTelegram(caption, amazonDeal.imageUrl, markup);
    const postedAt = new Date().toISOString();
    state.postedIds.push(amazonDeal.id);
    saveState(state);
    postedCount++;
    console.log(`✅ Posted [Amazon.in ${amazonDeal.discountPct}% OFF | msg #${tgResult.message_id}]: ${amazonDeal.title}`);
    console.log(`   Price: ${formatInr(amazonDeal.dealPrice)} (MRP ${formatInr(amazonDeal.mrp)}) -> ${amazonDeal.affiliateUrl}`);
    await safePostGrowthHooks({ ...amazonDeal, type: 'amazon', source: 'Amazon.in', postedAt }, state);
  }

  // 2. Post 1 verified Indian Cuelinks brand offer (open/approved + social-allowed + India-only)
  const cuelinksOffer = await fetchOneCuelinksDeal(state);
  if (cuelinksOffer && postedCount < MAX_DEALS_PER_RUN) {
    const text = buildCuelinksMessage(cuelinksOffer);
    const markup = buildDealReplyMarkup(`🎁 Claim Offer on ${cuelinksOffer.source}`, cuelinksOffer.affiliateUrl);
    const tgResult = await postToTelegram(text, null, markup);
    const postedAt = new Date().toISOString();
    state.postedIds.push(cuelinksOffer.id);
    state.recentCuelinksBrands = [...(state.recentCuelinksBrands || []), cuelinksOffer.source];
    saveState(state);
    postedCount++;
    console.log(`✅ Posted [Cuelinks - ${cuelinksOffer.source} | msg #${tgResult.message_id}]: ${cuelinksOffer.title}`);
    console.log(`   Affiliate URL: ${cuelinksOffer.affiliateUrl}`);
    await safePostGrowthHooks({ ...cuelinksOffer, type: 'cuelinks', categoryName: 'Brand Offer', postedAt }, state);
  }

  if (postedCount === 0) {
    saveState(state);
    console.log('No new qualifying deals found in this cycle.');
  }

  try {
    const siteRes = buildSite();
    console.log(`🌐 Built static SEO site & RSS feed (${siteRes.dealCount} deals) -> ${siteRes.siteDir}`);
  } catch (err) {
    console.warn(`⚠️ Static site build skipped: ${err.message}`);
  }
}

async function main() {
  await runOnce();
  if (process.argv.includes('--daemon')) {
    console.log('🚀 Loot-era Verified Autopilot active: posting every 15 minutes...');
    setInterval(() => {
      runOnce().catch(err => console.error('Cycle error:', err.message));
    }, 15 * 60 * 1000);
  }
}

main().catch(err => {
  console.error('❌ Error:', err.message);
  process.exit(1);
});
