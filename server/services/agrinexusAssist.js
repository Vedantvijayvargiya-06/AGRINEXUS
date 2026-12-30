import { HttpError } from '../security.js';
import {
  sanitizeControlChars,
  validateEnumField,
  validateStringField,
  VALID_LANGUAGES
} from '../validators.js';
import { createValidatedInteraction, getGeminiConfiguration } from './geminiClient.js';

export const POST_HARVEST_KNOWLEDGE_BASE = [
  {
    topic: 'Tomato Storage & Ripening',
    keywords: ['tomato', 'ripening', 'cold storage', 'chilling injury', 'टमाटर'],
    content_en:
      'Tomatoes should not be stored below 10°C as chilling injury causes loss of flavor and softening. Optimal holding temperature is 12°C-15°C with 85-90% relative humidity.',
    content_hi:
      'टमाटर को 10°C से नीचे स्टोर नहीं करना चाहिए क्योंकि इससे चिलिंग इंजरी (स्वाद खराब और सड़न) हो सकती है। इष्टतम तापमान 12°C-15°C और 85-90% आर्द्रता है।'
  },
  {
    topic: 'Onion Curing & Ventilation',
    keywords: ['onion', 'sprouting', 'curing', 'ventilation', 'storage', 'प्याज'],
    content_en:
      'Onions require thorough field curing (drying the neck) for 5-7 days before storage. Store in well-ventilated sheds at 25-30°C with low humidity (<65%) to prevent black mold and premature sprouting.',
    content_hi:
      'प्याज को भंडारण से पहले 5-7 दिनों तक अच्छी तरह सुखाना (क्योरिंग) आवश्यक है। इसे हवादार गोदाम में 25-30°C पर कम नमी (<65%) में रखें ताकि फफूंद और अंकुरण न हो।'
  },
  {
    topic: 'Grains & Pulses Moisture Control',
    keywords: ['wheat', 'rice', 'chana', 'dal', 'pulses', 'grains', 'moisture', 'weevil', 'गेहूँ', 'चना', 'दाल', 'अनाज'],
    content_en:
      'Dry grains and pulses to 10-12% moisture content before hermetic or gunny-bag stacking on wooden dunnage pallets away from walls to prevent fungal aflatoxin and bruchid/weevil infestation.',
    content_hi:
      'अनाज और दालों को भंडारण से पहले 10-12% नमी तक सुखाएं और दीवार से दूर लकड़ी के पैलेट पर रखें ताकि फफूंद और घुन से सुरक्षा रहे।'
  },
  {
    topic: 'Cluster Pooling Transport',
    keywords: ['cluster', 'pooling', 'truck', 'transport', 'freight', 'share', 'पूलिंग', 'किराया', 'गाड़ी'],
    content_en:
      'Cluster pooling combines harvests from neighboring farmers in a 15km radius into a single large refrigerated truck, reducing per-kg transport freight by up to 60%.',
    content_hi:
      'क्लस्टर पूलिंग 15 किमी के दायरे में आसपास के किसानों की उपज को एक साथ बड़े वाहन में भेजती है, जिससे प्रति किलो परिवहन भाड़ा 60% तक कम हो जाता है।'
  },
  {
    topic: 'Post-Harvest Processing Opportunities',
    keywords: ['process', 'processing', 'puree', 'pulp', 'dehydration', 'chips', 'प्रसंस्करण'],
    content_en:
      'When fresh market prices fall below production costs, diverting produce to processing (puree for tomato, dehydration for onion, chips for potato) locks in a guaranteed minimum floor price.',
    content_hi:
      'जब ताजी मंडी में भाव गिरते हैं, तो उपज को प्रसंस्करण (टमाटर प्यूरी, प्याज निर्जलीकरण, आलू चिप्स) में भेजने से न्यूनतम सुरक्षित आय प्राप्त होती है।'
  }
];

const OUT_OF_SCOPE_PATTERNS = [
  /\b(cricket|ipl|football|soccer|world\s*cup|score|match)\b/i,
  /\b(election|politics|vote|minister|parliament)\b/i,
  /\b(movie|cinema|bollywood|hollywood|netflix|song|actor)\b/i,
  /\b(illness|doctor|medicine|hospital|fever|prescription|cancer)\b/i,
  /\b(crypto|bitcoin|ethereum|forex|stock\s*market|lottery|gambling)\b/i
];

