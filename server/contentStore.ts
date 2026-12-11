import fs from 'node:fs';
import path from 'node:path';
import type {
  CanonicalQuestion,
  ChapterItem,
  ConceptItem,
  DifficultyLevel,
  EligibilityStatus,
  ExamFamily,
  FormulaItem,
  RuleItem,
  SolvedExampleItem,
  SubtopicItem,
  TaxonomyFacets,
  TopicItem,
  TrickItem,
} from '../src/types/content.ts';
import { getCachedHindi, isAlreadyHindiOrCached, warmHindiCacheInBackground } from './hindiTranslator.ts';

function readJson<T>(relPath: string): T {
  const fullPath = path.resolve(process.cwd(), relPath);
  return JSON.parse(fs.readFileSync(fullPath, 'utf8')) as T;
}

function mapExamFamily(examName: string | null | undefined): ExamFamily | 'OTHER' {
  if (!examName) return 'OTHER';
  const upper = examName.toUpperCase();
  if (upper.includes('CGL')) return 'SSC CGL';
  if (upper.includes('CHSL')) return 'SSC CHSL';
  if (upper.includes('GD')) return 'SSC GD';
  if (upper.includes('CPO')) return 'SSC CPO';
  return 'OTHER';
}

function deriveDifficulty(
  chapterId: string | null,
  tier: string | null,
  questionText: string,
  solution: string | null,
): DifficultyLevel {
  if (tier === 'Tier II') return 'Hard';
  const advChapters = new Set(['CH-22', 'CH-23', 'CH-24', 'CH-25', 'CH-26', 'CH-27', 'CH-28', 'CH-29', 'CH-30', 'CH-31', 'CH-32']);
  const solLen = solution ? solution.length : 0;
  const qLen = questionText.length;
  if (advChapters.has(chapterId ?? '')) {
    return solLen > 240 || qLen > 280 ? 'Hard' : 'Moderate';
  }
  if (solLen > 320 || qLen > 360) return 'Hard';
  if (solLen > 140 || qLen > 180) return 'Moderate';
  return 'Easy';
}

export interface QuestionFilterParams {
  eligibility?: 'READY' | 'REVIEW_REQUIRED' | 'INELIGIBLE' | 'ALL';
  chapterIds?: string[];
  topicIds?: string[];
  subtopicIds?: string[];
  conceptIds?: string[];
  exams?: ExamFamily[];
  years?: string[];
  tiers?: string[];
  shifts?: string[];
  difficulties?: DifficultyLevel[];
  authenticity?: 'ALL' | 'OFFICIAL_ONLY' | 'SIMILAR_ONLY';
  hasSolution?: 'ALL' | 'WITH_SOLUTION' | 'MISSING_SOLUTION';
  answerStatuses?: string[];
  search?: string;
  excludeIds?: Set<string>;
  includeIds?: Set<string>;
  page?: number;
  limit?: number;
  sort?: 'canonical' | 'year_desc' | 'year_asc';
}

