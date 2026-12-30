const Anthropic = require('@anthropic-ai/sdk');

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Behavior labels that match our knowledge base & MonitoringData schema
const VALID_ACTIVITIES = ['sleeping', 'playing', 'eating', 'walking', 'grooming', 'idle'];

/**
 * Analyze a single camera frame for cat behavior using Claude vision.
 * @param {string} base64Image - Base64-encoded JPEG/PNG image (no data URI prefix)
 * @param {string} mediaType   - 'image/jpeg' | 'image/png' | 'image/webp'
 * @param {string} catName     - Cat's name for context
 * @returns {object} analysis result
 */
async function analyzeFrame(base64Image, mediaType = 'image/jpeg', catName = 'the cat') {
  const prompt = `You are a veterinary AI assistant analyzing a live camera frame from a cat monitoring system.

Analyze this image and identify the cat's current behavior and health indicators.

Respond ONLY with valid JSON in this exact format (no markdown, no explanation):
{
  "catDetected": true,
  "activity": "sleeping",
  "confidence": 0.92,
  "description": "The cat is lying on its side in a relaxed sleeping position",
  "indicators": ["relaxed posture", "eyes closed", "slow breathing"],
  "recommendation": "No action needed, cat is resting normally",
  "alertLevel": "normal",
  "posture": "curled",
  "notes": "Cat appears healthy and comfortable"
}

Rules:
- "activity" must be one of: sleeping, playing, eating, walking, grooming, idle
- "alertLevel" must be one of: normal, warning, critical
- "confidence" is 0.0 to 1.0
- "posture" must be one of: curled, stretched, upright, crouched, sitting, unknown — describe the cat's body position
- If no cat is visible, set "catDetected": false and use defaults
- Set alertLevel to "warning" if cat looks distressed, injured, or behaving unusually
- Set alertLevel to "critical" if cat appears to be in medical distress

The cat's name is: ${catName}`;

  const response = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 512,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: mediaType,
              data: base64Image,
            },
          },
          {
            type: 'text',
            text: prompt,
          },
        ],
      },
    ],
  });

  const raw = response.content[0].text.trim();

  // Parse JSON response
  let parsed;
  try {
    // Strip markdown code blocks if present
    const jsonText = raw.replace(/^```json?\n?/, '').replace(/\n?```$/, '');
    parsed = JSON.parse(jsonText);
  } catch {
    // Fallback if Claude returns unexpected format
    return buildFallback('Failed to parse AI response');
  }

  // Sanitize activity field
  if (!VALID_ACTIVITIES.includes(parsed.activity)) {
    parsed.activity = 'idle';
  }

  return {
    catDetected: parsed.catDetected !== false,
    activity: parsed.activity || 'idle',
    confidence: Math.min(1, Math.max(0, parsed.confidence || 0.5)),
    description: parsed.description || '',
    indicators: Array.isArray(parsed.indicators) ? parsed.indicators : [],
    recommendation: parsed.recommendation || 'Continue monitoring',
    alertLevel: ['normal', 'warning', 'critical'].includes(parsed.alertLevel) ? parsed.alertLevel : 'normal',
    posture: parsed.posture || 'unknown',
    notes: parsed.notes || '',
  };
}

/**
 * Auto-identify which registered cat is in the frame, then analyze its behavior.
 * Sends reference photos of all registered cats alongside the live frame to Claude.
 *
 * @param {string} base64Image  - Live frame (base64, no data URI prefix)
 * @param {string} mediaType    - 'image/jpeg' | 'image/png'
 * @param {Array}  cats         - [{_id, name, breed, referencePhoto, referencePhotoType}]
 * @returns {object} { identifiedCatId, identifiedCatName, identificationConfidence, ...behaviorAnalysis }
 */
