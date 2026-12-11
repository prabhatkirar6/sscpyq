import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  ChevronDown,
  ChevronUp,
  Clock,
  Flag,
  History,
  LayoutGrid,
  Loader2,
  Play,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getReadableErrorMessage } from '../lib/firebase';
import { apiFetch } from '../services/apiClient';
import {
  autosaveMockAttemptDoc,
  createMockAttemptDoc,
  getLedgerEntries,
  isVerifiedAnswerStatus,
  listBookmarks,
  listMockAttempts,
  reserveQuestionsAtomically,
  saveLastActivity,
  submitMockAttemptDoc,
  toggleBookmarkItem,
} from '../services/studentDataService';
import type {
  CanonicalQuestion,
  ChapterItem,
  ExamFamily,
  MockAttempt,
  TaxonomyFacets,
} from '../types/content';
import { formatDuration } from './DashboardView';
import { QuestionWorkbench } from './QuestionWorkbench';
import { RichMathContent } from './RichMathContent';

interface MockTestEngineViewProps {
  chapters: ChapterItem[];
  facets: TaxonomyFacets;
  resumeMockRequest?: MockAttempt | null;
  onClearResumeRequest?: () => void;
  onProgressUpdated: () => void;
}

type PaletteStatus = 'not_visited' | 'not_answered' | 'answered' | 'marked' | 'answered_marked';