export interface ContentStore {
  chapters: ChapterItem[];
  topics: TopicItem[];
  subtopics: SubtopicItem[];
  concepts: ConceptItem[];
  formulas: FormulaItem[];
  rules: RuleItem[];
  tricks: TrickItem[];
  examples: SolvedExampleItem[];
  questions: CanonicalQuestion[];
  readyQuestions: CanonicalQuestion[];
  questionById: Map<string, CanonicalQuestion>;
  chapterById: Map<string, ChapterItem>;
  topicById: Map<string, TopicItem>;
  subtopicById: Map<string, SubtopicItem>;
  conceptById: Map<string, ConceptItem>;
  formulasByConcept: Map<string, FormulaItem[]>;
  rulesByConcept: Map<string, RuleItem[]>;
  tricksByConcept: Map<string, TrickItem[]>;
  tricksByChapter: Map<string, TrickItem[]>;
  rulesByChapter: Map<string, RuleItem[]>;
  examplesByConcept: Map<string, SolvedExampleItem[]>;
  facets: TaxonomyFacets;
  manifests: {
    phase1PdfCount: number;
    phase1TotalPages: number;
    phase2: Record<string, unknown>;
    phase3: Record<string, unknown>;
    phase4: Record<string, unknown>;
    pdfInventory: unknown[];
    verificationQueueSummary: Record<string, unknown>;
    extractionErrors: unknown[];
    unclassifiedSummary: Record<string, unknown>;
    duplicateSummary: Record<string, unknown>;
    duplicateGroupsSample: unknown[];
    unresolvedSample: unknown[];
  };
  queryQuestions: (params: QuestionFilterParams) => {
    items: CanonicalQuestion[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
  allocateQuestions: (params: QuestionFilterParams & { count: number; shuffle?: boolean }) => {
    allocated: CanonicalQuestion[];
    availableRemainingCount: number;
    totalMatchingPoolCount: number;
    excludedCompletedCount: number;
  };
  getQuestionWithRelated: (canonicalId: string) => CanonicalQuestion | null;
}

let cachedStore: ContentStore | null = null;

export function getContentStore(): ContentStore {
  if (cachedStore) return cachedStore;

  const chapterData = readJson<{ chapters: ChapterItem[] }>('data/knowledge_base/chapter_index.json');
  const topicData = readJson<{ topics: TopicItem[] }>('data/knowledge_base/topic_index.json');
  const subtopicData = readJson<{ subtopics: SubtopicItem[] }>('data/knowledge_base/subtopic_index.json');
  const conceptData = readJson<{ concepts: ConceptItem[] }>('data/knowledge_base/concept_index.json');
  const formulaData = readJson<{ formulas: FormulaItem[] }>('data/knowledge_base/formula_index.json');
  const rulesData = readJson<{ rules: RuleItem[] }>('data/knowledge_base/rules_index.json');
  const tricksData = readJson<{ tricks: TrickItem[] }>('data/knowledge_base/tricks_index.json');
  const examplesData = readJson<{ examples: SolvedExampleItem[] }>('data/knowledge_base/examples_index.json');

  const kbManifest = readJson<Record<string, unknown>>('data/knowledge_base/knowledge_base_manifest.json');
  const phase2Manifest = readJson<Record<string, unknown>>('data/extraction/extraction_manifest.json');
  const phase4Manifest = readJson<Record<string, unknown>>('data/quality/phase4_manifest.json');
  const pdfInventory = readJson<{ totalPdfs: number; totalVerifiedPages: number; pdfs: unknown[] }>('data/audit/pdf_inventory.json');
  const verificationQueue = readJson<{ totalVerificationItems: number; countByFileId: Record<string, number> }>('data/extraction/verification_queue.json');
  const extractionErrors = readJson<{ entries: unknown[] }>('data/extraction/extraction_errors.json');
  const unclassifiedData = readJson<{ totalUnclassified: number; countByContentType: Record<string, number>; countByReason: Record<string, number> }>('data/knowledge_base/unclassified_items.json');

  const prodData = readJson<{ questions: Array<Record<string, unknown>> }>('data/quality/production_pyq_index.json');
  const eligData = readJson<{
    canonicalEligibility: Array<{
      canonicalId: string;
      primaryRawId: string;
      memberRawIds: string[];
      eligibilityStatus: EligibilityStatus;
      isMathematics: boolean;
      conceptId: string | null;
      answerStatus: string;
      hasSolution: boolean;
      reasons: string[];
    }>;
  }>('data/quality/question_eligibility.json');
  const dupData = readJson<{
    summary: Record<string, unknown>;
    phase3GroupReviews: unknown[];
    newlyDiscoveredDuplicates: unknown[];
    canonicalIdentities: Array<{
      canonicalId: string;
      primaryRawId: string;
      memberRawIds: string[];
      appearances: CanonicalQuestion['appearances'];
      sourceReferences: CanonicalQuestion['sourceReferences'];
    }>;
  }>('data/quality/duplicate_resolution.json');
  const answerAuditData = readJson<{
    canonicalAnswerAudits: Array<{
      canonicalId: string;
      effectiveCorrectAnswer: string | null;
      answerStatus: CanonicalQuestion['answerStatus'];
      independentSolverResult: string | null;
      hasSolution: boolean;
      solutionStatus: string;
      solutionSource: string | null;
      solutionText: string | null;
    }>;
  }>('data/quality/answer_audit.json');
  const examAuditData = readJson<{
    rawMetadataAudits: Array<{
      rawContentId: string;
      auditedExamName: string;
      auditedExamCycle: number | null;
      auditedExamYear: number | null;
      auditedExamDate: string | null;
      auditedTier: string | null;
      auditedShift: string | null;
      paperSection: string | null;
      paperAuthenticityCategory: string;
      metadataStatus: string;
      flags: string[];
    }>;
  }>('data/quality/exam_metadata_audit.json');
  const verReportData = readJson<{
    records: Array<{
      rawContentId: string;
      chapterId: string | null;
      topicId: string | null;
      subtopicId: string | null;
      conceptId: string | null;
      conceptAuditStatus: string;
    }>;
  }>('data/quality/pyq_verification_report.json');
  const unresolvedData = readJson<{
    summary: Record<string, unknown>;
    nonReadyCanonicalQuestions: unknown[];
  }>('data/quality/unresolved_questions.json');

  // Index raw PYQ texts from Phase 2 extraction files for non-READY canonical items
  const rawPyqMap = new Map<string, Record<string, unknown>>();
  const pyqFiles = [
    'PDF-058_ssc_cgl_solved_papers_maths.json',
    'PDF-059_chsl_maths_mcqs.json',
    'PDF-060_pyq_part_1_maths.json',
    'PDF-061_pyq_part_2_maths.json',
    'PDF-062_pyq_part_3_maths.json',
    'PDF-063_pyq_part_4_maths.json',
  ];
  for (const fname of pyqFiles) {
    const parsed = readJson<{ questions?: Array<Record<string, unknown>> }>(`data/extraction/pyq_questions/${fname}`);
    for (const q of parsed.questions ?? []) {
      if (typeof q.contentId === 'string') {
        rawPyqMap.set(q.contentId, q);
      }
    }
  }

  const chapterById = new Map<string, ChapterItem>(chapterData.chapters.map((c) => [c.chapterId, { ...c, readyPyqCount: 0, totalCanonicalCount: 0 }]));
  const topicById = new Map<string, TopicItem>(topicData.topics.map((t) => [t.topicId, { ...t, readyPyqCount: 0 }]));
  const subtopicById = new Map<string, SubtopicItem>(subtopicData.subtopics.map((s) => [s.subtopicId, { ...s, readyPyqCount: 0 }]));
  const conceptById = new Map<string, ConceptItem>(
    conceptData.concepts.map((c) => [
      c.conceptId,
      {
        conceptId: c.conceptId,
        subtopicId: c.subtopicId,
        topicId: c.topicId,
        chapterId: c.chapterId,
        name: c.name,
        nameHi: c.nameHi,
        summaryHi: c.summaryHi,
        pyqMatchKeywords: c.pyqMatchKeywords,
        readyPyqCount: 0,
        totalCanonicalCount: 0,
        formulaCount: 0,
        ruleCount: 0,
        trickCount: 0,
        exampleCount: 0,
      },
    ]),
  );

  const formulasByConcept = new Map<string, FormulaItem[]>();
  for (const f of formulaData.formulas) {
    if (f.conceptId) {
      const arr = formulasByConcept.get(f.conceptId) ?? [];
      arr.push(f);
      formulasByConcept.set(f.conceptId, arr);
      const con = conceptById.get(f.conceptId);
      if (con) con.formulaCount = (con.formulaCount ?? 0) + 1;
    }
  }

  const rulesByConcept = new Map<string, RuleItem[]>();
  const rulesByChapter = new Map<string, RuleItem[]>();
  for (const r of rulesData.rules) {
    if (r.conceptId) {
      const arr = rulesByConcept.get(r.conceptId) ?? [];
      arr.push(r);
      rulesByConcept.set(r.conceptId, arr);
      const con = conceptById.get(r.conceptId);
      if (con) con.ruleCount = (con.ruleCount ?? 0) + 1;
    }
    if (r.chapterId) {
      const carr = rulesByChapter.get(r.chapterId) ?? [];
      carr.push(r);
      rulesByChapter.set(r.chapterId, carr);
    }
  }

  const tricksByConcept = new Map<string, TrickItem[]>();
  const tricksByChapter = new Map<string, TrickItem[]>();
  for (const t of tricksData.tricks) {
    if (t.conceptId) {
      const arr = tricksByConcept.get(t.conceptId) ?? [];
      arr.push(t);
      tricksByConcept.set(t.conceptId, arr);
      const con = conceptById.get(t.conceptId);
      if (con) con.trickCount = (con.trickCount ?? 0) + 1;
    }
    if (t.chapterId) {
      const carr = tricksByChapter.get(t.chapterId) ?? [];
      carr.push(t);
      tricksByChapter.set(t.chapterId, carr);
    }
  }

  const examplesByConcept = new Map<string, SolvedExampleItem[]>();
  for (const ex of examplesData.examples) {
    if (ex.conceptId) {
      const arr = examplesByConcept.get(ex.conceptId) ?? [];
      arr.push(ex);
      examplesByConcept.set(ex.conceptId, arr);
      const con = conceptById.get(ex.conceptId);
      if (con) con.exampleCount = (con.exampleCount ?? 0) + 1;
    }
  }

  // Lookup maps for Phase 4 quality records
  const prodMap = new Map<string, Record<string, unknown>>();
  for (const q of prodData.questions) {
    prodMap.set(String(q.canonicalId), q);
  }
  const eligMap = new Map(eligData.canonicalEligibility.map((e) => [e.canonicalId, e]));
  const answerAuditMap = new Map(answerAuditData.canonicalAnswerAudits.map((a) => [a.canonicalId, a]));
  const rawMetaMap = new Map(examAuditData.rawMetadataAudits.map((m) => [m.rawContentId, m]));
  const verReportMap = new Map(verReportData.records.map((r) => [r.rawContentId, r]));

  const questions: CanonicalQuestion[] = [];
  const readyQuestions: CanonicalQuestion[] = [];
  const questionById = new Map<string, CanonicalQuestion>();

  for (const ident of dupData.canonicalIdentities) {
    const cid = ident.canonicalId;
    const prod = prodMap.get(cid);
    const elig = eligMap.get(cid);
    const ansAudit = answerAuditMap.get(cid);
    const metaAudit = rawMetaMap.get(ident.primaryRawId);
    const verRec = verReportMap.get(ident.primaryRawId);
    const rawRec = rawPyqMap.get(ident.primaryRawId);

    const chapterId = (prod?.chapterId as string | null) ?? verRec?.chapterId ?? null;
    const topicId = (prod?.topicId as string | null) ?? verRec?.topicId ?? null;
    const subtopicId = (prod?.subtopicId as string | null) ?? verRec?.subtopicId ?? null;
    const conceptId = (prod?.conceptId as string | null) ?? verRec?.conceptId ?? elig?.conceptId ?? null;

    const rawOptions = (prod?.options ?? rawRec?.options ?? null) as Record<'a' | 'b' | 'c' | 'd', string> | null;
    const cleanOptions =
      rawOptions &&
      typeof rawOptions === 'object' &&
      rawOptions.a &&
      rawOptions.b &&
      rawOptions.c &&
      rawOptions.d
        ? {
            a: String(rawOptions.a),
            b: String(rawOptions.b),
            c: String(rawOptions.c),
            d: String(rawOptions.d),
          }
        : null;

    const questionText =
      (prod?.questionText as string) ??
      (rawRec?.questionText as string) ??
      (rawRec?.questionTextAndOptionsOcr as string) ??
      '';

    const solution =
      (prod?.solution as string | null) ??
      ansAudit?.solutionText ??
      null;

    const rawExamMeta = prod?.examMetadata as Record<string, unknown> | undefined;
    const examName = String(rawExamMeta?.examName ?? metaAudit?.auditedExamName ?? 'SSC Exam');
    const tier = (rawExamMeta?.tier as string | null) ?? metaAudit?.auditedTier ?? null;

    const examMetadata: CanonicalQuestion['examMetadata'] = {
      examName,
      examFamily: mapExamFamily(examName),
      examCycle: (rawExamMeta?.examCycle as number | null) ?? metaAudit?.auditedExamCycle ?? null,
      examYear: (rawExamMeta?.examYear as number | null) ?? metaAudit?.auditedExamYear ?? null,
      examDate: (rawExamMeta?.examDate as string | null) ?? metaAudit?.auditedExamDate ?? null,
      tier,
      shift: (rawExamMeta?.shift as string | null) ?? metaAudit?.auditedShift ?? null,
      paperSection: (rawExamMeta?.paperSection as string | null) ?? metaAudit?.paperSection ?? null,
      paperAuthenticityCategory: String(
        rawExamMeta?.paperAuthenticityCategory ?? metaAudit?.paperAuthenticityCategory ?? 'UNSPECIFIED',
      ),
      metadataStatus: String(rawExamMeta?.metadataStatus ?? metaAudit?.metadataStatus ?? 'UNVERIFIED'),
      flags: Array.isArray(rawExamMeta?.flags)
        ? (rawExamMeta.flags as string[])
        : metaAudit?.flags ?? [],
    };

    const eligibilityStatus: EligibilityStatus = elig?.eligibilityStatus ?? (prod ? 'READY' : 'REVIEW_REQUIRED');
    const isMathematics = elig?.isMathematics ?? Boolean(prod?.isMathematics ?? true);

    const canonicalObj: CanonicalQuestion = {
      canonicalId: cid,
      primaryRawId: ident.primaryRawId,
      memberRawIds: ident.memberRawIds,
      questionText,
      options: cleanOptions,
      correctAnswer: (prod?.correctAnswer as string | null) ?? ansAudit?.effectiveCorrectAnswer ?? null,
      answerStatus: ((prod?.answerStatus as string) ?? ansAudit?.answerStatus ?? 'VERIFICATION_REQUIRED') as CanonicalQuestion['answerStatus'],
      independentSolverResult: (prod?.independentSolverResult as string | null) ?? ansAudit?.independentSolverResult ?? null,
      hasSolution: Boolean(prod?.hasSolution ?? ansAudit?.hasSolution ?? false),
      solutionStatus: String(prod?.solutionStatus ?? ansAudit?.solutionStatus ?? 'SOLUTION_MISSING'),
      solutionSource: (prod?.solutionSource as string | null) ?? ansAudit?.solutionSource ?? null,
      solution,
      chapterId,
      chapterNameEn: (prod?.chapterNameEn as string | null) ?? (chapterId ? chapterById.get(chapterId)?.nameEn ?? null : null),
      chapterNameHi: chapterId ? chapterById.get(chapterId)?.nameHi ?? null : null,
      topicId,
      topicNameEn: (prod?.topicNameEn as string | null) ?? (topicId ? topicById.get(topicId)?.name ?? null : null),
      topicNameHi: topicId ? topicById.get(topicId)?.nameHi ?? null : null,
      subtopicId,
      subtopicNameEn: (prod?.subtopicNameEn as string | null) ?? (subtopicId ? subtopicById.get(subtopicId)?.name ?? null : null),
      subtopicNameHi: subtopicId ? subtopicById.get(subtopicId)?.nameHi ?? null : null,
      conceptId,
      conceptNameEn: (prod?.conceptNameEn as string | null) ?? (conceptId ? conceptById.get(conceptId)?.name ?? null : null),
      conceptNameHi: conceptId ? conceptById.get(conceptId)?.nameHi ?? null : null,
      conceptAuditStatus: String(prod?.conceptAuditStatus ?? verRec?.conceptAuditStatus ?? 'UNRESOLVED'),
      derivedDifficulty: deriveDifficulty(chapterId, tier, questionText, solution),
      examMetadata,
      appearances: ident.appearances,
      sourceReferences: ident.sourceReferences,
      isMathematics,
      eligibilityStatus,
      eligibilityReasons: elig?.reasons ?? [],
    };

    questions.push(canonicalObj);
    questionById.set(cid, canonicalObj);

    if (chapterId && chapterById.has(chapterId)) {
      const ch = chapterById.get(chapterId)!;
      ch.totalCanonicalCount = (ch.totalCanonicalCount ?? 0) + 1;
      if (eligibilityStatus === 'READY') ch.readyPyqCount = (ch.readyPyqCount ?? 0) + 1;
    }
    if (topicId && topicById.has(topicId) && eligibilityStatus === 'READY') {
      const top = topicById.get(topicId)!;
      top.readyPyqCount = (top.readyPyqCount ?? 0) + 1;
    }
    if (subtopicId && subtopicById.has(subtopicId) && eligibilityStatus === 'READY') {
      const sub = subtopicById.get(subtopicId)!;
      sub.readyPyqCount = (sub.readyPyqCount ?? 0) + 1;
    }
    if (conceptId && conceptById.has(conceptId)) {
      const con = conceptById.get(conceptId)!;
      con.totalCanonicalCount = (con.totalCanonicalCount ?? 0) + 1;
      if (eligibilityStatus === 'READY') con.readyPyqCount = (con.readyPyqCount ?? 0) + 1;
    }

    if (eligibilityStatus === 'READY' && isMathematics) {
      readyQuestions.push(canonicalObj);
    }
  }

  // Merge newly extracted Hindi book PYQs (low-count chapters expansion)
  const bookTricksByQuestion = new Map<string, TrickItem>();
  const bookPyqPath = path.resolve(process.cwd(), 'data/quality/book_extracted_pyqs.json');
  if (fs.existsSync(bookPyqPath)) {
    try {
      const bookData = readJson<{
        questions?: Array<{
          canonicalId: string;
          primaryRawId: string;
          questionText: string;
          options: Record<'a' | 'b' | 'c' | 'd', string> | null;
          correctAnswer: string | null;
          answerStatus?: string;
          hasSolution?: boolean;
          solution?: string | null;
          shortTrickHi?: string | null;
          chapterId: string | null;
          chapterNameEn?: string | null;
          chapterNameHi?: string | null;
          topicId?: string | null;
          subtopicId?: string | null;
          conceptId?: string | null;
          conceptNameEn?: string | null;
          conceptNameHi?: string | null;
          examMetadata?: Partial<CanonicalQuestion['examMetadata']>;
          sourceRef?: { sourcePdf?: string; pageInfo?: string };
        }>;
      }>('data/quality/book_extracted_pyqs.json');

      for (const bq of bookData.questions ?? []) {
        if (!bq.canonicalId || questionById.has(bq.canonicalId) || !bq.questionText || !bq.options) continue;
        const chapterId = bq.chapterId ?? null;
        const topicId = bq.topicId ?? null;
        const subtopicId = bq.subtopicId ?? null;
        const conceptId = bq.conceptId ?? null;
        const examName = String(bq.examMetadata?.examName ?? 'SSC Exam');
        const tier = bq.examMetadata?.tier ?? null;
        const examFamily =
          (bq.examMetadata?.examFamily as CanonicalQuestion['examMetadata']['examFamily'] | undefined) ??
          mapExamFamily(examName);

        const canonicalObj: CanonicalQuestion = {
          canonicalId: bq.canonicalId,
          primaryRawId: bq.primaryRawId || bq.canonicalId,
          memberRawIds: [bq.primaryRawId || bq.canonicalId],
          questionText: bq.questionText,
          options: {
            a: String(bq.options.a),
            b: String(bq.options.b),
            c: String(bq.options.c),
            d: String(bq.options.d),
          },
          correctAnswer: bq.correctAnswer ?? null,
          answerStatus: (bq.answerStatus ?? 'SOURCE_VERIFIED') as CanonicalQuestion['answerStatus'],
          independentSolverResult: bq.correctAnswer ?? null,
          hasSolution: Boolean(bq.hasSolution && bq.solution),
          solutionStatus: bq.hasSolution && bq.solution ? 'SOLUTION_EXTRACTED' : 'SOLUTION_MISSING',
          solutionSource: bq.sourceRef?.sourcePdf ?? 'Mathematics Hindi Medium (Gagan Pratap)',
          solution: bq.solution ?? null,
          chapterId,
          chapterNameEn: bq.chapterNameEn ?? (chapterId ? chapterById.get(chapterId)?.nameEn ?? null : null),
          chapterNameHi: bq.chapterNameHi ?? (chapterId ? chapterById.get(chapterId)?.nameHi ?? null : null),
          topicId,
          topicNameEn: topicId ? topicById.get(topicId)?.name ?? null : null,
          topicNameHi: topicId ? topicById.get(topicId)?.nameHi ?? null : null,
          subtopicId,
          subtopicNameEn: subtopicId ? subtopicById.get(subtopicId)?.name ?? null : null,
          subtopicNameHi: subtopicId ? subtopicById.get(subtopicId)?.nameHi ?? null : null,
          conceptId,
          conceptNameEn: bq.conceptNameEn ?? (conceptId ? conceptById.get(conceptId)?.name ?? null : null),
          conceptNameHi: bq.conceptNameHi ?? (conceptId ? conceptById.get(conceptId)?.nameHi ?? null : null),
          conceptAuditStatus: 'VERIFIED',
          derivedDifficulty: deriveDifficulty(chapterId, tier, bq.questionText, bq.solution ?? null),
          examMetadata: {
            examName,
            examFamily,
            examCycle: bq.examMetadata?.examCycle ?? bq.examMetadata?.examYear ?? null,
            examYear: bq.examMetadata?.examYear ?? null,
            examDate: bq.examMetadata?.examDate ?? null,
            tier,
            shift: bq.examMetadata?.shift ?? null,
            paperSection: bq.examMetadata?.paperSection ?? 'Quantitative Aptitude',
            paperAuthenticityCategory:
              bq.examMetadata?.paperAuthenticityCategory ?? 'OFFICIAL_SSC_BOOK_PYQ',
            metadataStatus: bq.examMetadata?.metadataStatus ?? 'VERIFIED',
            flags: Array.isArray(bq.examMetadata?.flags) ? bq.examMetadata.flags : ['EXTRACTED_FROM_HINDI_BOOK'],
          },
          appearances: [],
          sourceReferences: [
            {
              rawContentId: bq.primaryRawId || bq.canonicalId,
              sourcePdfId: 'BOOK-GP-HI',
              sourcePdf: bq.sourceRef?.sourcePdf ?? 'Mathematics Hindi Medium (Gagan Pratap)',
              repoPath: bq.sourceRef?.pageInfo ?? 'Hindi Book PYQ',
              pageNumber: null,
              extractionMethod: 'GEMINI_VISION_HINDI_BOOK',
              phase2VerificationStatus: 'VERIFIED',
            },
          ],
          isMathematics: true,
          eligibilityStatus: 'READY',
          eligibilityReasons: [],
        };

        if (bq.shortTrickHi && bq.shortTrickHi.trim().length > 4) {
          bookTricksByQuestion.set(bq.canonicalId, {
            trickId: `TRK-BK-${bq.canonicalId}`,
            sourcePdfId: 'BOOK-GP-HI',
            sourcePdf: bq.sourceRef?.sourcePdf ?? 'Mathematics Hindi Medium (Gagan Pratap)',
            pageNumber: 0,
            chapterId: chapterId ?? '',
            topicId: topicId ?? '',
            subtopicId: subtopicId ?? '',
            conceptId: conceptId ?? '',
            trickText: bq.shortTrickHi.trim(),
            applicableKeywords: [],
            verificationStatus: 'VERIFIED',
          });
        }

        questions.push(canonicalObj);
        readyQuestions.push(canonicalObj);
        questionById.set(bq.canonicalId, canonicalObj);

        if (chapterId && chapterById.has(chapterId)) {
          const ch = chapterById.get(chapterId)!;
          ch.totalCanonicalCount = (ch.totalCanonicalCount ?? 0) + 1;
          ch.readyPyqCount = (ch.readyPyqCount ?? 0) + 1;
        }
        if (topicId && topicById.has(topicId)) {
          const top = topicById.get(topicId)!;
          top.readyPyqCount = (top.readyPyqCount ?? 0) + 1;
        }
        if (subtopicId && subtopicById.has(subtopicId)) {
          const sub = subtopicById.get(subtopicId)!;
          sub.readyPyqCount = (sub.readyPyqCount ?? 0) + 1;
        }
        if (conceptId && conceptById.has(conceptId)) {
          const con = conceptById.get(conceptId)!;
          con.totalCanonicalCount = (con.totalCanonicalCount ?? 0) + 1;
          con.readyPyqCount = (con.readyPyqCount ?? 0) + 1;
        }
      }
    } catch (err) {
      console.error('Failed to merge book_extracted_pyqs.json:', err);
    }
  }

  const GENERIC_KW_NOISE = new Set([
    'trick', 'short', 'method', 'formula', 'rule', 'basics', 'basic', 'problems', 'problem',
    'questions', 'question', 'math', 'maths', 'ssc', 'general', 'introduction', 'concept',
    'probability', 'percentage', 'profit', 'loss', 'discount', 'ratio', 'proportion',
    'average', 'algebra', 'geometry', 'trigonometry', 'mensuration', 'statistics',
    'number', 'system', 'numbers', 'time', 'work', 'speed', 'distance', 'interest',
    'mixture', 'alligation', 'partnership', 'fraction', 'decimal', 'simplification',
    'surds', 'indices', 'permutation', 'combination', 'coordinate', 'data', 'interpretation',
    'संख्या', 'प्रतिशत', 'लाभ', 'हानि', 'अनुपात', 'औसत', 'बीजगणित', 'ज्यामिति',
    'त्रिकोणमिति', 'क्षेत्रमिति', 'प्रायिकता', 'सांख्यिकी',
  ]);

  const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const TRICK_GENERIC_NOISE = new Set([
    ...GENERIC_KW_NOISE,
    'area', 'volume', 'radius', 'height', 'surface', 'surface area', 'perimeter', 'diagonal',
    'addition', 'subtraction', 'multiplication', 'division', 'factors', 'smallest', 'largest',
    'decimal', 'value', 'putting', 'shortcut', 'identity', 'powers', 'variables', 'options',
    'ratio', 'sum', 'difference', 'product', 'equal', 'total', 'rate', 'length', 'breadth',
    'width', 'side', 'sides', 'angle', 'angles', 'triangle', 'times', 'words', 'balls', 'roots',
    'average', 'mean', 'trigo', 'trigonometry', 'algebra', 'probability', 'permutation',
    'quadratic', 'lcm', 'hcf', 'percentage', 'profit', 'loss', 'discount', 'interest',
    'series', 'equation', 'number', 'numbers', 'fraction', 'simplify', 'surds', 'indices',
    'x', 'y', 'a', 'b', 'k',
  ]);


  function hasKeywordMatch(text: string, kw: string): boolean {
    if (!kw || !text) return false;
    if (/^[a-z0-9.\s/-]+$/i.test(kw) && kw.length <= 5) {
      const rx = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(kw)}(?:$|[^a-z0-9])`, 'i');
      return rx.test(text);
    }
    return text.includes(kw);
  }

  function conceptMatchesQuestion(con: ConceptItem, q: CanonicalQuestion): boolean {
    if (q.conceptId === con.conceptId) return true;
    if (!con.chapterId || q.chapterId !== con.chapterId) return false;
    // Only match fallback PDF discovery concepts when their specific topic/phrase matches strictly in questionText
    if (!con.conceptId.includes('-PDF-')) return false;
    const kws = (con.pyqMatchKeywords ?? [])
      .map((k) => k.trim().toLowerCase())
      .filter((k) => k.length >= 4 && !GENERIC_KW_NOISE.has(k));
    if (kws.length === 0) return false;
    const haystack = q.questionText.toLowerCase();
    const multiWord = kws.filter((k) => k.includes(' '));
    if (multiWord.length > 0 && multiWord.some((kw) => hasKeywordMatch(haystack, kw))) {
      return true;
    }
    return kws.filter((kw) => hasKeywordMatch(haystack, kw)).length >= 2;
  }

  const STRICT_TRICK_MATCHERS: Record<string, (t: string, raw: string, q: CanonicalQuestion) => boolean> = {
    'TRICK-KB-0001': (t) => /\b(is a prime|prime number|which of the following is prime)\b/.test(t) && !/\b(lcm|hcf|co-prime|sum of.*prime)\b/.test(t),
    'TRICK-KB-0002': (t, raw) => /\.\d*[̄̅]|recurring|repeating decimal|0\.\\overline/.test(raw) && /[+\-]/.test(raw),
    'TRICK-PDF005-0010': (t, raw) => /\.\d*[̄̅]|recurring|repeating decimal/.test(raw) && /[+\-]/.test(raw),
    'TRICK-KB-0003': (t) => /\b(72|88|99|56|44)\b/.test(t) && /\bdivisible\b/.test(t) && /\b(digit|value of|find)\b/.test(t),
    'TRICK-KB-0004': (t, raw) => (/(\^|\*\*|raised to)/.test(raw) || /\bpower\b/.test(t)) && /\bremainder\b/.test(t) && !/\bsuccessive/.test(t),
    'TRICK-PDF001-0001': (t) => /\bremainder\b/.test(t) && /\b(square of|cubed|twice the number|multiplied by)\b/.test(t),
    'TRICK-PDF002-0002': (t, raw) => /\bremainder\b/.test(t) && /(\^\s*\d{2,}|\bpower\s*\d{2,})/.test(raw),
    'TRICK-PDF003-0003': (t) => /\b(successive division|successively divided|divided successively)\b/.test(t),
    'TRICK-KB-0005': (t, raw) => /\b(unit digit|units digit|last digit)\b/.test(t) && (/[×*]/.test(raw) || /\bproduct\b/.test(t)),
    'TRICK-KB-0006': (t) => /\b(odd factors|odd divisors)\b/.test(t),
    'TRICK-PDF003-0004': (t) => /\breciprocals? of\b/.test(t) && /\b(factors|divisors)\b/.test(t),
    'TRICK-PDF003-0005': (t) => /\bnumber of prime factors\b/.test(t),
    'TRICK-PDF004-0006': (t) => /\b(two-digit|two digit)\b/.test(t) && /\b(interchang|revers)\b/.test(t),
    'TRICK-KB-0007': (t) => /\b(arithmetic progression|sum of all.*between|sum of first \d+)\b/.test(t),
    'TRICK-KB-0008': (t) => /\b(bells|toll|traffic light)\b/.test(t),
    'TRICK-PDF004-0007': (t) => /\b(least|smallest).*number\b/.test(t) && /\bdivided by\b/.test(t) && /\bremainder\b/.test(t),
    'TRICK-KB-0009': (t) => /\b(hcf|gcd|greatest number that divides)\b/.test(t) && /\b\d{3,}\b/.test(t),
    'TRICK-PDF004-0008': () => false, // covered cleanly by TRICK-KB-0009
    'TRICK-PDF005-0009': (t) => /\bratio\b/.test(t) && /\b(hcf|gcd)\b/.test(t) && /\blcm\b/.test(t),
    'TRICK-KB-0010': (t) => /\bsum\b/.test(t) && /\b(hcf|gcd)\b/.test(t) && /\b(pairs|two numbers)\b/.test(t),
    'TRICK-KB-0011': (t, raw) => raw.length >= 65 && /[+\-]/.test(raw) && /(÷|\bof\b|\/)/.test(raw) && !/\b(1\s*\+\s*1\/)\b/.test(raw),
    'TRICK-KB-0012': (t, raw) => /(1\s*\+\s*1\s*\/|continued fraction)/.test(raw) && (raw.match(/\//g) ?? []).length >= 3,
    'TRICK-PDF006-0011': () => false, // covered cleanly by TRICK-KB-0012
    'TRICK-KB-0013': (t, raw) => /\bsquare root\b/.test(t) && /\b\d{4,}\b/.test(raw) && !/\+.*√/.test(raw),
    'TRICK-PDF006-0012': (t, raw) => /\b(9[0-9]|10[1-9])\s*(?:²|\^\s*2)/.test(raw),
    'TRICK-KB-0014': (t, raw) => /\b(greater|largest|smallest|ascending|descending)\b/.test(t) && (/[√]/.test(raw) || /\^\s*\(?1\//.test(raw)),
    'TRICK-PDF008-0014': () => false, // covered cleanly by TRICK-KB-0014
    'TRICK-KB-0015': (t, raw) => /√\s*\(?\s*\d+\s*[+\-]\s*\d*√\d+/.test(raw),
    'TRICK-PDF007-0013': (t, raw) => /(\.\.\.|∞|infinite|up to infinity)/.test(t) && /√/.test(raw),
    'TRICK-KB-0016': (t, raw) => /\b(price|consumption|expenditure|reduce.*consumption|percent less)\b/.test(t) && /%/.test(raw) && !/\bpopulation\b/.test(t),
    'TRICK-PDF008-0015': () => false, // covered cleanly by TRICK-KB-0016
    'TRICK-KB-0017': (t, raw) => /\b(side of a square|radius of a circle|diameter of a circle|side of.*equilateral)\b/.test(t) && /%/.test(raw) && /\barea\b/.test(t),
    'TRICK-PDF009-0016': (t) => /\b(successive|increased by.*%.*decreased by|increased.*%.*increased by)\b/.test(t) && !/\bdiscount\b/.test(t),
    'TRICK-PDF010-0017': (t) => /\b(population|depreciat)\b/.test(t),
    'TRICK-KB-0018': (t) => /\b(examination|exam|pass marks|maximum marks|failed by)\b/.test(t) && /%/.test(t),
    'TRICK-PDF010-0018': (t) => /\b(election|votes|voters|polling|valid votes)\b/.test(t),
    'TRICK-KB-0019': (t, raw) => /([a-z]\s*:\s*[a-z]\s*=|\ba\s*:\s*b\b|\bp\s*:\s*q\b)/.test(t) && /:/.test(raw),
    'TRICK-PDF010-0019': () => false, // covered cleanly by TRICK-KB-0019
    'TRICK-PDF011-0020': (t) => /\bincome\b/.test(t) && /\b(expenditure|spend)\b/.test(t) && /\bsaving/.test(t),
    'TRICK-KB-0020': (t) => /\b(subtracted from|added to each)\b/.test(t) && /\bproportion\b/.test(t),
    'TRICK-KB-0021': (t) => /\b(invest|partner|business|capital)\b/.test(t) && /\b(months|year)\b/.test(t),
    'TRICK-KB-0022': (t, raw) => /\baverage\b/.test(t) && (raw.match(/\b\d+\b/g) ?? []).length >= 5,
    'TRICK-PDF029-0042': () => false, // covered cleanly by TRICK-KB-0022
    'TRICK-PDF030-0044': () => false,
    'TRICK-PDF029-0043': (t) => /\baverage\b/.test(t) && /\b(digits.*interchang|digits.*revers)\b/.test(t),
    'TRICK-KB-0023': (t, raw) => /\b(age|ages)\b/.test(t) && /\b(years ago|years hence|after \d+ years|before \d+ years)\b/.test(t) && /:/.test(raw),
    'TRICK-KB-0024': (t) => /\b(had it been sold|more.*profit|difference between.*selling price)\b/.test(t) && /%/.test(t),
    'TRICK-PDF012-0021': (t, raw) => /\b(cost price|selling price)\b/.test(t) && /%/.test(raw) && !/\b(discount|marked price|dishonest|false weight)\b/.test(t),
    'TRICK-PDF013-0022': (t) => /\b(same selling price|sold two.*each at|sold two.*for ₹\d+.*each)\b/.test(t) && /\b(profit|gain)\b/.test(t) && /\bloss\b/.test(t),
    'TRICK-KB-0025': (t) => /\b(false weight|faulty weight|dishonest|uses.*g instead|weighs.*instead of)\b/.test(t),
    'TRICK-PDF015-0026': (t) => /\b(dishonest|cheating|false weight)\b/.test(t) && /\b(buys|buying)\b/.test(t) && /\b(selling|sells)\b/.test(t),
    'TRICK-KB-0026': (t) => /\b(marked price|mark.*above)\b/.test(t) && /\bdiscount\b/.test(t) && /\b(profit|gain|loss|cost price)\b/.test(t),
    'TRICK-PDF014-0024': (t) => /\b(successive discounts?|two discounts?|three discounts?|equivalent discount)\b/.test(t),
    'TRICK-PDF015-0025': () => false, // covered cleanly by TRICK-PDF014-0024
    'TRICK-KB-0027': (t, raw) => /\b(milk and water|acid and water|alcohol and water)\b/.test(t) && /\badded\b/.test(t) && /:/.test(raw),
    'TRICK-PDF016-0027': (t) => /\b(drawn out|replaced|repeatedly)\b/.test(t) && /\b(milk|mixture|acid|wine|vessel|cask)\b/.test(t),
    'TRICK-KB-0028': (t) => /\b(alligation|mix two|costing ₹.*and.*₹|overall.*gain|overall.*average)\b/.test(t),
    'TRICK-PDF017-0028': () => false, // covered cleanly by TRICK-KB-0028
    'TRICK-PDF013-0023': (t) => /\bmilk\b/.test(t) && /\bwater\b/.test(t) && /\bcost price\b/.test(t),
    'TRICK-KB-0029': (t) => /\bsimple interest\b/.test(t) && /\b(rate|per annum|%)\b/.test(t) && /\b(years|months)\b/.test(t) && !/\bcompound\b/.test(t),
    'TRICK-PDF018-0029': () => false,
    'TRICK-KB-0030': (t) => /\bcompound interest\b/.test(t) && /\b(2 years|two years|3 years|three years)\b/.test(t) && !/\bsimple interest\b/.test(t),
    'TRICK-PDF019-0030': (t) => /\bdifference between.*compound interest.*simple interest\b/.test(t) && /\b(2 years|two years)\b/.test(t),
    'TRICK-PDF020-0031': () => false,
    'TRICK-PDF021-0032': (t) => /\bdifference between.*compound interest.*simple interest\b/.test(t) && /\b(3 years|three years)\b/.test(t),
    'TRICK-KB-0031': (t) => /\b(install?ments?)\b/.test(t) && /\b(2|two)\b/.test(t),
    'TRICK-PDF021-0033': (t) => /\b(install?ments?)\b/.test(t),
    'TRICK-KB-0032': (t) => /\b(more days than|more hours than|longer than.*working together)\b/.test(t),
    'TRICK-KB-0033': (t) => /\b(left after|leaves after|joined after|before completion|days before the work)\b/.test(t),
    'TRICK-PDF022-0034': (t) => /\b(alternate days|alternately|alternate hours)\b/.test(t),
    'TRICK-PDF023-0035': () => false,
    'TRICK-KB-0034': (t) => /\bleak\b/.test(t) && /\b(longer|more time|takes.*hours)\b/.test(t),
    'TRICK-PDF023-0036': (t) => /\b(pipe|pipes|tap|taps|cistern|inlet|outlet)\b/.test(t) && /\b(empty|empties|outlet|drain)\b/.test(t),
    'TRICK-PDF024-0037': (t) => /\b(pipe|pipes|tap|taps|cistern|inlet|outlet)\b/.test(t),
    'TRICK-KB-0035': (t) => /\b(late|early|earlier|ahead of time)\b/.test(t) && /\b(speed|km\/h|minute)\b/.test(t),
    'TRICK-KB-0036': (t) => /\b(after meeting|after crossing each other)\b/.test(t),
    'TRICK-PDF025-0038': () => false,
    'TRICK-KB-0037': (t) => /\btrain\b/.test(t) && /\b(pole|standing man|post)\b/.test(t) && /\b(platform|bridge)\b/.test(t),
    'TRICK-KB-0038': (t) => /\bupstream\b/.test(t) && /\bdownstream\b/.test(t) && /\b(total|hours)\b/.test(t),
    'TRICK-PDF027-0040': (t) => /\b(same distance|twice as long|thrice as long)\b/.test(t) && /\b(upstream|downstream|stream|boat)\b/.test(t),
    'TRICK-KB-0039': (t) => /\bbeats\b/.test(t) && /\bby\b/.test(t) && /\bC\b/i.test(t),
    'TRICK-PDF026-0039': (t) => /\bcircular track\b/.test(t) && /\b(starting point|start)\b/.test(t),
    'TRICK-PDF028-0041': (t) => /\brace\b/.test(t) && /\b(head start|beats)\b/.test(t),
    'TRICK-KB-0040': (t, raw) => /\bparallel lines?\b/.test(t) && /\b(angle|transversal|∠)\b/i.test(raw),
    'TRICK-KB-0041': (t) => /\b(isosceles|angle bisector)\b/.test(t) && /\bangle\b/.test(t),
    'TRICK-PDF034-0048': (t) => /\b(bisector of ∠|angle bisector|bisector of angle)\b/.test(t) && /\bcm\b/.test(t),
    'TRICK-KB-0042': (t) => /\btriangle\b/.test(t) && /\barea\b/.test(t) && /\b(ratio|base|median)\b/.test(t),
    'TRICK-PDF033-0047': (t) => /\bsupplementary\b/.test(t) && /\b(differ|difference)\b/.test(t),
    'TRICK-PDF035-0049': (t) => /\bsimilar\b/.test(t) && /\btriangles?\b/.test(t) && /\b(perimeter|altitude|height|bisector)\b/.test(t),
    'TRICK-PDF036-0050': (t) => /\binradius|inscribed circle|incircle\b/.test(t) && /\bright[- ]angled?\b/.test(t),
    'TRICK-PDF037-0051': (t) => /\bequilateral\b/.test(t) && /\b(inradius|inscribed circle|incircle)\b/.test(t),
    'TRICK-KB-0043': (t) => /\b(centroid|medians)\b/.test(t) && /\barea\b/.test(t),
    'TRICK-PDF037-0052': (t) => /\bmedians\b/.test(t) && /\b(right angle|perpendicular|90°)\b/.test(t),
    'TRICK-KB-0044': (t) => /\bparallelogram\b/.test(t) && /\bbisector/.test(t),
    'TRICK-PDF039-0056': (t) => /\btrapezium\b/.test(t) && /\b(diagonals|mid-?point)\b/.test(t),
    'TRICK-KB-0045': (t) => /\b(regular polygon|exterior angle|number of sides)\b/.test(t) && /\bpolygon\b/.test(t),
    'TRICK-KB-0046': (t) => /\bchords?\b/.test(t) && /\b(perpendicular|right angle|90°)\b/.test(t),
    'TRICK-KB-0047': (t) => /\bcyclic\b/.test(t) && /\bexterior\b/.test(t),
    'TRICK-PDF041-0058': (t) => /\bcommon tangents?\b/.test(t) && /\bdistance between.*cent/.test(t),
    'TRICK-PDF041-0059': (t, raw) => /\bslope\b/.test(t) && /=/.test(raw),
    'TRICK-KB-0048': (t, raw) => /\(0,\s*0\)/.test(raw) && /\barea\b/.test(t),
    'TRICK-KB-0049': (t) => /\bdistance between.*parallel lines?\b/.test(t),
    'TRICK-KB-0050': (t) => /\b(right[- ]angled|hypotenuse|pythagor)\b/.test(t),
    'TRICK-PDF038-0053': () => false,
    'TRICK-PDF038-0055': (t) => /\brhombus\b/.test(t) && /\bdiagonal/.test(t),
    'TRICK-KB-0051': (t) => /\bcircle\b/.test(t) && /\b(radius|diameter)\b/.test(t) && /\b(7|14|21|28|35|42|3\.5|10\.5)\b/.test(t),
    'TRICK-PDF042-0060': (t) => /\bperimeter\b/.test(t) && /\b(times|doubled|tripled)\b/.test(t) && /\barea\b/.test(t),
    'TRICK-PDF043-0061': (t) => /\b(circular path|annular|ring|width of.*path)\b/.test(t) && /\barea\b/.test(t),
    'TRICK-PDF038-0054': (t) => /\b(inscribed in a square|square.*inscribed in)\b/.test(t),
    'TRICK-KB-0052': (t) => /\bcuboid\b/.test(t) && /\bdiagonal\b/.test(t) && /\bsum of\b/.test(t),
    'TRICK-KB-0053': (t) => /\btetrahedron\b/.test(t),
    'TRICK-PDF044-0062': (t) => /\bcube\b/.test(t) && /\b(doubled|tripled|times|increased by \d+%)\b/.test(t),
    'TRICK-KB-0054': (t, raw) => /\bcylinder\b/.test(t) && /%/.test(raw) && /\bvolume\b/.test(t),
    'TRICK-PDF045-0063': (t, raw, q) => /\bcylinder\b/.test(t) && /\b(volume|surface area)\b/.test(t) && !(q.options && /π|\\pi/i.test(`${q.options.a}${q.options.b}${q.options.c}${q.options.d}`)),
    'TRICK-KB-0055': (t) => /\b(revolved|rotated)\b/.test(t) && /\bcone\b/.test(t),
    'TRICK-PDF045-0064': (t) => /\bcone\b/.test(t) && /\bslant height\b/.test(t),
    'TRICK-PDF046-0065': (t) => /\bcone\b/.test(t) && /\b(cut|cuts|parallel to.*base|frustum)\b/.test(t),
    'TRICK-KB-0056': (t) => /\b(melted|recast)\b/.test(t) && /\b(spheres?|spherical balls?|lead shots?|bullets)\b/.test(t),
    'TRICK-PDF046-0066': (t) => /\bsphere\b/.test(t) && /\b(cut|cuts|equal parts)\b/.test(t),
    'TRICK-KB-0057': (t, raw) => /\b(a³|a\^3).*3abc\b/i.test(raw) && /\b(9[0-9]{2}|consecutive)\b/.test(t),
    'TRICK-KB-0058': (t, raw) => /1\s*\/\s*[a-z]\s*=\s*(?:√3|sqrt\(?3\)?)/i.test(raw),
    'TRICK-PDF048-0068': (t, raw) => /[a-z]\s*[+\-]\s*1\s*\/\s*[a-z]/i.test(raw) && (/[a-z][²4]|\^2|\^4/.test(raw)),
    'TRICK-PDF049-0069': (t, raw) => /[a-z]\s*[+\-]\s*1\s*\/\s*[a-z]/i.test(raw) && (/[a-z]³|\^3/.test(raw)),
    'TRICK-KB-0059': (t) => /\ba \+ b \+ c =/.test(t) && !/1\/[a-z]/.test(t),
    'TRICK-PDF047-0067': () => false, // Avoid vague "put x=1" template unless clearly symmetric
    'TRICK-PDF050-0070': (t) => /\ba \+ b \+ c = 0|x \+ y \+ z = 0/.test(t),
    'TRICK-KB-0060': (t, raw) => /\b(roots|α|β)\b/i.test(raw) && /\b(sum of.*squares|α²|alpha\^2)\b/i.test(raw),
    'TRICK-PDF051-0071': (t) => /\breciprocal\b/.test(t) && /\broots\b/.test(t),
    'TRICK-KB-0061': (t, raw) => /(sec.*tan|cosec.*cot)/i.test(raw) && /=/.test(raw),
    'TRICK-KB-0062': (t, raw) => /\b(sin|cos)\b/.test(t) && /=\s*[23]\b/.test(raw),
    'TRICK-KB-0063': (t, raw) => /\b(minimum|least)\b/.test(t) && /(sec²|cosec²|tan²|cot²|sin²|cos²)/i.test(raw),
    'TRICK-PDF051-0072': () => false,
    'TRICK-PDF052-0073': (t, raw, q) => /\b(sin|cos|tan|cot|sec|cosec)\b/i.test(raw) && !/\b(elevation|depression|shadow|find\s+θ|0°\s*<\s*θ)\b/i.test(t) && !/[0-9]+°/.test(raw) && Boolean(q.options && /^[\d√+\-*/().\s\/a-z]{1,18}$/i.test(q.options.a)),
    'TRICK-PDF053-0074': () => false,
    'TRICK-PDF054-0075': (t, raw) => /45°/.test(raw) && /\b(tan|cot)\b/.test(t),
    'TRICK-KB-0064': (t, raw) => /\b(elevation|depression)\b/.test(t) && (raw.match(/\d+°/g) ?? []).length >= 2,
    'TRICK-PDF054-0076': (t, raw) => /\b(elevation|depression|shadow|tower|pole|ladder)\b/.test(t) && /(30°|60°)/.test(raw),
    'TRICK-KB-0065': (t, raw) => /ⁿC|C_/i.test(raw),
    'TRICK-PDF055-0077': (t) => /\btogether\b/.test(t) && /\b(ways|arranged|letters|words)\b/.test(t),
    'TRICK-KB-0066': (t) => /\bat least one\b/.test(t) && /\bprobability\b/.test(t),
    'TRICK-PDF056-0078': () => false,
    'TRICK-KB-0067': (t) => /\bmedian\b/.test(t) && /\b(mode|mean)\b/.test(t),
    'TRICK-KB-0068': (t) => /\bvariance\b/.test(t) && /\bfirst \d+ natural\b/.test(t),
    'TRICK-KB-0069': (t) => /\bbinomial\b/.test(t),
    'TRICK-KB-0070': (t) => /\bregression\b/.test(t),
    'TRICK-PDF057-0079': (t, raw) => /\bmean\b/.test(t) && (raw.match(/\b\d{2,}\b/g) ?? []).length >= 5,
    'TRICK-PDF057-0080': (t) => /\bstandard deviation\b/.test(t) && /\b(multiplied|divided|increased|each observation)\b/.test(t),
    'TRICK-KB-0071': (t, raw) => /\bpie\b/.test(t) && /\b(degree|central angle|°)\b/.test(raw),
    'TRICK-PDF031-0045': () => false,
    'TRICK-PDF032-0046': (t) => /\b(percentage increase|percentage decrease|percent more|percent less)\b/.test(t) && /\b(table|graph|chart|bar|line|histogram)\b/.test(t),
  };

  function trickMatchesQuestion(trick: TrickItem, q: CanonicalQuestion): boolean {
    if (trick.chapterId && q.chapterId && trick.chapterId !== q.chapterId) return false;
    const raw = `${q.questionText} ${getCachedHindi(q.canonicalId)?.questionText ?? ''}`;
    const t = raw.toLowerCase();
    if (!t.trim()) return false;

    const strictMatcher = STRICT_TRICK_MATCHERS[trick.trickId];
    if (strictMatcher) {
      return strictMatcher(t, raw, q);
    }

    // Fallback for any trick ID not explicitly listed above: require >=2 distinctive non-generic keywords in question text
    const rawKws = (trick.applicableKeywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean);
    const distinctiveKws = rawKws.filter((k) => k.length >= 3 && !TRICK_GENERIC_NOISE.has(k));
    if (distinctiveKws.length < 2) return false;
    return distinctiveKws.filter((kw) => hasKeywordMatch(t, kw)).length >= 2;
  }

  // Populate discovery PYQ counts for newly added PDF concepts that match via keywords
  for (const con of conceptById.values()) {
    if ((con.readyPyqCount ?? 0) === 0 && (con.pyqMatchKeywords?.length ?? 0) > 0) {
      let matchReady = 0;
      for (const rq of readyQuestions) {
        if (conceptMatchesQuestion(con, rq)) matchReady += 1;
      }
      if (matchReady > 0) {
        con.readyPyqCount = matchReady;
        con.totalCanonicalCount = Math.max(con.totalCanonicalCount ?? 0, matchReady);
      }
    }
  }

  // Build facet counts (active SSC CGL & SSC CHSL PYQ pool)
  const examFamilies: ExamFamily[] = ['SSC CGL', 'SSC CHSL'];
  const yearCounts = new Map<string, number>();
  const tierCounts = new Map<string, { ready: number; total: number }>();
  const shiftCounts = new Map<string, number>();
  const diffCounts = new Map<DifficultyLevel, number>([
    ['Easy', 0],
    ['Moderate', 0],
    ['Hard', 0],
  ]);

  for (const q of questions) {
    const t = q.examMetadata.tier ?? 'Unspecified';
    const curT = tierCounts.get(t) ?? { ready: 0, total: 0 };
    curT.total += 1;
    if (q.eligibilityStatus === 'READY') curT.ready += 1;
    tierCounts.set(t, curT);

    if (q.eligibilityStatus === 'READY') {
      const yKey = q.examMetadata.examYear !== null ? String(q.examMetadata.examYear) : 'Unverified Year';
      yearCounts.set(yKey, (yearCounts.get(yKey) ?? 0) + 1);
      if (q.examMetadata.shift) {
        shiftCounts.set(q.examMetadata.shift, (shiftCounts.get(q.examMetadata.shift) ?? 0) + 1);
      }
      diffCounts.set(q.derivedDifficulty, (diffCounts.get(q.derivedDifficulty) ?? 0) + 1);
    }
  }

  const facets: TaxonomyFacets = {
    exams: examFamilies.map((family) => ({
      family,
      countReady: readyQuestions.filter((q) => q.examMetadata.examFamily === family).length,
      countTotal: questions.filter((q) => q.examMetadata.examFamily === family).length,
    })),
    years: Array.from(yearCounts.entries())
      .map(([year, countReady]) => ({ year, countReady }))
      .sort((a, b) => b.year.localeCompare(a.year)),
    tiers: Array.from(tierCounts.entries()).map(([tier, val]) => ({
      tier,
      countReady: val.ready,
      countTotal: val.total,
    })),
    shifts: Array.from(shiftCounts.entries())
      .map(([shift, countReady]) => ({ shift, countReady }))
      .sort((a, b) => a.shift.localeCompare(b.shift)),
    difficulties: (['Easy', 'Moderate', 'Hard'] as DifficultyLevel[]).map((level) => ({
      level,
      countReady: diffCounts.get(level) ?? 0,
    })),
    counts: {
      chapters: chapterById.size,
      topics: topicById.size,
      subtopics: subtopicById.size,
      concepts: conceptById.size,
      formulas: formulaData.formulas.length,
      rules: rulesData.rules.length,
      tricks: tricksData.tricks.length,
      solvedExamples: examplesData.examples.length,
      totalCanonicalQuestions: questions.length,
      readyQuestions: readyQuestions.length,
      reviewRequiredQuestions: questions.filter((q) => q.eligibilityStatus === 'REVIEW_REQUIRED').length,
      ineligibleQuestions: questions.filter((q) => q.eligibilityStatus === 'INELIGIBLE').length,
    },
  };

  function filterList(params: QuestionFilterParams): CanonicalQuestion[] {
    let pool = params.eligibility === 'ALL'
      ? questions
      : params.eligibility === 'REVIEW_REQUIRED'
        ? questions.filter((q) => q.eligibilityStatus === 'REVIEW_REQUIRED')
        : params.eligibility === 'INELIGIBLE'
          ? questions.filter((q) => q.eligibilityStatus === 'INELIGIBLE')
          : readyQuestions;

    if (params.includeIds && params.includeIds.size > 0) {
      pool = pool.filter((q) => params.includeIds!.has(q.canonicalId));
    }
    if (params.excludeIds && params.excludeIds.size > 0) {
      pool = pool.filter((q) => !params.excludeIds!.has(q.canonicalId));
    }
    if (params.chapterIds && params.chapterIds.length > 0) {
      const set = new Set(params.chapterIds);
      pool = pool.filter((q) => q.chapterId !== null && set.has(q.chapterId));
    }
    if (params.topicIds && params.topicIds.length > 0) {
      const set = new Set(params.topicIds);
      pool = pool.filter((q) => q.topicId !== null && set.has(q.topicId));
    }
    if (params.subtopicIds && params.subtopicIds.length > 0) {
      const set = new Set(params.subtopicIds);
      pool = pool.filter((q) => q.subtopicId !== null && set.has(q.subtopicId));
    }
    if (params.conceptIds && params.conceptIds.length > 0) {
      const set = new Set(params.conceptIds);
      const selectedConcepts = params.conceptIds
        .map((id) => conceptById.get(id))
        .filter((c): c is ConceptItem => Boolean(c));
      pool = pool.filter(
        (q) =>
          (q.conceptId !== null && set.has(q.conceptId)) ||
          selectedConcepts.some((con) => conceptMatchesQuestion(con, q)),
      );
    }
    if (params.exams && params.exams.length > 0) {
      const set = new Set(params.exams);
      pool = pool.filter((q) => set.has(q.examMetadata.examFamily as ExamFamily));
    }
    if (params.years && params.years.length > 0) {
      const set = new Set(params.years);
      pool = pool.filter((q) => {
        const y = q.examMetadata.examYear !== null ? String(q.examMetadata.examYear) : 'Unverified Year';
        return set.has(y);
      });
    }
    if (params.tiers && params.tiers.length > 0) {
      const set = new Set(params.tiers);
      pool = pool.filter((q) => q.examMetadata.tier !== null && set.has(q.examMetadata.tier));
    }
    if (params.shifts && params.shifts.length > 0) {
      const set = new Set(params.shifts);
      pool = pool.filter((q) => q.examMetadata.shift !== null && set.has(q.examMetadata.shift));
    }
    if (params.difficulties && params.difficulties.length > 0) {
      const set = new Set(params.difficulties);
      pool = pool.filter((q) => set.has(q.derivedDifficulty));
    }
    if (params.authenticity === 'OFFICIAL_ONLY') {
      pool = pool.filter((q) => q.examMetadata.paperAuthenticityCategory !== 'SIMILAR_MEMORY_OR_PRACTICE_PAPER' && q.examMetadata.paperAuthenticityCategory !== 'PRACTICE_SET');
    } else if (params.authenticity === 'SIMILAR_ONLY') {
      pool = pool.filter((q) => q.examMetadata.paperAuthenticityCategory === 'SIMILAR_MEMORY_OR_PRACTICE_PAPER');
    }
    if (params.hasSolution === 'WITH_SOLUTION') {
      pool = pool.filter((q) => q.hasSolution);
    } else if (params.hasSolution === 'MISSING_SOLUTION') {
      pool = pool.filter((q) => !q.hasSolution);
    }
    if (params.answerStatuses && params.answerStatuses.length > 0) {
      const set = new Set(params.answerStatuses);
      pool = pool.filter((q) => set.has(q.answerStatus));
    }
    if (params.search && params.search.trim()) {
      const needle = params.search.trim().toLowerCase();
      pool = pool.filter((q) => {
        const cachedHi = getCachedHindi(q.canonicalId)?.questionText ?? '';
        return (
          q.canonicalId.toLowerCase().includes(needle) ||
          q.questionText.toLowerCase().includes(needle) ||
          cachedHi.toLowerCase().includes(needle) ||
          (q.conceptNameEn ?? '').toLowerCase().includes(needle) ||
          (q.conceptNameHi ?? '').toLowerCase().includes(needle) ||
          (q.chapterNameEn ?? '').toLowerCase().includes(needle) ||
          (q.chapterNameHi ?? '').toLowerCase().includes(needle) ||
          (q.topicNameHi ?? '').toLowerCase().includes(needle) ||
          q.primaryRawId.toLowerCase().includes(needle)
        );
      });
    }

    if (params.sort === 'year_desc') {
      pool = [...pool].sort((a, b) => (b.examMetadata.examYear ?? 0) - (a.examMetadata.examYear ?? 0));
    } else if (params.sort === 'year_asc') {
      pool = [...pool].sort((a, b) => (a.examMetadata.examYear ?? 9999) - (b.examMetadata.examYear ?? 9999));
    } else {
      // Standard canonical view: surface cached / Hindi-ready items first so pages open instantly
      pool = [...pool].sort((a, b) => {
        const aReady = isAlreadyHindiOrCached(a) ? 0 : 1;
        const bReady = isAlreadyHindiOrCached(b) ? 0 : 1;
        return aReady - bReady;
      });
    }
    return pool;
  }

  function attachRelated(q: CanonicalQuestion): CanonicalQuestion {
    const cid = q.conceptId ?? '';
    const chId = q.chapterId ?? '';
    const bookTrick = bookTricksByQuestion.get(q.canonicalId);
    const conceptTricks = tricksByConcept.get(cid) ?? [];
    const chapterTricks = tricksByChapter.get(chId) ?? [];
    const seenTrickIds = new Set<string>();
    const candidateTricks: TrickItem[] = [];
    for (const t of [...conceptTricks, ...chapterTricks]) {
      if (!seenTrickIds.has(t.trickId)) {
        seenTrickIds.add(t.trickId);
        candidateTricks.push(t);
      }
    }
    const matchedKbTricks = candidateTricks.filter((t) => trickMatchesQuestion(t, q));
    const relatedTricks = (bookTrick ? [bookTrick] : matchedKbTricks).slice(0, 2);
    const relatedRules = (rulesByConcept.get(cid) ?? rulesByChapter.get(chId) ?? []).slice(0, 4);
    const relatedFormulas = (formulasByConcept.get(cid) ?? []).slice(0, 6);
    return {
      ...q,
      relatedTricks,
      relatedRules,
      relatedFormulas,
    };
  }

  cachedStore = {
    chapters: Array.from(chapterById.values()),
    topics: Array.from(topicById.values()),
    subtopics: Array.from(subtopicById.values()),
    concepts: Array.from(conceptById.values()),
    formulas: formulaData.formulas,
    rules: rulesData.rules,
    tricks: tricksData.tricks,
    examples: examplesData.examples,
    questions,
    readyQuestions,
    questionById,
    chapterById,
    topicById,
    subtopicById,
    conceptById,
    formulasByConcept,
    rulesByConcept,
    tricksByConcept,
    tricksByChapter,
    rulesByChapter,
    examplesByConcept,
    facets,
    manifests: {
      phase1PdfCount: pdfInventory.totalPdfs,
      phase1TotalPages: pdfInventory.totalVerifiedPages,
      phase2: phase2Manifest.totals as Record<string, unknown>,
      phase3: kbManifest,
      phase4: phase4Manifest,
      pdfInventory: pdfInventory.pdfs,
      verificationQueueSummary: {
        totalVerificationItems: verificationQueue.totalVerificationItems,
        countByFileId: verificationQueue.countByFileId,
      },
      extractionErrors: extractionErrors.entries,
      unclassifiedSummary: {
        totalUnclassified: unclassifiedData.totalUnclassified,
        countByContentType: unclassifiedData.countByContentType,
        countByReason: unclassifiedData.countByReason,
      },
      duplicateSummary: dupData.summary,
      duplicateGroupsSample: [
        ...dupData.newlyDiscoveredDuplicates,
        ...dupData.phase3GroupReviews.slice(0, 60),
      ],
      unresolvedSample: unresolvedData.nonReadyCanonicalQuestions.slice(0, 120),
    },
    queryQuestions(params: QuestionFilterParams) {
      const filtered = filterList(params);
      const limit = Math.min(Math.max(params.limit ?? 20, 1), 100);
      const page = Math.max(params.page ?? 1, 1);
      const total = filtered.length;
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const start = (page - 1) * limit;
      const items = filtered.slice(start, start + limit).map(attachRelated);
      return { items, total, page, limit, totalPages };
    },
    allocateQuestions(params) {
      const withoutExclude = filterList({
        ...params,
        eligibility: 'READY',
        excludeIds: undefined,
      });
      const exclude = params.excludeIds ?? new Set<string>();
      const seenIds = new Set<string>();
      const seenFingerprints = new Set<string>();
      const available: CanonicalQuestion[] = [];
      for (const q of withoutExclude) {
        if (exclude.has(q.canonicalId) || seenIds.has(q.canonicalId)) continue;
        const fp = q.questionText.toLowerCase().replace(/\s+/g, ' ').trim();
        if (seenFingerprints.has(fp)) continue;
        seenIds.add(q.canonicalId);
        seenFingerprints.add(fp);
        available.push(q);
      }
      const pool = [...available];
      if (params.shuffle !== false) {
        for (let i = pool.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [pool[i], pool[j]] = [pool[j], pool[i]];
        }
      }
      const requestedCount = Math.min(Math.max(params.count, 1), 100);
      const instantPool = pool.filter((q) => isAlreadyHindiOrCached(q));
      const uncachedPool = pool.filter((q) => !isAlreadyHindiOrCached(q));

      if (uncachedPool.length > 0 && instantPool.length < requestedCount * 3) {
        warmHindiCacheInBackground(uncachedPool.slice(0, 12));
      }

      const selected = [...instantPool, ...uncachedPool].slice(0, requestedCount);
      const allocated = selected.map(attachRelated);
      return {
        allocated,
        availableRemainingCount: available.length,
        totalMatchingPoolCount: withoutExclude.length,
        excludedCompletedCount: withoutExclude.length - available.length,
      };
    },
    getQuestionWithRelated(canonicalId: string) {
      const found = questionById.get(canonicalId);
      return found ? attachRelated(found) : null;
    },
  };

  return cachedStore;
}