async function identifyAndAnalyzeFrame(base64Image, mediaType = 'image/jpeg', cats = []) {
  const catsWithPhotos = cats.filter((c) => c.referencePhoto);

  // No reference photos registered — fall back to behavior-only
  if (catsWithPhotos.length === 0) {
    const behavior = await analyzeFrame(base64Image, mediaType, 'unknown cat');
    return { identifiedCatId: null, identifiedCatName: null, identificationConfidence: 0, ...behavior };
  }

  // Build content: reference photos first, then live frame
  const content = [];

  content.push({
    type: 'text',
    text: `You are a veterinary AI assistant for a cat monitoring system.\n\nBelow are reference photos of ${catsWithPhotos.length} registered cat(s), followed by a live camera frame. Identify which registered cat appears in the live frame and analyze its behavior.`,
  });

  for (const cat of catsWithPhotos) {
    content.push({
      type: 'text',
      text: `--- Reference photo of "${cat.name}" (${cat.breed || 'unknown breed'}) ---`,
    });
    content.push({
      type: 'image',
      source: {
        type: 'base64',
        media_type: cat.referencePhotoType || 'image/jpeg',
        data: cat.referencePhoto,
      },
    });
  }

  content.push({ type: 'text', text: '--- Live camera frame to analyze ---' });
  content.push({
    type: 'image',
    source: { type: 'base64', media_type: mediaType, data: base64Image },
  });

  const catNames = catsWithPhotos.map((c) => `"${c.name}"`).join(', ');

  content.push({
    type: 'text',
    text: `Respond ONLY with valid JSON — no markdown, no explanation:
{
  "catDetected": true,
  "identifiedCatName": "Whiskers",
  "identificationConfidence": 0.88,
  "activity": "sleeping",
  "confidence": 0.92,
  "description": "Whiskers is lying stretched out in a deep sleep",
  "indicators": ["relaxed posture", "eyes closed"],
  "recommendation": "No action needed",
  "alertLevel": "normal",
  "posture": "curled",
  "notes": ""
}

Rules:
- "identifiedCatName" must exactly match one of: ${catNames} — or null if you cannot identify the cat or no cat is visible
- "identificationConfidence" is 0.0–1.0 (how sure you are it is that specific registered cat)
- "activity" must be one of: sleeping, playing, eating, walking, grooming, idle
- "posture" must be one of: curled, stretched, upright, crouched, sitting, unknown — describe the cat's body position
- "alertLevel" must be one of: normal, warning, critical
- If no cat is visible at all, set "catDetected": false, "identifiedCatName": null`,
  });

  const response = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 600,
    messages: [{ role: 'user', content }],
  });

  const raw = response.content[0].text.trim();
  let parsed;
  try {
    const jsonText = raw.replace(/^```json?\n?/, '').replace(/\n?```$/, '');
    parsed = JSON.parse(jsonText);
  } catch {
    return { identifiedCatId: null, identifiedCatName: null, identificationConfidence: 0, ...buildFallback('Failed to parse AI response') };
  }

  if (!VALID_ACTIVITIES.includes(parsed.activity)) parsed.activity = 'idle';

  // Match identifiedCatName back to a cat object to get the _id
  const matchedCat = catsWithPhotos.find(
    (c) => c.name.toLowerCase() === (parsed.identifiedCatName || '').toLowerCase()
  );

  return {
    identifiedCatId: matchedCat ? matchedCat._id.toString() : null,
    identifiedCatName: parsed.identifiedCatName || null,
    identificationConfidence: Math.min(1, Math.max(0, parsed.identificationConfidence || 0)),
    catDetected: parsed.catDetected !== false,
    activity: parsed.activity || 'idle',
    confidence: Math.min(1, Math.max(0, parsed.confidence || 0.5)),
    description: parsed.description || '',
    indicators: Array.isArray(parsed.indicators) ? parsed.indicators : [],
    recommendation: parsed.recommendation || 'Continue monitoring',
    alertLevel: ['normal', 'warning', 'critical'].includes(parsed.alertLevel) ? parsed.alertLevel : 'normal',
    posture: parsed.posture || 'unknown',
    notes: parsed.notes || '',
  };
}

/**
 * Detect and analyze ALL cats visible in a single frame simultaneously.
 * Returns an array — one entry per cat detected in the image.
 *
 * @param {string} base64Image - Live frame (base64, no data URI prefix)
 * @param {string} mediaType   - 'image/jpeg' | 'image/png'
 * @param {Array}  cats        - [{_id, name, breed, referencePhoto, referencePhotoType}]
 * @returns {Array} Array of { identifiedCatId, identifiedCatName, identificationConfidence, ...behavior }
 */
