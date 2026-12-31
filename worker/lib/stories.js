import { CATEGORIES, CATEGORY_SLUGS } from '../../shared/categories.js';
import { HttpError, requiredEnv, text } from './http.js';
import { DEFAULT_MODEL, openaiBase } from './openai.js';
import { assertTaskConfigured, checkAiProviders, runAiTask } from './ai/index.js';
import { supabaseRequest } from './supabase.js';

const STORY_FIELDS = {
  category_slug: { type: 'string', enum: CATEGORY_SLUGS },
  title: { type: 'string' },
  summary: { type: 'string' },
  full_story: { type: 'string' },
};

export const MANUAL_STORY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: { ...STORY_FIELDS, verification_notes: { type: 'string' } },
  required: ['category_slug', 'title', 'summary', 'full_story', 'verification_notes'],
};

export const RESEARCH_STORY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: { ...STORY_FIELDS, source_notes: { type: 'string' } },
  required: ['category_slug', 'title', 'summary', 'full_story', 'source_notes'],
};

const CATEGORY_LIST = CATEGORIES.map((item) => item.slug + ' = ' + item.name).join('; ');

// Rules every generated draft follows. Nothing here is a substitute for
// editorial review: every draft is saved as PENDING_APPROVAL.
const SAFETY_RULES = [
  'Never invent beneficiaries, names, quotations, testimonials, statistics, impact figures, locations, dates, GDOF activities, outcomes or funding.',
  'Do not claim GDOF delivered assistance or achieved an outcome unless the supplied material explicitly proves it.',
  'If a fact is uncertain or unsupported, omit it or clearly qualify it. Never disguise an assumption as a fact.',
  'Protect privacy: do not include full names, exact addresses, phone numbers, ID numbers, health details, ages of children or any detail that could identify a vulnerable person, unless the material states that the person consented to being named.',
  'Use respectful, people-first, non-sensational language.',
  'Write a compelling, specific headline (under 90 characters), a 2-3 sentence summary, and a well-structured full_story with short paragraphs separated by blank lines.',
  'Choose exactly one category_slug from the schema.',
  'This is an unpublished draft that requires human editorial review.',
  'GDOF categories: ' + CATEGORY_LIST,
];

function validUrlOrNull(value) {
  const raw = text(value, 2000);
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error();
    return parsed.toString();
  } catch {
    throw new HttpError(400, 'The reference URL must be a valid http:// or https:// address.');
  }
}

export async function getResearch(env, queryText) {
  requiredEnv(env, ['RELIEFWEB_APPNAME']);
  const baseUrl = (env.RELIEFWEB_BASE_URL || 'https://api.reliefweb.int').replace(/\/$/, '');
  const url = baseUrl + '/v2/reports?appname=' + encodeURIComponent(env.RELIEFWEB_APPNAME);
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: { value: text(queryText, 300) || 'humanitarian development food security education livelihoods community' },
        limit: 8,
        profile: 'list',
        fields: { include: ['body', 'date.created', 'theme.name', 'format.name', 'primary_country.name', 'country.name', 'source.name', 'image.url', 'image.url-large', 'image.url-small', 'image.caption', 'image.copyright', 'image.filename'] },
        sort: ['date.created:desc'],
        slim: 1,
      }),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new HttpError(503, 'The ReliefWeb research service did not respond. Try again later or use a manual brief.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.warn('ReliefWeb responded', response.status);
    if (response.status === 403 || response.status === 400) {
      // ReliefWeb only accepts application names it has approved.
      throw new HttpError(503, 'ReliefWeb refused this application name (RELIEFWEB_APPNAME). It must be approved by ReliefWeb (https://apidoc.reliefweb.int/). Until then, use a manual brief.');
    }
    throw new HttpError(503, 'The ReliefWeb research service is unavailable (' + response.status + '). Try again later or use a manual brief.');
  }
  return (data.data || []).map((item) => {
    const fields = item.fields || {};
    return {
      id: item.id,
      title: fields.title || '',
      url: fields.url || ('https://reliefweb.int/node/' + item.id),
      date: fields.date?.created || '',
      country: (Array.isArray(fields.primary_country) ? fields.primary_country[0]?.name : fields.primary_country?.name)
        || (Array.isArray(fields.country) ? fields.country[0]?.name : fields.country?.name) || '',
      source: Array.isArray(fields.source) ? fields.source.map((source) => source.name).filter(Boolean).join(', ') : '',
      themes: Array.isArray(fields.theme) ? fields.theme.map((theme) => theme.name) : [],
      body: String(fields.body || '').slice(0, 9000),
      images: (Array.isArray(fields.image) ? fields.image : fields.image ? [fields.image] : []).map((image) => ({
        url: image['url-large'] || image.url || image['url-small'] || '',
        caption: image.caption || '',
        copyright: image.copyright || '',
        filename: image.filename || '',
      })).filter((image) => /^https:\/\//i.test(image.url)),
    };
  }).filter((item) => item.title && item.url);
}

