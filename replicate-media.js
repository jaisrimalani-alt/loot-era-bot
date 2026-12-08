'use strict';

const fs = require('fs');
const path = require('path');
const { ROOT_DIR } = require('./build-site');

const REPLICATE_API_BASE = 'https://api.replicate.com/v1';
const PERSONA_DIR = path.join(ROOT_DIR, 'assets', 'persona');

function getReplicateToken() {
  return String(process.env.REPLICATE_API_TOKEN || '').trim();
}

function hasReplicateToken() {
  return Boolean(getReplicateToken());
}

function getPersonaAssets() {
  if (!fs.existsSync(PERSONA_DIR)) {
    return { dir: PERSONA_DIR, refs: [], loops: [], readyForHero: false, readyForStandard: false };
  }
  const files = fs.readdirSync(PERSONA_DIR);
  const refs = files
    .filter(f => /^female-ref-.*\.png$/i.test(f))
    .sort()
    .map(f => path.join(PERSONA_DIR, f));
  const glamRefs = files
    .filter(f => /^glam-indian-.*\.(png|jpg|jpeg)$/i.test(f))
    .sort()
    .map(f => path.join(PERSONA_DIR, f));
  const loops = files
    .filter(f => /^loop-.*\.mp4$/i.test(f))
    .sort()
    .map(f => path.join(PERSONA_DIR, f));

  return {
    dir: PERSONA_DIR,
    refs,
    glamRefs,
    loops,
    readyForGlam: glamRefs.length > 0,
    readyForHero: refs.length > 0,
    readyForStandard: loops.length > 0
  };
}

function fileToDataUri(filePath, contentType) {
  const buf = fs.readFileSync(filePath);
  const mime = contentType || (filePath.endsWith('.png')
    ? 'image/png'
    : filePath.endsWith('.mp3')
      ? 'audio/mpeg'
      : filePath.endsWith('.mp4')
        ? 'video/mp4'
        : 'application/octet-stream');
  return `data:${mime};base64,${buf.toString('base64')}`;
}

async function uploadToReplicate(filePath, contentType) {
  const token = getReplicateToken();
  if (!token) throw new Error('REPLICATE_API_TOKEN is not set');
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`Upload file not found: ${filePath}`);
  }

  const stat = fs.statSync(filePath);
  const mime = contentType || (filePath.endsWith('.png')
    ? 'image/png'
    : filePath.endsWith('.mp3')
      ? 'audio/mpeg'
      : filePath.endsWith('.mp4')
        ? 'video/mp4'
        : 'application/octet-stream');

  try {
    const form = new FormData();
    const bytes = fs.readFileSync(filePath);
    const blob = new Blob([bytes], { type: mime });
    form.append('content', blob, path.basename(filePath));

    const res = await fetch(`${REPLICATE_API_BASE}/files`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form
    });

    if (res.ok) {
      const json = await res.json();
      if (json && json.urls && json.urls.get) {
        return json.urls.get;
      }
    }
  } catch (e) {
    // Fall through to data URI fallback for small files
  }

  if (stat.size <= 4 * 1024 * 1024) {
    return fileToDataUri(filePath, mime);
  }
  throw new Error(`Failed to upload large file (${stat.size} bytes) to Replicate Files API`);
}

function extractOutputUrl(output) {
  if (!output) return '';
  if (typeof output === 'string') return output;
  if (Array.isArray(output)) {
    for (const item of output) {
      if (typeof item === 'string' && item.startsWith('http')) return item;
    }
    return String(output[0] || '');
  }
  if (typeof output === 'object') {
    return output.url || output.video || output.image || '';
  }
  return '';
}