async function analyzeAllCatsInFrame(base64Image, mediaType = 'image/jpeg', cats = []) {
  const catsWithPhotos = cats.filter((c) => c.referencePhoto);

  const content = [];

  if (catsWithPhotos.length > 0) {
    content.push({
      type: 'text',
      text: `You are a veterinary AI assistant for a cat monitoring system.\n\nBelow are reference photos of ${catsWithPhotos.length} registered cat(s), followed by a live camera frame. Identify EVERY cat visible in the live frame and analyze each one individually.`,
    });

    for (const cat of catsWithPhotos) {
      content.push({ type: 'text', text: `--- Reference photo of "${cat.name}" (${cat.breed || 'unknown breed'}) ---` });
      content.push({
        type: 'image',
        source: { type: 'base64', media_type: cat.referencePhotoType || 'image/jpeg', data: cat.referencePhoto },
      });
    }
  } else {
    content.push({ type: 'text', text: 'You are a veterinary AI assistant. Analyze the live camera frame below and identify every cat visible.' });
  }

  content.push({ type: 'text', text: '--- Live camera frame ---' });
  content.push({ type: 'image', source: { type: 'base64', media_type: mediaType, data: base64Image } });

  const catNames = catsWithPhotos.map((c) => `"${c.name}"`).join(', ') || 'none registered';

  content.push({
    type: 'text',
    text: `Respond ONLY with valid JSON — no markdown, no explanation.
Return one entry in the "cats" array for EACH cat you can see in the live frame:
{
  "catsDetected": 2,
  "cats": [
    {
      "identifiedCatName": "Whiskers",
      "identificationConfidence": 0.88,
      "activity": "sleeping",
      "confidence": 0.92,
      "description": "Whiskers is lying stretched out on the sofa",
      "indicators": ["relaxed posture", "eyes closed"],
      "recommendation": "No action needed",
      "alertLevel": "normal",
      "posture": "curled",
      "notes": ""
    },
    {
      "identifiedCatName": null,
      "identificationConfidence": 0,
      "activity": "playing",
      "confidence": 0.80,
      "description": "A second cat is batting at a toy",
      "indicators": ["tail upright", "pupils dilated"],
      "recommendation": "Normal play behavior",
      "alertLevel": "normal",
      "posture": "crouched",
      "notes": "Could not match to a registered cat"
    }
  ]
}

Rules:
- "identifiedCatName" must exactly match one of: ${catNames} — or null if you cannot match this cat to a registered one
- "identificationConfidence" is 0.0–1.0
- "activity" must be one of: sleeping, playing, eating, walking, grooming, idle, drinking, fighting, scratching
- "posture" must be one of: curled, stretched, upright, crouched, sitting, unknown
- "alertLevel" must be one of: normal, warning, critical
- If no cats are visible at all, return { "catsDetected": 0, "cats": [] }`,
  });

  const response = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 1200,
    messages: [{ role: 'user', content }],
  });

  const raw = response.content[0].text.trim();
  let parsed;
  try {
    const jsonText = raw.replace(/^```json?\n?/, '').replace(/\n?```$/, '');
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }

  const VALID_ACTS = ['sleeping', 'playing', 'eating', 'walking', 'grooming', 'idle', 'drinking', 'fighting', 'scratching'];

  return (parsed.cats || []).map((p) => {
    if (!VALID_ACTS.includes(p.activity)) p.activity = 'idle';
    const matchedCat = catsWithPhotos.find(
      (c) => p.identifiedCatName && c.name.toLowerCase() === p.identifiedCatName.toLowerCase()
    );
    return {
      identifiedCatId: matchedCat ? matchedCat._id.toString() : null,
      identifiedCatName: p.identifiedCatName || null,
      identificationConfidence: Math.min(1, Math.max(0, p.identificationConfidence || 0)),
      catDetected: true,
      activity: p.activity || 'idle',
      confidence: Math.min(1, Math.max(0, p.confidence || 0.5)),
      description: p.description || '',
      indicators: Array.isArray(p.indicators) ? p.indicators : [],
      recommendation: p.recommendation || 'Continue monitoring',
      alertLevel: ['normal', 'warning', 'critical'].includes(p.alertLevel) ? p.alertLevel : 'normal',
      posture: p.posture || 'unknown',
      notes: p.notes || '',
    };
  });
}

function buildFallback(reason) {
  return {
    catDetected: false,
    activity: 'idle',
    confidence: 0,
    description: reason,
    indicators: [],
    recommendation: 'Check camera feed',
    alertLevel: 'normal',
    zone: 'Unknown',
    posture: 'unknown',
    notes: '',
  };
}

module.exports = { analyzeFrame, identifyAndAnalyzeFrame, analyzeAllCatsInFrame };
