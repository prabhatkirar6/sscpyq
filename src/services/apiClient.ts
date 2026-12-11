import { auth } from '../lib/firebase';
import type {
  CanonicalQuestion,
  DifficultyLevel,
  ExamFamily,
  FormulaItem,
  RuleItem,
  SolvedExampleItem,
  TrickItem,
} from '../types/content';
import {
  allocateOfflineQuestions,
  cacheKbItemsOffline,
  cacheQuestionsOffline,
  cacheTaxonomyOffline,
  getOfflineKbItems,
  getOfflineQuestionsByIds,
  queryOfflineQuestions,
  readTaxonomyOffline,
  type CachedTaxonomyPayload,
  type OfflineQueryBody,
} from './offlineCacheService';

function parseOfflineFallbackBody(options: RequestInit): OfflineQueryBody {
  if (typeof options.body !== 'string' || !options.body.trim()) return {};
  try {
    return JSON.parse(options.body) as OfflineQueryBody;
  } catch {
    return {};
  }
}

async function tryOfflineFallback<T>(url: string, options: RequestInit): Promise<T | null> {
  const [pathname, queryStr = ''] = url.split('?');
  const searchParams = new URLSearchParams(queryStr);

  if (pathname === '/api/content/taxonomy') {
    const cached = await readTaxonomyOffline();
    return cached ? (cached as T) : null;
  }

  if (pathname === '/api/content/questions') {
    const csv = (k: string) =>
      searchParams
        .get(k)
        ?.split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    const body: OfflineQueryBody = {
      chapterIds: csv('chapterIds'),
      topicIds: csv('topicIds'),
      subtopicIds: csv('subtopicIds'),
      conceptIds: csv('conceptIds'),
      exams: csv('exams') as ExamFamily[] | undefined,
      years: csv('years'),
      tiers: csv('tiers'),
      shifts: csv('shifts'),
      difficulties: csv('difficulties') as DifficultyLevel[] | undefined,
      search: searchParams.get('search') ?? undefined,
      page: Number(searchParams.get('page') ?? 1) || 1,
      limit: Number(searchParams.get('limit') ?? 20) || 20,
      sort: (searchParams.get('sort') as OfflineQueryBody['sort']) ?? 'canonical',
    };
    const res = await queryOfflineQuestions(body);
    return res as T;
  }

  if (pathname === '/api/content/questions/query') {
    const body = parseOfflineFallbackBody(options);
    const res = await queryOfflineQuestions(body);
    return res as T;
  }

  if (pathname === '/api/content/questions/by-ids') {
    const body = parseOfflineFallbackBody(options) as { ids?: string[] };
    const items = await getOfflineQuestionsByIds(Array.isArray(body.ids) ? body.ids : []);
    return { items } as T;
  }

  if (pathname === '/api/content/questions/allocate') {
    const body = parseOfflineFallbackBody(options);
    const res = await allocateOfflineQuestions(body);
    return res as T;
  }

  const kbMatch = pathname.match(/^\/api\/content\/(formulas|rules|tricks|examples)$/);
  if (kbMatch) {
    const kind = kbMatch[1] as 'formulas' | 'rules' | 'tricks' | 'examples';
    const res = await getOfflineKbItems(kind, {
      chapterId: searchParams.get('chapterId') ?? undefined,
      conceptId: searchParams.get('conceptId') ?? undefined,
      page: Number(searchParams.get('page') ?? 1) || 1,
      limit: Number(searchParams.get('limit') ?? 30) || 30,
    });
    return res as T;
  }

  return null;
}

function passivelyCacheResponse(url: string, data: unknown): void {
  if (!data || typeof data !== 'object') return;
  const pathname = url.split('?')[0];

  if (pathname === '/api/content/taxonomy') {
    void cacheTaxonomyOffline(data as CachedTaxonomyPayload);
    return;
  }
  if (
    pathname === '/api/content/questions' ||
    pathname === '/api/content/questions/query' ||
    pathname === '/api/content/questions/by-ids'
  ) {
    const items = (data as { items?: CanonicalQuestion[] }).items;
    if (Array.isArray(items) && items.length > 0) {
      void cacheQuestionsOffline(items);
    }
    return;
  }
  if (pathname === '/api/content/questions/allocate') {
    const allocated = (data as { allocated?: CanonicalQuestion[] }).allocated;
    if (Array.isArray(allocated) && allocated.length > 0) {
      void cacheQuestionsOffline(allocated);
    }
    return;
  }
  const kbMatch = pathname.match(/^\/api\/content\/(formulas|rules|tricks|examples)$/);
  if (kbMatch) {
    const kind = kbMatch[1] as 'formulas' | 'rules' | 'tricks' | 'examples';
    const items = (data as {
      items?: Array<FormulaItem | RuleItem | TrickItem | SolvedExampleItem>;
    }).items;
    if (Array.isArray(items) && items.length > 0) {
      void cacheKbItemsOffline(kind, items);
    }
  }
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const offlineData = await tryOfflineFallback<T>(url, options);
    if (offlineData !== null) {
      return offlineData;
    }
    if (url.startsWith('/api/ai/')) {
      throw new Error('Ask AI requires an active internet connection. Short Tricks & Saved Solutions are available offline.');
    }
  }

  const user = auth.currentUser;
  const headers = new Headers(options.headers ?? {});

  if (user) {
    try {
      const token = await user.getIdToken();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    } catch {
      // Proceed without token if unavailable
    }
  }

  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let res: Response;
  try {
    res = await fetch(url, { ...options, headers });
  } catch (networkErr) {
    const offlineData = await tryOfflineFallback<T>(url, options);
    if (offlineData !== null) {
      return offlineData;
    }
    throw networkErr;
  }

  const text = await res.text();
  let parsed: unknown = {};
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: text };
    }
  }

  if (!res.ok) {
    if (res.status >= 502) {
      const offlineData = await tryOfflineFallback<T>(url, options);
      if (offlineData !== null) {
        return offlineData;
      }
    }
    const errMsg =
      typeof parsed === 'object' && parsed !== null && 'error' in parsed
        ? String((parsed as { error: unknown }).error)
        : `Request failed with status ${res.status}`;
    throw new Error(errMsg);
  }

  passivelyCacheResponse(url, parsed);
  return parsed as T;
}

const memoryGetCache = new Map<string, unknown>();

export function readSessionCache<T>(key: string): T | null {
  if (memoryGetCache.has(key)) {
    return memoryGetCache.get(key) as T;
  }
  try {
    const raw = localStorage.getItem(key) ?? sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as T;
    memoryGetCache.set(key, parsed);
    return parsed;
  } catch {
    return null;
  }
}

export function writeSessionCache<T>(key: string, value: T): void {
  memoryGetCache.set(key, value);
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore storage quota errors
    }
  }
}

export async function cachedApiGet<T>(url: string, cacheKey?: string): Promise<T> {
  const key = cacheKey ?? `api-cache:${url}`;
  const mem = memoryGetCache.get(key);
  if (mem !== undefined) {
    return mem as T;
  }
  const data = await apiFetch<T>(url);
  writeSessionCache(key, data);
  return data;
}