async function runReplicateModel(modelSlug, input, { timeoutMs = 240000 } = {}) {
  const token = getReplicateToken();
  if (!token) throw new Error('REPLICATE_API_TOKEN is not set');

  const endpoint = `${REPLICATE_API_BASE}/models/${modelSlug}/predictions`;
  const createRes = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Prefer: 'wait=60'
    },
    body: JSON.stringify({ input })
  });

  const pred = await createRes.json().catch(() => ({}));
  if (!createRes.ok) {
    throw new Error(`Replicate create failed (${modelSlug}, HTTP ${createRes.status}): ${pred.detail || pred.error || 'unknown error'}`);
  }

  let current = pred;
  const started = Date.now();
  while (current && !['succeeded', 'failed', 'canceled'].includes(current.status)) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`Replicate prediction timed out after ${Math.round(timeoutMs / 1000)}s (${modelSlug})`);
    }
    await new Promise(resolve => setTimeout(resolve, 4000));
    const pollUrl = (current.urls && current.urls.get) || `${REPLICATE_API_BASE}/predictions/${current.id}`;
    const pollRes = await fetch(pollUrl, {
      headers: { Authorization: `Bearer ${token}` }
    });
    current = await pollRes.json().catch(() => ({}));
    if (!pollRes.ok) {
      throw new Error(`Replicate poll failed (HTTP ${pollRes.status}): ${current.detail || current.error || 'unknown error'}`);
    }
  }

  if (!current || current.status !== 'succeeded') {
    throw new Error(`Replicate prediction ${current ? current.status : 'unknown'} (${modelSlug}): ${current && current.error ? current.error : 'no details'}`);
  }

  const outUrl = extractOutputUrl(current.output);
  if (!outUrl) {
    throw new Error(`Replicate prediction succeeded (${modelSlug}) but returned empty output`);
  }
  return outUrl;
}

async function downloadFile(url, destPath) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Download failed (${res.status}) for ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) {
    throw new Error(`Downloaded empty file from ${url}`);
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buf);
  return destPath;
}

async function generateHeroVideo({ deal, voiceMp3Path, outPath, personaRefPath }) {
  const assets = getPersonaAssets();
  const refPath = personaRefPath || assets.refs[0];
  if (!refPath || !fs.existsSync(refPath)) {
    throw new Error('Missing female persona reference image in assets/persona/');
  }
  if (!voiceMp3Path || !fs.existsSync(voiceMp3Path)) {
    throw new Error('Missing voiceover MP3 for Hero S2V generation');
  }

  const imageModel = process.env.REPLICATE_HERO_IMAGE_MODEL || 'black-forest-labs/flux-2-pro';
  const videoModel = process.env.REPLICATE_HERO_VIDEO_MODEL || 'wan-video/wan-2.2-s2v';

  const personaUrl = await uploadToReplicate(refPath, 'image/png');
  const productUrl = deal.imageUrl;
  const prompt = '9:16 vertical shot of the friendly young Indian female 3D animated influencer from image 1 in a warm cozy creator studio with soft fairy lights, happily holding up the exact product from image 2 toward the camera with one hand and gesturing to highlight it with the other, crisp focus on the product, Pixar-style 3D render, vibrant studio lighting';

  const imgInput = imageModel.includes('kontext')
    ? { prompt, input_image: personaUrl, aspect_ratio: '9:16', output_format: 'png' }
    : { prompt, input_images: [personaUrl, productUrl], aspect_ratio: '9:16', output_format: 'png' };

  const keyframeUrl = await runReplicateModel(imageModel, imgInput, { timeoutMs: 180000 });
  const keyframePath = `${outPath}.keyframe.png`;
  await downloadFile(keyframeUrl, keyframePath);

  const audioUrl = await uploadToReplicate(voiceMp3Path, 'audio/mpeg');
  const s2vOutUrl = await runReplicateModel(videoModel, {
    image: keyframeUrl,
    audio: audioUrl,
    prompt: 'Friendly 3D animated female tech reviewer speaking enthusiastically to camera, natural hand gestures showing the product, warm studio lighting'
  }, { timeoutMs: 300000 });

  await downloadFile(s2vOutUrl, outPath);
  return { keyframePath, videoPath: outPath, imageModel, videoModel };
}