export function MockTestEngineView({
  resumeMockRequest,
  onClearResumeRequest,
  onProgressUpdated,
}: MockTestEngineViewProps) {
  const { user, targetExam, targetCycle } = useAuth();
  const activeUid = user?.uid ?? null;

  const [selectedExam, setSelectedExam] = useState<ExamFamily>(
    targetExam === 'SSC CHSL' ? 'SSC CHSL' : 'SSC CGL',
  );
  const [selectedTier, setSelectedTier] = useState<string>('Tier I');
  const [questionCount, setQuestionCount] = useState<number>(25);
  const [timeLimitMinutes, setTimeLimitMinutes] = useState<number>(25);

  const [activeMockId, setActiveMockId] = useState<string | null>(null);
  const [activeMeta, setActiveMeta] = useState<{
    examName: ExamFamily;
    targetCycle: string;
    tier: string;
    label: string;
    compositionSummary: string;
    timeLimitSeconds: number;
  } | null>(null);
  const [questions, setQuestions] = useState<CanonicalQuestion[]>([]);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [responses, setResponses] = useState<Record<string, string>>({});
  const [questionStatuses, setQuestionStatuses] = useState<Record<string, PaletteStatus>>({});
  const [markedForReview, setMarkedForReview] = useState<string[]>([]);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [confirmSubmit, setConfirmSubmit] = useState(false);

  const [submittedResult, setSubmittedResult] = useState<{
    mockId: string;
    score: number;
    correctCount: number;
    incorrectCount: number;
    unattemptedCount: number;
    accuracy: number;
    elapsedSec: number;
  } | null>(null);
  const [reviewQuestionIdx, setReviewQuestionIdx] = useState<number>(0);

  const [pastMocks, setPastMocks] = useState<MockAttempt[]>([]);
  const [bookmarkedIds, setBookmarkedIds] = useState<Set<string>>(new Set());
  const [cachedExcludeIds, setCachedExcludeIds] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [showPaletteMobile, setShowPaletteMobile] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submitLockRef = useRef(false);
  const submittedMockIdsRef = useRef<Set<string>>(new Set());
  const latestDraftRef = useRef({
    responses,
    questionStatuses,
    markedForReview,
    remainingSeconds,
    currentIndex: currentIdx,
  });
  latestDraftRef.current = {
    responses,
    questionStatuses,
    markedForReview,
    remainingSeconds,
    currentIndex: currentIdx,
  };

  const refreshMocksAndBookmarks = useCallback(async () => {
    try {
      const [attempts, bookmarks, ledger] = await Promise.all([
        listMockAttempts(activeUid, 15),
        listBookmarks(activeUid),
        getLedgerEntries(activeUid),
      ]);
      setPastMocks(attempts);
      setBookmarkedIds(new Set(bookmarks.map((b) => b.canonicalId)));
      setCachedExcludeIds(ledger.map((l) => l.canonicalId));
    } catch (err) {
      console.error('Failed to load mock history:', err);
    }
  }, [activeUid]);

  useEffect(() => {
    void refreshMocksAndBookmarks();
  }, [refreshMocksAndBookmarks]);

  const inProgressMock = useMemo(
    () => pastMocks.find((m) => m.status === 'IN_PROGRESS') ?? null,
    [pastMocks],
  );

  const handleFinalSubmit = useCallback(async () => {
    if (
      !activeMockId ||
      !activeMeta ||
      submitLockRef.current ||
      submittedResult ||
      submittedMockIdsRef.current.has(activeMockId)
    ) {
      return;
    }
    submitLockRef.current = true;
    submittedMockIdsRef.current.add(activeMockId);
    setSubmitting(true);
    setError(null);
    try {
      const snap = latestDraftRef.current;
      const res = await submitMockAttemptDoc({
        uid: activeUid,
        mockId: activeMockId,
        questions,
        responses: snap.responses,
        questionStatuses: snap.questionStatuses,
        markedForReview: snap.markedForReview,
        remainingSeconds: snap.remainingSeconds,
        timeLimitSeconds: activeMeta.timeLimitSeconds,
        currentIndex: snap.currentIndex,
      });

      setSubmittedResult({
        mockId: activeMockId,
        ...res,
        elapsedSec: Math.max(0, activeMeta.timeLimitSeconds - snap.remainingSeconds),
      });
      setReviewQuestionIdx(0);
      setConfirmSubmit(false);
      onProgressUpdated();
      await refreshMocksAndBookmarks();
    } catch (err) {
      submittedMockIdsRef.current.delete(activeMockId);
      setError(getReadableErrorMessage(err, 'Failed to submit mock test.'));
    } finally {
      setSubmitting(false);
      submitLockRef.current = false;
    }
  }, [activeUid, activeMockId, activeMeta, submittedResult, questions, onProgressUpdated, refreshMocksAndBookmarks]);

  useEffect(() => {
    if (!activeMockId || submittedResult || submitting) return;
    const timer = window.setInterval(() => {
      setRemainingSeconds((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          void handleFinalSubmit();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeMockId, submittedResult, submitting, handleFinalSubmit]);

  useEffect(() => {
    if (!activeMockId || submittedResult || submitting) return;
    const targetMockId = activeMockId;
    const saver = window.setInterval(() => {
      if (submitLockRef.current || submittedMockIdsRef.current.has(targetMockId)) return;
      const snap = latestDraftRef.current;
      setSavingDraft(true);
      autosaveMockAttemptDoc({
        uid: activeUid,
        mockId: targetMockId,
        responses: snap.responses,
        questionStatuses: snap.questionStatuses,
        markedForReview: snap.markedForReview,
        remainingSeconds: snap.remainingSeconds,
        currentIndex: snap.currentIndex,
      })
        .catch((err) => console.error('Mock autosave failed:', err))
        .finally(() => setSavingDraft(false));
    }, 15000);
    return () => window.clearInterval(saver);
  }, [activeUid, activeMockId, submittedResult, submitting]);

  const persistDraftNow = async (
    nextResponses: Record<string, string>,
    nextStatuses: Record<string, PaletteStatus>,
    nextMarked: string[],
    nextIdx: number,
  ) => {
    if (
      !activeMockId ||
      submitLockRef.current ||
      submittedResult ||
      submittedMockIdsRef.current.has(activeMockId)
    ) {
      return;
    }
    const targetMockId = activeMockId;
    try {
      await autosaveMockAttemptDoc({
        uid: activeUid,
        mockId: targetMockId,
        responses: nextResponses,
        questionStatuses: nextStatuses,
        markedForReview: nextMarked,
        remainingSeconds: latestDraftRef.current.remainingSeconds,
        currentIndex: nextIdx,
      });
      if (activeMeta && questions.length > 0 && !submittedMockIdsRef.current.has(targetMockId)) {
        void saveLastActivity(activeUid, {
          type: 'MOCK',
          tab: 'mock',
          sessionId: targetMockId,
          title: activeMeta.label,
          subtitle: `${Object.keys(nextResponses).length}/${questions.length} Answered`,
          currentIndex: nextIdx,
          totalCount: questions.length,
        }).catch(() => {});
      }
    } catch (err) {
      console.error('Autosave error:', err);
    }
  };

  const handleStartNewMock = async () => {
    setLoading(true);
    setError(null);
    try {
      const excludeIds = cachedExcludeIds ?? (await getLedgerEntries(activeUid)).map((l) => l.canonicalId);

      const res = await apiFetch<{
        allocated: CanonicalQuestion[];
        availableRemainingCount: number;
        totalMatchingPoolCount: number;
      }>('/api/content/questions/allocate', {
        method: 'POST',
        body: JSON.stringify({
          exams: [selectedExam],
          tiers: [selectedTier],
          excludeIds,
          count: Math.min(questionCount + 5, 40),
          shuffle: true,
          fast: true,
        }),
      });

      if (res.allocated.length === 0) {
        setError(
          res.totalMatchingPoolCount === 0
            ? `No verified questions available for ${selectedExam} (${selectedTier}).`
            : `All ${res.totalMatchingPoolCount} questions for ${selectedExam} (${selectedTier}) have been completed.`,
        );
        return;
      }

      const newMockId = `mock-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const reserved = await reserveQuestionsAtomically({
        uid: activeUid,
        sessionId: newMockId,
        mode: 'MOCK',
        candidates: res.allocated,
        targetCount: questionCount,
      });

      if (reserved.length === 0) {
        setError('Questions were already allocated. Please try again.');
        return;
      }

      const timeLimitSeconds = Math.min(14400, Math.max(60, timeLimitMinutes * 60));
      const cycle = targetCycle || '2026-27';
      const label = `${selectedExam} (${selectedTier}) Mock Test · ${reserved.length} Questions`;
      const compositionSummary = `${selectedExam} ${selectedTier} (2022–2026) · ${reserved.length} Unique Math PYQs (+2 / -0.5 Marking)`;

      await createMockAttemptDoc({
        uid: activeUid,
        mockId: newMockId,
        examName: selectedExam,
        targetCycle: cycle,
        tier: selectedTier,
        label,
        compositionSummary,
        questionIds: reserved.map((q) => q.canonicalId),
        timeLimitSeconds,
        chapterNames: Array.from(new Set(reserved.map((q) => q.chapterNameEn ?? q.chapterNameHi ?? 'Mathematics'))),
      });

      const initialStatuses: Record<string, PaletteStatus> = {};
      reserved.forEach((q, i) => {
        initialStatuses[q.canonicalId] = i === 0 ? 'not_answered' : 'not_visited';
      });

      submitLockRef.current = false;
      submittedMockIdsRef.current.delete(newMockId);
      setActiveMeta({
        examName: selectedExam,
        targetCycle: cycle,
        tier: selectedTier,
        label,
        compositionSummary,
        timeLimitSeconds,
      });
      setQuestions(reserved);
      setActiveMockId(newMockId);
      setCurrentIdx(0);
      setResponses({});
      setQuestionStatuses(initialStatuses);
      setMarkedForReview([]);
      setRemainingSeconds(timeLimitSeconds);
      setSubmittedResult(null);
      setConfirmSubmit(false);
      setShowPaletteMobile(false);
      void saveLastActivity(activeUid, {
        type: 'MOCK',
        tab: 'mock',
        sessionId: newMockId,
        title: label,
        subtitle: `0/${reserved.length} Answered`,
        currentIndex: 0,
        totalCount: reserved.length,
      }).catch(() => {});
      await refreshMocksAndBookmarks();
    } catch (err) {
      setError(getReadableErrorMessage(err, 'Failed to start mock test.'));
    } finally {
      setLoading(false);
    }
  };

  const handleResumeMock = useCallback(async (attempt: MockAttempt) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ items: CanonicalQuestion[] }>('/api/content/questions/by-ids', {
        method: 'POST',
        body: JSON.stringify({ ids: attempt.questionIds }),
      });

      if (res.items.length === 0) {
        setError('Could not restore questions for this mock test. Please start a new mock test.');
        return;
      }

      submitLockRef.current = false;
      submittedMockIdsRef.current.delete(attempt.mockId);
      const resumeIdx = Math.min(attempt.currentIndex ?? 0, Math.max(0, res.items.length - 1));
      setActiveMeta({
        examName: attempt.examName,
        targetCycle: attempt.targetCycle,
        tier: attempt.tier,
        label: attempt.label,
        compositionSummary: attempt.compositionSummary,
        timeLimitSeconds: attempt.timeLimitSeconds,
      });
      setQuestions(res.items);
      setActiveMockId(attempt.mockId);
      setCurrentIdx(resumeIdx);
      setResponses(attempt.responses ?? {});
      setQuestionStatuses(attempt.questionStatuses ?? {});
      setMarkedForReview(attempt.markedForReview ?? []);
      setRemainingSeconds(Math.max(10, attempt.remainingSeconds));
      setSubmittedResult(null);
      setConfirmSubmit(false);
      setShowPaletteMobile(false);
      void saveLastActivity(activeUid, {
        type: 'MOCK',
        tab: 'mock',
        sessionId: attempt.mockId,
        title: attempt.label,
        subtitle: `${Object.keys(attempt.responses ?? {}).length}/${res.items.length} Answered`,
        currentIndex: resumeIdx,
        totalCount: res.items.length,
      }).catch(() => {});
    } catch (err) {
      setError(getReadableErrorMessage(err, 'Failed to resume mock test.'));
    } finally {
      setLoading(false);
    }
  }, [activeUid]);

  useEffect(() => {
    if (!resumeMockRequest) return;
    void handleResumeMock(resumeMockRequest);
    onClearResumeRequest?.();
  }, [resumeMockRequest, handleResumeMock, onClearResumeRequest]);

  const goToQuestion = (nextIdx: number, nextResp = responses, nextStatuses = questionStatuses, nextMarked = markedForReview) => {
    const targetQ = questions[nextIdx];
    const updatedStatuses = { ...nextStatuses };
    if (targetQ && (!updatedStatuses[targetQ.canonicalId] || updatedStatuses[targetQ.canonicalId] === 'not_visited')) {
      updatedStatuses[targetQ.canonicalId] = nextResp[targetQ.canonicalId] ? 'answered' : 'not_answered';
    }
    setQuestionStatuses(updatedStatuses);
    setCurrentIdx(nextIdx);
    void persistDraftNow(nextResp, updatedStatuses, nextMarked, nextIdx);
  };

  const handleSaveAndNext = () => {
    const q = questions[currentIdx];
    if (!q) return;
    const hasAns = Boolean(responses[q.canonicalId]);
    const nextMarked = markedForReview.filter((id) => id !== q.canonicalId);
    const nextStatuses: Record<string, PaletteStatus> = {
      ...questionStatuses,
      [q.canonicalId]: hasAns ? 'answered' : 'not_answered',
    };
    setMarkedForReview(nextMarked);
    if (currentIdx < questions.length - 1) {
      goToQuestion(currentIdx + 1, responses, nextStatuses, nextMarked);
    } else {
      setQuestionStatuses(nextStatuses);
      void persistDraftNow(responses, nextStatuses, nextMarked, currentIdx);
    }
  };

  const handleMarkAndNext = () => {
    const q = questions[currentIdx];
    if (!q) return;
    const hasAns = Boolean(responses[q.canonicalId]);
    const nextMarked = markedForReview.includes(q.canonicalId)
      ? markedForReview
      : [...markedForReview, q.canonicalId];
    const nextStatuses: Record<string, PaletteStatus> = {
      ...questionStatuses,
      [q.canonicalId]: hasAns ? 'answered_marked' : 'marked',
    };
    setMarkedForReview(nextMarked);
    if (currentIdx < questions.length - 1) {
      goToQuestion(currentIdx + 1, responses, nextStatuses, nextMarked);
    } else {
      setQuestionStatuses(nextStatuses);
      void persistDraftNow(responses, nextStatuses, nextMarked, currentIdx);
    }
  };

  const handleClearResponse = () => {
    const q = questions[currentIdx];
    if (!q) return;
    const nextResp = { ...responses };
    delete nextResp[q.canonicalId];
    const isMarked = markedForReview.includes(q.canonicalId);
    const nextStatuses: Record<string, PaletteStatus> = {
      ...questionStatuses,
      [q.canonicalId]: isMarked ? 'marked' : 'not_answered',
    };
    setResponses(nextResp);
    setQuestionStatuses(nextStatuses);
    void persistDraftNow(nextResp, nextStatuses, markedForReview, currentIdx);
  };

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

  if (submittedResult && activeMeta) {
    const reviewQ = questions[reviewQuestionIdx];
    const chapterBreakdown = new Map<string, { name: string; total: number; correct: number; wrong: number }>();
    for (const q of questions) {
      const chId = q.chapterId ?? 'OTHER';
      const chName = q.chapterNameEn ?? q.chapterNameHi ?? 'Mathematics';
      const cur = chapterBreakdown.get(chId) ?? { name: chName, total: 0, correct: 0, wrong: 0 };
      cur.total += 1;
      const ans = responses[q.canonicalId];
      if (ans) {
        if (isVerifiedAnswerStatus(q.answerStatus) && q.correctAnswer && ans === q.correctAnswer) {
          cur.correct += 1;
        } else {
          cur.wrong += 1;
        }
      }
      chapterBreakdown.set(chId, cur);
    }

    return (
      <div className="space-y-6 animate-celebrate">
        <div className="clay-card p-6 sm:p-8 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-xs font-extrabold text-[var(--deep-rose)]">Mock Test Performance Analysis</div>
            <h1 className="text-xl font-extrabold text-[var(--text-primary)]">{activeMeta.label}</h1>
            <p className="text-xs text-[var(--text-muted)]">{activeMeta.compositionSummary}</p>
          </div>
          <button
            type="button"
            onClick={() => {
              setActiveMockId(null);
              setActiveMeta(null);
              setQuestions([]);
              setSubmittedResult(null);
            }}
            className="clay-btn-primary px-5 py-2.5 text-xs font-bold flex items-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Mock Test Home</span>
          </button>
        </div>

        <div className="stagger-grid grid grid-cols-2 sm:grid-cols-5 gap-4">
          <div className="clay-card-sm p-5">
            <div className="text-xs font-semibold text-[var(--text-muted)]">Score (+2 / -0.5)</div>
            <div className="text-2xl font-extrabold text-[var(--accent-indigo)] tabular-nums">
              {submittedResult.score} / {questions.length * 2}
            </div>
          </div>
          <div className="clay-card-sm p-5">
            <div className="text-xs font-semibold text-[var(--text-muted)]">Accuracy</div>
            <div className="text-2xl font-extrabold text-[var(--accent-teal)] tabular-nums">{submittedResult.accuracy}%</div>
          </div>
          <div className="clay-card-sm p-5">
            <div className="text-xs font-semibold text-[var(--text-muted)]">Correct</div>
            <div className="text-2xl font-extrabold text-emerald-600 tabular-nums">{submittedResult.correctCount}</div>
          </div>
          <div className="clay-card-sm p-5">
            <div className="text-xs font-semibold text-[var(--text-muted)]">Incorrect</div>
            <div className="text-2xl font-extrabold text-red-600 tabular-nums">{submittedResult.incorrectCount}</div>
          </div>
          <div className="clay-card-sm p-5">
            <div className="text-xs font-semibold text-[var(--text-muted)]">Skipped · Time</div>
            <div className="text-lg font-extrabold tabular-nums">
              {submittedResult.unattemptedCount} · {formatDuration(submittedResult.elapsedSec)}
            </div>
          </div>
        </div>

        <div className="clay-card p-6 space-y-3">
          <h2 className="text-sm font-extrabold text-[var(--text-primary)]">Chapter Breakdown</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {Array.from(chapterBreakdown.entries()).map(([chId, b]) => (
              <div key={chId} className="clay-inset p-3.5 flex items-center justify-between text-xs">
                <span className="font-bold truncate pr-2">{b.name}</span>
                <span className="font-mono tabular-nums shrink-0 font-extrabold">
                  +{b.correct} / -{b.wrong} ({b.total})
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {questions.map((q, idx) => {
              const ans = responses[q.canonicalId];
              let cls = 'clay-btn-soft';
              if (idx === reviewQuestionIdx) cls = 'clay-chip-active rounded-xl';
              else if (!ans) cls = 'clay-inset text-[var(--text-muted)]';
              else if (isVerifiedAnswerStatus(q.answerStatus) && q.correctAnswer && ans === q.correctAnswer) {
                cls = 'rounded-xl border border-emerald-500 bg-emerald-500/20 text-emerald-900 dark:text-emerald-200 font-bold';
              } else {
                cls = 'rounded-xl border border-red-500 bg-red-500/20 text-red-900 dark:text-red-200 font-bold';
              }
              return (
                <button
                  key={q.canonicalId}
                  type="button"
                  onClick={() => setReviewQuestionIdx(idx)}
                  className={`w-9 h-9 text-xs font-mono font-bold tabular-nums ${cls}`}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>

          {reviewQ && (
            <QuestionWorkbench
              question={reviewQ}
              index={reviewQuestionIdx}
              total={questions.length}
              selectedOption={responses[reviewQ.canonicalId]}
              submittedOutcome={
                !responses[reviewQ.canonicalId]
                  ? 'SKIPPED'
                  : isVerifiedAnswerStatus(reviewQ.answerStatus) &&
                      reviewQ.correctAnswer &&
                      responses[reviewQ.canonicalId] === reviewQ.correctAnswer
                    ? 'CORRECT'
                    : 'INCORRECT'
              }
              isBookmarked={bookmarkedIds.has(reviewQ.canonicalId)}
              canGoPrevious={reviewQuestionIdx > 0}
              canGoNext={reviewQuestionIdx < questions.length - 1}
              onSelectOption={() => {}}
              onPrevious={() => setReviewQuestionIdx((i) => Math.max(0, i - 1))}
              onNext={() => setReviewQuestionIdx((i) => Math.min(questions.length - 1, i + 1))}
              onToggleBookmark={() => void handleToggleBookmark(reviewQ)}
            />
          )}
        </div>
      </div>
    );
  }

  if (activeMockId && activeMeta && questions.length > 0) {
    const q = questions[currentIdx];
    const counts = {
      answered: Object.values(questionStatuses).filter((s) => s === 'answered').length,
      not_answered: Object.values(questionStatuses).filter((s) => s === 'not_answered').length,
      marked: Object.values(questionStatuses).filter((s) => s === 'marked').length,
      answered_marked: Object.values(questionStatuses).filter((s) => s === 'answered_marked').length,
      not_visited: Object.values(questionStatuses).filter((s) => s === 'not_visited').length,
    };

    const optionKeys: ('a' | 'b' | 'c' | 'd')[] = ['a', 'b', 'c', 'd'];

    return (
      <div className="space-y-5">
        <div className="clay-card px-6 py-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-xs font-extrabold text-[var(--deep-rose)]">
                CBT Mock Test · {activeMeta.examName} ({activeMeta.tier})
              </div>
              <div className="text-sm font-extrabold text-[var(--text-primary)]">{activeMeta.label}</div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-semibold text-[var(--text-muted)]">
                {savingDraft ? 'Saving...' : 'Auto-saved'}
              </span>
              <div
                className={`clay-inset px-4 py-2 font-mono text-sm font-extrabold tabular-nums flex items-center gap-2 ${
                  remainingSeconds <= 120 ? 'text-red-600 dark:text-red-300' : 'text-[var(--text-primary)]'
                }`}
              >
                <Clock className="w-4 h-4 text-[var(--deep-rose)]" />
                <span>{formatDuration(remainingSeconds)}</span>
              </div>

              {!confirmSubmit ? (
                <button
                  type="button"
                  onClick={() => setConfirmSubmit(true)}
                  className="clay-btn-primary px-5 py-2 text-xs font-bold"
                >
                  Submit Test
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleFinalSubmit()}
                    className="px-4 py-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 rounded-2xl flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>Confirm Submit</span>
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setConfirmSubmit(false)}
                    className="clay-btn-soft px-3.5 py-2 text-xs font-bold"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="h-1.5 w-full rounded-full bg-black/5 dark:bg-white/10 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#FF9FB7] to-[#D9537B] transition-[width] duration-300 ease-out"
              style={{
                width: `${Math.round(((counts.answered + counts.answered_marked) / Math.max(1, questions.length)) * 100)}%`,
              }}
            />
          </div>
        </div>

        {error && (
          <div className="clay-inset p-4 text-sm text-red-700 dark:text-red-300 font-semibold">{error}</div>
        )}

        <div className="lg:hidden">
          <button
            type="button"
            onClick={() => setShowPaletteMobile((v) => !v)}
            className="clay-card-sm w-full min-h-[44px] px-4 py-2.5 flex items-center justify-between text-xs font-bold text-[var(--text-primary)]"
          >
            <span className="flex items-center gap-2">
              <LayoutGrid className="w-4 h-4 text-[var(--deep-rose)]" />
              <span>Question Palette ({counts.answered + counts.answered_marked}/{questions.length} Answered)</span>
            </span>
            {showPaletteMobile ? (
              <ChevronUp className="w-4 h-4 text-[var(--deep-rose)]" />
            ) : (
              <ChevronDown className="w-4 h-4 text-[var(--deep-rose)]" />
            )}
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6">
          <div key={q.canonicalId} className="lg:col-span-8 clay-card p-5 sm:p-8 space-y-6 animate-question-enter">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-[var(--border-glow)]">
              <div className="text-xs text-[var(--text-muted)] space-y-0.5">
                <div className="font-mono font-extrabold text-[var(--text-primary)]">
                  Question {currentIdx + 1} / {questions.length}
                </div>
                <div className="font-semibold">
                  {q.examMetadata.examName} {q.examMetadata.examYear ?? ''} · {q.chapterNameEn ?? q.chapterNameHi ?? 'Mathematics'}
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleToggleBookmark(q)}
                className={`min-h-[44px] px-3.5 py-2 text-xs font-bold flex items-center gap-1.5 ${
                  bookmarkedIds.has(q.canonicalId) ? 'clay-chip-active rounded-2xl' : 'clay-btn-soft'
                }`}
              >
                <Bookmark className="w-3.5 h-3.5" />
                <span>{bookmarkedIds.has(q.canonicalId) ? 'Saved' : 'Save'}</span>
              </button>
            </div>

            <RichMathContent
              text={q.questionText}
              className="text-[16px] leading-relaxed text-[var(--text-primary)] font-semibold"
            />

            {q.options ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                {optionKeys.map((key) => {
                  const active = responses[q.canonicalId] === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setResponses((prev) => ({ ...prev, [q.canonicalId]: key }))}
                      className={`text-left min-h-[48px] px-4 py-3.5 transition-all duration-150 active:scale-[0.99] flex items-start gap-3 ${
                        active ? 'clay-chip-active rounded-[20px]' : 'clay-card-sm hover:-translate-y-0.5 text-[var(--text-primary)]'
                      }`}
                    >
                      <span className="font-mono text-xs font-extrabold uppercase mt-0.5 px-2.5 py-1 rounded-xl clay-inset">
                        {key}
                      </span>
                      <div className="text-sm leading-snug flex-1">
                        <RichMathContent text={q.options?.[key]} />
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="clay-inset p-4 text-xs text-[var(--text-muted)]">
                इस प्रश्न के विकल्प उपलब्ध नहीं हैं।
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-4 border-t border-[var(--border-glow)]">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={currentIdx === 0}
                  onClick={() => goToQuestion(Math.max(0, currentIdx - 1))}
                  className="clay-btn-soft min-h-[44px] px-4 py-2 text-xs font-bold disabled:opacity-40"
                >
                  Previous
                </button>
                <button
                  type="button"
                  onClick={handleClearResponse}
                  className="clay-btn-soft min-h-[44px] px-4 py-2 text-xs font-bold"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={handleMarkAndNext}
                  className="clay-btn-soft min-h-[44px] px-4 py-2 text-xs font-bold flex items-center gap-1.5"
                >
                  <Flag className="w-3.5 h-3.5 text-amber-600" />
                  <span>Mark for Review</span>
                </button>
              </div>

              <button
                type="button"
                onClick={handleSaveAndNext}
                className="clay-btn-primary min-h-[44px] px-5 py-2 text-xs font-bold"
              >
                {currentIdx < questions.length - 1 ? 'Save & Next' : 'Save Answer'}
              </button>
            </div>
          </div>

          {/* Question Palette (collapsible on mobile/tablet, always visible on lg+) */}
          <div
            className={`${
              showPaletteMobile ? 'block' : 'hidden'
            } lg:block lg:col-span-4 clay-card p-5 sm:p-6 space-y-5 h-fit`}
          >
            <h2 className="text-sm font-extrabold text-[var(--text-primary)]">Question Palette</h2>

            <div className="grid grid-cols-2 gap-2.5 text-xs font-semibold text-[var(--text-muted)]">
              <div className="flex items-center gap-2">
                <span className="w-3.5 h-3.5 rounded-md bg-emerald-600 inline-block" />
                <span>Answered ({counts.answered})</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-3.5 h-3.5 rounded-md bg-red-500 inline-block" />
                <span>Not Answered ({counts.not_answered})</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-3.5 h-3.5 rounded-md bg-amber-500 inline-block" />
                <span>Marked ({counts.marked})</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-3.5 h-3.5 rounded-md bg-[#E56B8C] inline-block" />
                <span>Answered &amp; Marked ({counts.answered_marked})</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-3.5 h-3.5 rounded-md clay-inset inline-block" />
                <span>Not Visited ({counts.not_visited})</span>
              </div>
            </div>

            <div className="grid grid-cols-5 sm:grid-cols-7 lg:grid-cols-5 gap-2 max-h-72 overflow-y-auto p-1">
              {questions.map((item, idx) => {
                const st = questionStatuses[item.canonicalId] ?? 'not_visited';
                let cls = 'clay-btn-soft';
                if (st === 'answered') cls = 'rounded-xl bg-emerald-600 text-white font-bold';
                else if (st === 'not_answered') cls = 'rounded-xl border border-red-500 bg-red-500/20 text-red-900 dark:text-red-200 font-bold';
                else if (st === 'marked') cls = 'rounded-xl bg-amber-500 text-white font-bold';
                else if (st === 'answered_marked') cls = 'rounded-xl bg-[#E56B8C] text-white font-bold';

                return (
                  <button
                    key={item.canonicalId}
                    type="button"
                    onClick={() => {
                      goToQuestion(idx);
                      setShowPaletteMobile(false);
                    }}
                    className={`h-11 text-xs font-mono font-bold tabular-nums ${cls} ${
                      idx === currentIdx ? 'ring-2 ring-[var(--deep-rose)] ring-offset-1' : ''
                    }`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="clay-card p-6 sm:p-8 space-y-1.5">
        <div className="flex items-center gap-2 text-xs font-extrabold text-[var(--accent-teal)]">
          <ShieldCheck className="w-4 h-4" />
          <span>SSC CGL &amp; SSC CHSL (2022–2026)</span>
        </div>
        <h1 className="text-xl font-extrabold text-[var(--text-primary)]">CBT Mock Test</h1>
      </div>

      {inProgressMock && (
        <div className="clay-card p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-extrabold text-[var(--deep-rose)]">
              <AlertTriangle className="w-4 h-4" />
              <span>In-Progress Mock Test Available</span>
            </div>
            <div className="text-sm font-bold text-[var(--text-primary)]">{inProgressMock.label}</div>
            <div className="text-xs text-[var(--text-muted)]">
              Remaining Time: <span className="font-mono font-bold">{formatDuration(inProgressMock.remainingSeconds)}</span>
            </div>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleResumeMock(inProgressMock)}
            className="clay-btn-primary px-5 py-2.5 text-xs font-bold"
          >
            Resume Test
          </button>
        </div>
      )}

      {error && (
        <div className="clay-inset p-4 text-sm text-red-700 dark:text-red-300 font-semibold">{error}</div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 clay-card p-6 sm:p-8 space-y-5">
          <h2 className="text-base font-extrabold text-[var(--text-primary)]">Mock Test Settings</h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-[var(--text-muted)]">Exam</label>
              <select
                value={selectedExam}
                onChange={(e) => setSelectedExam(e.target.value as ExamFamily)}
                className="clay-inset w-full px-3.5 py-2.5 text-sm font-bold text-[var(--text-primary)] focus:outline-none"
              >
                <option value="SSC CGL">SSC CGL</option>
                <option value="SSC CHSL">SSC CHSL</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-[var(--text-muted)]">Tier</label>
              <select
                value={selectedTier}
                onChange={(e) => setSelectedTier(e.target.value)}
                className="clay-inset w-full px-3.5 py-2.5 text-sm font-bold text-[var(--text-primary)] focus:outline-none"
              >
                <option value="Tier I">Tier I</option>
                <option value="Tier II">Tier II</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-[var(--text-muted)]">Questions</label>
              <select
                value={questionCount}
                onChange={(e) => setQuestionCount(Number(e.target.value))}
                className="clay-inset w-full px-3.5 py-2.5 text-sm font-bold text-[var(--text-primary)] focus:outline-none"
              >
                {[10, 15, 25, 30].map((n) => (
                  <option key={n} value={n}>
                    {n} Questions
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-[var(--text-muted)]">Time Limit</label>
              <select
                value={timeLimitMinutes}
                onChange={(e) => setTimeLimitMinutes(Number(e.target.value))}
                className="clay-inset w-full px-3.5 py-2.5 text-sm font-bold text-[var(--text-primary)] focus:outline-none"
              >
                {[10, 15, 20, 25, 30, 45, 60].map((m) => (
                  <option key={m} value={m}>
                    {m} Minutes
                  </option>
                ))}
              </select>
            </div>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void handleStartNewMock()}
            className="clay-btn-primary w-full py-3 px-5 text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            <span>Start Mock Test</span>
          </button>
        </div>

        <div className="lg:col-span-5 clay-card p-6 space-y-4">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-[var(--accent-indigo)]" />
            <h2 className="text-base font-extrabold text-[var(--text-primary)]">Previous Mock Tests</h2>
          </div>

          {pastMocks.length === 0 ? (
            <p className="text-sm text-[var(--text-muted)]">No mock tests attempted yet.</p>
          ) : (
            <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
              {pastMocks.map((m) => (
                <div key={m.mockId} className="clay-inset p-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-[var(--text-primary)] truncate">{m.label}</div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {m.status === 'SUBMITTED' ? `Score: ${m.score} · Accuracy: ${m.accuracy}%` : 'In Progress'}
                    </div>
                  </div>
                  {m.status === 'IN_PROGRESS' && (
                    <button
                      type="button"
                      onClick={() => void handleResumeMock(m)}
                      className="clay-btn-soft px-3 py-1.5 text-xs font-bold shrink-0"
                    >
                      Resume
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
