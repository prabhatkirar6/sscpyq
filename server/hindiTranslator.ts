import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { CanonicalQuestion } from '../src/types/content.ts';

export interface HindiTranslationEntry {
  questionText: string;
  options: Record<'a' | 'b' | 'c' | 'd', string> | null;
  solution: string | null;
}

const CACHE_REL_PATH = 'data/quality/hindi_cache.json';

let cacheMap: Map<string, HindiTranslationEntry> | null = null;
let aiClient: GoogleGenAI | null = null;
const modelBlockedUntil = new Map<string, number>();
let gtxBlockedUntil = 0;
const TRANSLATION_MODELS: Array<{ model: string; thinkingLevel: ThinkingLevel }> = [
  { model: 'gemini-3.5-flash-lite', thinkingLevel: ThinkingLevel.MINIMAL },
  { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW },
];

function isModelBlocked(model: string): boolean {
  const until = modelBlockedUntil.get(model) ?? 0;
  return Date.now() < until;
}

function recordModelError(model: string, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('403') || msg.includes('PERMISSION_DENIED') || msg.includes('PerDay')) {
    modelBlockedUntil.set(model, Date.now() + 60 * 60 * 1000);
  } else if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
    modelBlockedUntil.set(model, Date.now() + 25 * 1000);
  }
}
const inFlightMap = new Map<string, Promise<HindiTranslationEntry | null>>();

function getCachePath(): string {
  return path.resolve(process.cwd(), CACHE_REL_PATH);
}

function loadCache(): Map<string, HindiTranslationEntry> {
  if (cacheMap) return cacheMap;
  const fullPath = getCachePath();
  const map = new Map<string, HindiTranslationEntry>();
  if (fs.existsSync(fullPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as Record<string, HindiTranslationEntry>;
      for (const [k, v] of Object.entries(parsed)) {
        if (v && typeof v.questionText === 'string') {
          map.set(k, v);
        }
      }
    } catch (err) {
      console.error('Failed to parse hindi_cache.json:', err);
    }
  }
  cacheMap = map;
  return map;
}

function saveCache(): void {
  if (!cacheMap) return;
  try {
    const obj: Record<string, HindiTranslationEntry> = {};
    for (const [k, v] of cacheMap.entries()) {
      obj[k] = v;
    }
    const targetPath = getCachePath();
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, JSON.stringify(obj), 'utf8');
  } catch (err) {
    console.error('Failed to persist hindi_cache.json:', err);
  }
}

