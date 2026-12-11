import type {
  CanonicalQuestion,
  ChapterItem,
  ConceptItem,
  DifficultyLevel,
  ExamFamily,
  FormulaItem,
  RuleItem,
  SolvedExampleItem,
  SubtopicItem,
  TaxonomyFacets,
  TopicItem,
  TrickItem,
} from '../types/content';

export interface CachedTaxonomyPayload {
  chapters: ChapterItem[];
  topics: TopicItem[];
  subtopics: SubtopicItem[];
  concepts: ConceptItem[];
  facets: TaxonomyFacets;
}

const DB_NAME = 'ssc_math_offline_db';
const DB_VERSION = 1;
const TAXONOMY_LS_KEY = 'ssc-math:taxonomy:v3';
const MAX_CACHED_QUESTIONS = 2000;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openOfflineDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains('questions')) db.createObjectStore('questions', { keyPath: 'canonicalId' });
        if (!db.objectStoreNames.contains('formulas')) db.createObjectStore('formulas', { keyPath: 'formulaId' });
        if (!db.objectStoreNames.contains('rules')) db.createObjectStore('rules', { keyPath: 'ruleId' });
        if (!db.objectStoreNames.contains('tricks')) db.createObjectStore('tricks', { keyPath: 'trickId' });
        if (!db.objectStoreNames.contains('examples')) db.createObjectStore('examples', { keyPath: 'exampleId' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function putManyInStore<T extends object>(storeName: string, items: T[]): Promise<void> {
  if (!items.length) return;
  const db = await openOfflineDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      for (const item of items) {
        store.put(item);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function getAllFromStore<T>(storeName: string): Promise<T[]> {
  const db = await openOfflineDb();
  if (!db) return [];
  return new Promise<T[]>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve((req.result as T[]) ?? []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function getFromKv<T>(key: string): Promise<T | null> {
  const db = await openOfflineDb();
  if (!db) return null;
  return new Promise<T | null>((resolve) => {
    try {
      const tx = db.transaction('kv', 'readonly');
      const req = tx.objectStore('kv').get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function putInKv<T>(key: string, value: T): Promise<void> {
  const db = await openOfflineDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export function readTaxonomyLocalSync(): CachedTaxonomyPayload | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(TAXONOMY_LS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedTaxonomyPayload;
    if (parsed && Array.isArray(parsed.chapters) && Array.isArray(parsed.concepts)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export async function readTaxonomyOffline(): Promise<CachedTaxonomyPayload | null> {
  const syncCached = readTaxonomyLocalSync();
  if (syncCached) return syncCached;
  return getFromKv<CachedTaxonomyPayload>('taxonomy');
}

export async function cacheTaxonomyOffline(tax: CachedTaxonomyPayload): Promise<void> {
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(TAXONOMY_LS_KEY, JSON.stringify(tax));
    } catch {
      // Ignore storage quota errors
    }
  }
  await putInKv('taxonomy', tax);
}

export async function cacheQuestionsOffline(questions: CanonicalQuestion[]): Promise<void> {
  if (!questions.length) return;
  const db = await openOfflineDb();
  if (!db) return;
  const currentCount = await getOfflineQuestionCount();
  const slice =
    currentCount >= MAX_CACHED_QUESTIONS
      ? questions.slice(0, 40)
      : questions.slice(0, MAX_CACHED_QUESTIONS - currentCount + 40);
  await putManyInStore('questions', slice);
}

export async function cacheKbItemsOffline(
  kind: 'formulas' | 'rules' | 'tricks' | 'examples',
  items: Array<FormulaItem | RuleItem | TrickItem | SolvedExampleItem>,
): Promise<void> {
  if (!items.length) return;
  await putManyInStore(kind, items);
}

export async function getOfflineQuestionCount(): Promise<number> {
  const db = await openOfflineDb();
  if (!db) return 0;
  return new Promise<number>((resolve) => {
    try {
      const tx = db.transaction('questions', 'readonly');
      const req = tx.objectStore('questions').count();
      req.onsuccess = () => resolve(Number(req.result ?? 0));
      req.onerror = () => resolve(0);
    } catch {
      resolve(0);
    }
  });
}

export interface OfflineQueryBody {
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
  search?: string;
  excludeIds?: string[];
  includeIds?: string[];
  page?: number;
  limit?: number;
  sort?: 'canonical' | 'year_desc' | 'year_asc';
  count?: number;
  shuffle?: boolean;
}

function filterCachedQuestions(
  all: CanonicalQuestion[],
  params: OfflineQueryBody,
): CanonicalQuestion[] {
  let pool = all.filter((q) => q.eligibilityStatus === 'READY');

  if (params.includeIds?.length) {
    const inc = new Set(params.includeIds);
    pool = pool.filter((q) => inc.has(q.canonicalId));
  }
  if (params.excludeIds?.length) {
    const exc = new Set(params.excludeIds);
    pool = pool.filter((q) => !exc.has(q.canonicalId));
  }
  if (params.chapterIds?.length) {
    const set = new Set(params.chapterIds);
    pool = pool.filter((q) => q.chapterId !== null && set.has(q.chapterId));
  }
  if (params.topicIds?.length) {
    const set = new Set(params.topicIds);
    pool = pool.filter((q) => q.topicId !== null && set.has(q.topicId));
  }
  if (params.subtopicIds?.length) {
    const set = new Set(params.subtopicIds);
    pool = pool.filter((q) => q.subtopicId !== null && set.has(q.subtopicId));
  }
  if (params.conceptIds?.length) {
    const set = new Set(params.conceptIds);
    pool = pool.filter((q) => q.conceptId !== null && set.has(q.conceptId));
  }
  if (params.exams?.length) {
    const set = new Set(params.exams);
    pool = pool.filter((q) => set.has(q.examMetadata.examFamily as ExamFamily));
  }
  if (params.years?.length) {
    const set = new Set(params.years);
    pool = pool.filter((q) => {
      const y = q.examMetadata.examYear !== null ? String(q.examMetadata.examYear) : 'Unverified Year';
      return set.has(y);
    });
  }
  if (params.tiers?.length) {
    const set = new Set(params.tiers);
    pool = pool.filter((q) => q.examMetadata.tier !== null && set.has(q.examMetadata.tier));
  }
  if (params.shifts?.length) {
    const set = new Set(params.shifts);
    pool = pool.filter((q) => q.examMetadata.shift !== null && set.has(q.examMetadata.shift));
  }
  if (params.difficulties?.length) {
    const set = new Set(params.difficulties);
    pool = pool.filter((q) => set.has(q.derivedDifficulty));
  }
  if (params.authenticity === 'OFFICIAL_ONLY') {
    pool = pool.filter(
      (q) =>
        q.examMetadata.paperAuthenticityCategory !== 'SIMILAR_MEMORY_OR_PRACTICE_PAPER' &&
        q.examMetadata.paperAuthenticityCategory !== 'PRACTICE_SET',
    );
  } else if (params.authenticity === 'SIMILAR_ONLY') {
    pool = pool.filter((q) => q.examMetadata.paperAuthenticityCategory === 'SIMILAR_MEMORY_OR_PRACTICE_PAPER');
  }
  if (params.hasSolution === 'WITH_SOLUTION') {
    pool = pool.filter((q) => q.hasSolution);
  } else if (params.hasSolution === 'MISSING_SOLUTION') {
    pool = pool.filter((q) => !q.hasSolution);
  }
  if (params.search?.trim()) {
    const needle = params.search.trim().toLowerCase();
    pool = pool.filter(
      (q) =>
        q.canonicalId.toLowerCase().includes(needle) ||
        q.questionText.toLowerCase().includes(needle) ||
        (q.chapterNameEn ?? '').toLowerCase().includes(needle) ||
        (q.chapterNameHi ?? '').toLowerCase().includes(needle) ||
        (q.conceptNameEn ?? '').toLowerCase().includes(needle) ||
        (q.conceptNameHi ?? '').toLowerCase().includes(needle),
    );
  }

  if (params.sort === 'year_desc') {
    pool = [...pool].sort((a, b) => (b.examMetadata.examYear ?? 0) - (a.examMetadata.examYear ?? 0));
  } else if (params.sort === 'year_asc') {
    pool = [...pool].sort((a, b) => (a.examMetadata.examYear ?? 9999) - (b.examMetadata.examYear ?? 9999));
  }
  return pool;
}

export async function queryOfflineQuestions(params: OfflineQueryBody): Promise<{
  items: CanonicalQuestion[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}> {
  const all = await getAllFromStore<CanonicalQuestion>('questions');
  const filtered = filterCachedQuestions(all, params);
  const limit = Math.min(Math.max(params.limit ?? 15, 1), 40);
  const page = Math.max(params.page ?? 1, 1);
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const start = (page - 1) * limit;
  return {
    items: filtered.slice(start, start + limit),
    total,
    page,
    limit,
    totalPages,
  };
}

export async function allocateOfflineQuestions(params: OfflineQueryBody): Promise<{
  allocated: CanonicalQuestion[];
  availableRemainingCount: number;
  totalMatchingPoolCount: number;
  excludedCompletedCount: number;
}> {
  const all = await getAllFromStore<CanonicalQuestion>('questions');
  const totalPool = filterCachedQuestions(all, { ...params, excludeIds: undefined });
  const exclude = new Set(params.excludeIds ?? []);
  const available = totalPool.filter((q) => !exclude.has(q.canonicalId));
  const pool = [...available];
  if (params.shuffle !== false) {
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
  }
  const requestedCount = Math.min(Math.max(params.count ?? 10, 1), 40);
  return {
    allocated: pool.slice(0, requestedCount),
    availableRemainingCount: available.length,
    totalMatchingPoolCount: totalPool.length,
    excludedCompletedCount: Math.max(0, totalPool.length - available.length),
  };
}

export async function getOfflineQuestionsByIds(ids: string[]): Promise<CanonicalQuestion[]> {
  if (!ids.length) return [];
  const all = await getAllFromStore<CanonicalQuestion>('questions');
  const map = new Map(all.map((q) => [q.canonicalId, q]));
  return ids.map((id) => map.get(id)).filter((q): q is CanonicalQuestion => Boolean(q));
}

export async function getOfflineKbItems<
  T extends { chapterId: string; conceptId: string },
>(
  kind: 'formulas' | 'rules' | 'tricks' | 'examples',
  params: { chapterId?: string; conceptId?: string; page?: number; limit?: number },
): Promise<{ items: T[]; total: number; page: number; limit: number; totalPages: number }> {
  const all = await getAllFromStore<T>(kind);
  let list = all;
  if (params.conceptId) {
    list = list.filter((item) => item.conceptId === params.conceptId);
  } else if (params.chapterId) {
    list = list.filter((item) => item.chapterId === params.chapterId);
  }
  const limit = Math.min(Math.max(params.limit ?? 30, 1), 100);
  const page = Math.max(params.page ?? 1, 1);
  const total = list.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const slice = list.slice((page - 1) * limit, page * limit);
  return { items: slice, total, page, limit, totalPages };
}

export async function syncOfflineStudyPack(limit = 500): Promise<{
  questionCount: number;
  kbCount: number;
}> {
  const [taxRes, bundleRes] = await Promise.all([
    fetch('/api/content/taxonomy'),
    fetch(`/api/content/offline-bundle?limit=${limit}`),
  ]);

  if (!bundleRes.ok) {
    throw new Error('Failed to download offline study pack.');
  }

  if (taxRes.ok) {
    const taxData = (await taxRes.json()) as CachedTaxonomyPayload;
    await cacheTaxonomyOffline(taxData);
  }

  const bundle = (await bundleRes.json()) as {
    questions: CanonicalQuestion[];
    formulas: FormulaItem[];
    rules: RuleItem[];
    tricks: TrickItem[];
    examples: SolvedExampleItem[];
    syncedAt: number;
  };

  await Promise.all([
    putManyInStore('questions', bundle.questions ?? []),
    putManyInStore('formulas', bundle.formulas ?? []),
    putManyInStore('rules', bundle.rules ?? []),
    putManyInStore('tricks', bundle.tricks ?? []),
    putManyInStore('examples', bundle.examples ?? []),
  ]);

  const totalQuestions = await getOfflineQuestionCount();
  const kbCount =
    (bundle.formulas?.length ?? 0) +
    (bundle.rules?.length ?? 0) +
    (bundle.tricks?.length ?? 0) +
    (bundle.examples?.length ?? 0);

  await putInKv('offlineBundleMeta', {
    syncedAt: bundle.syncedAt ?? Date.now(),
    questionCount: totalQuestions,
    kbCount,
  });

  return { questionCount: totalQuestions, kbCount };
}
