import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import compression from 'compression';
import { createServer as createViteServer } from 'vite';
import { optionalAuth, requireAdmin, requireAuth, type AuthenticatedRequest } from './server/authMiddleware.ts';
import { generateAskAiExplanation } from './server/aiService.ts';
import { getContentStore } from './server/contentStore.ts';
import {
  applyCachedHindiSync,
  applyCachedKbHindiSync,
  isAlreadyHindiOrCached,
  translateKbItemsToHindi,
  translateQuestionsToHindi,
} from './server/hindiTranslator.ts';
import type { AskAiAction, CanonicalQuestion, DifficultyLevel, ExamFamily } from './src/types/content.ts';

function parseCsvParam(val: unknown, maxLen = 200): string[] | undefined {
  if (typeof val !== 'string' || !val.trim()) return undefined;
  return val
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, maxLen);
}

function toStringArray(val: unknown, maxLen = 200): string[] | undefined {
  if (!Array.isArray(val)) return undefined;
  const cleaned = val
    .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    .map((x) => x.trim())
    .slice(0, maxLen);
  return cleaned.length > 0 ? cleaned : undefined;
}

function asyncHandler(
  fn: (req: AuthenticatedRequest, res: express.Response, next: express.NextFunction) => Promise<void> | void,
): express.RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req as AuthenticatedRequest, res, next)).catch(next);
  };
}

