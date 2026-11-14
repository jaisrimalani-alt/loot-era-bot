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
  { name: 'Electronics', url: 'https://www.amazon.in/gp/bestsellers/electronics' },
  { name: 'Computers & Accessories', url: 'https://www.amazon.in/gp/bestsellers/computers' },
  { name: 'Home & Kitchen', url: 'https://www.amazon.in/gp/bestsellers/kitchen' },
  { name: 'Beauty & Grooming', url: 'https://www.amazon.in/gp/bestsellers/beauty' },
  { name: 'Watches', url: 'https://www.amazon.in/gp/bestsellers/watches' },
  { name: 'Shoes & Bags', url: 'https://www.amazon.in/gp/bestsellers/shoes' },
  { name: 'Home Improvement', url: 'https://www.amazon.in/gp/bestsellers/home-improvement' },
  { name: 'Health & Personal Care', url: 'https://www.amazon.in/gp/bestsellers/hpc' }
];

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-IN,en;q=0.9',
  'Upgrade-Insecure-Requests': '1'
};

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      if (Array.isArray(parsed)) {
        return { postedIds: parsed, categoryIndex: 0 };
      }
      return {
        postedIds: Array.isArray(parsed.postedIds) ? parsed.postedIds : [],
        categoryIndex: Number.isInteger(parsed.categoryIndex) ? parsed.categoryIndex : 0
      };
    }
  } catch (e) {}
  return { postedIds: [], categoryIndex: 0 };
}

function saveState(state) {
  const payload = {
    postedIds: state.postedIds.slice(-600),
    categoryIndex: state.categoryIndex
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

async function fetchAmazonProductDetails(asin, categoryName) {
  let res;
  try {
    res = await fetch(`https://www.amazon.in/dp/${asin}`, {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(9000)
    });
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
  if (!title || title.length < 6) return { deal: null, reason: 'no_title' };

  // Prefer core price block over recommended/related carousel prices
  const coreBlock = html.match(/id="corePriceDisplay_desktop_feature_div"[\s\S]{0,15000}/i)?.[0]
    || html.match(/id="corePrice_feature_div"[\s\S]{0,10000}/i)?.[0]
    || html;

  const priceStr = coreBlock.match(/priceToPay[\s\S]{0,600}?a-price-whole[^>]*>([^<]+)</i)?.[1]
    || coreBlock.match(/class="a-price-whole"[^>]*>([^<]+)</i)?.[1];
  const mrpStr = coreBlock.match(/basisPrice[\s\S]{0,600}?a-offscreen[^>]*>([^<]+)</i)?.[1]
    || coreBlock.match(/M\.R\.P\.[\s\S]{0,400}?a-offscreen[^>]*>([^<]+)</i)?.[1];
  const pctStr = coreBlock.match(/savingsPercentage[^>]*>\s*([^<]+)/i)?.[1];

  const dealPrice = parseInrNumber(priceStr);
  const mrp = parseInrNumber(mrpStr);
  if (dealPrice <= 0 || mrp <= dealPrice) return { deal: null, reason: 'no_mrp' };

  const parsedPct = parseInt((pctStr || '').replace(/[^\d]/g, ''), 10) || 0;
  const computedPct = Math.round(((mrp - dealPrice) / mrp) * 100);
  const discountPct = parsedPct > 0 ? parsedPct : computedPct;

  // Enforce strict deal threshold so only genuine big discounts are posted
  const minDiscount = dealPrice >= 5000 ? 25 : 40;
  if (discountPct < minDiscount || discountPct > 95) return { deal: null, reason: 'low_discount' };

  const rating = decodeHtml(html.match(/id="acrPopover"[^>]*title="([^"]+)"/i)?.[1] || '');
  const reviewCount = decodeHtml(html.match(/id="acrCustomerReviewText"[^>]*>([^<]+)</i)?.[1] || '');
  const imageUrl = html.match(/"hiRes":"(https:\/\/m\.media-amazon\.com\/images\/I\/[^"]+)"/)?.[1]
    || html.match(/"large":"(https:\/\/m\.media-amazon\.com\/images\/I\/[^"]+)"/)?.[1]
    || html.match(/id="landingImage"[^>]*src="(https:[^"]+)"/i)?.[1]
    || null;

  return {
    deal: {
      id: `amz:${asin}`,
      source: 'Amazon.in',
      categoryName,
      asin,
      title: title.length > 140 ? `${title.slice(0, 137)}...` : title,
      dealPrice,
      mrp,
      discountPct,
      savings: mrp - dealPrice,
      rating: rating ? rating.replace(' out of 5 stars', '★') : '',
      reviewCount,
      imageUrl,
      affiliateUrl: `https://www.amazon.in/dp/${asin}?tag=${AMAZON_ASSOCIATE_TAG}`
    },
    reason: 'matched'
  };
}