function getAi(): GoogleGenAI | null {
  if (TRANSLATION_MODELS.every((m) => isModelBlocked(m.model))) return null;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  if (!aiClient) {
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return aiClient;
}

export function getCachedHindi(canonicalId: string): HindiTranslationEntry | undefined {
  return loadCache().get(canonicalId);
}

export function hasCachedHindi(canonicalId: string): boolean {
  return loadCache().has(canonicalId);
}

export function isAlreadyHindiOrCached(q: CanonicalQuestion): boolean {
  if (loadCache().has(q.canonicalId)) return true;
  if (!needsTranslation(q.questionText)) {
    const solOk = !q.hasSolution || !q.solution || !needsTranslation(q.solution);
    return solOk;
  }
  return false;
}

function applyCachedEntry(q: CanonicalQuestion, entry: HindiTranslationEntry): CanonicalQuestion {
  return {
    ...q,
    questionText: entry.questionText || q.questionText,
    options: entry.options ?? q.options,
    solution: entry.solution !== undefined ? entry.solution : q.solution,
  };
}

export function applyCachedHindiSync(questions: CanonicalQuestion[]): CanonicalQuestion[] {
  const cache = loadCache();
  const kbCache = loadKbCache();
  return questions.map((q) => {
    const entry = cache.get(q.canonicalId);
    const base = entry ? applyCachedEntry(q, entry) : q;
    return {
      ...base,
      relatedFormulas: base.relatedFormulas?.map((f) => ({
        ...f,
        formulaText: kbCache.get(f.formulaId) ?? f.formulaText,
      })),
      relatedRules: base.relatedRules?.map((r) => ({
        ...r,
        ruleText: kbCache.get(r.ruleId) ?? r.ruleText,
      })),
      relatedTricks: base.relatedTricks?.map((t) => ({
        ...t,
        trickText: kbCache.get(t.trickId) ?? t.trickText,
      })),
    };
  });
}

export function applyCachedKbHindiSync<T extends object>(
  items: T[],
  idKey: keyof T,
  textKey: keyof T,
): T[] {
  const kbCache = loadKbCache();
  return items.map((item) => {
    const id = String(item[idKey] ?? '');
    const cached = id ? kbCache.get(id) : undefined;
    return cached ? { ...item, [textKey]: cached } : item;
  });
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function needsTranslation(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  // Pure numeric / math symbol / URL image token / algebraic expressions don't need network translation
  const stripped = trimmed
    .replace(/\[IMAGE:\s*https?:\/\/[^\]]+\]/gi, '')
    .replace(
      /(?:sin|cos|tan|cot|sec|cosec|log|ln|mod|min|max|LCM|HCF|CP|SP|MP|SI|CI|MDH|VBODMAS|BODMAS|SSS|SAS|ASA|AAS|RHS|ASS|BPT|DCT|TCT|LSA|TSA|CSA|GP|AP|HP|DI|SD|MD|CV|ASTC|SSC|CGL|CHSL|Tier)/gi,
      ' ',
    )
    .replace(/\b[a-zA-Z]\b/g, ' ')
    .replace(/\b\d*[a-zA-Z]{1,3}\b(?=\s*[=+\-×÷*/^()[\]²,³⁴⁵⁶⁷⁸⁹⁰ⁿᵐ]|$)/g, ' ')
    .replace(/[\d\s.,+\-×÷=*/%^()[\]{}<>:;|₹$°√πθ∠△αβγ∓±⁰¹²³⁴⁵⁶⁷⁸⁹ⁿᵐ·]+/g, ' ')
    .trim();
  // If Devanagari script is already present and only short math variables remain, skip translation
  if (/[\u0900-\u097F]/.test(stripped) && !/[a-zA-Z]{4,}/.test(stripped)) {
    return false;
  }
  return /[a-zA-Z]{3,}/.test(stripped);
}

function maskImages(text: string): { masked: string; tokens: string[] } {
  const tokens: string[] = [];
  const masked = text.replace(/\[IMAGE:\s*(https?:\/\/[^\]]+)\]/gi, (full) => {
    const idx = tokens.length;
    tokens.push(full.trim());
    return ` [[IMG_${idx}]] `;
  });
  return { masked, tokens };
}

function unmaskImages(text: string, tokens: string[]): string {
  let out = text;
  tokens.forEach((tok, idx) => {
    const pattern = new RegExp(`\\[\\[\\s*IMG_${idx}\\s*\\]\\]`, 'gi');
    out = out.replace(pattern, ` ${tok} `);
  });
  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

export async function translateTextToHindiGtx(rawText: string): Promise<string> {
  if (Date.now() < gtxBlockedUntil || !rawText || !needsTranslation(rawText)) return rawText;
  const { masked, tokens } = maskImages(rawText);
  const clipped = masked.slice(0, 2600);
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=hi&dt=t&q=${encodeURIComponent(clipped)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    if (res.status === 429 || res.status === 403) {
      gtxBlockedUntil = Date.now() + 10 * 60 * 1000;
      return rawText;
    }
    if (!res.ok) return rawText;
    const data = (await res.json()) as Array<Array<[string, ...unknown[]]>>;
    const translated = Array.isArray(data?.[0])
      ? data[0].map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : '')).join('')
      : rawText;
    return unmaskImages(translated || rawText, tokens);
  } catch {
    return rawText;
  }
}

const KB_CACHE_REL_PATH = 'data/quality/hindi_kb_cache.json';
let kbCacheMap: Map<string, string> | null = null;
const kbInFlight = new Map<string, Promise<string>>();

function getKbCachePath(): string {
  return path.resolve(process.cwd(), KB_CACHE_REL_PATH);
}

function loadKbCache(): Map<string, string> {
  if (kbCacheMap) return kbCacheMap;
  const map = new Map<string, string>();
  const fullPath = getKbCachePath();
  if (fs.existsSync(fullPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as Record<string, string>;
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') map.set(k, v);
      }
    } catch (err) {
      console.error('Failed to parse hindi_kb_cache.json:', err);
    }
  }
  kbCacheMap = map;
  return map;
}

function saveKbCache(): void {
  if (!kbCacheMap) return;
  try {
    const obj: Record<string, string> = {};
    for (const [k, v] of kbCacheMap.entries()) {
      obj[k] = v;
    }
    const targetPath = getKbCachePath();
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, JSON.stringify(obj), 'utf8');
  } catch (err) {
    console.error('Failed to persist hindi_kb_cache.json:', err);
  }
}