async function generateStandardLipSyncVideo({ voiceMp3Path, outPath, loopPath }) {
  const assets = getPersonaAssets();
  const chosenLoop = loopPath || assets.loops[0];
  if (!chosenLoop || !fs.existsSync(chosenLoop)) {
    throw new Error('Missing pre-rendered 3D female loop video in assets/persona/');
  }
  if (!voiceMp3Path || !fs.existsSync(voiceMp3Path)) {
    throw new Error('Missing voiceover MP3 for Standard lip-sync generation');
  }

  const lipsyncModel = process.env.REPLICATE_LIPSYNC_MODEL || 'sync/lipsync-2';
  const [videoUrl, audioUrl] = await Promise.all([
    uploadToReplicate(chosenLoop, 'video/mp4'),
    uploadToReplicate(voiceMp3Path, 'audio/mpeg')
  ]);

  const syncedUrl = await runReplicateModel(lipsyncModel, {
    video: videoUrl,
    audio: audioUrl,
    sync_mode: 'loop'
  }, { timeoutMs: 240000 });

  await downloadFile(syncedUrl, outPath);
  return { videoPath: outPath, loopPath: chosenLoop, lipsyncModel };
}

async function generateTalkingInfluencerVideo({ portraitPath, voiceMp3Path, outPath }) {
  const assets = getPersonaAssets();
  const chosenPortrait = portraitPath || assets.glamRefs[0];
  if (!chosenPortrait || !fs.existsSync(chosenPortrait)) {
    throw new Error('Missing glamorous influencer portrait in assets/persona/');
  }
  if (!voiceMp3Path || !fs.existsSync(voiceMp3Path)) {
    throw new Error('Missing voiceover MP3 for talking influencer video generation');
  }

  const primaryModel = process.env.REPLICATE_TALKING_MODEL || 'bytedance/omni-human';
  const fallbackModel = 'wan-video/wan-2.2-s2v';
  const [imageUrl, audioUrl] = await Promise.all([
    uploadToReplicate(chosenPortrait, 'image/png'),
    uploadToReplicate(voiceMp3Path, 'audio/mpeg')
  ]);

  let usedModel = primaryModel;
  let outUrl = '';
  try {
    const input = primaryModel.includes('wan-')
      ? {
          image: imageUrl,
          audio: audioUrl,
          prompt: 'Glamorous young Indian female lifestyle creator speaking warmly and enthusiastically to camera in a golden-hour modern apartment, natural head nods, expressive eyes, natural blinking, crisp DSLR footage'
        }
      : { image: imageUrl, audio: audioUrl };
    outUrl = await runReplicateModel(primaryModel, input, { timeoutMs: 360000 });
  } catch (err) {
    if (primaryModel === fallbackModel) throw err;
    console.warn(`⚠️ ${primaryModel} failed (${err.message}); retrying with ${fallbackModel}...`);
    usedModel = fallbackModel;
    outUrl = await runReplicateModel(fallbackModel, {
      image: imageUrl,
      audio: audioUrl,
      prompt: 'Glamorous young Indian female lifestyle creator speaking warmly and enthusiastically to camera in a golden-hour modern apartment, natural head nods, expressive eyes, natural blinking, crisp DSLR footage'
    }, { timeoutMs: 360000 });
  }

  await downloadFile(outUrl, outPath);
  return { videoPath: outPath, portraitPath: chosenPortrait, model: usedModel };
}

module.exports = {
  PERSONA_DIR,
  getReplicateToken,
  hasReplicateToken,
  getPersonaAssets,
  uploadToReplicate,
  runReplicateModel,
  downloadFile,
  generateHeroVideo,
  generateStandardLipSyncVideo,
  generateTalkingInfluencerVideo
};
