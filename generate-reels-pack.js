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
const {
  hasReplicateToken,
  getPersonaAssets,
  generateHeroVideo,
  generateStandardLipSyncVideo,
  generateTalkingInfluencerVideo
} = require('./replicate-media');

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

function findEdgeTtsCommand() {
  const candidates = [
    process.env.EDGE_TTS_BIN,
    'edge-tts',
    '/Users/jaisrimalani/Library/Python/3.9/bin/edge-tts',
    path.join(os.homedir(), '.local', 'bin', 'edge-tts')
  ].filter(Boolean);

  for (const bin of candidates) {
    if (bin.includes('/') && fs.existsSync(bin)) {
      return { bin, prefixArgs: [] };
    }
    if (!bin.includes('/')) {
      try {
        const resolved = execFileSync('which', [bin], { encoding: 'utf8' }).trim();
        if (resolved) return { bin: resolved, prefixArgs: [] };
      } catch (e) {}
    }
  }

  for (const py of ['python3', 'python']) {
    try {
      execFileSync(py, ['-c', 'import edge_tts'], { stdio: 'ignore' });
      return { bin: py, prefixArgs: ['-m', 'edge_tts'] };
    } catch (e) {}
  }

  return null;
}

function cleanSpokenTitle(rawTitle) {
  const stripped = String(rawTitle || '')
    .split('|')[0]
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b[A-Z]{1,4}\d{3,}[A-Z0-9-]*\b/g, ' ')
    .replace(/[^\w\s.&+-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = stripped.split(' ').filter(Boolean);
  if (words.length <= 5) return words.join(' ') || 'this trending Amazon deal';
  return words.slice(0, 5).join(' ');
}

function extractProductUtilities(deal) {
  const raw = String((deal && deal.title) || '');
  const utilityRegex = /(anc|db|battery|mah|hrs?|hours?|water|ipx?\d+|hd|uhd|4k|amoled|oled|display|ssd|ram|ddr\d|intel|ryzen|gen|bluetooth|bt|wifi|fast\s*charg|warranty|stainless|analog|digital|chronograph|dual|noise|dolby|watt|\d+w|\d+\s*gb|\d+\s*tb)/i;
  const segments = raw
    .split(/[,|]+|\s+-\s+|\s+with\s+/i)
    .slice(1)
    .map(s => s.replace(/\([^)]*\)/g, ' ').replace(/\[[^\]]*\]/g, ' ').replace(/[^\w\s.&+-]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(s => s.length >= 4 && s.length <= 42);

  const matched = segments.filter(s => utilityRegex.test(s));
  const chosen = (matched.length ? matched : segments).slice(0, 3);
  return chosen;
}

function buildVoiceoverScript(deal) {
  const disc = Math.round(Number(deal.discountPct || 0));
  const dealPrice = Math.round(Number(deal.dealPrice || 0));
  const mrp = Math.round(Number(deal.mrp || 0));
  const saved = Math.max(0, Math.round(Number(deal.savings || (mrp - dealPrice))));
  const product = cleanSpokenTitle(deal.title);
  const utilities = extractProductUtilities(deal);

  const isImpulse = dealPrice > 0 && dealPrice <= 499;
  const hooks = isImpulse
    ? [
        `Just ${dealPrice} rupees instead of ${mrp.toLocaleString('en-IN')} — is this an Amazon price drop?`,
        `Stop scrolling! This is only ${dealPrice} rupees on Amazon right now!`,
        `Under ${dealPrice <= 299 ? '299' : '499'} loot alert on Amazon — grab it before it expires!`
      ]
    : [
        `Stop scrolling — ${disc} percent off on Amazon right now!`,
        `Wait, don't pay ${mrp.toLocaleString('en-IN')} rupees for this!`,
        `Crazy ${disc} percent price drop on Amazon — might expire in an hour!`
      ];
  const idStr = String(deal.id || product);
  let hash = 0;
  for (let i = 0; i < idStr.length; i++) hash = (hash * 31 + idStr.charCodeAt(i)) >>> 0;
  const hook = hooks[hash % hooks.length];

  const parts = [
    hook,
    `This ${product} just dropped to ${dealPrice.toLocaleString('en-IN')} rupees instead of ${mrp.toLocaleString('en-IN')}.`
  ];
  if (utilities.length) {
    parts.push(`Plus it comes with ${utilities[0]}.`);
  } else if (saved >= 200) {
    parts.push(`You save ${saved.toLocaleString('en-IN')} rupees instantly.`);
  }
  parts.push(`Comment LINK right now and I'll DM you the direct link — or tap my bio before it sells out!`);
  return parts.join(' ');
}

function vttTimeToSeconds(ts) {
  const clean = String(ts || '').trim().replace(',', '.');
  const parts = clean.split(':').map(Number);
  if (parts.some(Number.isNaN)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function secondsToAssTime(sec) {
  const clamped = Math.max(0, Number(sec) || 0);
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = Math.floor(clamped % 60);
  const cs = Math.min(99, Math.round((clamped - Math.floor(clamped)) * 100));
  return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function escapeAssText(text) {
  return String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .trim();
}

function parseVttToAss(vttText, assPath) {
  const blocks = String(vttText || '').replace(/\r/g, '').split(/\n\s*\n/);
  const cues = [];

  for (const block of blocks) {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    const timeIdx = lines.findIndex(l => l.includes('-->'));
    if (timeIdx === -1) continue;
    const [startRaw, endRaw] = lines[timeIdx].split('-->').map(s => s.trim().split(/\s+/)[0]);
    const startSec = vttTimeToSeconds(startRaw);
    const endSec = Math.max(startSec + 0.35, vttTimeToSeconds(endRaw));
    const text = lines.slice(timeIdx + 1).join(' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!text) continue;

    const words = text.split(' ').filter(Boolean);
    const chunkSize = words.length <= 5 ? words.length : 4;
    const chunks = [];
    for (let i = 0; i < words.length; i += chunkSize) {
      chunks.push(words.slice(i, i + chunkSize).join(' '));
    }

    const totalLen = Math.max(1, chunks.reduce((acc, c) => acc + c.length, 0));
    let cursor = startSec;
    for (let i = 0; i < chunks.length; i++) {
      const share = chunks[i].length / totalLen;
      const chunkEnd = i === chunks.length - 1 ? endSec : Math.min(endSec, cursor + (endSec - startSec) * share);
      cues.push({
        start: cursor,
        end: Math.max(cursor + 0.25, chunkEnd),
        text: chunks[i]
      });
      cursor = chunkEnd;
    }
  }

  if (!cues.length) return false;

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: 1080',
    'PlayResY: 1920',
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Arial,64,&H00FFFFFF,&H0000FFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,5,2,2,60,60,340,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ];

  const events = cues.map(c =>
    `Dialogue: 0,${secondsToAssTime(c.start)},${secondsToAssTime(c.end)},Default,,0,0,0,,{\\an2}${escapeAssText(c.text.toUpperCase())}`
  );

  fs.writeFileSync(assPath, header.concat(events).join('\n'), 'utf8');
  return true;
}

function probeAudioDuration(mp3Path) {
  try {
    const out = execFileSync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      mp3Path
    ], { encoding: 'utf8' }).trim();
    const sec = Number(out);
    if (Number.isFinite(sec) && sec > 1) return sec;
  } catch (e) {}
  return 10;
}

async function generateGeminiVoiceover(deal, basePath) {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;

  const script = buildVoiceoverScript(deal);
  const voice = process.env.GEMINI_TTS_VOICE || 'Aoede';
  const mp3Path = `${basePath}.mp3`;
  const pcmPath = `${basePath}.pcm`;
  const endpoint = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent';

  const prompts = [
    `Read aloud in a warm, upbeat, excited conversational creator tone:\n${script}`,
    script
  ];

  for (const textTry of prompts) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'x-goog-api-key': apiKey,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: textTry }] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: voice }
              }
            }
          }
        })
      });
      if (!res.ok) continue;
      const data = await res.json().catch(() => null);
      const parts = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
      const inline = Array.isArray(parts) ? parts.find(p => p && p.inlineData && p.inlineData.data) : null;
      if (!inline) continue;

      fs.writeFileSync(pcmPath, Buffer.from(inline.data, 'base64'));
      execFileSync('ffmpeg', [
        '-y', '-f', 's16le', '-ar', '24000', '-ac', '1',
        '-i', pcmPath, '-codec:a', 'libmp3lame', '-b:a', '192k', mp3Path
      ], { stdio: 'pipe' });
      try { fs.unlinkSync(pcmPath); } catch (e) {}

      if (fs.existsSync(mp3Path) && fs.statSync(mp3Path).size > 1024) {
        return {
          script,
          voice,
          mp3Path,
          vttPath: null,
          assPath: null,
          durationSec: probeAudioDuration(mp3Path),
          engine: 'gemini'
        };
      }
    } catch (e) {
      try { if (fs.existsSync(pcmPath)) fs.unlinkSync(pcmPath); } catch (err) {}
    }
  }
  return null;
}