async function fetchOneAmazonDeal(state) {
  const totalCats = AMAZON_CATEGORY_URLS.length;
  for (let offset = 0; offset < 4; offset++) {
    const idx = (state.categoryIndex + offset) % totalCats;
    const cat = AMAZON_CATEGORY_URLS[idx];
    try {
      const res = await fetch(cat.url, {
        headers: BROWSER_HEADERS,
        signal: AbortSignal.timeout(9000)
      });
      if (!res.ok) {
        console.log(`[Amazon.in] ${cat.name}: HTTP ${res.status}`);
        continue;
      }

      const html = await res.text();
      if (isAmazonCaptcha(html)) {
        console.log(`[Amazon.in] ${cat.name}: CAPTCHA on bestsellers page`);
        continue;
      }

      const asins = [...new Set([...html.matchAll(/\/dp\/([A-Z0-9]{10})/g)].map(m => m[1]))];
      const candidates = asins.filter(a => !state.postedIds.includes(`amz:${a}`));
      const reasons = {};

      // Inspect up to 6 candidates per category to find a real steep discount
      for (const asin of candidates.slice(0, 6)) {
        const { deal, reason } = await fetchAmazonProductDetails(asin, cat.name);
        reasons[reason] = (reasons[reason] || 0) + 1;
        if (deal) {
          console.log(`[Amazon.in] ${cat.name}: HTTP ${res.status}, ${asins.length} ASINs -> matched ${asin} (${deal.discountPct}% OFF)`);
          state.categoryIndex = (idx + 1) % totalCats;
          return deal;
        }
      }
      console.log(`[Amazon.in] ${cat.name}: HTTP ${res.status}, ${asins.length} ASINs (${candidates.length} new) -> ${JSON.stringify(reasons)}`);
    } catch (e) {
      console.log(`[Amazon.in] ${cat.name}: fetch error (${e.message})`);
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

    // Filter out SaaS/USD/generic non-retail offers before checking campaign permissions
    const rejectRegex = /\b(usd|\$|annual plan|transcripts|saas|hosting|domain|vpn|b2b|doba|skillshare|veed|coursera|capcut)\b|free shipping/i;
    const retailSignalRegex = /\b(off|flat|save|rs\.?|₹|code|sale|discount|deal|cashback|free\s+(?:mini|gift))\b/i;

    for (const offer of offers) {
      const offerKey = `cue:${offer.id}`;
      if (state.postedIds.includes(offerKey)) continue;

      const title = decodeHtml(offer.title);
      const desc = decodeHtml(offer.description);
      if (!title || rejectRegex.test(`${title} ${desc} ${offer.campaign_name}`)) continue;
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
      const isIndianBrand = countries.some(c => c.iso === 'IN') && countries.length <= 15;
      if (!isAllowedStatus || !isIndianBrand || !camp.social_media_publishers_allowed) {
        continue;
      }

      console.log(`[Cuelinks] Scanned ${offers.length} offers -> matched ${camp.name} (offer #${offer.id})`);
      return {
        id: offerKey,
        source: camp.name,
        title,
        description: desc.slice(0, 220),
        couponCode: offer.coupon_code ? String(offer.coupon_code).trim() : null,
        percentOff: offer.percent_off || null,
        endDate: offer.end_date || null,
        affiliateUrl: offer.tracking_url
      };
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

async function postToTelegram(captionOrText, imageUrl = null) {
  if (imageUrl) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendPhoto`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: TELEGRAM_CHANNEL,
          photo: imageUrl,
          caption: captionOrText,
          parse_mode: 'HTML'
        })
      });
      const json = await res.json();
      if (json.ok) return json.result;
    } catch (e) {
      // Fallback to sendMessage if Telegram couldn't fetch photo URL
    }
  }

  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: TELEGRAM_CHANNEL,
      text: captionOrText,
      parse_mode: 'HTML',
      disable_web_page_preview: false
    })
  });
  const json = await res.json();
  if (!json.ok) {
    throw new Error(`Telegram API Error: ${json.description || 'Unknown error'}`);
  }
  return json.result;
}

async function runOnce() {
  console.log(`[${new Date().toLocaleTimeString()}] Scanning verified Amazon.in & Cuelinks Indian deals...`);
  const state = loadState();
  let postedCount = 0;

  // 1. Post 1 verified high-discount Amazon.in product deal (with product image + ₹ price + MRP)
  const amazonDeal = await fetchOneAmazonDeal(state);
  if (amazonDeal && postedCount < MAX_DEALS_PER_RUN) {
    const caption = buildAmazonMessage(amazonDeal);
    const tgResult = await postToTelegram(caption, amazonDeal.imageUrl);
    state.postedIds.push(amazonDeal.id);
    saveState(state);
    postedCount++;
    console.log(`✅ Posted [Amazon.in ${amazonDeal.discountPct}% OFF | msg #${tgResult.message_id}]: ${amazonDeal.title}`);
    console.log(`   Price: ${formatInr(amazonDeal.dealPrice)} (MRP ${formatInr(amazonDeal.mrp)}) -> ${amazonDeal.affiliateUrl}`);
  }

  // 2. Post 1 verified Indian Cuelinks brand offer (open/approved + social-allowed + India-only)
  const cuelinksOffer = await fetchOneCuelinksDeal(state);
  if (cuelinksOffer && postedCount < MAX_DEALS_PER_RUN) {
    const text = buildCuelinksMessage(cuelinksOffer);
    const tgResult = await postToTelegram(text, null);
    state.postedIds.push(cuelinksOffer.id);
    saveState(state);
    postedCount++;
    console.log(`✅ Posted [Cuelinks - ${cuelinksOffer.source} | msg #${tgResult.message_id}]: ${cuelinksOffer.title}`);
    console.log(`   Affiliate URL: ${cuelinksOffer.affiliateUrl}`);
  }

  if (postedCount === 0) {
    saveState(state);
    console.log('No new qualifying deals found in this cycle.');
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