// Builds the model request for one of the generation modes.
export function buildGenerationRequest(input, research = []) {
  const mode = String(input.generation_mode || input.mode || 'ai').toLowerCase();
  if (mode === 'manual') {
    const brief = text(input.brief || input.story_brief, 20000);
    const sourceMaterial = text(input.source_material || input.sources, 30000);
    const testimonies = text(input.testimonies, 20000);
    const writingIntention = text(input.writing_intention, 3000);
    const testimonyConsent = input.testimony_consent === true;
    if (brief.length < 30) throw new HttpError(400, 'For manual mode, provide a factual brief of at least 30 characters describing the real GDOF activity.');
    if (sourceMaterial.length < 20) throw new HttpError(400, 'For manual mode, provide source material or verification evidence of at least 20 characters.');

    const testimonyRules = testimonies
      ? (testimonyConsent
        ? ['Testimonies are supplied with recorded consent. You may quote them, but only word for word, and only words that appear in the TESTIMONIES section. Attribute quotes the way the testimony itself does; never add names.']
        : ['Testimonies are supplied WITHOUT confirmed consent to quote. Do not quote them and do not name or identify anyone in them; you may only summarise them anonymously and in general terms.'])
      : ['No testimonies are supplied: the story must not contain any quotation.'];

    return {
      generationMode: 'manual',
      schema: MANUAL_STORY_SCHEMA,
      schemaName: 'gdof_manual_story',
      instructions: [
        'You are the editorial writer for Global Development and Opportunity Foundation (GDOF).',
        'Turn the administrator-supplied rough notes or partial draft into a complete, clear, dignified, compelling nonprofit blog/story. The supplied writing intention controls tone, audience, emphasis and structure, but never overrides factual evidence.',
        'Expand short notes into a well-structured article only by adding context, transitions and explanation supported by the evidence. Do not add unsupported facts to make it longer.',
        'Use only facts in the brief, source material and testimonies.',
        ...SAFETY_RULES,
        ...testimonyRules,
        'verification_notes must list what was supplied, every quotation used and its source, what remains unverified, any privacy or consent concerns, and what an editor must check before publication.',
      ].join('\n'),
      input: 'FACTUAL BRIEF / ROUGH NOTES:\n' + brief
        + '\n\nWRITING INTENTION (tone, audience, emphasis and format):\n' + (writingIntention || 'Write a clear, engaging nonprofit blog in a warm, professional and respectful tone.')
        + '\n\nSOURCE MATERIAL / VERIFICATION EVIDENCE:\n' + sourceMaterial
        + '\n\nTESTIMONIES (' + (testimonyConsent ? 'consent to quote recorded' : 'no consent to quote') + '):\n' + (testimonies || 'None supplied')
        + '\n\nOPTIONAL REFERENCE URL:\n' + (text(input.external_reference_url, 2000) || 'Not supplied'),
    };
  }
  if (!['ai', 'research', 'hybrid'].includes(mode)) {
    throw new HttpError(400, 'generation_mode must be manual, ai, research, or hybrid.');
  }
  const requestedCategory = CATEGORIES.find((item) => item.slug === input.category_slug);
  const categoryInstruction = requestedCategory
    ? 'The assigned programme category for this draft is ' + requestedCategory.slug + ' (' + requestedCategory.name + '). You MUST use exactly this category_slug; do not choose another category.'
    : '';
  const researchText = research.map((item, index) => [
    'SOURCE ' + (index + 1),
    'Title: ' + item.title,
    'URL: ' + item.url,
    'Date: ' + item.date,
    'Country: ' + item.country,
    'Publisher: ' + item.source,
    'Themes: ' + item.themes.join(', '),
    'Extract: ' + item.body,
  ].join('\n')).join('\n\n');
  return {
    generationMode: mode === 'hybrid' ? 'hybrid' : 'ai',
    schema: RESEARCH_STORY_SCHEMA,
    schemaName: 'gdof_research_story',
    instructions: [
      'You are the editorial research and impact-story writer for Global Development and Opportunity Foundation (GDOF).',
      'Write an original, responsible, evidence-grounded account of real-world events using only facts explicitly supported by the supplied ReliefWeb material.',
      'This is NOT fiction, a demonstration, a sample scenario, or an imagined beneficiary story. Never invent people, names, ages, locations, dialogue, quotations, emotions, family circumstances, events, outcomes, statistics, dates, GDOF activities, funding, interventions, or achievements.',
      'Write about a specific real event, documented community, humanitarian response, or documented need described by the sources. Keep the people and events as described by the source; do not turn general statistics into a fictional individual case study.',
      'If the supplied reports do not contain enough concrete evidence for a meaningful real-life story, do not pad or dramatise it. Produce a clearly labelled evidence brief describing the documented situation and gaps, or fail generation so the scheduler can try another source/category later.',
      'Clearly distinguish independently documented facts, source-reported claims, and GDOF proposals. Never imply GDOF participated in or funded an event unless supplied evidence proves it.',
      categoryInstruction,
      'If sources describe a general humanitarian issue rather than a GDOF project, frame the result as a contextual issue brief or proposed area of response, not as a GDOF achievement.',
      'Do not quote people from the sources unless the quotation appears word for word in the extract, and attribute it to the publisher.',
      ...SAFETY_RULES,
      'source_notes must identify the evidence used, source names, dates, URLs, and limitations.',
    ].join('\n'),
    input: 'Create one evidence-grounded GDOF story draft from these ReliefWeb records:\n\n' + researchText,
  };
}