async function generateVoiceover(deal, basePath) {
  const geminiVoice = await generateGeminiVoiceover(deal, basePath);
  if (geminiVoice) return geminiVoice;

  const ttsCmd = findEdgeTtsCommand();
  if (!ttsCmd) return null;

  const script = buildVoiceoverScript(deal);
  const voice = process.env.REELS_TTS_VOICE || 'en-IN-NeerjaExpressiveNeural';
  const mp3Path = `${basePath}.mp3`;
  const vttPath = `${basePath}.vtt`;
  const assPath = `${basePath}.ass`;

  try {
    execFileSync(ttsCmd.bin, [
      ...ttsCmd.prefixArgs,
      '--voice', voice,
      '--rate=+12%',
      '--text', script,
      '--write-media', mp3Path,
      '--write-subtitles', vttPath
    ], { stdio: 'pipe', timeout: 30000 });

    if (!fs.existsSync(mp3Path) || fs.statSync(mp3Path).size < 1024) {
      return null;
    }

    let hasAss = false;
    if (fs.existsSync(vttPath)) {
      hasAss = parseVttToAss(fs.readFileSync(vttPath, 'utf8'), assPath);
    }

    const durationSec = probeAudioDuration(mp3Path);
    return {
      script,
      voice,
      mp3Path,
      vttPath: fs.existsSync(vttPath) ? vttPath : null,
      assPath: hasAss ? assPath : null,
      durationSec,
      engine: 'edge-tts'
    };
  } catch (e) {
    return null;
  }
}