const ASSIST_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    answer: {
      type: 'string',
      description: 'Concise, practical, farmer-friendly answer in the requested language grounded strictly in telemetry, market data, and post-harvest agronomy.'
    },
    grounded: {
      type: 'boolean',
      description: 'True only if the answer relies on provided batch telemetry, live market feed, or verified post-harvest science.'
    },
    uncertain: {
      type: 'boolean',
      description: 'True if the question cannot be answered reliably from available data or agronomy principles.'
    },
    escalate_to_helpdesk: {
      type: 'boolean',
      description: 'True when the farmer should speak with an FPO Agronomist / Market Specialist (low confidence, pesticide dosage, credit/loans, or missing data).'
    },
    confidence_score: {
      type: 'number',
      description: 'Calibrated confidence from 0.0 to 1.0.'
    },
    follow_up_question: {
      type: 'string',
      description: 'Optional short follow-up question in the requested language (empty string if none).'
    }
  },
  required: ['answer', 'grounded', 'uncertain', 'escalate_to_helpdesk', 'confidence_score']
};

function fmtInr(num) {
  return Number(num || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function isHindiQuery(query, userLang) {
  const hindiTriggers = ['क्या', 'कैसे', 'टमाटर', 'प्याज', 'बेचें', 'रखें', 'भाव', 'मंडी', 'कितना'];
  return (
    String(userLang || '').toLowerCase().startsWith('hi') ||
    hindiTriggers.some((char) => String(query || '').includes(char))
  );
}

function extractInteractionText(interaction) {
  if (!interaction) return '';
  if (typeof interaction.output_text === 'string' && interaction.output_text.trim()) {
    return interaction.output_text.trim();
  }
  if (Array.isArray(interaction.steps)) {
    let combined = '';
    for (const step of interaction.steps) {
      if (step?.type === 'model_output' && Array.isArray(step.content)) {
        for (const block of step.content) {
          if (block?.type === 'text' && typeof block.text === 'string') {
            combined += block.text;
          }
        }
      }
    }
    return combined.trim();
  }
  return '';
}

function stripUnsafeMarkup(raw) {
  return sanitizeControlChars(raw)
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .trim();
}

export function validateLlmAssistResponse(rawText, { language = 'en', modelUsed = 'gemini-helium' } = {}) {
  const text = String(rawText || '').trim();
  if (!text) {
    throw new HttpError(502, 'AI model returned an empty response. Please try again.');
  }

  let parsed = null;
  const fencedMatch = text.match(/```json\s*([\s\S]*?)\s*```/i) || text.match(/(\{[\s\S]*\})/);
  const candidateJson = fencedMatch ? fencedMatch[1] : text;
  try {
    parsed = JSON.parse(candidateJson);
  } catch {
    throw new HttpError(502, 'AI model response failed structured output validation.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(502, 'AI model returned an invalid response structure.');
  }

  const cleanAnswer = stripUnsafeMarkup(parsed.answer || '');
  if (cleanAnswer.length < 10) {
    throw new HttpError(502, 'AI model response was incomplete. Please retry.');
  }

  const confidenceRaw = Number(parsed.confidence_score);
  const confidenceScore = Number.isFinite(confidenceRaw)
    ? Math.max(0, Math.min(1, Math.round(confidenceRaw * 100) / 100))
    : 0.75;

  const uncertain = Boolean(parsed.uncertain) || confidenceScore < 0.55;
  const escalateToHelpdesk = Boolean(parsed.escalate_to_helpdesk) || uncertain;
  const grounded = Boolean(parsed.grounded) && !uncertain;
  const followUp = stripUnsafeMarkup(parsed.follow_up_question || '').slice(0, 180);

  return {
    answer: cleanAnswer.slice(0, 2500),
    language: language === 'hi' ? 'hi' : 'en',
    grounded,
    uncertain,
    escalate_to_helpdesk: escalateToHelpdesk,
    confidence_score: confidenceScore,
    follow_up_question: followUp || null,
    model_used: modelUsed,
    validation_status: 'verified',
    source: 'gemini_interactions_api'
  };
}

function buildGroundedContextPrompt({ batchContext, marketContext, fpoName }) {
  const sections = [`FPO Network: ${fpoName}`];

  if (batchContext) {
    const rec = batchContext.recommendation || {};
    sections.push(
      `SELECTED HARVEST BATCH TELEMETRY (Authoritative Q10 Digital Twin — DO NOT alter these numbers):\n` +
        `- Batch Code: ${batchContext.batch_code || 'N/A'}\n` +
        `- Crop: ${batchContext.crop} (${batchContext.crop_name_hi || batchContext.crop})\n` +
        `- Quantity: ${batchContext.quantity_kg ?? 'N/A'} kg\n` +
        `- Current Quality Score: ${Math.round(batchContext.current_quality ?? 0)}%\n` +
        `- Spoilage Risk: ${Math.round(batchContext.spoilage_risk ?? 0)}%\n` +
        `- Remaining Safe Shelf-Life: ${batchContext.remaining_shelf_life_hrs ?? 0} hours (${batchContext.remaining_shelf_life_days ?? 0} days)\n` +
        `- Optimal Recommended Action: ${rec.recommended_title || rec.recommended_action || 'N/A'} (${rec.recommended_title_hi || ''})\n` +
        `- Projected Best Net Income: ₹${fmtInr(rec.best_expected_value)}\n` +
        `- Decision Engine Summary: ${rec.explanation_en || ''}`
    );
  } else {
    sections.push('SELECTED HARVEST BATCH TELEMETRY: None selected (general advisory query).');
  }

  if (Array.isArray(marketContext) && marketContext.length > 0) {
    const lines = marketContext.slice(0, 6).map(
      (m) =>
        `- ${m.crop} at ${m.mandi}: ₹${m.modal_price_per_kg}/kg (Trend: ${m.trend}, Arrivals: ${m.arrivals_tonnes ?? 0}T)`
    );
    sections.push(`LIVE MANDI FEED CONTEXT (Only cite prices listed here):\n${lines.join('\n')}`);
  } else {
    sections.push('LIVE MANDI FEED CONTEXT: No live mandi prices currently available.');
  }

  const kbLines = POST_HARVEST_KNOWLEDGE_BASE.map((doc) => `- ${doc.topic}: ${doc.content_en}`);
  sections.push(`VERIFIED ICAR POST-HARVEST KNOWLEDGE BASE:\n${kbLines.join('\n')}`);

  return sections.join('\n\n');
}

export class AgriNexusAssist {
  static isOutOfScope(query) {
    const clean = String(query || '').trim();
    if (!clean) return false;
    return OUT_OF_SCOPE_PATTERNS.some((rx) => rx.test(clean));
  }

  static buildOutOfScopeResponse(isHindi) {
    if (isHindi) {
      return {
        answer:
          'मुझे केवल कृषि उपज, मंडी भाव, भंडारण, क्लस्टर पूलिंग और फसल गुणवत्ता के प्रश्नों का उत्तर देने के लिए प्रशिक्षित किया गया है। अन्य सहायता के लिए कृपया एफपीओ हेल्पडेस्क से संपर्क करें।',
        language: 'hi',
        grounded: false,
        uncertain: true,
        escalate_to_helpdesk: true,
        confidence_score: 0.0,
        follow_up_question: null,
        model_used: 'domain-guardrail',
        validation_status: 'blocked_out_of_scope',
        source: 'guardrail'
      };
    }
    return {
      answer:
        'I am specialized solely in post-harvest decisions, market intelligence, crop shelf-life, and cluster pooling. For this topic, please contact the FPO Helpdesk.',
      language: 'en',
      grounded: false,
      uncertain: true,
      escalate_to_helpdesk: true,
      confidence_score: 0.0,
      follow_up_question: null,
      model_used: 'domain-guardrail',
      validation_status: 'blocked_out_of_scope',
      source: 'guardrail'
    };
  }

  static async answerWithLlm({
    query,
    userLang = 'en',
    batchContext = null,
    marketContext = null,
    fpoName = 'Kisan Kalyan FPO',
    history = [],
    modelOverride = null
  }) {
    const cleanQuery = validateStringField(query, {
      min: 2,
      max: 1000,
      required: true,
      label: 'Query'
    });
    const lang = validateEnumField(userLang, VALID_LANGUAGES, {
      defaultValue: 'en',
      label: 'Language',
      caseInsensitive: true
    });
    const isHindi = isHindiQuery(cleanQuery, lang);

    if (AgriNexusAssist.isOutOfScope(cleanQuery)) {
      return AgriNexusAssist.buildOutOfScopeResponse(isHindi);
    }

    const { model: configuredModel } = getGeminiConfiguration();
    const targetModel = modelOverride || configuredModel;

    const targetLanguageLabel = isHindi ? 'Hindi (Devanagari script)' : 'English';
    const systemInstruction = [
      'You are AgriNexus Assist, a post-harvest agronomy, Q10 shelf-life, FPO logistics, and Indian mandi decision advisor.',
      `Always respond in ${targetLanguageLabel}. Keep answers clear, concise (under 150 words), actionable, and respectful to Indian farmers.`,
      'STRICT VALIDATION & GROUNDING RULES:',
      '1. Never invent or guess mandi prices, arrival volumes, or weather numbers not explicitly present in the context below.',
      '2. When batch telemetry is provided, use the exact quality %, shelf-life, spoilage risk %, and ₹ income projection from the context without altering them.',
      '3. For chemical pesticide dosages, government loan approvals, legal disputes, or topics outside post-harvest handling/markets, set uncertain=true, escalate_to_helpdesk=true, and confidence_score<=0.45.',
      '4. Do not output HTML tags or code blocks inside the JSON string fields.',
      '',
      buildGroundedContextPrompt({ batchContext, marketContext, fpoName })
    ].join('\n');

    let interactionInput = cleanQuery;
    if (Array.isArray(history) && history.length > 0) {
      const priorSummary = history
        .slice(-6)
        .map((turn) => `${turn.role === 'user' ? 'Farmer' : 'Advisor'}: ${turn.text}`)
        .join('\n');
      interactionInput = `Recent Conversation Context:\n${priorSummary}\n\nCurrent Farmer Question:\n${cleanQuery}`;
    }

    const interaction = await createValidatedInteraction({
      model: targetModel,
      input: interactionInput,
      system_instruction: systemInstruction,
      generation_config: {
        thinking_level: 'low'
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: ASSIST_RESPONSE_SCHEMA
      }
    });

    const rawText = extractInteractionText(interaction);
    return validateLlmAssistResponse(rawText, {
      language: isHindi ? 'hi' : 'en',
      modelUsed: targetModel
    });
  }

  // Synchronous deterministic validator & diagnostic check helper
  static answerQuery({
    query,
    userLang = 'en',
    batchContext = null,
    marketContext = null,
    fpoName = 'Kisan Kalyan FPO'
  }) {
    const qLower = (query || '').toLowerCase().trim();
    const isHindi = isHindiQuery(query, userLang);

    if (AgriNexusAssist.isOutOfScope(query)) {
      return AgriNexusAssist.buildOutOfScopeResponse(isHindi);
    }

    if (batchContext) {
      const crop = batchContext.crop || 'Produce';
      const cropHi = batchContext.crop_name_hi || crop;
      const quality = batchContext.current_quality ?? 90.0;
      const shelfHrs = batchContext.remaining_shelf_life_hrs ?? 72.0;
      const shelfDays = batchContext.remaining_shelf_life_days ?? 3.0;
      const risk = batchContext.spoilage_risk ?? 10.0;
      const rec = batchContext.recommendation || {};
      const bestVal = rec.best_expected_value ?? 0.0;

      const recKeywords = [
        'recommend', 'action', 'why', 'decision', 'what to do', 'store', 'sell',
        'process', 'redirect', 'सलाह', 'सुझाव', 'क्यों', 'क्या करूं', 'बेचूं', 'रखूं'
      ];
      if (recKeywords.some((w) => qLower.includes(w))) {
        const ans = isHindi
          ? `आपके ${cropHi} बैच (गुणवत्ता ${Math.round(quality)}%, शेष जीवन ${shelfDays} दिन) के लिए हमारी प्रणाली **${rec.recommended_title_hi || 'उत्तम विकल्प'}** की सलाह देती है। इससे आपको लगभग **₹${fmtInr(bestVal)}** की अधिकतम शुद्ध आय होगी। ${rec.explanation_hi || ''}`
          : `For your ${crop} batch (Quality: ${Math.round(quality)}%, Remaining Shelf-Life: ${shelfHrs.toFixed(1)} hrs / ${shelfDays} days), the optimal decision is **${rec.recommended_title || 'Sell Now'}**. Projected net realization is **₹${fmtInr(bestVal)}**. ${rec.explanation_en || ''}`;

        return {
          answer: ans,
          language: isHindi ? 'hi' : 'en',
          grounded: true,
          uncertain: false,
          escalate_to_helpdesk: false,
          source: 'batch_digital_twin_and_decision_engine'
        };
      }

      const shelfKeywords = [
        'shelf', 'life', 'spoil', 'decay', 'quality', 'expiry',
        'खराब', 'सड़न', 'गुणवत्ता', 'कितने दिन', 'सेल्फ', 'लाइफ', 'जीवन', 'कितनी'
      ];
      if (shelfKeywords.some((w) => qLower.includes(w))) {
        const ans = isHindi
          ? `आपके ${cropHi} बैच का डिजिटल ट्विन विश्लेषण दर्शाता है कि वर्तमान गुणवत्ता **${Math.round(quality)}%** और खराब होने का जोखिम **${Math.round(risk)}%** है। वर्तमान तापमान पर यह फसल अगले **${shelfDays} दिन (${shelfHrs} घंटे)** तक सुरक्षित रूप से रखी जा सकती है।`
          : `Your ${crop} batch has a computed quality score of **${Math.round(quality)}%** with a spoilage risk of **${Math.round(risk)}%**. At current ambient storage temperature, remaining safe shelf-life is approximately **${shelfDays} days (${shelfHrs} hours)**.`;

        return {
          answer: ans,
          language: isHindi ? 'hi' : 'en',
          grounded: true,
          uncertain: false,
          escalate_to_helpdesk: false,
          source: 'digital_twin_decay_engine'
        };
      }
    }

    const marketKeywords = ['price', 'mandi', 'rate', 'rate kya', 'bhav', 'market', 'भाव', 'रेट', 'मंडी'];
    if (marketKeywords.some((w) => qLower.includes(w)) && marketContext && marketContext.length > 0) {
      const topItems = marketContext.slice(0, 3);
      const ans = isHindi
        ? 'ताजा मंडी भाव (Agmarknet / eNAM लाइव):\n' +
          topItems
            .map((m) => `• ${m.crop} (${m.mandi}): ₹${m.modal_price_per_kg}/किलो (रुझान: ${m.trend})`)
            .join('\n') +
          '\n\nआप किसी विशेष फसल या दूरी के अनुसार भी पूछ सकते हैं।'
        : 'Latest Mandi Prices (Agmarknet / eNAM Synced):\n' +
          topItems
            .map(
              (m) =>
                `• ${m.crop} at ${m.mandi}: ₹${m.modal_price_per_kg}/kg (Trend: ${m.trend}, Arrivals: ${m.arrivals_tonnes ?? 100}T)`
            )
            .join('\n');

      return {
        answer: ans,
        language: isHindi ? 'hi' : 'en',
        grounded: true,
        uncertain: false,
        escalate_to_helpdesk: false,
        source: 'agmarknet_market_feed'
      };
    }

    for (const doc of POST_HARVEST_KNOWLEDGE_BASE) {
      if (doc.keywords.some((k) => qLower.includes(k))) {
        return {
          answer: isHindi ? doc.content_hi : doc.content_en,
          language: isHindi ? 'hi' : 'en',
          grounded: true,
          uncertain: false,
          escalate_to_helpdesk: false,
          source: `icar_kb_${doc.topic}`
        };
      }
    }

    if (isHindi) {
      return {
        answer: `मुझे इस विशिष्ट प्रश्न का निश्चित उत्तर देने के लिए पर्याप्त लाइव डेटा नहीं मिला। गलत अनुमान लगाने के बजाय, मैं आपको ${fpoName} हेल्पडेस्क से जुड़ने की सलाह देता हूँ।`,
        language: 'hi',
        grounded: false,
        uncertain: true,
        escalate_to_helpdesk: true,
        source: 'fallback_confidence_guardrail'
      };
    }

    return {
      answer: `I don't have high enough confidence or specific live telemetry to answer this question accurately. Rather than guessing, I recommend escalating this to your ${fpoName} expert desk.`,
      language: 'en',
      grounded: false,
      uncertain: true,
      escalate_to_helpdesk: true,
      source: 'fallback_confidence_guardrail'
    };
  }
}
