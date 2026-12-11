import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Bookmark,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  FileText,
  Lightbulb,
  Loader2,
  Search,
  Share2,
  Sparkles,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getReadableErrorMessage } from '../lib/firebase';
import { apiFetch } from '../services/apiClient';
import { exportPyqListExcel } from '../services/excelExportService';
import {
  getLedgerEntries,
  isVerifiedAnswerStatus,
  listBookmarks,
  recordQuestionAttempt,
  toggleBookmarkItem,
} from '../services/studentDataService';
import type {
  AskAiAction,
  AskAiResponse,
  CanonicalQuestion,
  ChapterItem,
  ConceptItem,
  DifficultyLevel,
  ExamFamily,
  QuestionLedgerEntry,
  TaxonomyFacets,
} from '../types/content';
import { buildShareUrl, copyLinkToClipboard } from '../utils/shareLink';
import { QuestionWorkbench } from './QuestionWorkbench';
import { ClayToggle, RichMathContent } from './RichMathContent';

interface PyqIndexViewProps {
  chapters: ChapterItem[];
  concepts: ConceptItem[];
  facets: TaxonomyFacets;
  initialQuestionId?: string;
  onClearInitialQuestion?: () => void;
  onQuestionInspect?: (q: CanonicalQuestion | null) => void;
  onOpenConcepts?: (chapterId?: string, conceptId?: string) => void;
}

const CARD_AI_ACTIONS: { action: AskAiAction; label: string }[] = [
  { action: 'DETAILED_SOLUTION', label: 'Detailed Steps' },
  { action: 'SHORT_TRICK', label: 'Short Trick' },
  { action: 'EXPLAIN_CONCEPT', label: 'Explain Concept' },
  { action: 'SIMPLE_HINDI', label: 'Simple Hindi' },
];