const TOP_BRAND_REGEX = /\b(apple|samsung|sony|jbl|boat|nike|puma|adidas|levis|levi's|oneplus|xiaomi|redmi|realme|lenovo|hp|dell|asus|lg|philips|bose|sennheiser|casio|titan|fastrack|fossil|skechers|woodland|us polo|allen solly|peter england|noise|fire-boltt|zebronics|logitech|sandisk|seagate|iqoo|motorola|nothing|marshall|anker|belkin|tp-link|dyson|prestige|pigeon|milton|cello|borosil|braun|garnier|minimalist|lakme|maybelline|nivea|mamaearth|red tape|campus|sparx|wildcraft|american tourister|skybags|safari)\b/i;

function scoreHeroDeal(deal) {
  if (!deal) return 0;
  const isPerm = String(deal.imageUrl || '').includes('media-amazon.com') ? 100 : 0;
  const disc = Number(deal.discountPct) || 0;
  const price = Number(deal.dealPrice) || 0;
  const savings = Number(deal.savings) || 0;
  const isTopBrand = TOP_BRAND_REGEX.test(String(deal.title || ''));
  const isImpulseLoot = price > 0 && price <= 499 && disc >= 50;
  const brandBonus = isTopBrand ? 55 : 0;
  const impulseBonus = isImpulseLoot ? 60 : (price > 0 && price <= 999 && disc >= 60 ? 30 : 0);
  const savingsBonus = savings >= 5000 ? 35 : savings >= 1500 ? 20 : 0;
  const ratingBonus = (Number(deal.rating) || 0) >= 4.0 ? 15 : 0;
  return isPerm + disc + brandBonus + impulseBonus + savingsBonus + ratingBonus;
}

function selectTopDealsForReels(limit = 50, skipIds = []) {
  const skipSet = new Set(Array.isArray(skipIds) ? skipIds : []);
  const allAmz = loadFeed().filter(d => d && d.type === 'amazon' && d.imageUrl && d.dealPrice && d.mrp);
  const filtered = allAmz.filter(d => !skipSet.has(d.id));
  const deals = (filtered.length ? filtered : allAmz).map(d => ({ ...d }));
  deals.sort((a, b) => scoreHeroDeal(b) - scoreHeroDeal(a));
  if (deals[0]) deals[0].isHero = true;
  return deals.slice(0, limit);
}

function buildPipCardHtml(deal) {
  const disc = Math.round(Number(deal.discountPct || 0));
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 420px;
    height: 520px;
    overflow: hidden;
    background: #0f172a;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    color: #f8fafc;
  }
  .card {
    width: 420px;
    height: 520px;
    padding: 20px;
    border: 4px solid #f5b700;
    border-radius: 28px;
    background: linear-gradient(165deg, #162447 0%, #0b132b 100%);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    text-align: center;
  }
  .badge {
    background: linear-gradient(135deg, #ff3b30, #ff6b00);
    color: #fff;
    font-size: 26px;
    font-weight: 900;
    padding: 8px 22px;
    border-radius: 999px;
  }
  .img-wrap {
    width: 340px;
    height: 270px;
    background: #fff;
    border-radius: 20px;
    padding: 14px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .img-wrap img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
  }
  .price {
    font-size: 46px;
    font-weight: 900;
    color: #ffd166;
    line-height: 1;
  }
  .mrp {
    font-size: 24px;
    color: #94a3b8;
    text-decoration: line-through;
    font-weight: 700;
  }
  .cta {
    font-size: 20px;
    font-weight: 800;
    color: #6ee7b7;
  }
</style>
</head>
<body>
  <div class="card">
    <div class="badge">${disc}% OFF • AMAZON.IN</div>
    <div class="img-wrap"><img src="${escapeHtml(deal.imageUrl)}" alt="Deal" /></div>
    <div class="price">${escapeHtml(formatInr(deal.dealPrice))} <span class="mrp">${escapeHtml(formatInr(deal.mrp))}</span></div>
    <div class="cta">TAP CHANNEL BIO FOR LINK 👆</div>
  </div>
</body>
</html>`;
}

function buildHeroOverlayHtml(deal) {
  const disc = Math.round(Number(deal.discountPct || 0));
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
    background: transparent;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
  }
  .top-pill {
    position: absolute;
    top: 110px;
    left: 50%;
    transform: translateX(-50%);
    background: linear-gradient(135deg, #ff3b30, #ff6b00);
    color: #fff;
    font-size: 38px;
    font-weight: 900;
    padding: 16px 40px;
    border-radius: 999px;
    box-shadow: 0 12px 32px rgba(0,0,0,0.45);
    white-space: nowrap;
  }
  .bottom-cta {
    position: absolute;
    bottom: 130px;
    left: 50%;
    transform: translateX(-50%);
    width: 900px;
    background: linear-gradient(135deg, #f5b700, #ff8c00);
    color: #0b132b;
    border-radius: 24px;
    padding: 20px 30px;
    text-align: center;
    box-shadow: 0 14px 36px rgba(0,0,0,0.5);
  }
  .cta-top { font-size: 34px; font-weight: 900; }
  .cta-sub { font-size: 26px; font-weight: 800; margin-top: 4px; }
</style>
</head>
<body>
  <div class="top-pill">🚨 ${disc}% OFF • ${escapeHtml(formatInr(deal.dealPrice))} (MRP ${escapeHtml(formatInr(deal.mrp))})</div>
  <div class="bottom-cta">
    <div class="cta-top">TAP CHANNEL BIO FOR DIRECT LINK 👆</div>
    <div class="cta-sub">Telegram: t.me/loot_era_deals</div>
  </div>
</body>
</html>`;
}

function escapeFfmpegFilterPath(p) {
  return String(p || '').replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function compositeHeroVideo({ rawVideoPath, overlayPngPath, assPath, durationSec, mp4Path }) {
  const escapedAss = assPath ? escapeFfmpegFilterPath(assPath) : '';
  const hasOverlay = Boolean(overlayPngPath && fs.existsSync(overlayPngPath));

  const runCmd = (withSubs) => {
    const args = ['-y', '-i', rawVideoPath];
    if (hasOverlay) args.push('-i', overlayPngPath);

    let chain = '[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1[v0]';
    let lastLabel = '[v0]';
    if (hasOverlay) {
      chain += `;${lastLabel}[1:v]overlay=0:0[v1]`;
      lastLabel = '[v1]';
    }
    if (withSubs && escapedAss) {
      chain += `;${lastLabel}subtitles='${escapedAss}'[v2]`;
      lastLabel = '[v2]';
    }
    chain += `;${lastLabel}format=yuv420p[vout]`;

    args.push(
      '-filter_complex', chain,
      '-map', '[vout]',
      '-map', '0:a:0?',
      '-t', durationSec.toFixed(2),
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
      mp4Path
    );
    execFileSync('ffmpeg', args, { stdio: 'pipe' });
  };

  try {
    runCmd(true);
  } catch (e) {
    if (escapedAss) runCmd(false);
    else throw e;
  }
}

function compositeStandardPiPVideo({ lipsyncVideoPath, productCardPngPath, assPath, durationSec, mp4Path }) {
  const escapedAss = assPath ? escapeFfmpegFilterPath(assPath) : '';
  const hasPip = Boolean(productCardPngPath && fs.existsSync(productCardPngPath));

  const runCmd = (withSubs) => {
    const args = ['-y', '-i', lipsyncVideoPath];
    if (hasPip) args.push('-i', productCardPngPath);

    let chain = '[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1[v0]';
    let lastLabel = '[v0]';
    if (hasPip) {
      chain += `;[1:v]scale=420:-1[pip];${lastLabel}[pip]overlay=W-w-44:H-h-430[v1]`;
      lastLabel = '[v1]';
    }
    if (withSubs && escapedAss) {
      chain += `;${lastLabel}subtitles='${escapedAss}'[v2]`;
      lastLabel = '[v2]';
    }
    chain += `;${lastLabel}format=yuv420p[vout]`;

    args.push(
      '-filter_complex', chain,
      '-map', '[vout]',
      '-map', '0:a:0?',
      '-t', durationSec.toFixed(2),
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
      mp4Path
    );
    execFileSync('ffmpeg', args, { stdio: 'pipe' });
  };

  try {
    runCmd(true);
  } catch (e) {
    if (escapedAss) runCmd(false);
    else throw e;
  }
}

function compositeLocalPersonaVideo({ personaPngPath, overlayPngPath, productCardPngPath, voiceMp3Path, assPath, durationSec, mp4Path }) {
  const escapedAss = assPath ? escapeFfmpegFilterPath(assPath) : '';
  const hasOverlay = Boolean(overlayPngPath && fs.existsSync(overlayPngPath));
  const hasPip = Boolean(productCardPngPath && fs.existsSync(productCardPngPath));
  const frames = Math.ceil(durationSec * 30);

  const runCmd = (withSubs) => {
    const args = ['-y', '-i', personaPngPath];
    let nextIdx = 1;
    let ovIdx = -1;
    let pipIdx = -1;
    if (hasOverlay) {
      args.push('-i', overlayPngPath);
      ovIdx = nextIdx++;
    }
    if (hasPip) {
      args.push('-i', productCardPngPath);
      pipIdx = nextIdx++;
    }
    args.push('-i', voiceMp3Path);
    const audIdx = nextIdx;

    let chain = `[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,zoompan=z='min(zoom+0.0005,1.08)':d=${frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1080x1920:fps=30,setsar=1[bg]`;
    let lastLabel = '[bg]';
    if (hasOverlay) {
      chain += `;${lastLabel}[${ovIdx}:v]overlay=0:0:eof_action=repeat[vov]`;
      lastLabel = '[vov]';
    }
    if (hasPip) {
      chain += `;[${pipIdx}:v]scale=420:-1[pip];${lastLabel}[pip]overlay=W-w-44:H-h-520:eof_action=repeat[vpip]`;
      lastLabel = '[vpip]';
    }
    if (withSubs && escapedAss) {
      chain += `;${lastLabel}subtitles='${escapedAss}'[vsub]`;
      lastLabel = '[vsub]';
    }
    chain += `;${lastLabel}format=yuv420p[vout]`;

    args.push(
      '-filter_complex', chain,
      '-map', '[vout]',
      '-map', `${audIdx}:a:0`,
      '-t', durationSec.toFixed(2),
      '-af', 'apad',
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
      mp4Path
    );
    execFileSync('ffmpeg', args, { stdio: 'pipe' });
  };

  try {
    runCmd(true);
  } catch (e) {
    if (escapedAss) runCmd(false);
    else throw e;
  }
}

function findRealPersonaPortrait() {
  const personaDir = path.join(ROOT_DIR, 'assets', 'persona');
  if (!fs.existsSync(personaDir)) return '';
  const files = fs.readdirSync(personaDir)
    .filter(f => /^real-female-.*\.(png|jpg|jpeg)$/i.test(f))
    .sort();
  return files.length ? path.join(personaDir, files[0]) : '';
}

function generateHfTalkingHead(imagePath, audioPath, outPath) {
  if (!process.env.HF_TOKEN || !imagePath || !audioPath) return null;
  const scriptPath = path.join(ROOT_DIR, 'hf-talking-head.py');
  if (!fs.existsSync(scriptPath)) return null;

  const pyBins = ['python3', 'python'];
  for (const py of pyBins) {
    try {
      execFileSync(py, [scriptPath, imagePath, audioPath, outPath], {
        stdio: 'inherit',
        timeout: 240000
      });
      if (fs.existsSync(outPath) && fs.statSync(outPath).size > 5000) {
        return outPath;
      }
    } catch (e) {
      if (e && e.code === 'ENOENT') continue;
      return null;
    }
  }
  return null;
}

function compositeTalkingInfluencerVideo({ talkingVideoPath, overlayPngPath, productCardPngPath, voiceMp3Path, assPath, durationSec, mp4Path }) {
  const escapedAss = assPath ? escapeFfmpegFilterPath(assPath) : '';
  const hasOverlay = Boolean(overlayPngPath && fs.existsSync(overlayPngPath));
  const hasPip = Boolean(productCardPngPath && fs.existsSync(productCardPngPath));

  const runCmd = (withSubs) => {
    const args = ['-y', '-stream_loop', '-1', '-i', talkingVideoPath];
    let nextIdx = 1;
    let ovIdx = -1;
    let pipIdx = -1;
    if (hasOverlay) {
      args.push('-i', overlayPngPath);
      ovIdx = nextIdx++;
    }
    if (hasPip) {
      args.push('-i', productCardPngPath);
      pipIdx = nextIdx++;
    }
    args.push('-i', voiceMp3Path);
    const audIdx = nextIdx;

    let chain = '[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,fps=30[bg]';
    let lastLabel = '[bg]';
    if (hasOverlay) {
      chain += `;${lastLabel}[${ovIdx}:v]overlay=0:0:eof_action=repeat[vov]`;
      lastLabel = '[vov]';
    }
    if (hasPip) {
      chain += `;[${pipIdx}:v]scale=420:-1[pip];${lastLabel}[pip]overlay=W-w-44:H-h-520:eof_action=repeat[vpip]`;
      lastLabel = '[vpip]';
    }
    if (withSubs && escapedAss) {
      chain += `;${lastLabel}subtitles='${escapedAss}'[vsub]`;
      lastLabel = '[vsub]';
    }
    chain += `;${lastLabel}format=yuv420p[vout]`;

    args.push(
      '-filter_complex', chain,
      '-map', '[vout]',
      '-map', `${audIdx}:a:0`,
      '-t', durationSec.toFixed(2),
      '-af', 'apad',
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
      mp4Path
    );
    execFileSync('ffmpeg', args, { stdio: 'pipe' });
  };

  try {
    runCmd(true);
  } catch (e) {
    if (escapedAss) runCmd(false);
    else throw e;
  }
}

function buildScene1HookHtml(deal, logoDataUri) {
  const disc = Math.round(Number(deal.discountPct || 0));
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
    background: radial-gradient(circle at 50% 24%, #5c190b 0%, #111827 52%, #050814 100%);
    color: #f8fafc;
  }
  .frame {
    width: 1080px;
    height: 1920px;
    padding: 150px 70px 240px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    text-align: center;
  }
  .brand {
    display: inline-flex;
    align-items: center;
    gap: 16px;
    background: rgba(255, 255, 255, 0.08);
    border: 1px solid rgba(255, 255, 255, 0.16);
    padding: 12px 28px;
    border-radius: 999px;
    font-size: 26px;
    font-weight: 800;
  }
  .brand img { width: 42px; height: 42px; border-radius: 50%; object-fit: cover; }
  .mega-badge {
    background: linear-gradient(135deg, #ff2d20, #ff7a00);
    color: #fff;
    font-size: 56px;
    font-weight: 900;
    padding: 22px 54px;
    border-radius: 999px;
    box-shadow: 0 22px 55px rgba(255, 69, 0, 0.5);
    letter-spacing: 1px;
  }
  .headline {
    font-size: 74px;
    font-weight: 900;
    line-height: 1.08;
    color: #ffd166;
    text-shadow: 0 8px 30px rgba(0, 0, 0, 0.55);
  }
  .headline span {
    color: #ff6b6b;
    text-decoration: line-through;
  }
  .stage {
    width: 780px;
    height: 780px;
    background: #ffffff;
    border-radius: 44px;
    padding: 46px;
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 35px 90px rgba(0, 0, 0, 0.65), 0 0 0 6px rgba(245, 183, 0, 0.45);
  }
  .stage img { max-width: 100%; max-height: 100%; object-fit: contain; }
  .sub {
    font-size: 36px;
    font-weight: 800;
    color: #e2e8f0;
    letter-spacing: 0.4px;
  }
</style>
</head>
<body>
  <div class="frame">
    <div class="brand">
      ${logoDataUri ? `<img src="${logoDataUri}" alt="Loot-era" />` : ''}
      <span>@loot_era_deals • Verified Alert</span>
    </div>
    <div class="mega-badge">🚨 ${disc}% OFF LOOT</div>
    <div class="headline">DON'T PAY<br /><span>${escapeHtml(formatInr(deal.mrp))}</span>!</div>
    <div class="stage">
      <img src="${escapeHtml(deal.imageUrl)}" alt="Product" />
    </div>
    <div class="sub">${escapeHtml(cleanSpokenTitle(deal.title))} • ${escapeHtml(prettifySourceName(deal.source))}</div>
  </div>
</body>
</html>`;
}

function buildScene2ShowcaseHtml(deal, logoDataUri) {
  const utilities = extractProductUtilities(deal);
  const featurePills = utilities.length
    ? utilities
    : [`${Math.round(Number(deal.discountPct || 0))}% Verified Price Drop`, 'Limited-Time Amazon Offer'];
  const ratingText = deal.rating
    ? `⭐ ${Number(deal.rating).toFixed(1)}★${deal.reviewCount ? ` (${deal.reviewCount} reviews)` : ''} on Amazon.in`
    : '✅ Verified Live Deal on Amazon.in';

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
    background: radial-gradient(circle at 50% 24%, #1e3a8a 0%, #0f172a 56%, #050814 100%);
    color: #f8fafc;
  }
  .frame {
    width: 1080px;
    height: 1920px;
    padding: 150px 70px 260px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    text-align: center;
  }
  .tag {
    background: rgba(59, 130, 246, 0.22);
    border: 2px solid #60a5fa;
    color: #bfdbfe;
    font-size: 30px;
    font-weight: 800;
    padding: 12px 32px;
    border-radius: 999px;
    letter-spacing: 1px;
    text-transform: uppercase;
  }
  .stage {
    width: 740px;
    height: 680px;
    background: #ffffff;
    border-radius: 40px;
    padding: 40px;
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 32px 80px rgba(0, 0, 0, 0.55);
  }
  .stage img { max-width: 100%; max-height: 100%; object-fit: contain; }
  .title {
    font-size: 44px;
    font-weight: 900;
    line-height: 1.2;
    color: #ffffff;
    max-width: 920px;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .pills {
    width: 900px;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .pill {
    background: rgba(15, 23, 42, 0.9);
    border: 2px solid rgba(56, 189, 248, 0.45);
    border-radius: 22px;
    padding: 20px 28px;
    font-size: 32px;
    font-weight: 800;
    color: #e0f2fe;
  }
  .rating {
    font-size: 30px;
    font-weight: 700;
    color: #ffd166;
  }
</style>
</head>
<body>
  <div class="frame">
    <div class="tag">${escapeHtml(deal.categoryName || 'Top Tech & Deals')} • Spotlight</div>
    <div class="stage">
      <img src="${escapeHtml(deal.imageUrl)}" alt="${escapeHtml(deal.title)}" />
    </div>
    <h1 class="title">${escapeHtml(deal.title)}</h1>
    <div class="pills">
      ${featurePills.map(f => `<div class="pill">⚡ ${escapeHtml(f)}</div>`).join('\n      ')}
    </div>
    <div class="rating">${escapeHtml(ratingText)}</div>
  </div>
</body>
</html>`;
}

function buildScene3PriceDropHtml(deal, logoDataUri) {
  const disc = Math.round(Number(deal.discountPct || 0));
  const saved = deal.savings || Math.max(0, (deal.mrp || 0) - (deal.dealPrice || 0));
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
    background: radial-gradient(circle at 50% 30%, #064e3b 0%, #0b132b 54%, #050814 100%);
    color: #f8fafc;
  }
  .frame {
    width: 1080px;
    height: 1920px;
    padding: 150px 70px 250px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    text-align: center;
  }
  .mini-card {
    width: 880px;
    background: rgba(15, 23, 42, 0.86);
    border: 2px solid rgba(255, 255, 255, 0.16);
    border-radius: 30px;
    padding: 22px 28px;
    display: flex;
    align-items: center;
    gap: 26px;
    text-align: left;
  }
  .mini-thumb {
    width: 170px;
    height: 170px;
    flex-shrink: 0;
    background: #fff;
    border-radius: 22px;
    padding: 12px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .mini-thumb img { max-width: 100%; max-height: 100%; object-fit: contain; }
  .mini-title {
    font-size: 32px;
    font-weight: 800;
    line-height: 1.25;
    color: #f8fafc;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .price-panel {
    width: 900px;
    background: rgba(15, 23, 42, 0.94);
    border: 4px solid #f5b700;
    border-radius: 38px;
    padding: 46px 40px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 20px;
    box-shadow: 0 28px 80px rgba(0, 0, 0, 0.6);
  }
  .mrp-line {
    font-size: 46px;
    font-weight: 800;
    color: #94a3b8;
  }
  .mrp-line span {
    text-decoration: line-through;
    color: #f87171;
  }
  .deal-price {
    font-size: 132px;
    font-weight: 900;
    color: #ffd166;
    line-height: 1;
  }
  .save-pill {
    background: rgba(16, 185, 129, 0.22);
    border: 3px solid #10b981;
    color: #6ee7b7;
    font-size: 38px;
    font-weight: 900;
    padding: 14px 36px;
    border-radius: 999px;
  }
  .cta {
    width: 900px;
    background: linear-gradient(135deg, #f5b700, #ff8c00);
    color: #0b132b;
    border-radius: 28px;
    padding: 30px 36px;
    box-shadow: 0 22px 55px rgba(245, 183, 0, 0.42);
  }
  .cta-top { font-size: 40px; font-weight: 900; }
  .cta-sub { font-size: 28px; font-weight: 800; margin-top: 6px; }
</style>
</head>
<body>
  <div class="frame">
    <div class="mini-card">
      <div class="mini-thumb"><img src="${escapeHtml(deal.imageUrl)}" alt="Deal" /></div>
      <div class="mini-title">${escapeHtml(deal.title)}</div>
    </div>
    <div class="price-panel">
      <div class="mrp-line">MRP: <span>${escapeHtml(formatInr(deal.mrp))}</span></div>
      <div class="deal-price">${escapeHtml(formatInr(deal.dealPrice))}</div>
      <div class="save-pill">YOU SAVE ${escapeHtml(formatInr(saved))} (${disc}% OFF)</div>
    </div>
    <div class="cta">
      <div class="cta-top">TAP CHANNEL BIO FOR DIRECT LINK 👆</div>
      <div class="cta-sub">24×7 Loot Alerts: t.me/loot_era_deals</div>
    </div>
  </div>
</body>
</html>`;
}

function renderFacelessThreeSceneVideo({ scenePngs, voiceMp3Path, assPath, durationSec, mp4Path }) {
  const totalDur = Math.max(10.8, Number(durationSec) || 12);
  const d1 = 2.8;
  const d3 = 4.5;
  const d2 = Math.max(3.5, totalDur - d1 - d3);
  const f1 = Math.max(60, Math.round(d1 * 30));
  const f2 = Math.max(90, Math.round(d2 * 30));
  const f3 = Math.max(90, Math.round(d3 * 30));
  const escapedAss = assPath ? escapeFfmpegFilterPath(assPath) : '';
  const hasVoice = Boolean(voiceMp3Path && fs.existsSync(voiceMp3Path));

  const runCmd = (withSubs) => {
    const args = [
      '-y',
      '-i', scenePngs[0],
      '-i', scenePngs[1],
      '-i', scenePngs[2]
    ];
    if (hasVoice) {
      args.push('-i', voiceMp3Path);
    } else {
      args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100');
    }

    let chain = [
      `[0:v]zoompan=z='min(zoom+0.0012,1.10)':d=${f1}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1080x1920:fps=30,setsar=1[v0]`,
      `[1:v]zoompan=z='min(zoom+0.0005,1.07)':d=${f2}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1080x1920:fps=30,setsar=1[v1]`,
      `[2:v]zoompan=z='min(zoom+0.0007,1.08)':d=${f3}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1080x1920:fps=30,setsar=1[v2]`,
      `[v0][v1][v2]concat=n=3:v=1:a=0[vc]`
    ].join(';');

    if (withSubs && escapedAss) {
      chain += `;[vc]subtitles='${escapedAss}',format=yuv420p[vout]`;
    } else {
      chain += `;[vc]format=yuv420p[vout]`;
    }

    args.push(
      '-filter_complex', chain,
      '-map', '[vout]',
      '-map', '3:a:0',
      '-t', totalDur.toFixed(2)
    );
    if (hasVoice) {
      args.push('-af', 'apad');
    }
    args.push(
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
      mp4Path
    );
    execFileSync('ffmpeg', args, { stdio: 'pipe' });
  };

  try {
    runCmd(true);
  } catch (e) {
    if (escapedAss) runCmd(false);
    else throw e;
  }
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
      <div class="cta-top">TAP CHANNEL BIO FOR DIRECT LINK 👆</div>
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
    `💬 Comment "LINK" to get the direct deal link in your DM 👇`,
    `⚡ Or tap the link in bio / Telegram @loot_era_deals for 24×7 drops!`,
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

function renderHtmlWithChrome(chromeBin, htmlPath, outPngPath, width, height, transparentBg = false) {
  if (!chromeBin) return false;
  const chromeProfile = path.join(os.tmpdir(), 'lootera-chrome-headless');
  if (!fs.existsSync(chromeProfile)) fs.mkdirSync(chromeProfile, { recursive: true });
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--hide-scrollbars',
    '--run-all-compositor-stages-before-draw',
    '--force-device-scale-factor=1',
    '--virtual-time-budget=4500',
    `--user-data-dir=${chromeProfile}`,
    `--window-size=${width},${height}`,
    `--screenshot=${outPngPath}`
  ];
  if (transparentBg) {
    args.push('--default-background-color=00000000');
  }
  args.push(pathToFileURL(htmlPath).href);
  execFileSync(chromeBin, args, { stdio: 'pipe' });
  return fs.existsSync(outPngPath);
}

async function generateReelsPack(countOrOpts = 3) {
  const opts = typeof countOrOpts === 'object' && countOrOpts !== null ? countOrOpts : { count: countOrOpts };
  const count = Math.max(1, Number(opts.count) || 3);
  const skipIds = Array.isArray(opts.skipIds) ? opts.skipIds : [];
  const stageSite = Boolean(opts.stageSite);
  const requestedTier = opts.tier || 'auto';

  const candidates = selectTopDealsForReels(50, skipIds);
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const existing of fs.readdirSync(OUT_DIR)) {
    if (existing.startsWith('reel-')) {
      fs.unlinkSync(path.join(OUT_DIR, existing));
    }
  }

  const chromeBin = findChromeBinary();
  const ffmpegAvailable = hasFfmpeg();
  const replicateReady = hasReplicateToken();
  const personaAssets = getPersonaAssets();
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
    const resolvedTier = requestedTier === 'hero' || requestedTier === 'standard'
      ? requestedTier
      : (idx === 0 && deal.isHero ? 'hero' : 'standard');
    const cleanId = String(deal.id || `deal-${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    const fileBase = `reel-${idx + 1}-${cleanId}`;
    const htmlPath = path.join(OUT_DIR, `${fileBase}.html`);
    const pngPath = path.join(OUT_DIR, `${fileBase}.png`);
    const mp4Path = path.join(OUT_DIR, `${fileBase}.mp4`);

    fs.writeFileSync(htmlPath, buildPosterHtml({ ...deal, imageUrl: inlineImg }, logoDataUri), 'utf8');
    const pngCreated = renderHtmlWithChrome(chromeBin, htmlPath, pngPath, 1080, 1920, false);

    let mp4Created = false;
    let voiceover = null;
    let renderMode = 'silent-motion';

    if (pngCreated && ffmpegAvailable) {
      voiceover = await generateVoiceover(deal, path.join(OUT_DIR, fileBase));
      const durationSec = voiceover ? Math.min(58, Math.max(10.8, voiceover.durationSec + 0.6)) : 11;

      if (process.env.ENABLE_REPLICATE_REELS === 'true' && voiceover && voiceover.mp3Path && replicateReady && personaAssets.readyForGlam) {
        try {
          const rawTalkPath = path.join(OUT_DIR, `${fileBase}-replicate-talk-raw.mp4`);
          const glamPortraitPath = personaAssets.glamRefs[idx % personaAssets.glamRefs.length];
          await generateTalkingInfluencerVideo({
            portraitPath: glamPortraitPath,
            voiceMp3Path: voiceover.mp3Path,
            outPath: rawTalkPath
          });
          const overlayHtmlPath = path.join(OUT_DIR, `${fileBase}-hero-overlay.html`);
          const overlayPngPath = path.join(OUT_DIR, `${fileBase}-hero-overlay.png`);
          const pipHtmlPath = path.join(OUT_DIR, `${fileBase}-pip.html`);
          const pipPngPath = path.join(OUT_DIR, `${fileBase}-pip.png`);
          fs.writeFileSync(overlayHtmlPath, buildHeroOverlayHtml(deal), 'utf8');
          fs.writeFileSync(pipHtmlPath, buildPipCardHtml({ ...deal, imageUrl: inlineImg }), 'utf8');
          const hasOverlay = renderHtmlWithChrome(chromeBin, overlayHtmlPath, overlayPngPath, 1080, 1920, true);
          const hasPip = renderHtmlWithChrome(chromeBin, pipHtmlPath, pipPngPath, 420, 520, false);
          compositeTalkingInfluencerVideo({
            talkingVideoPath: rawTalkPath,
            overlayPngPath: hasOverlay ? overlayPngPath : null,
            productCardPngPath: hasPip ? pipPngPath : null,
            voiceMp3Path: voiceover.mp3Path,
            assPath: voiceover.assPath,
            durationSec,
            mp4Path
          });
          mp4Created = fs.existsSync(mp4Path);
          if (mp4Created) renderMode = 'replicate-real-influencer';
        } catch (err) {
          console.warn(`⚠️ Replicate talking influencer failed (${err.message}); falling back to 3-scene showcase.`);
        }
      }

      if (!mp4Created) {
        try {
        const sceneHtmlBuilders = [buildScene1HookHtml, buildScene2ShowcaseHtml, buildScene3PriceDropHtml];
        const scenePngs = [];
        for (let s = 0; s < sceneHtmlBuilders.length; s++) {
          const sHtmlPath = path.join(OUT_DIR, `${fileBase}-s${s + 1}.html`);
          const sPngPath = path.join(OUT_DIR, `${fileBase}-s${s + 1}.png`);
          fs.writeFileSync(sHtmlPath, sceneHtmlBuilders[s]({ ...deal, imageUrl: inlineImg }, logoDataUri), 'utf8');
          if (renderHtmlWithChrome(chromeBin, sHtmlPath, sPngPath, 1080, 1920, false)) {
            scenePngs.push(sPngPath);
          }
        }
        if (scenePngs.length === 3) {
          renderFacelessThreeSceneVideo({
            scenePngs,
            voiceMp3Path: voiceover ? voiceover.mp3Path : null,
            assPath: voiceover ? voiceover.assPath : null,
            durationSec,
            mp4Path
          });
          mp4Created = fs.existsSync(mp4Path);
          if (mp4Created) {
            renderMode = voiceover ? 'faceless-3scene-showcase' : 'faceless-3scene-silent';
          }
        }
      } catch (err) {
        console.warn(`⚠️ 3-scene showcase render failed (${err.message}); falling back to poster zoompan.`);
      }
      }

      if (!mp4Created && voiceover && voiceover.mp3Path) {
        const frames = Math.ceil(durationSec * 30);
        const zoomFilter = `zoompan=z='min(zoom+0.0006,1.10)':d=${frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1080x1920:fps=30`;
        const escapedAss = voiceover.assPath ? escapeFfmpegFilterPath(voiceover.assPath) : '';
        const vfWithCaptions = escapedAss
          ? `${zoomFilter},subtitles='${escapedAss}',format=yuv420p`
          : `${zoomFilter},format=yuv420p`;

        const runVoiceFfmpeg = (vfFilter) => {
          execFileSync('ffmpeg', [
            '-y',
            '-i', pngPath,
            '-i', voiceover.mp3Path,
            '-map', '0:v:0',
            '-map', '1:a:0',
            '-t', durationSec.toFixed(2),
            '-vf', vfFilter,
            '-af', 'apad',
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
            mp4Path
          ], { stdio: 'pipe' });
        };

        try {
          runVoiceFfmpeg(vfWithCaptions);
        } catch (errWithSubs) {
          if (escapedAss) {
            runVoiceFfmpeg(`${zoomFilter},format=yuv420p`);
          } else {
            throw errWithSubs;
          }
        }
        mp4Created = fs.existsSync(mp4Path);
        if (mp4Created) {
          renderMode = voiceover.assPath ? 'local-voiceover-captions' : 'local-voiceover';
        }
      } else if (!mp4Created) {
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
    }

    const captions = buildCaptionTexts(deal);
    captionBlocks.push(buildCaptionBlock(deal, idx, fileBase));
    generated.push({
      id: deal.id,
      title: deal.title,
      discountPct: deal.discountPct,
      tier: resolvedTier,
      renderMode,
      deal,
      ...captions,
      voiceoverScript: voiceover ? voiceover.script : null,
      hasVoiceover: Boolean(voiceover && mp4Created),
      hasCaptions: Boolean(voiceover && voiceover.assPath && mp4Created),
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
  const tier = process.argv.includes('--hero')
    ? 'hero'
    : process.argv.includes('--standard')
      ? 'standard'
      : 'auto';
  generateReelsPack({ count, stageSite, tier })
    .then(res => {
      console.log(`🎬 Generated ${res.items.length} vertical 1080x1920 deal promo assets in ${res.outDir}`);
      for (const item of res.items) {
        const modeTag = item.renderMode === 'replicate-real-influencer'
          ? ' [Glamorous Real Influencer + AI Voice + Product PiP]'
          : item.renderMode === 'faceless-3scene-showcase'
            ? ' [3-Scene Faceless Showcase + AI Voice]'
            : item.renderMode === 'faceless-3scene-silent'
              ? ' [3-Scene Faceless Showcase]'
              : item.hasVoiceover
                ? (item.hasCaptions ? ' [AI voiceover + captions]' : ' [AI voiceover]')
                : ' [silent motion]';
        console.log(`   • [${item.discountPct}% OFF]${modeTag} ${item.mp4Path || item.pngPath || item.htmlPath}`);
      }
      console.log(`📝 Ready-to-paste titles & captions: ${res.captionsPath}`);
    })
    .catch(err => {
      console.error('❌ Reels generation error:', err.message);
      process.exit(1);
    });
}

module.exports = {
  generateReelsPack,
  selectTopDealsForReels,
  scoreHeroDeal,
  extractProductUtilities,
  buildVoiceoverScript,
  buildCaptionTexts,
  compositeHeroVideo,
  compositeStandardPiPVideo,
  compositeLocalPersonaVideo,
  compositeTalkingInfluencerVideo,
  renderFacelessThreeSceneVideo
};