const VALID_AI_ACTIONS = new Set<AskAiAction>([
  'SHORT_TRICK',
  'DETAILED_SOLUTION',
  'EXPLAIN_CONCEPT',
  'SIMPLE_HINDI',
  'WHY_OTHERS_WRONG',
  'EXPLAIN_MISTAKE',
  'SIMILAR_EXAMPLE',
]);

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(compression({ threshold: 512 }));
  app.use(express.json({ limit: '2mb' }));

  // Warm the indexed content store once at boot
  const store = getContentStore();

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      readyQuestions: store.facets.counts.readyQuestions,
      totalCanonicalQuestions: store.facets.counts.totalCanonicalQuestions,
      chapters: store.facets.counts.chapters,
      concepts: store.facets.counts.concepts,
    });
  });

  app.get('/api/content/taxonomy', optionalAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.json({
      chapters: store.chapters,
      topics: store.topics,
      subtopics: store.subtopics,
      concepts: store.concepts,
      facets: store.facets,
    });
  });

  app.get('/api/content/manifest', optionalAuth, (_req, res) => {
    res.json({
      phase1PdfCount: store.manifests.phase1PdfCount,
      phase1TotalPages: store.manifests.phase1TotalPages,
      phase2: store.manifests.phase2,
      phase3: store.manifests.phase3,
      phase4: store.manifests.phase4,
      facets: store.facets,
    });
  });

  app.get('/api/content/questions', optionalAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const requestedEligibility = typeof req.query.eligibility === 'string' ? req.query.eligibility : 'READY';
    const eligibility =
      requestedEligibility !== 'READY' && !req.user?.isAdmin
        ? 'READY'
        : (['READY', 'REVIEW_REQUIRED', 'INELIGIBLE', 'ALL'].includes(requestedEligibility)
            ? (requestedEligibility as 'READY' | 'REVIEW_REQUIRED' | 'INELIGIBLE' | 'ALL')
            : 'READY');

    const excludeIdsRaw = parseCsvParam(req.query.excludeIds, 1000);
    const includeIdsRaw = parseCsvParam(req.query.includeIds, 1000);
    const cappedLimit = Math.min(Math.max(Number(req.query.limit ?? 20) || 20, 1), 40);

    const result = store.queryQuestions({
      eligibility,
      chapterIds: parseCsvParam(req.query.chapterIds),
      topicIds: parseCsvParam(req.query.topicIds),
      subtopicIds: parseCsvParam(req.query.subtopicIds),
      conceptIds: parseCsvParam(req.query.conceptIds),
      exams: parseCsvParam(req.query.exams) as ExamFamily[] | undefined,
      years: parseCsvParam(req.query.years),
      tiers: parseCsvParam(req.query.tiers),
      shifts: parseCsvParam(req.query.shifts),
      difficulties: parseCsvParam(req.query.difficulties) as DifficultyLevel[] | undefined,
      authenticity:
        req.query.authenticity === 'OFFICIAL_ONLY' || req.query.authenticity === 'SIMILAR_ONLY'
          ? req.query.authenticity
          : 'ALL',
      hasSolution:
        req.query.hasSolution === 'WITH_SOLUTION' || req.query.hasSolution === 'MISSING_SOLUTION'
          ? req.query.hasSolution
          : 'ALL',
      answerStatuses: parseCsvParam(req.query.answerStatuses),
      search: typeof req.query.search === 'string' ? req.query.search.slice(0, 120) : undefined,
      excludeIds: excludeIdsRaw ? new Set(excludeIdsRaw) : undefined,
      includeIds: includeIdsRaw ? new Set(includeIdsRaw) : undefined,
      page: Number(req.query.page ?? 1) || 1,
      limit: cappedLimit,
      sort:
        req.query.sort === 'year_desc' || req.query.sort === 'year_asc'
          ? req.query.sort
          : 'canonical',
    });

    const hindiItems = await translateQuestionsToHindi(result.items, { fastTimeoutMs: 2200 });
    res.json({ ...result, items: hindiItems });
  }));

  app.post('/api/content/questions/query', optionalAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const body = req.body ?? {};
    const requestedEligibility = typeof body.eligibility === 'string' ? body.eligibility : 'READY';
    const eligibility =
      requestedEligibility !== 'READY' && !req.user?.isAdmin
        ? 'READY'
        : (['READY', 'REVIEW_REQUIRED', 'INELIGIBLE', 'ALL'].includes(requestedEligibility)
            ? (requestedEligibility as 'READY' | 'REVIEW_REQUIRED' | 'INELIGIBLE' | 'ALL')
            : 'READY');

    const toArr = (v: unknown, max = 5000): string[] | undefined =>
      Array.isArray(v)
        ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, max)
        : undefined;

    const excludeIdsArr = toArr(body.excludeIds, 5000);
    const includeIdsArr = toArr(body.includeIds, 5000);
    const cappedLimit = Math.min(Math.max(Number(body.limit ?? 20) || 20, 1), 40);

    const result = store.queryQuestions({
      eligibility,
      chapterIds: toArr(body.chapterIds, 100),
      topicIds: toArr(body.topicIds, 100),
      subtopicIds: toArr(body.subtopicIds, 100),
      conceptIds: toArr(body.conceptIds, 100),
      exams: toArr(body.exams, 20) as ExamFamily[] | undefined,
      years: toArr(body.years, 40),
      tiers: toArr(body.tiers, 20),
      shifts: toArr(body.shifts, 40),
      difficulties: toArr(body.difficulties, 10) as DifficultyLevel[] | undefined,
      authenticity:
        body.authenticity === 'OFFICIAL_ONLY' || body.authenticity === 'SIMILAR_ONLY'
          ? body.authenticity
          : 'ALL',
      hasSolution:
        body.hasSolution === 'WITH_SOLUTION' || body.hasSolution === 'MISSING_SOLUTION'
          ? body.hasSolution
          : 'ALL',
      answerStatuses: toArr(body.answerStatuses, 20),
      search: typeof body.search === 'string' ? body.search.slice(0, 120) : undefined,
      excludeIds: excludeIdsArr ? new Set(excludeIdsArr) : undefined,
      includeIds: includeIdsArr ? new Set(includeIdsArr) : undefined,
      page: Number(body.page ?? 1) || 1,
      limit: cappedLimit,
      sort:
        body.sort === 'year_desc' || body.sort === 'year_asc'
          ? body.sort
          : 'canonical',
    });

    const hindiItems = await translateQuestionsToHindi(result.items, { fastTimeoutMs: 2200 });
    res.json({ ...result, items: hindiItems });
  }));

  app.post('/api/content/questions/by-ids', optionalAuth, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const ids = toStringArray(req.body?.ids, 200) ?? [];
    const items = ids
      .map((id: string) => store.getQuestionWithRelated(id))
      .filter((q: CanonicalQuestion | null): q is CanonicalQuestion => {
        if (!q) return false;
        if (!req.user?.isAdmin && q.eligibilityStatus === 'INELIGIBLE') return false;
        return true;
      });
    const hindiItems = await translateQuestionsToHindi(items);
    res.json({ items: hindiItems });
  }));

  app.post('/api/content/questions/allocate', optionalAuth, asyncHandler(async (req, res) => {
    const body = req.body ?? {};
    const count = Math.min(Math.max(Number(body.count ?? 10) || 10, 1), 40);
    const excludeIds = new Set<string>(toStringArray(body.excludeIds, 5000) ?? []);

    const result = store.allocateQuestions({
      eligibility: 'READY',
      chapterIds: toStringArray(body.chapterIds, 100),
      topicIds: toStringArray(body.topicIds, 100),
      subtopicIds: toStringArray(body.subtopicIds, 100),
      conceptIds: toStringArray(body.conceptIds, 100),
      exams: toStringArray(body.exams, 20) as ExamFamily[] | undefined,
      years: toStringArray(body.years, 40),
      tiers: toStringArray(body.tiers, 20),
      shifts: toStringArray(body.shifts, 40),
      difficulties: toStringArray(body.difficulties, 10) as DifficultyLevel[] | undefined,
      authenticity:
        body.authenticity === 'OFFICIAL_ONLY' || body.authenticity === 'SIMILAR_ONLY'
          ? body.authenticity
          : 'ALL',
      excludeIds,
      count,
      shuffle: body.shuffle !== false,
    });

    const fastTimeoutMs = body.fast ? 2200 : 3500;
    const hindiAllocated = await translateQuestionsToHindi(result.allocated, { fastTimeoutMs });
    res.json({ ...result, allocated: hindiAllocated });
  }));

  app.get('/api/content/offline-bundle', optionalAuth, (_req, res) => {
    const requestedLimit = Math.min(Math.max(Number(_req.query.limit ?? 500) || 500, 100), 800);
    const byChapter = new Map<string, CanonicalQuestion[]>();
    for (const q of store.readyQuestions) {
      if (!isAlreadyHindiOrCached(q)) continue;
      const key = q.chapterId ?? 'OTHER';
      const arr = byChapter.get(key) ?? [];
      arr.push(q);
      byChapter.set(key, arr);
    }

    // Round-robin pick across chapters so every chapter has offline questions ready
    const picked: CanonicalQuestion[] = [];
    const seen = new Set<string>();
    const chapterLists = Array.from(byChapter.values());
    let round = 0;
    while (picked.length < requestedLimit) {
      let addedInRound = false;
      for (const list of chapterLists) {
        if (round < list.length) {
          const item = list[round];
          if (!seen.has(item.canonicalId)) {
            seen.add(item.canonicalId);
            picked.push(store.getQuestionWithRelated(item.canonicalId) ?? item);
            addedInRound = true;
            if (picked.length >= requestedLimit) break;
          }
        }
      }
      if (!addedInRound) break;
      round++;
    }

    if (picked.length < requestedLimit) {
      for (const q of store.readyQuestions) {
        if (picked.length >= requestedLimit) break;
        if (!seen.has(q.canonicalId)) {
          seen.add(q.canonicalId);
          picked.push(store.getQuestionWithRelated(q.canonicalId) ?? q);
        }
      }
    }

    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({
      questions: applyCachedHindiSync(picked),
      formulas: applyCachedKbHindiSync(store.formulas, 'formulaId', 'formulaText'),
      rules: applyCachedKbHindiSync(store.rules, 'ruleId', 'ruleText'),
      tricks: applyCachedKbHindiSync(store.tricks, 'trickId', 'trickText'),
      examples: applyCachedKbHindiSync(store.examples, 'exampleId', 'exampleText'),
      syncedAt: Date.now(),
    });
  });

  app.get('/api/content/formulas', optionalAuth, asyncHandler(async (req, res) => {
    const chapterId = typeof req.query.chapterId === 'string' ? req.query.chapterId : undefined;
    const conceptId = typeof req.query.conceptId === 'string' ? req.query.conceptId : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const page = Math.max(Number(req.query.page ?? 1) || 1, 1);
    const limit = Math.min(Math.max(Number(req.query.limit ?? 30) || 30, 1), 60);

    let list = conceptId ? (store.formulasByConcept.get(conceptId) ?? []) : store.formulas;
    if (chapterId && !conceptId) {
      list = list.filter((f) => f.chapterId === chapterId);
    }
    if (search) {
      list = list.filter((f) => f.formulaText.toLowerCase().includes(search));
    }

    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const slice = list.slice((page - 1) * limit, page * limit);
    const items = await translateKbItemsToHindi(slice, 'formulaId', 'formulaText');
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.json({ items, total, page, limit, totalPages });
  }));

  app.get('/api/content/rules', optionalAuth, asyncHandler(async (req, res) => {
    const chapterId = typeof req.query.chapterId === 'string' ? req.query.chapterId : undefined;
    const conceptId = typeof req.query.conceptId === 'string' ? req.query.conceptId : undefined;
    const page = Math.max(Number(req.query.page ?? 1) || 1, 1);
    const limit = Math.min(Math.max(Number(req.query.limit ?? 30) || 30, 1), 60);

    let list = conceptId ? (store.rulesByConcept.get(conceptId) ?? []) : store.rules;
    if (chapterId && !conceptId) {
      list = list.filter((r) => r.chapterId === chapterId);
    }
    const total = list.length;
    const slice = list.slice((page - 1) * limit, page * limit);
    const items = await translateKbItemsToHindi(slice, 'ruleId', 'ruleText');
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.json({ items, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
  }));

  app.get('/api/content/tricks', optionalAuth, asyncHandler(async (req, res) => {
    const chapterId = typeof req.query.chapterId === 'string' ? req.query.chapterId : undefined;
    const conceptId = typeof req.query.conceptId === 'string' ? req.query.conceptId : undefined;
    const page = Math.max(Number(req.query.page ?? 1) || 1, 1);
    const limit = Math.min(Math.max(Number(req.query.limit ?? 30) || 30, 1), 100);

    let list = conceptId ? (store.tricksByConcept.get(conceptId) ?? []) : store.tricks;
    if (chapterId && !conceptId) {
      list = list.filter((t) => t.chapterId === chapterId);
    }
    const total = list.length;
    const slice = list.slice((page - 1) * limit, page * limit);
    const items = await translateKbItemsToHindi(slice, 'trickId', 'trickText');
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.json({ items, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
  }));

  app.get('/api/content/examples', optionalAuth, asyncHandler(async (req, res) => {
    const chapterId = typeof req.query.chapterId === 'string' ? req.query.chapterId : undefined;
    const conceptId = typeof req.query.conceptId === 'string' ? req.query.conceptId : undefined;
    const page = Math.max(Number(req.query.page ?? 1) || 1, 1);
    const limit = Math.min(Math.max(Number(req.query.limit ?? 20) || 20, 1), 60);

    let list = conceptId ? (store.examplesByConcept.get(conceptId) ?? []) : store.examples;
    if (chapterId && !conceptId) {
      list = list.filter((e) => e.chapterId === chapterId);
    }
    const total = list.length;
    const slice = list.slice((page - 1) * limit, page * limit);
    const items = await translateKbItemsToHindi(slice, 'exampleId', 'exampleText');
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.json({ items, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
  }));

  app.post('/api/ai/ask', optionalAuth, asyncHandler(async (req, res) => {
    const canonicalId = typeof req.body?.canonicalId === 'string' ? req.body.canonicalId.trim() : '';
    const action = typeof req.body?.action === 'string' ? (req.body.action as AskAiAction) : 'DETAILED_SOLUTION';
    const userAnswer = typeof req.body?.userAnswer === 'string' ? req.body.userAnswer.slice(0, 16) : null;
    const customPrompt = typeof req.body?.customPrompt === 'string' ? req.body.customPrompt.slice(0, 500) : undefined;

    if (!canonicalId || !/^[a-zA-Z0-9_-]+$/.test(canonicalId)) {
      res.status(400).json({ error: 'Valid canonicalId is required.' });
      return;
    }
    if (!VALID_AI_ACTIONS.has(action)) {
      res.status(400).json({ error: 'Invalid Ask AI action requested.' });
      return;
    }

    try {
      const result = await generateAskAiExplanation({
        canonicalId,
        action,
        userAnswer,
        customPrompt,
      });
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'AI explanation failed.';
      const status = message.includes('GEMINI_API_KEY')
        ? 503
        : message.toLowerCase().includes('not found')
          ? 404
          : 500;
      res.status(status).json({ error: message });
    }
  }));

  app.get('/api/admin/overview', requireAuth, requireAdmin, (_req, res) => {
    const missingAnswers = store.questions.filter((q) => q.answerStatus === 'ANSWER_MISSING').length;
    const missingSolutions = store.questions.filter((q) => !q.hasSolution).length;
    const reviewRequired = store.questions.filter((q) => q.eligibilityStatus === 'REVIEW_REQUIRED').length;
    const ineligible = store.questions.filter((q) => q.eligibilityStatus === 'INELIGIBLE').length;

    res.json({
      facets: store.facets,
      manifests: store.manifests,
      qualityBreakdown: {
        missingAnswers,
        missingSolutions,
        reviewRequired,
        ineligible,
      },
    });
  });

  app.get('/api/admin/seed-taxonomy', requireAuth, requireAdmin, (_req, res) => {
    res.json({
      subjects: [
        {
          subjectId: 'MATH',
          nameEn: 'SSC Mathematics',
          nameHi: 'SSC गणित',
          totalChapters: store.chapters.length,
          totalReadyQuestions: store.facets.counts.readyQuestions,
        },
      ],
      chapters: store.chapters,
      topics: store.topics,
      subtopics: store.subtopics,
      concepts: store.concepts,
      question_sources: (store.manifests.pdfInventory as Array<Record<string, unknown>>).map((p) => ({
        fileId: String(p.fileId),
        filename: String(p.filename),
        documentType: String(p.documentType ?? ''),
        pageCount: Number(p.pageCount ?? 0),
        processingStatus: String(p.accessibilityStatus ?? 'verified'),
      })),
      exam_metadata: store.facets.exams.map((e) => ({
        metaId: e.family.replace(/\s+/g, '_'),
        examName: e.family,
        tier: 'Tier I',
        paperAuthenticityCategory: 'AGGREGATED_SUMMARY',
        questionCount: e.countReady,
      })),
      content_manifest: [
        {
          manifestId: 'PHASE_4_ACTIVE',
          phase: 'PHASE_4',
          totalCanonicalQuestions: store.facets.counts.totalCanonicalQuestions,
          readyQuestions: store.facets.counts.readyQuestions,
        },
      ],
      tricks: store.tricks,
    });
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Vite dev middleware or static dist serving
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    console.error(`Unhandled error on ${req.method} ${req.path}:`, err);
    const message = err instanceof Error ? err.message : 'Internal server error.';
    res.status(500).json({ error: message });
  });

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`SSC Mathematics Intelligence server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