// Manual briefs can contain testimonies and personal details, so they are a
// separate AI task (drafting) from ReliefWeb research, each with its own
// administrator-approved providers.
export const generationTask = (mode) => (mode === 'manual' ? 'drafting' : 'research');

export async function generateStory(env, input = {}) {
  requiredEnv(env, ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']);
  const mode = String(input.generation_mode || input.mode || 'ai').toLowerCase();
  const referenceUrl = validUrlOrNull(input.external_reference_url);
  assertTaskConfigured(env, generationTask(mode));

  let research = [];
  if (mode !== 'manual') {
    if (!['ai', 'research', 'hybrid'].includes(mode)) throw new HttpError(400, 'generation_mode must be manual, ai, research, or hybrid.');
    research = await getResearch(env, input.research_query);
    if (!research.length) throw new HttpError(422, 'ReliefWeb returned no matching reports. Try a broader research query.');
  }

  const request = buildGenerationRequest(input, research);
  const ai = await runAiTask(env, generationTask(request.generationMode === 'manual' ? 'manual' : mode), {
    instructions: request.instructions,
    text: request.input,
    schema: request.schema,
    schemaName: request.schemaName,
    maxOutputTokens: 3200,
  });

  const draft = ai.data;
  const requestedCategory = CATEGORIES.find((item) => item.slug === input.category_slug);
  const category = requestedCategory || CATEGORIES.find((item) => item.slug === draft.category_slug);
  if (!category) throw new HttpError(502, 'The AI service returned an unsupported category.');
  if (!text(draft.title, 300) || !text(draft.full_story, 100000)) throw new HttpError(502, 'The AI service returned an empty story. Try again.');

  const storyRecord = {
    category_slug: category.slug,
    generation_mode: request.generationMode,
    title: text(draft.title, 300),
    summary: text(draft.summary, 2000),
    full_story: String(draft.full_story).slice(0, 100000),
    media: research.flatMap((item) => [
      { type: 'source', title: item.title, url: item.url, published_at: item.date || null, publisher: item.source || null, country: item.country || null },
      ...(item.images || []).map((image) => ({ type: 'source_image', url: image.url, caption: image.caption, copyright: image.copyright, filename: image.filename, source_title: item.title, source_url: item.url, publisher: item.source || null })),
    ]),
    external_reference_url: referenceUrl || research[0]?.url || null,
    status: 'PENDING_APPROVAL',
  };
  if (request.generationMode === 'manual') storyRecord.verification_notes = text(draft.verification_notes, 20000);
  else storyRecord.source_notes = text(draft.source_notes, 20000);

  const inserted = await supabaseRequest(env,
    'stories?select=id,category_slug,generation_mode,title,summary,full_story,verification_notes,source_notes,status,created_at',
    { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(storyRecord) });

  return {
    story: Array.isArray(inserted) ? inserted[0] : inserted,
    category,
    generation_mode: request.generationMode,
    source_count: research.length,
    verification_notes: storyRecord.verification_notes || null,
    source_notes: storyRecord.source_notes || null,
    // Internal: recorded in the admin audit log, never returned to callers.
    ai: { provider: ai.provider, model: ai.model, fallback_used: ai.fallback_used },
  };
}

// Admin "Check AI services": confirms the OpenAI key and model and the
// ReliefWeb application name without generating anything. Never returns
// secret values.
export async function checkAiServices(env) {
  const model = env.OPENAI_MODEL || DEFAULT_MODEL;
  const result = { openai: { model, ok: false, message: '' }, reliefweb: { ok: false, message: '' } };

  if (!env.OPENAI_API_KEY) {
    result.openai.message = 'OPENAI_API_KEY is not set on the Worker.';
  } else {
    try {
      const base = openaiBase(env);
      const response = await fetch(base + '/models/' + encodeURIComponent(model), {
        headers: { authorization: 'Bearer ' + env.OPENAI_API_KEY }, signal: AbortSignal.timeout(15000),
      });
      await response.body?.cancel().catch(() => {});
      if (response.ok) { result.openai.ok = true; result.openai.message = 'Key accepted and model ' + model + ' is available.'; }
      else if (response.status === 401 || response.status === 403) result.openai.message = 'OpenAI refused the key (' + response.status + '). Check OPENAI_API_KEY.';
      else if (response.status === 404) result.openai.message = 'The model ' + model + ' is not available to this OpenAI account. Change OPENAI_MODEL in wrangler.toml.';
      else result.openai.message = 'OpenAI responded ' + response.status + '. Try again later.';
    } catch {
      result.openai.message = 'OpenAI did not respond.';
    }
  }

  result.providers = await checkAiProviders(env);

  if (!env.RELIEFWEB_APPNAME) {
    result.reliefweb.message = 'RELIEFWEB_APPNAME is not set. Research mode is unavailable; manual briefs still work.';
  } else {
    try {
      const base = (env.RELIEFWEB_BASE_URL || 'https://api.reliefweb.int').replace(/\/$/, '');
      const response = await fetch(base + '/v2/reports?limit=1&appname=' + encodeURIComponent(env.RELIEFWEB_APPNAME), { signal: AbortSignal.timeout(15000) });
      await response.body?.cancel().catch(() => {});
      if (response.ok) { result.reliefweb.ok = true; result.reliefweb.message = 'Application name accepted.'; }
      else if (response.status === 403 || response.status === 400) result.reliefweb.message = 'ReliefWeb refused the application name (' + response.status + '). It must be approved by ReliefWeb.';
      else result.reliefweb.message = 'ReliefWeb responded ' + response.status + '.';
    } catch {
      result.reliefweb.message = 'ReliefWeb did not respond.';
    }
  }
  return result;
}