async function translateKbBatchWithGemini(
  missing: Array<{ id: string; text: string }>,
): Promise<Map<string, string>> {
  const translatedMap = new Map<string, string>();
  const ai = getAi();
  if (!ai || missing.length === 0) return translatedMap;

  const CHUNK = 25;
  for (let i = 0; i < missing.length; i += CHUNK) {
    const chunk = missing.slice(i, i + CHUNK);
    for (const cfg of TRANSLATION_MODELS) {
      if (isModelBlocked(cfg.model)) continue;
      try {
        const response = await withTimeout(
          ai.models.generateContent({
            model: cfg.model,
            contents: `Translate each SSC Math formula/rule/trick text into PURE HINDI (Devanagari script only). Preserve all math expressions, numbers, variables (x, y, a, b, n, r, t), LaTeX, and symbols verbatim:\n${JSON.stringify(chunk)}`,
            config: {
              systemInstruction:
                'Translate educational math formulas, rules, and short tricks into clear, pure Hindi (Devanagari). Never use Hinglish. Keep mathematical symbols, numbers, variables, and LaTeX intact.',
              thinkingConfig: { thinkingLevel: cfg.thinkingLevel },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: { type: Type.STRING },
                    textHi: { type: Type.STRING },
                  },
                  required: ['id', 'textHi'],
                },
              },
            },
          }),
          25000,
          'Gemini KB Hindi translation',
        );
        const raw = (response.text ?? '').trim();
        if (!raw) continue;
        const parsed = JSON.parse(raw) as Array<{ id: string; textHi: string }>;
        for (const item of parsed) {
          if (item.id && item.textHi && /[\u0900-\u097F]/.test(item.textHi)) {
            translatedMap.set(item.id, item.textHi);
          }
        }
        break;
      } catch (err) {
        recordModelError(cfg.model, err);
      }
    }
  }
  return translatedMap;
}

async function translateKbText(id: string, rawText: string): Promise<string> {
  if (!rawText || !needsTranslation(rawText)) return rawText;
  const cache = loadKbCache();
  const cached = cache.get(id);
  if (cached) return cached;

  const inflight = kbInFlight.get(id);
  if (inflight) return inflight;

  const p = (async () => {
    const translated = await translateTextToHindiGtx(rawText);
    if (/[\u0900-\u097F]/.test(translated)) {
      cache.set(id, translated);
    }
    return translated;
  })().finally(() => {
    kbInFlight.delete(id);
  });

  kbInFlight.set(id, p);
  return p;
}

export async function translateKbItemsToHindi<T extends object>(
  items: T[],
  idKey: keyof T,
  textKey: keyof T,
): Promise<T[]> {
  if (items.length === 0) return items;
  const cache = loadKbCache();
  const cacheBefore = cache.size;

  const missingForGemini: Array<{ id: string; text: string }> = [];
  for (const item of items) {
    const id = String(item[idKey] ?? '');
    const txt = String(item[textKey] ?? '');
    if (!id || !txt || !needsTranslation(txt)) continue;
    if (!cache.has(id)) {
      missingForGemini.push({ id, text: txt });
    }
  }

  if (missingForGemini.length > 0) {
    const gemResults = await translateKbBatchWithGemini(missingForGemini);
    for (const [id, hi] of gemResults.entries()) {
      cache.set(id, hi);
    }
  }

  const results = await Promise.all(
    items.map(async (item) => {
      const id = String(item[idKey] ?? '');
      const txt = String(item[textKey] ?? '');
      if (!id || !txt || !needsTranslation(txt)) return item;
      const hi = cache.get(id) ?? (await translateKbText(id, txt));
      return { ...item, [textKey]: hi };
    }),
  );
  if (cache.size > cacheBefore) {
    saveKbCache();
  }
  return results;
}