export function PyqIndexView({
  chapters,
  concepts,
  facets,
  initialQuestionId,
  onClearInitialQuestion,
  onQuestionInspect,
  onOpenConcepts,
}: PyqIndexViewProps) {
  const { user } = useAuth();
  const activeUid = user?.uid ?? null;

  const [search, setSearch] = useState('');
  const [chapterId, setChapterId] = useState('');
  const [conceptId, setConceptId] = useState('');
  const [exam, setExam] = useState<'' | ExamFamily>('');
  const [year, setYear] = useState('');
  const [tier, setTier] = useState('');
  const [shift, setShift] = useState('');
  const [difficulty, setDifficulty] = useState<'' | DifficultyLevel>('');
  const [hasSolution, setHasSolution] = useState<'ALL' | 'WITH_SOLUTION' | 'MISSING_SOLUTION'>('ALL');
  const [attemptFilter, setAttemptFilter] = useState<'ALL' | 'UNATTEMPTED' | 'COMPLETED'>('ALL');
  const [bookmarkOnly, setBookmarkOnly] = useState(false);
  const [sort, setSort] = useState<'canonical' | 'year_desc' | 'year_asc'>('canonical');
  const [page, setPage] = useState(1);

  const [questions, setQuestions] = useState<CanonicalQuestion[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [selectedQuestion, setSelectedQuestion] = useState<CanonicalQuestion | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [ledgerMap, setLedgerMap] = useState<Map<string, QuestionLedgerEntry>>(new Map());
  const [localAttempts, setLocalAttempts] = useState<
    Record<string, { selectedOption: string; outcome: 'CORRECT' | 'INCORRECT' }>
  >({});
  const [inlineAiCardId, setInlineAiCardId] = useState<string | null>(null);
  const [inlineAiAction, setInlineAiAction] = useState<AskAiAction>('DETAILED_SOLUTION');
  const [inlineAiLoading, setInlineAiLoading] = useState(false);
  const [inlineAiError, setInlineAiError] = useState<string | null>(null);
  const [inlineAiResults, setInlineAiResults] = useState<Record<string, AskAiResponse>>({});
  const [bookmarkedIds, setBookmarkedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!initialQuestionId) return;
    let active = true;
    setLoading(true);
    apiFetch<{ items: CanonicalQuestion[] }>('/api/content/questions/by-ids', {
      method: 'POST',
      body: JSON.stringify({ ids: [initialQuestionId] }),
    })
      .then((res) => {
        if (!active) return;
        if (res.items.length > 0) {
          setSelectedQuestion(res.items[0]);
          onQuestionInspect?.(res.items[0]);
        }
        onClearInitialQuestion?.();
      })
      .catch(() => {
        if (active) onClearInitialQuestion?.();
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [initialQuestionId, onClearInitialQuestion, onQuestionInspect]);

  const loadUserMarks = useCallback(async () => {
    try {
      const [ledger, bms] = await Promise.all([
        getLedgerEntries(activeUid),
        listBookmarks(activeUid),
      ]);
      setLedgerMap(new Map(ledger.map((l) => [l.canonicalId, l])));
      setBookmarkedIds(new Set(bms.map((b) => b.canonicalId)));
    } catch (err) {
      console.error('Failed loading ledger/bookmarks:', err);
    }
  }, [activeUid]);

  useEffect(() => {
    void loadUserMarks();
  }, [loadUserMarks]);

  const completedIds = useMemo(
    () =>
      Array.from(ledgerMap.values())
        .filter((l) => l.status === 'COMPLETED')
        .map((l) => l.canonicalId),
    [ledgerMap],
  );

  const fetchQuestions = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {
        eligibility: 'READY',
        page,
        limit: 15,
        sort,
      };
      if (search.trim()) body.search = search.trim();
      if (chapterId && !conceptId) body.chapterIds = [chapterId];
      if (conceptId) body.conceptIds = [conceptId];
      if (exam) body.exams = [exam];
      if (year) body.years = [year];
      if (tier) body.tiers = [tier];
      if (shift) body.shifts = [shift];
      if (difficulty) body.difficulties = [difficulty];
      if (hasSolution !== 'ALL') body.hasSolution = hasSolution;

      if (bookmarkOnly) {
        const bList = Array.from(bookmarkedIds);
        if (bList.length === 0) {
          setQuestions([]);
          setTotal(0);
          setTotalPages(1);
          setLoading(false);
          return;
        }
        body.includeIds = bList;
      } else if (attemptFilter === 'COMPLETED') {
        if (completedIds.length === 0) {
          setQuestions([]);
          setTotal(0);
          setTotalPages(1);
          setLoading(false);
          return;
        }
        body.includeIds = completedIds;
      } else if (attemptFilter === 'UNATTEMPTED' && completedIds.length > 0) {
        body.excludeIds = completedIds;
      }

      const data = await apiFetch<{
        items: CanonicalQuestion[];
        total: number;
        page: number;
        totalPages: number;
      }>('/api/content/questions/query', {
        method: 'POST',
        body: JSON.stringify(body),
      });

      setQuestions(data.items);
      setTotal(data.total);
      setTotalPages(data.totalPages);
    } catch (err) {
      setError(getReadableErrorMessage(err, 'Failed to load PYQ Index.'));
    } finally {
      setLoading(false);
    }
  }, [
    page,
    sort,
    search,
    chapterId,
    conceptId,
    exam,
    year,
    tier,
    shift,
    difficulty,
    hasSolution,
    bookmarkOnly,
    bookmarkedIds,
    attemptFilter,
    completedIds,
  ]);

  useEffect(() => {
    void fetchQuestions();
  }, [fetchQuestions]);

  const handleToggleBookmark = async (q: CanonicalQuestion) => {
    const isB = bookmarkedIds.has(q.canonicalId);
    const next = await toggleBookmarkItem(activeUid, q, isB);
    setBookmarkedIds((prev) => {
      const s = new Set(prev);
      if (next) s.add(q.canonicalId);
      else s.delete(q.canonicalId);
      return s;
    });
  };

  const handleShareCard = async (canonicalId: string) => {
    const url = buildShareUrl({ tab: 'pyq_index', qId: canonicalId });
    const ok = await copyLinkToClipboard(url);
    if (ok) {
      setCopiedId(canonicalId);
      window.setTimeout(() => setCopiedId((cur) => (cur === canonicalId ? null : cur)), 2000);
    }
  };

  const handleSelectPyqOption = (q: CanonicalQuestion, chosen: 'a' | 'b' | 'c' | 'd') => {
    if (localAttempts[q.canonicalId] || ledgerMap.get(q.canonicalId)?.lastOutcome) return;

    const isVerified = isVerifiedAnswerStatus(q.answerStatus);
    const outcome: 'CORRECT' | 'INCORRECT' =
      isVerified && q.correctAnswer && chosen === q.correctAnswer ? 'CORRECT' : 'INCORRECT';

    setLocalAttempts((prev) => ({
      ...prev,
      [q.canonicalId]: { selectedOption: chosen, outcome },
    }));

    void recordQuestionAttempt({
      uid: activeUid,
      question: q,
      sessionId: `pyq-index-${Date.now()}`,
      mode: 'PRACTICE',
      selectedOption: chosen,
      outcome,
      timeSpentSec: 15,
    })
      .then(() => loadUserMarks())
      .catch(() => {});
  };

  const runCardInlineAi = async (q: CanonicalQuestion, action: AskAiAction) => {
    const cacheKey = `${q.canonicalId}:${action}`;
    setInlineAiCardId(q.canonicalId);
    setInlineAiAction(action);
    setInlineAiError(null);
    if (inlineAiResults[cacheKey]) return;

    setInlineAiLoading(true);
    try {
      const data = await apiFetch<AskAiResponse>('/api/ai/ask', {
        method: 'POST',
        body: JSON.stringify({
          canonicalId: q.canonicalId,
          action,
          userAnswer: localAttempts[q.canonicalId]?.selectedOption ?? null,
        }),
      });
      setInlineAiResults((prev) => ({ ...prev, [cacheKey]: data }));
    } catch (err) {
      setInlineAiError(getReadableErrorMessage(err, 'Unable to generate explanation.'));
    } finally {
      setInlineAiLoading(false);
    }
  };

  const visibleConcepts = useMemo(() => {
    if (chapterId) return concepts.filter((c) => c.chapterId === chapterId);
    return concepts;
  }, [concepts, chapterId]);

  const selectedConceptObj = useMemo(
    () => (conceptId ? concepts.find((c) => c.conceptId === conceptId) ?? null : null),
    [concepts, conceptId],
  );

  const handleExportFilteredExcel = async () => {
    if (exportingExcel) return;
    setExportingExcel(true);
    setError(null);
    try {
      const collected: CanonicalQuestion[] = [];
      const baseBody: Record<string, unknown> = {
        eligibility: 'READY',
        limit: 50,
        sort,
      };
      if (search.trim()) baseBody.search = search.trim();
      if (chapterId && !conceptId) baseBody.chapterIds = [chapterId];
      if (conceptId) baseBody.conceptIds = [conceptId];
      if (exam) baseBody.exams = [exam];
      if (year) baseBody.years = [year];
      if (tier) baseBody.tiers = [tier];
      if (shift) baseBody.shifts = [shift];
      if (difficulty) baseBody.difficulties = [difficulty];
      if (hasSolution !== 'ALL') baseBody.hasSolution = hasSolution;
      if (bookmarkOnly) {
        baseBody.includeIds = Array.from(bookmarkedIds);
      } else if (attemptFilter === 'COMPLETED') {
        baseBody.includeIds = completedIds;
      } else if (attemptFilter === 'UNATTEMPTED' && completedIds.length > 0) {
        baseBody.excludeIds = completedIds;
      }

      if (questions.length > 0 && total <= questions.length) {
        collected.push(...questions);
      } else {
        for (let p = 1; p <= 2; p++) {
          const res = await apiFetch<{
            items: CanonicalQuestion[];
            totalPages: number;
          }>('/api/content/questions/query', {
            method: 'POST',
            body: JSON.stringify({ ...baseBody, page: p }),
          });
          collected.push(...res.items);
          if (p >= res.totalPages || res.items.length < 50) break;
        }
      }

      if (collected.length === 0) {
        setError('No matching PYQs available to export.');
        return;
      }

      exportPyqListExcel(collected, 'SSC_Math_Filtered_PYQs');
    } catch (err) {
      setError(getReadableErrorMessage(err, 'Failed to export filtered PYQs.'));
    } finally {
      setExportingExcel(false);
    }
  };

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="clay-card p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-extrabold text-[var(--text-primary)]">PYQ Index</h1>
          <p className="text-xs sm:text-sm text-[var(--text-muted)]">
            {facets.counts.readyQuestions.toLocaleString()} Unique SSC Mathematics PYQs · 2022–2026
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={exportingExcel || total === 0}
            onClick={() => void handleExportFilteredExcel()}
            className="clay-btn-soft min-h-[44px] sm:min-h-0 px-4 py-2 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-40"
            title="Download matching PYQs to Excel (.xlsx)"
          >
            {exportingExcel ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-teal)]" />
            ) : (
              <FileSpreadsheet className="w-3.5 h-3.5 text-[var(--accent-teal)]" />
            )}
            <span>Download Excel</span>
          </button>

          {onOpenConcepts && (
            <button
              type="button"
              onClick={() => onOpenConcepts(chapterId || undefined, conceptId || undefined)}
              className="clay-btn-soft min-h-[44px] sm:min-h-0 px-4 py-2 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <BookOpen className="w-3.5 h-3.5 text-[var(--accent-indigo)]" />
              <span>Open Concepts &amp; Notes</span>
              <ArrowRight className="w-3.5 h-3.5 text-[var(--accent-indigo)]" />
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="clay-inset p-4 text-sm text-red-700 dark:text-red-300 font-semibold">{error}</div>
      )}

      {selectedQuestion ? (
        <div className="space-y-3">
          <button
            type="button"
            onClick={() => {
              setSelectedQuestion(null);
              onQuestionInspect?.(null);
            }}
            className="clay-btn-soft min-h-[44px] sm:min-h-0 px-4 py-2 text-xs font-bold"
          >
            ← Back to PYQ Index
          </button>
          <QuestionWorkbench
            question={selectedQuestion}
            index={Math.max(0, questions.findIndex((q) => q.canonicalId === selectedQuestion.canonicalId))}
            total={Math.max(1, questions.length)}
            selectedOption={
              localAttempts[selectedQuestion.canonicalId]?.selectedOption ??
              (ledgerMap.get(selectedQuestion.canonicalId)?.lastAnswer || undefined)
            }
            submittedOutcome={
              localAttempts[selectedQuestion.canonicalId]?.outcome ??
              ((ledgerMap.get(selectedQuestion.canonicalId)?.lastOutcome as 'CORRECT' | 'INCORRECT' | 'SKIPPED') || null)
            }
            isBookmarked={bookmarkedIds.has(selectedQuestion.canonicalId)}
            canGoPrevious={questions.findIndex((q) => q.canonicalId === selectedQuestion.canonicalId) > 0}
            canGoNext={
              (() => {
                const idx = questions.findIndex((q) => q.canonicalId === selectedQuestion.canonicalId);
                return idx >= 0 && idx < questions.length - 1;
              })()
            }
            onSelectOption={(opt) => handleSelectPyqOption(selectedQuestion, opt)}
            onPrevious={() => {
              const idx = questions.findIndex((q) => q.canonicalId === selectedQuestion.canonicalId);
              if (idx > 0) {
                const prevQ = questions[idx - 1];
                setSelectedQuestion(prevQ);
                onQuestionInspect?.(prevQ);
              }
            }}
            onNext={() => {
              const idx = questions.findIndex((q) => q.canonicalId === selectedQuestion.canonicalId);
              if (idx >= 0 && idx < questions.length - 1) {
                const nextQ = questions[idx + 1];
                setSelectedQuestion(nextQ);
                onQuestionInspect?.(nextQ);
              }
            }}
            onToggleBookmark={() => void handleToggleBookmark(selectedQuestion)}
          />
        </div>
      ) : (
        <div className="space-y-5">
          {/* Search & Filter Grid */}
          <div className="clay-card p-4 sm:p-6 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="relative md:col-span-2">
                <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-3.5" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search questions, chapters, or concepts..."
                  className="clay-inset w-full min-h-[44px] pl-10 pr-4 py-2.5 text-sm font-medium text-[var(--text-primary)] focus:outline-none"
                />
              </div>
              <select
                value={sort}
                onChange={(e) => {
                  setSort(e.target.value as 'canonical' | 'year_desc' | 'year_asc');
                  setPage(1);
                }}
                aria-label="Sort Order"
                className="clay-inset min-h-[44px] px-3.5 py-2.5 text-sm font-bold text-[var(--text-primary)] focus:outline-none"
              >
                <option value="canonical">Sort: Standard</option>
                <option value="year_desc">Sort: Newest Year First</option>
                <option value="year_asc">Sort: Oldest Year First</option>
              </select>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              <select
                value={exam}
                onChange={(e) => {
                  setExam(e.target.value as '' | ExamFamily);
                  setPage(1);
                }}
                aria-label="Filter by Exam"
                className="clay-inset min-h-[42px] px-3 py-2 text-xs font-bold text-[var(--text-primary)] focus:outline-none"
              >
                <option value="">All Exams</option>
                {facets.exams.map((ex) => (
                  <option key={ex.family} value={ex.family}>
                    {ex.family} ({ex.countReady})
                  </option>
                ))}
              </select>

              <select
                value={year}
                onChange={(e) => {
                  setYear(e.target.value);
                  setPage(1);
                }}
                aria-label="Filter by Year"
                className="clay-inset min-h-[42px] px-3 py-2 text-xs font-bold text-[var(--text-primary)] focus:outline-none"
              >
                <option value="">All Years</option>
                {facets.years.map((y) => (
                  <option key={y.year} value={y.year}>
                    {y.year} ({y.countReady})
                  </option>
                ))}
              </select>

              <select
                value={tier}
                onChange={(e) => {
                  setTier(e.target.value);
                  setPage(1);
                }}
                aria-label="Filter by Tier"
                className="clay-inset min-h-[42px] px-3 py-2 text-xs font-bold text-[var(--text-primary)] focus:outline-none"
              >
                <option value="">All Tiers</option>
                {facets.tiers.map((t) => (
                  <option key={t.tier} value={t.tier}>
                    {t.tier} ({t.countReady})
                  </option>
                ))}
              </select>

              <select
                value={shift}
                onChange={(e) => {
                  setShift(e.target.value);
                  setPage(1);
                }}
                aria-label="Filter by Shift"
                className="clay-inset min-h-[42px] px-3 py-2 text-xs font-bold text-[var(--text-primary)] focus:outline-none"
              >
                <option value="">All Shifts</option>
                {facets.shifts.slice(0, 60).map((s) => (
                  <option key={s.shift} value={s.shift}>
                    {s.shift} ({s.countReady})
                  </option>
                ))}
              </select>

              <select
                value={difficulty}
                onChange={(e) => {
                  setDifficulty(e.target.value as '' | DifficultyLevel);
                  setPage(1);
                }}
                aria-label="Filter by Difficulty"
                className="clay-inset min-h-[42px] px-3 py-2 text-xs font-bold text-[var(--text-primary)] focus:outline-none"
              >
                <option value="">All Difficulties</option>
                <option value="Easy">Easy</option>
                <option value="Moderate">Moderate</option>
                <option value="Hard">Hard</option>
              </select>

              <select
                value={hasSolution}
                onChange={(e) => {
                  setHasSolution(e.target.value as 'ALL' | 'WITH_SOLUTION' | 'MISSING_SOLUTION');
                  setPage(1);
                }}
                aria-label="Filter by Solution Availability"
                className="clay-inset min-h-[42px] px-3 py-2 text-xs font-bold text-[var(--text-primary)] focus:outline-none"
              >
                <option value="ALL">All Solutions</option>
                <option value="WITH_SOLUTION">With Solution</option>
                <option value="MISSING_SOLUTION">Missing Solution</option>
              </select>

              <select
                value={chapterId}
                onChange={(e) => {
                  setChapterId(e.target.value);
                  setConceptId('');
                  setPage(1);
                }}
                aria-label="Filter by Chapter"
                className="clay-inset min-h-[42px] px-3 py-2 text-xs font-bold text-[var(--text-primary)] focus:outline-none col-span-2 sm:col-span-3"
              >
                <option value="">All Chapters ({chapters.length})</option>
                {chapters.map((ch) => (
                  <option key={ch.chapterId} value={ch.chapterId}>
                    {ch.nameEn} ({ch.readyPyqCount ?? 0})
                  </option>
                ))}
              </select>

              <select
                value={conceptId}
                onChange={(e) => {
                  setConceptId(e.target.value);
                  setPage(1);
                }}
                aria-label="Filter by Concept"
                className="clay-inset min-h-[42px] px-3 py-2 text-xs font-bold text-[var(--text-primary)] focus:outline-none col-span-2 sm:col-span-3"
              >
                <option value="">All Concepts ({visibleConcepts.length})</option>
                {visibleConcepts.map((c) => (
                  <option key={c.conceptId} value={c.conceptId}>
                    {c.name} ({c.readyPyqCount ?? 0})
                  </option>
                ))}
              </select>
            </div>

            {selectedConceptObj && onOpenConcepts && (
              <div className="clay-inset px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs animate-panel-reveal">
                <span className="font-semibold text-[var(--text-primary)]">
                  Concept selected: <strong>{selectedConceptObj.name}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => onOpenConcepts(selectedConceptObj.chapterId, selectedConceptObj.conceptId)}
                  className="font-bold text-[var(--deep-rose)] flex items-center gap-1"
                >
                  <span>Read Formulas, Rules &amp; Tricks in Concepts</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-4 text-xs">
                <select
                  value={attemptFilter}
                  onChange={(e) => {
                    setAttemptFilter(e.target.value as 'ALL' | 'UNATTEMPTED' | 'COMPLETED');
                    setPage(1);
                  }}
                  aria-label="Filter by Attempt Status"
                  className="clay-inset min-h-[40px] px-3 py-2 font-bold text-[var(--text-primary)] focus:outline-none"
                >
                  <option value="ALL">Status: All</option>
                  <option value="UNATTEMPTED">Unattempted Only</option>
                  <option value="COMPLETED">Completed Only ({completedIds.length})</option>
                </select>

                <ClayToggle
                  checked={bookmarkOnly}
                  onChange={(next) => {
                    setBookmarkOnly(next);
                    setPage(1);
                  }}
                  label={`Saved (${bookmarkedIds.size})`}
                />
              </div>

              <div className="text-xs font-semibold text-[var(--text-muted)] tabular-nums">
                {total.toLocaleString()} Questions · Page {page} / {totalPages}
              </div>
            </div>
          </div>

          {/* Results List */}
          {loading ? (
            <div className="space-y-4">
              {[0, 1, 2, 3].map((k) => (
                <div key={k} className="clay-card p-5 space-y-3">
                  <div className="h-3.5 w-48 skeleton-bar" />
                  <div className="h-4 w-full skeleton-bar" />
                  <div className="h-4 w-3/4 skeleton-bar" />
                </div>
              ))}
            </div>
          ) : questions.length === 0 ? (
            <div className="clay-card p-10 text-center text-sm font-semibold text-[var(--text-muted)]">
              No questions matched the selected filters.
            </div>
          ) : (
            <div className="space-y-4">
              {questions.map((q) => {
                const ledger = ledgerMap.get(q.canonicalId);
                const isB = bookmarkedIds.has(q.canonicalId);
                const isCopied = copiedId === q.canonicalId;
                return (
                  <div key={q.canonicalId} className="clay-card clay-interactive p-4 sm:p-5 space-y-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
                      <div className="flex flex-wrap items-center gap-2 font-semibold">
                        <span className="font-bold text-[var(--deep-rose)]">{q.examMetadata.examName}</span>
                        <span aria-hidden="true">·</span>
                        <span>{q.examMetadata.examYear ?? ''}</span>
                        {q.examMetadata.tier && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{q.examMetadata.tier}</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className="text-[var(--text-primary)]">{q.chapterNameEn ?? q.chapterNameHi}</span>
                        {(q.conceptNameEn || q.conceptNameHi) && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{q.conceptNameEn ?? q.conceptNameHi}</span>
                          </>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {ledger && (
                          <span className="text-xs font-bold text-emerald-700 dark:text-emerald-300">
                            {ledger.lastOutcome === 'CORRECT' ? 'Correct' : ledger.lastOutcome === 'INCORRECT' ? 'Incorrect' : 'Completed'}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleShareCard(q.canonicalId)}
                          className="clay-btn-soft min-h-[38px] min-w-[38px] p-2 rounded-xl flex items-center justify-center"
                          aria-label="Share PYQ Link"
                        >
                          {isCopied ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Share2 className="w-3.5 h-3.5 text-[var(--deep-rose)]" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleBookmark(q)}
                          className={`min-h-[38px] min-w-[38px] p-2 rounded-xl transition-all flex items-center justify-center ${
                            isB ? 'clay-chip-active' : 'clay-btn-soft'
                          }`}
                          aria-label="Toggle Bookmark"
                        >
                          <Bookmark className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="text-sm font-medium text-[var(--text-primary)] leading-relaxed">
                      <RichMathContent text={q.questionText} />
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 pt-2 border-t border-[var(--border-glow)] text-xs">
                      <div className="text-[var(--text-muted)] flex items-center gap-1.5 font-medium">
                        <FileText className="w-3.5 h-3.5 text-[var(--deep-rose)]" />
                        <span>{q.hasSolution ? 'Verified Solution Available' : 'Solution Missing'}</span>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => {
                            if (inlineAiCardId === q.canonicalId) {
                              setInlineAiCardId(null);
                            } else {
                              void runCardInlineAi(q, 'DETAILED_SOLUTION');
                            }
                          }}
                          className="clay-btn-soft min-h-[42px] sm:min-h-0 px-3.5 py-2 font-bold flex items-center gap-1.5"
                        >
                          <Sparkles className="w-3.5 h-3.5 text-[var(--accent-indigo)]" />
                          <span>{inlineAiCardId === q.canonicalId ? 'Hide AI' : 'Ask AI'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedQuestion(q);
                            onQuestionInspect?.(q);
                          }}
                          className="clay-btn-primary min-h-[42px] sm:min-h-0 px-4 py-2 font-bold"
                        >
                          Open Question
                        </button>
                      </div>
                    </div>

                    {inlineAiCardId === q.canonicalId && (
                      <div className="clay-inset p-4 space-y-3 animate-panel-reveal">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap gap-1.5">
                            {CARD_AI_ACTIONS.map((item) => (
                              <button
                                key={item.action}
                                type="button"
                                disabled={inlineAiLoading}
                                onClick={() => void runCardInlineAi(q, item.action)}
                                className={`px-2.5 py-1 text-[11px] font-bold rounded-xl transition-all ${
                                  inlineAiAction === item.action ? 'clay-chip-active' : 'clay-btn-soft'
                                } disabled:opacity-50`}
                              >
                                {item.label}
                              </button>
                            ))}
                          </div>
                          <button
                            type="button"
                            onClick={() => setInlineAiCardId(null)}
                            className="clay-btn-soft p-1 rounded-lg"
                            aria-label="Close card AI"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {inlineAiLoading && !inlineAiResults[`${q.canonicalId}:${inlineAiAction}`] && (
                          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-muted)] py-2">
                            <Loader2 className="w-4 h-4 animate-spin text-[var(--deep-rose)]" />
                            <span>शुद्ध हिंदी में हल तैयार हो रहा है...</span>
                          </div>
                        )}

                        {inlineAiError && (
                          <div className="text-xs font-semibold text-red-700 dark:text-red-300">
                            {inlineAiError}
                          </div>
                        )}

                        {inlineAiResults[`${q.canonicalId}:${inlineAiAction}`] && (
                          <div className="clay-card-sm p-3.5 space-y-2">
                            <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--accent-amber)]">
                              <Lightbulb className="w-3.5 h-3.5" />
                              <span>AI Hindi Solution</span>
                            </div>
                            <RichMathContent
                              text={inlineAiResults[`${q.canonicalId}:${inlineAiAction}`].explanation}
                              className="text-xs sm:text-sm font-medium text-[var(--text-primary)] leading-relaxed"
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Pagination */}
          <div className="clay-card px-4 sm:px-5 py-3.5 flex items-center justify-between text-xs font-bold">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="clay-btn-soft min-h-[42px] sm:min-h-0 px-3.5 py-2 flex items-center gap-1 disabled:opacity-40"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>Previous</span>
            </button>
            <span className="font-mono tabular-nums text-[var(--text-primary)]">
              Page {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="clay-btn-soft min-h-[42px] sm:min-h-0 px-3.5 py-2 flex items-center gap-1 disabled:opacity-40"
            >
              <span>Next</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