async function translateBatchWithGemini(batch: CanonicalQuestion[]): Promise<boolean> {
  const ai = getAi();
  if (!ai || batch.length === 0) return false;

  const payload = batch.map((q) => ({
    canonicalId: q.canonicalId,
    questionText: q.questionText,
    options: q.options ?? { a: '', b: '', c: '', d: '' },
    solution: q.hasSolution && q.solution ? q.solution.slice(0, 1800) : '',
  }));

  const systemInstruction = [
    'You are a strict SSC Mathematics translator converting English exam questions, options, and solutions into PURE HINDI (Devanagari script only).',
    'STRICT RULES:',
    '1. Translate all English words/sentences into natural, formal, grammatically accurate Hindi (Devanagari).',
    '2. NEVER use Hinglish (Romanized Hindi) and NEVER leave English words or explanations untranslated.',
    '3. Preserve ALL numbers, percentages, currency symbols (₹), mathematical symbols (+, −, ×, ÷, =, √, π, θ, °, ∠, △), algebraic variables (x, y, z, A, B, C, P, Q, R, etc.), and LaTeX $...$ expressions verbatim.',
    '4. Preserve ALL `[IMAGE: https://...]` tokens EXACTLY verbatim at their exact position.',
    '5. Keep numeric/symbolic options unchanged, and translate text-based options into pure Hindi.',
    '6. If solution is empty string "", return empty string "".',
  ].join('\n');

  const responseSchema = {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        canonicalId: { type: Type.STRING },
        questionText: { type: Type.STRING },
        optionA: { type: Type.STRING },
        optionB: { type: Type.STRING },
        optionC: { type: Type.STRING },
        optionD: { type: Type.STRING },
        solution: { type: Type.STRING },
      },
      required: ['canonicalId', 'questionText', 'optionA', 'optionB', 'optionC', 'optionD', 'solution'],
    },
  };

  for (const cfg of TRANSLATION_MODELS) {
    if (isModelBlocked(cfg.model)) continue;
    try {
      const response = await withTimeout(
        ai.models.generateContent({
          model: cfg.model,
          contents: `Translate this JSON array of SSC Math PYQs into pure Devanagari Hindi:\n${JSON.stringify(payload)}`,
          config: {
            systemInstruction,
            thinkingConfig: { thinkingLevel: cfg.thinkingLevel },
            responseMimeType: 'application/json',
            responseSchema,
          },
        }),
        25000,
        'Gemini PYQ Hindi translation',
      );

      const rawText = (response.text ?? '').trim();
      if (!rawText) continue;

      const parsed = JSON.parse(rawText) as Array<{
        canonicalId: string;
        questionText: string;
        optionA: string;
        optionB: string;
        optionC: string;
        optionD: string;
        solution: string;
      }>;

      const cache = loadCache();
      const byId = new Map(batch.map((q) => [q.canonicalId, q]));
      let updated = 0;

      for (const item of parsed) {
        const orig = byId.get(item.canonicalId);
        if (!orig) continue;
        cache.set(item.canonicalId, {
          questionText: item.questionText || orig.questionText,
          options: orig.options
            ? {
                a: item.optionA || orig.options.a,
                b: item.optionB || orig.options.b,
                c: item.optionC || orig.options.c,
                d: item.optionD || orig.options.d,
              }
            : null,
          solution: orig.hasSolution ? (item.solution || orig.solution) : null,
        });
        updated++;
      }

      if (updated > 0) {
        saveCache();
        return true;
      }
    } catch (err) {
      recordModelError(cfg.model, err);
    }
  }
  return false;
}

async function translateBatchWithGtxFallback(batch: CanonicalQuestion[]): Promise<void> {
  if (batch.length === 0 || Date.now() < gtxBlockedUntil) return;
  const cache = loadCache();
  let updated = 0;

  await Promise.all(
    batch.map(async (q) => {
      const [hiQuestion, optA, optB, optC, optD, hiSolution] = await Promise.all([
        translateTextToHindiGtx(q.questionText),
        q.options ? translateTextToHindiGtx(q.options.a) : Promise.resolve(''),
        q.options ? translateTextToHindiGtx(q.options.b) : Promise.resolve(''),
        q.options ? translateTextToHindiGtx(q.options.c) : Promise.resolve(''),
        q.options ? translateTextToHindiGtx(q.options.d) : Promise.resolve(''),
        q.hasSolution && q.solution ? translateTextToHindiGtx(q.solution) : Promise.resolve(null),
      ]);

      // Only persist if translation actually returned Devanagari or didn't need translation
      if (!needsTranslation(q.questionText) || /[\u0900-\u097F]/.test(hiQuestion)) {
        cache.set(q.canonicalId, {
          questionText: hiQuestion,
          options: q.options
            ? { a: optA, b: optB, c: optC, d: optD }
            : null,
          solution: q.hasSolution ? hiSolution : null,
        });
        updated++;
      }
    }),
  );

  if (updated > 0) {
    saveCache();
  }
}

async function translateBatch(batch: CanonicalQuestion[]): Promise<void> {
  const ok = await translateBatchWithGemini(batch);
  if (!ok) {
    await translateBatchWithGtxFallback(batch);
  }
}

export function warmHindiCacheInBackground(questions: CanonicalQuestion[]): void {
  if (questions.length === 0 || TRANSLATION_MODELS.every((m) => isModelBlocked(m.model))) return;
  const cache = loadCache();
  const candidates = questions
    .filter((q) => !cache.has(q.canonicalId) && !inFlightMap.has(q.canonicalId) && needsTranslation(q.questionText))
    .slice(0, 12);
  if (candidates.length === 0) return;

  const BATCH_SIZE = 6;
  const chunks: CanonicalQuestion[][] = [];
  for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
    chunks.push(candidates.slice(i, i + BATCH_SIZE));
  }

  // Run sequentially in background so user-facing requests don't contend for Gemini concurrency
  const runner = (async () => {
    for (const chunk of chunks) {
      try {
        await translateBatchWithGemini(chunk);
      } catch {
        // Silent background warmup
      } finally {
        for (const item of chunk) {
          inFlightMap.delete(item.canonicalId);
        }
      }
    }
  })();

  for (const item of candidates) {
    inFlightMap.set(item.canonicalId, runner.then(() => null));
  }
}

export async function translateQuestionsToHindi(
  questions: CanonicalQuestion[],
  options?: { fastTimeoutMs?: number },
): Promise<CanonicalQuestion[]> {
  if (questions.length === 0) return questions;
  const cache = loadCache();

  const missing: CanonicalQuestion[] = [];
  const pendingPromises: Promise<unknown>[] = [];

  for (const q of questions) {
    if (cache.has(q.canonicalId) || !needsTranslation(q.questionText)) continue;
    const existingFlight = inFlightMap.get(q.canonicalId);
    if (existingFlight) {
      pendingPromises.push(existingFlight);
    } else {
      missing.push(q);
    }
  }

  if (missing.length > 0) {
    const BATCH_SIZE = 8;
    const chunks: CanonicalQuestion[][] = [];
    for (let i = 0; i < missing.length; i += BATCH_SIZE) {
      chunks.push(missing.slice(i, i + BATCH_SIZE));
    }

    const chunkPromises = chunks.map(async (chunk) => {
      try {
        await translateBatch(chunk);
      } catch (err) {
        console.error('Hindi translation batch failed:', err instanceof Error ? err.message : err);
      } finally {
        for (const item of chunk) {
          inFlightMap.delete(item.canonicalId);
        }
      }
    });

    for (let idx = 0; idx < chunks.length; idx++) {
      const p = chunkPromises[idx].then(() => null);
      for (const item of chunks[idx]) {
        inFlightMap.set(item.canonicalId, p);
      }
      pendingPromises.push(p);
    }
  }

  if (pendingPromises.length > 0) {
    const waitAll = Promise.all(pendingPromises);
    if (options?.fastTimeoutMs && options.fastTimeoutMs > 0) {
      await Promise.race([
        waitAll,
        new Promise<void>((resolve) => setTimeout(resolve, options.fastTimeoutMs)),
      ]);
    } else {
      await waitAll;
    }
  }

  const translatedQuestions = questions.map((q) => {
    const entry = cache.get(q.canonicalId);
    return entry ? applyCachedEntry(q, entry) : q;
  });

  // Translate attached KB items (formulas, rules, tricks) in parallel via cached KB translator
  return Promise.all(
    translatedQuestions.map(async (q) => {
      const [relatedFormulas, relatedRules, relatedTricks] = await Promise.all([
        q.relatedFormulas?.length
          ? translateKbItemsToHindi(q.relatedFormulas, 'formulaId', 'formulaText')
          : Promise.resolve(q.relatedFormulas),
        q.relatedRules?.length
          ? translateKbItemsToHindi(q.relatedRules, 'ruleId', 'ruleText')
          : Promise.resolve(q.relatedRules),
        q.relatedTricks?.length
          ? translateKbItemsToHindi(q.relatedTricks, 'trickId', 'trickText')
          : Promise.resolve(q.relatedTricks),
      ]);
      return {
        ...q,
        relatedFormulas,
        relatedRules,
        relatedTricks,
      };
    }),
  );
}
