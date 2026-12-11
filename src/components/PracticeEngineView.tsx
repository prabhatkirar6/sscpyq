import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, BookOpen, CheckCircle2, History, Loader2, Play, RotateCcw, Search, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getReadableErrorMessage } from '../lib/firebase';
import { apiFetch } from '../services/apiClient';
import {
  getLedgerEntries,
  isVerifiedAnswerStatus,
  listBookmarks,
  listPracticeHistory,
  recordQuestionAttempt,
  reserveQuestionsAtomically,
  saveLastActivity,
  toggleBookmarkItem,
  updatePracticeSessionDoc,
  createPracticeSessionDoc,
} from '../services/studentDataService';
import type {
  CanonicalQuestion,
  ChapterItem,
  ConceptItem,
  DifficultyLevel,
  ExamFamily,
  PracticeSession,
  QuestionLedgerEntry,
  TaxonomyFacets,
} from '../types/content';
import { getDifficultyLabel, QuestionWorkbench } from './QuestionWorkbench';
import { ClayToggle, cleanMathArtifacts } from './RichMathContent';

interface PracticeEngineViewProps {
  chapters: ChapterItem[];
  concepts: ConceptItem[];
  facets: TaxonomyFacets;
  preselectedConceptIds?: string[];
  resumeSessionRequest?: PracticeSession | null;
  onClearPreselected?: () => void;
  onClearResumeRequest?: () => void;
  onOpenConceptNotes?: (chapterId: string, conceptId: string) => void;
  onProgressUpdated: () => void;
}

export function PracticeEngineView({
  chapters,
  concepts,
  facets,
  preselectedConceptIds,
  resumeSessionRequest,
  onClearPreselected,
  onClearResumeRequest,
  onOpenConceptNotes,
  onProgressUpdated,
}: PracticeEngineViewProps) {
  const { user } = useAuth();
  const activeUid = user?.uid ?? null;
  const [subMode, setSubMode] = useState<'BUILDER' | 'HISTORY'>('BUILDER');

  const [selectedChapters, setSelectedChapters] = useState<string[]>([]);
  const [selectedConcepts, setSelectedConcepts] = useState<string[]>([]);
  const [conceptSearch, setConceptSearch] = useState('');

  const [questionCount, setQuestionCount] = useState<number>(10);
  const [selectedExams, setSelectedExams] = useState<ExamFamily[]>([]);
  const [selectedYears, setSelectedYears] = useState<string[]>([]);
  const [selectedTiers, setSelectedTiers] = useState<string[]>([]);
  const [selectedDifficulties, setSelectedDifficulties] = useState<DifficultyLevel[]>([]);
  const [officialOnly, setOfficialOnly] = useState<boolean>(true);

  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessionTitle, setSessionTitle] = useState<string>('Practice Session');
  const [questions, setQuestions] = useState<CanonicalQuestion[]>([]);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [outcomes, setOutcomes] = useState<Record<string, 'CORRECT' | 'INCORRECT' | 'SKIPPED'>>({});
  const [questionStartMs, setQuestionStartMs] = useState<number>(Date.now());
  const [sessionStartMs, setSessionStartMs] = useState<number>(Date.now());
  const [sessionCompleted, setSessionCompleted] = useState(false);

  const [ledgerEntries, setLedgerEntries] = useState<QuestionLedgerEntry[]>([]);
  const [practiceHistory, setPracticeHistory] = useState<PracticeSession[]>([]);
  const [bookmarkedIds, setBookmarkedIds] = useState<Set<string>>(new Set());
  const [historyQuestions, setHistoryQuestions] = useState<CanonicalQuestion[]>([]);
  const [historyReviewIdx, setHistoryReviewIdx] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [poolInfo, setPoolInfo] = useState<string | null>(null);

  const sessionWriteQueuesRef = useRef<Map<string, Promise<void>>>(new Map());
  const completedSessionIdsRef = useRef<Set<string>>(new Set());

  const enqueueSessionWrite = useCallback((targetSessionId: string, task: () => Promise<void>) => {
    const prev = sessionWriteQueuesRef.current.get(targetSessionId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    sessionWriteQueuesRef.current.set(targetSessionId, next);
    return next;
  }, []);

  useEffect(() => {
    if (preselectedConceptIds && preselectedConceptIds.length > 0) {
      setSelectedConcepts(preselectedConceptIds);
      const matched = concepts.filter((c) => preselectedConceptIds.includes(c.conceptId));
      setSelectedChapters(Array.from(new Set(matched.map((c) => c.chapterId))));
      onClearPreselected?.();
    }
  }, [preselectedConceptIds, concepts, onClearPreselected]);

  const refreshLedgerAndBookmarks = useCallback(async () => {
    try {
      const [ledger, bookmarks, hist] = await Promise.all([
        getLedgerEntries(activeUid),
        listBookmarks(activeUid),
        listPracticeHistory(activeUid, 10),
      ]);
      setLedgerEntries(ledger);
      setBookmarkedIds(new Set(bookmarks.map((b) => b.canonicalId)));
      setPracticeHistory(hist);
    } catch (err) {
      console.error('Failed to load ledger/bookmarks:', err);
    }
  }, [activeUid]);

  useEffect(() => {
    void refreshLedgerAndBookmarks();
  }, [refreshLedgerAndBookmarks]);

  const inProgressSession = useMemo(
    () => practiceHistory.find((s) => s.status === 'ACTIVE' && s.questionIds.length > 0) ?? null,
    [practiceHistory],
  );

  const handleResumePractice = useCallback(
    async (sess: PracticeSession) => {
      setLoading(true);
      setError(null);
      try {
        const res = await apiFetch<{ items: CanonicalQuestion[] }>('/api/content/questions/by-ids', {
          method: 'POST',
          body: JSON.stringify({ ids: sess.questionIds }),
        });
        if (res.items.length === 0) {
          setError('Could not restore questions for this practice session.');
          return;
        }
        const firstUnanswered = res.items.findIndex((item) => !sess.outcomes?.[item.canonicalId]);
        const savedIndex =
          typeof sess.currentIndex === 'number'
            ? Math.min(sess.currentIndex, Math.max(0, res.items.length - 1))
            : firstUnanswered >= 0
              ? firstUnanswered
              : 0;
        const chapterNames = Array.from(
          new Set(res.items.map((item) => item.chapterNameEn ?? item.chapterNameHi ?? 'Mathematics')),
        );
        const title = `Practice · ${chapterNames.slice(0, 2).join(', ')}${chapterNames.length > 2 ? ` +${chapterNames.length - 2}` : ''}`;

        completedSessionIdsRef.current.delete(sess.sessionId);
        setQuestions(res.items);
        setSessionId(sess.sessionId);
        setSessionTitle(title);
        setCurrentIdx(savedIndex);
        setAnswers(sess.answers ?? {});
        setOutcomes(sess.outcomes ?? {});
        setSessionCompleted(false);
        setSessionStartMs(Date.now() - (sess.durationSeconds ?? 0) * 1000);
        setQuestionStartMs(Date.now());
        setPoolInfo(`Resumed session · ${Object.keys(sess.outcomes ?? {}).length}/${res.items.length} answered`);
        void saveLastActivity(activeUid, {
          type: 'PRACTICE',
          tab: 'practice',
          sessionId: sess.sessionId,
          title,
          subtitle: `Question ${savedIndex + 1} of ${res.items.length}`,
          currentIndex: savedIndex,
          totalCount: res.items.length,
        }).catch(() => {});
      } catch (err) {
        setError(getReadableErrorMessage(err, 'Failed to resume practice session.'));
      } finally {
        setLoading(false);
      }
    },
    [activeUid],
  );

  useEffect(() => {
    if (!resumeSessionRequest) return;
    void handleResumePractice(resumeSessionRequest);
    onClearResumeRequest?.();
  }, [resumeSessionRequest, handleResumePractice, onClearResumeRequest]);

  const completedOrAllocatedSet = useMemo(
    () => new Set(ledgerEntries.map((l) => l.canonicalId)),
    [ledgerEntries],
  );

  const visibleConcepts = useMemo(() => {
    let list = concepts;
    if (selectedChapters.length > 0) {
      const set = new Set(selectedChapters);
      list = list.filter((c) => set.has(c.chapterId));
    }
    if (conceptSearch.trim()) {
      const needle = conceptSearch.trim().toLowerCase();
      list = list.filter(
        (c) =>
          c.name.toLowerCase().includes(needle) ||
          (c.nameHi ?? '').toLowerCase().includes(needle) ||
          c.conceptId.toLowerCase().includes(needle),
      );
    }
    return list;
  }, [concepts, selectedChapters, conceptSearch]);

  const toggleItem = <T extends string>(arr: T[], val: T, setter: (next: T[]) => void) => {
    if (arr.includes(val)) setter(arr.filter((x) => x !== val));
    else setter([...arr, val]);
  };

  const handleToggleConcept = (conceptId: string) => {
    const next = selectedConcepts.includes(conceptId)
      ? selectedConcepts.filter((id) => id !== conceptId)
      : [...selectedConcepts, conceptId];
    setSelectedConcepts(next);
  };

  const handleStartPractice = async () => {
    setLoading(true);
    setError(null);
    setPoolInfo(null);
    try {
      const latestLedger = ledgerEntries.length > 0 ? ledgerEntries : await getLedgerEntries(activeUid);
      const excludeIds = latestLedger.map((l) => l.canonicalId);

      const authenticity = officialOnly ? 'OFFICIAL_ONLY' : 'ALL';
      const payload = {
        chapterIds: selectedConcepts.length === 0 ? selectedChapters : undefined,
        conceptIds: selectedConcepts.length > 0 ? selectedConcepts : undefined,
        exams: selectedExams.length > 0 ? selectedExams : undefined,
        years: selectedYears.length > 0 ? selectedYears : undefined,
        tiers: selectedTiers.length > 0 ? selectedTiers : undefined,
        difficulties: selectedDifficulties.length > 0 ? selectedDifficulties : undefined,
        authenticity,
        excludeIds,
        count: Math.min(questionCount + 5, 40),
        shuffle: true,
        fast: true,
      };

      const res = await apiFetch<{
        allocated: CanonicalQuestion[];
        availableRemainingCount: number;
        totalMatchingPoolCount: number;
        excludedCompletedCount: number;
      }>('/api/content/questions/allocate', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      if (res.allocated.length === 0) {
        setError(
          res.totalMatchingPoolCount === 0
            ? 'No verified PYQs matched these filters. Try broadening your selection.'
            : `All ${res.totalMatchingPoolCount} matching questions have already been completed.`,
        );
        return;
      }

      const newSessionId = `prac-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const reserved = await reserveQuestionsAtomically({
        uid: activeUid,
        sessionId: newSessionId,
        mode: 'PRACTICE',
        candidates: res.allocated,
        targetCount: questionCount,
      });

      if (reserved.length === 0) {
        setError('Questions were already allocated in another session. Please try again.');
        return;
      }

      const chapterNames = Array.from(
        new Set(reserved.map((q) => q.chapterNameEn ?? q.chapterNameHi ?? q.chapterId ?? 'Mathematics')),
      );
      const title = `Practice · ${chapterNames.slice(0, 2).join(', ')}${chapterNames.length > 2 ? ` +${chapterNames.length - 2}` : ''}`;
      await createPracticeSessionDoc({
        uid: activeUid,
        sessionId: newSessionId,
        filters: {
          chapterCount: selectedChapters.length,
          conceptCount: selectedConcepts.length,
          requestedCount: questionCount,
          authenticity,
        },
        questionIds: reserved.map((q) => q.canonicalId),
        title,
        chapterNames,
      });

      completedSessionIdsRef.current.delete(newSessionId);
      setQuestions(reserved);
      setSessionId(newSessionId);
      setSessionTitle(title);
      setCurrentIdx(0);
      setAnswers({});
      setOutcomes({});
      setSessionCompleted(false);
      setSessionStartMs(Date.now());
      setQuestionStartMs(Date.now());
      setPoolInfo(
        `${reserved.length} new questions · ${res.excludedCompletedCount} completed PYQs excluded`,
      );
      void saveLastActivity(activeUid, {
        type: 'PRACTICE',
        tab: 'practice',
        sessionId: newSessionId,
        title,
        subtitle: `Question 1 of ${reserved.length}`,
        currentIndex: 0,
        totalCount: reserved.length,
      }).catch(() => {});
      await refreshLedgerAndBookmarks();
    } catch (err) {
      setError(getReadableErrorMessage(err, 'Failed to start practice session.'));
    } finally {
      setLoading(false);
    }
  };

  const navigatePracticeIndex = (nextIdx: number) => {
    setCurrentIdx(nextIdx);
    setQuestionStartMs(Date.now());
    if (!sessionId || sessionCompleted || completedSessionIdsRef.current.has(sessionId)) return;
    const targetSessionId = sessionId;
    const totalElapsed = Math.max(1, Math.round((Date.now() - sessionStartMs) / 1000));
    const snapshotAnswers = answers;
    const snapshotOutcomes = outcomes;
    const totalQuestions = questions.length;
    const activeTitle = sessionTitle;
    const correctCount = Object.values(snapshotOutcomes).filter((v) => v === 'CORRECT').length;
    const incorrectCount = Object.values(snapshotOutcomes).filter((v) => v === 'INCORRECT').length;
    void enqueueSessionWrite(targetSessionId, async () => {
      if (completedSessionIdsRef.current.has(targetSessionId)) return;
      await updatePracticeSessionDoc({
        uid: activeUid,
        sessionId: targetSessionId,
        answers: snapshotAnswers,
        outcomes: snapshotOutcomes,
        currentIndex: nextIdx,
        correctCount,
        incorrectCount,
        durationSeconds: totalElapsed,
        complete: false,
        totalQuestions,
      });
    }).catch(() => {});
    void saveLastActivity(activeUid, {
      type: 'PRACTICE',
      tab: 'practice',
      sessionId: targetSessionId,
      title: activeTitle,
      subtitle: `Question ${nextIdx + 1} of ${totalQuestions}`,
      currentIndex: nextIdx,
      totalCount: totalQuestions,
    }).catch(() => {});
  };

  const handleSelectAndSubmit = (q: CanonicalQuestion, chosen: 'a' | 'b' | 'c' | 'd') => {
    if (!sessionId || outcomes[q.canonicalId] || completedSessionIdsRef.current.has(sessionId)) return;

    const isVerified = isVerifiedAnswerStatus(q.answerStatus);
    const outcome: 'CORRECT' | 'INCORRECT' =
      isVerified && q.correctAnswer && chosen === q.correctAnswer ? 'CORRECT' : 'INCORRECT';

    const nextAnswers = { ...answers, [q.canonicalId]: chosen };
    const nextOutcomes = { ...outcomes, [q.canonicalId]: outcome };
    setAnswers(nextAnswers);
    setOutcomes(nextOutcomes);

    const targetSessionId = sessionId;
    const snapshotIdx = currentIdx;
    const totalQuestions = questions.length;
    const activeTitle = sessionTitle;
    const timeSpent = Math.max(1, Math.round((Date.now() - questionStartMs) / 1000));
    const totalElapsed = Math.max(1, Math.round((Date.now() - sessionStartMs) / 1000));
    const correctCount = Object.values(nextOutcomes).filter((v) => v === 'CORRECT').length;
    const incorrectCount = Object.values(nextOutcomes).filter((v) => v === 'INCORRECT').length;
    const allAnswered = Object.keys(nextOutcomes).length >= totalQuestions;

    if (allAnswered) {
      completedSessionIdsRef.current.add(targetSessionId);
      setSessionCompleted(true);
    }

    void enqueueSessionWrite(targetSessionId, async () => {
      try {
        await recordQuestionAttempt({
          uid: activeUid,
          question: q,
          sessionId: targetSessionId,
          mode: 'PRACTICE',
          selectedOption: chosen,
          outcome,
          timeSpentSec: timeSpent,
        });
        await updatePracticeSessionDoc({
          uid: activeUid,
          sessionId: targetSessionId,
          answers: nextAnswers,
          outcomes: nextOutcomes,
          currentIndex: snapshotIdx,
          correctCount,
          incorrectCount,
          durationSeconds: totalElapsed,
          complete: allAnswered,
          totalQuestions,
        });
        if (!allAnswered) {
          void saveLastActivity(activeUid, {
            type: 'PRACTICE',
            tab: 'practice',
            sessionId: targetSessionId,
            title: activeTitle,
            subtitle: `${Object.keys(nextOutcomes).length} / ${totalQuestions} answered`,
            currentIndex: snapshotIdx,
            totalCount: totalQuestions,
          }).catch(() => {});
        }
        onProgressUpdated();
        await refreshLedgerAndBookmarks();
      } catch (err) {
        if (allAnswered) {
          completedSessionIdsRef.current.delete(targetSessionId);
          setSessionCompleted(false);
        }
        setError(getReadableErrorMessage(err, 'Failed to save answer.'));
      }
    });
  };

  const handleToggleBookmark = async (q: CanonicalQuestion) => {
    const isBookmarked = bookmarkedIds.has(q.canonicalId);
    const nextState = await toggleBookmarkItem(activeUid, q, isBookmarked);
    setBookmarkedIds((prev) => {
      const next = new Set(prev);
      if (nextState) next.add(q.canonicalId);
      else next.delete(q.canonicalId);
      return next;
    });
  };

  const loadHistoricalReview = async () => {
    setLoading(true);
    setError(null);
    try {
      const latest = await getLedgerEntries(activeUid);
      setLedgerEntries(latest);
      const completedIds = latest.filter((l) => l.status === 'COMPLETED').map((l) => l.canonicalId).slice(0, 60);
      if (completedIds.length === 0) {
        setHistoryQuestions([]);
      } else {
        const res = await apiFetch<{ items: CanonicalQuestion[] }>('/api/content/questions/by-ids', {
          method: 'POST',
          body: JSON.stringify({ ids: completedIds }),
        });
        setHistoryQuestions(res.items);
      }
      setSubMode('HISTORY');
    } catch (err) {
      setError(getReadableErrorMessage(err, 'Failed to load completed history.'));
    } finally {
      setLoading(false);
    }
  };

  if (sessionId && questions.length > 0) {
    const q = questions[currentIdx];
    const correctCount = Object.values(outcomes).filter((v) => v === 'CORRECT').length;
    const answeredCount = Object.keys(outcomes).length;

    return (
      <div className="space-y-5">
        <div className="clay-card px-6 py-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="text-sm font-extrabold text-[var(--text-primary)]">
                Practice Session · {answeredCount}/{questions.length} Completed ({correctCount} Correct)
              </div>
              {poolInfo && <div className="text-xs text-[var(--text-muted)]">{poolInfo}</div>}
            </div>
            <div className="flex items-center gap-3">
              {sessionCompleted && (
                <span className="text-xs font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-1 animate-option-pop">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Session Saved</span>
                </span>
              )}
              <button
                type="button"
                onClick={() => {
                  setSessionId(null);
                  setQuestions([]);
                  setSessionCompleted(false);
                  setError(null);
                  void refreshLedgerAndBookmarks();
                }}
                className="clay-btn-soft min-h-[42px] sm:min-h-0 px-4 py-2 text-xs font-bold flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Exit Session</span>
              </button>
            </div>
          </div>
          <div className="h-1.5 w-full rounded-full bg-black/5 dark:bg-white/10 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#FF9FB7] to-[#D9537B] transition-[width] duration-300 ease-out"
              style={{ width: `${Math.round((answeredCount / Math.max(1, questions.length)) * 100)}%` }}
            />
          </div>
        </div>

        {error && (
          <div className="clay-inset p-3.5 text-xs sm:text-sm text-red-700 dark:text-red-300 font-semibold flex items-center justify-between gap-3">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              className="p-1 text-[var(--deep-rose)] hover:opacity-80 shrink-0"
              aria-label="Dismiss error"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {questions.map((item, idx) => {
            const out = outcomes[item.canonicalId];
            let cls = 'clay-btn-soft';
            if (idx === currentIdx) cls = 'clay-chip-active rounded-xl';
            else if (out === 'CORRECT') cls = 'rounded-xl border border-emerald-500 bg-emerald-500/20 text-emerald-900 dark:text-emerald-200 font-bold';
            else if (out === 'INCORRECT') cls = 'rounded-xl border border-red-500 bg-red-500/20 text-red-900 dark:text-red-200 font-bold';
            return (
              <button
                key={item.canonicalId}
                type="button"
                onClick={() => navigatePracticeIndex(idx)}
                className={`w-10 h-10 sm:w-9 sm:h-9 text-xs font-mono font-bold tabular-nums ${cls}`}
              >
                {idx + 1}
              </button>
            );
          })}
        </div>

        <QuestionWorkbench
          question={q}
          index={currentIdx}
          total={questions.length}
          selectedOption={answers[q.canonicalId]}
          submittedOutcome={outcomes[q.canonicalId] ?? null}
          isBookmarked={bookmarkedIds.has(q.canonicalId)}
          canGoPrevious={currentIdx > 0}
          canGoNext={currentIdx < questions.length - 1}
          onSelectOption={(opt) => handleSelectAndSubmit(q, opt)}
          onPrevious={() => navigatePracticeIndex(Math.max(0, currentIdx - 1))}
          onNext={() => navigatePracticeIndex(Math.min(questions.length - 1, currentIdx + 1))}
          onToggleBookmark={() => void handleToggleBookmark(q)}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="clay-card p-5 sm:p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-extrabold text-[var(--text-primary)]">Practice Engine</h1>
          <p className="text-xs sm:text-sm text-[var(--text-muted)]">
            {completedOrAllocatedSet.size} attempted PYQs automatically excluded (Zero Repetition)
          </p>
        </div>
        <div className="clay-inset p-1.5 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubMode('BUILDER')}
            className={`px-4 py-2 text-xs font-bold rounded-xl transition-all ${
              subMode === 'BUILDER' ? 'clay-chip-active' : 'text-[var(--text-muted)]'
            }`}
          >
            New Practice
          </button>
          <button
            type="button"
            onClick={() => void loadHistoricalReview()}
            className={`px-4 py-2 text-xs font-bold rounded-xl transition-all flex items-center gap-1.5 ${
              subMode === 'HISTORY' ? 'clay-chip-active' : 'text-[var(--text-muted)]'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Completed ({ledgerEntries.filter((l) => l.status === 'COMPLETED').length})</span>
          </button>
        </div>
      </div>

      {inProgressSession && subMode === 'BUILDER' && (
        <div className="clay-card p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-extrabold text-[var(--deep-rose)]">
              <AlertTriangle className="w-4 h-4" />
              <span>Paused Practice Session Available</span>
            </div>
            <div className="text-sm font-bold text-[var(--text-primary)]">
              {Object.keys(inProgressSession.outcomes ?? {}).length} / {inProgressSession.questionIds.length} Questions Answered
            </div>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleResumePractice(inProgressSession)}
            className="clay-btn-primary min-h-[44px] sm:min-h-0 px-5 py-2.5 text-xs font-bold"
          >
            Resume Practice
          </button>
        </div>
      )}

      {error && (
        <div className="clay-inset p-4 text-sm text-red-700 dark:text-red-300 font-semibold">{error}</div>
      )}

      {subMode === 'HISTORY' ? (
        <div className="space-y-4">
          {historyReviewIdx !== null && historyQuestions[historyReviewIdx] ? (
            <div className="space-y-3">
              <button
                type="button"
                onClick={() => setHistoryReviewIdx(null)}
                className="clay-btn-soft px-4 py-2 text-xs font-bold"
              >
                ← Back to List
              </button>
              <QuestionWorkbench
                question={historyQuestions[historyReviewIdx]}
                index={historyReviewIdx}
                total={historyQuestions.length}
                selectedOption={
                  ledgerEntries.find((l) => l.canonicalId === historyQuestions[historyReviewIdx].canonicalId)?.lastAnswer || undefined
                }
                submittedOutcome={
                  (ledgerEntries.find((l) => l.canonicalId === historyQuestions[historyReviewIdx].canonicalId)?.lastOutcome as 'CORRECT' | 'INCORRECT' | 'SKIPPED') || 'CORRECT'
                }
                isBookmarked={bookmarkedIds.has(historyQuestions[historyReviewIdx].canonicalId)}
                canGoPrevious={historyReviewIdx > 0}
                canGoNext={historyReviewIdx < historyQuestions.length - 1}
                onSelectOption={() => {}}
                onPrevious={() => setHistoryReviewIdx((i) => Math.max(0, (i ?? 0) - 1))}
                onNext={() => setHistoryReviewIdx((i) => Math.min(historyQuestions.length - 1, (i ?? 0) + 1))}
                onToggleBookmark={() => void handleToggleBookmark(historyQuestions[historyReviewIdx])}
              />
            </div>
          ) : (
            <div className="clay-card p-6 space-y-4">
              <div className="text-sm font-extrabold text-[var(--text-primary)]">
                Completed Questions Review
              </div>
              {historyQuestions.length === 0 ? (
                <p className="text-sm text-[var(--text-muted)]">No completed questions recorded yet.</p>
              ) : (
                <div className="space-y-2.5">
                  {historyQuestions.map((hq, idx) => {
                    const entry = ledgerEntries.find((l) => l.canonicalId === hq.canonicalId);
                    return (
                      <div key={hq.canonicalId} className="clay-inset p-4 flex items-center justify-between gap-4">
                        <div className="min-w-0 space-y-0.5">
                          <div className="text-xs font-mono text-[var(--text-muted)]">
                            {hq.chapterNameEn ?? hq.chapterNameHi} · {hq.examMetadata.examName} {hq.examMetadata.examYear ?? ''}
                          </div>
                          <div className="text-sm font-medium text-[var(--text-primary)] truncate">
                            {cleanMathArtifacts(hq.questionText.replace(/\[IMAGE:\s*https?:\/\/[^\]]+\]/gi, '[Diagram]'))}
                          </div>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className="text-xs font-bold text-[var(--deep-rose)]">
                            {entry?.lastOutcome === 'CORRECT' ? 'Correct' : entry?.lastOutcome === 'INCORRECT' ? 'Incorrect' : 'Completed'}
                          </span>
                          <button
                            type="button"
                            onClick={() => setHistoryReviewIdx(idx)}
                            className="clay-btn-soft px-3.5 py-1.5 text-xs font-bold"
                          >
                            View
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 clay-card p-6 space-y-6">
            {/* Compact Step 1: Chapters */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-sm font-extrabold text-[var(--text-primary)]">
                  1. Chapters ({selectedChapters.length} selected)
                </span>
                {selectedChapters.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedChapters([]);
                      setSelectedConcepts([]);
                    }}
                    className="text-xs font-bold text-[var(--deep-rose)]"
                  >
                    Clear All
                  </button>
                )}
              </div>
              <div className="stagger-grid grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5 max-h-56 overflow-y-auto p-1">
                {chapters.map((ch) => {
                  const active = selectedChapters.includes(ch.chapterId);
                  return (
                    <button
                      key={ch.chapterId}
                      type="button"
                      onClick={() => {
                        const next = active
                          ? selectedChapters.filter((id) => id !== ch.chapterId)
                          : [...selectedChapters, ch.chapterId];
                        setSelectedChapters(next);
                        if (next.length > 0) {
                          const allowedSet = new Set(next);
                          setSelectedConcepts((prev) =>
                            prev.filter((cid) => {
                              const found = concepts.find((c) => c.conceptId === cid);
                              return found && allowedSet.has(found.chapterId);
                            }),
                          );
                        }
                      }}
                      className={`text-left min-h-[42px] px-3.5 py-2.5 rounded-2xl text-xs transition-all flex items-center justify-between gap-2 ${
                        active ? 'clay-chip-active' : 'clay-card-sm text-[var(--text-primary)]'
                      }`}
                    >
                      <span className="truncate font-semibold">{ch.nameEn}</span>
                      <span className="font-mono opacity-75 tabular-nums shrink-0">{ch.readyPyqCount ?? 0}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Compact Step 2: Concepts Directly Inside Selected Chapters */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-extrabold text-[var(--text-primary)]">
                  2. Concepts ({selectedConcepts.length} selected)
                </span>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setSelectedConcepts(visibleConcepts.slice(0, 10).map((c) => c.conceptId))}
                    className="text-xs font-bold text-[var(--deep-rose)]"
                  >
                    Select Top 10
                  </button>
                  {selectedConcepts.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedConcepts([])}
                      className="text-xs font-semibold text-[var(--text-muted)]"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              <div className="relative">
                <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-3.5" />
                <input
                  type="text"
                  value={conceptSearch}
                  onChange={(e) => setConceptSearch(e.target.value)}
                  placeholder="Search concepts inside chapters..."
                  className="clay-inset w-full min-h-[44px] pl-10 pr-4 py-2.5 text-xs font-medium text-[var(--text-primary)] focus:outline-none"
                />
              </div>

              <div className="max-h-60 overflow-y-auto clay-inset p-2 space-y-1">
                {visibleConcepts.map((c) => {
                  const active = selectedConcepts.includes(c.conceptId);
                  return (
                    <div
                      key={c.conceptId}
                      className="flex items-center justify-between min-h-[42px] px-3 py-2 rounded-xl text-xs hover:bg-white/30 gap-2"
                    >
                      <label className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={active}
                          onChange={() => handleToggleConcept(c.conceptId)}
                          className="accent-[var(--deep-rose)] w-4 h-4"
                        />
                        <span className="truncate font-semibold text-[var(--text-primary)]">{c.name}</span>
                      </label>
                      <div className="flex items-center gap-2.5 shrink-0">
                        {onOpenConceptNotes && (
                          <button
                            type="button"
                            onClick={() => onOpenConceptNotes(c.chapterId, c.conceptId)}
                            className="text-[11px] font-bold text-[var(--accent-indigo)] hover:underline flex items-center gap-1"
                          >
                            <BookOpen className="w-3 h-3" />
                            <span>Notes</span>
                          </button>
                        )}
                        <span className="font-mono text-[var(--text-muted)] tabular-nums">
                          {c.readyPyqCount ?? 0}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right Configuration Panel */}
          <div className="lg:col-span-4 clay-card p-6 space-y-5 h-fit">
            <h2 className="text-base font-extrabold text-[var(--text-primary)]">Session Options</h2>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-[var(--text-muted)]">Question Count</label>
              <select
                value={questionCount}
                onChange={(e) => setQuestionCount(Number(e.target.value))}
                className="clay-inset w-full px-3.5 py-2.5 text-sm font-bold text-[var(--text-primary)] focus:outline-none"
              >
                {[5, 10, 15, 20, 30].map((n) => (
                  <option key={n} value={n}>
                    {n} Questions
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-bold text-[var(--text-muted)]">Exam</div>
              <div className="grid grid-cols-2 gap-2">
                {facets.exams.map((ex) => {
                  const active = selectedExams.includes(ex.family);
                  return (
                    <button
                      key={ex.family}
                      type="button"
                      onClick={() => toggleItem(selectedExams, ex.family, setSelectedExams)}
                      className={`px-3 py-2 text-xs rounded-2xl text-left flex justify-between transition-all ${
                        active ? 'clay-chip-active' : 'clay-btn-soft'
                      }`}
                    >
                      <span>{ex.family}</span>
                      <span className="font-mono opacity-80 tabular-nums">{ex.countReady}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-bold text-[var(--text-muted)]">Year (2022–2026)</div>
              <div className="flex flex-wrap gap-1.5">
                {facets.years.map((yr) => {
                  const active = selectedYears.includes(yr.year);
                  return (
                    <button
                      key={yr.year}
                      type="button"
                      onClick={() => toggleItem(selectedYears, yr.year, setSelectedYears)}
                      className={`px-3 py-1.5 text-xs rounded-xl transition-all ${
                        active ? 'clay-chip-active' : 'clay-btn-soft'
                      }`}
                    >
                      {yr.year} ({yr.countReady})
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-bold text-[var(--text-muted)]">Tier</div>
              <div className="flex flex-wrap gap-1.5">
                {facets.tiers.map((t) => {
                  const active = selectedTiers.includes(t.tier);
                  return (
                    <button
                      key={t.tier}
                      type="button"
                      onClick={() => toggleItem(selectedTiers, t.tier, setSelectedTiers)}
                      className={`px-3 py-1.5 text-xs rounded-xl transition-all ${
                        active ? 'clay-chip-active' : 'clay-btn-soft'
                      }`}
                    >
                      {t.tier} ({t.countReady})
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-bold text-[var(--text-muted)]">Difficulty</div>
              <div className="flex flex-wrap gap-1.5">
                {(['Easy', 'Moderate', 'Hard'] as DifficultyLevel[]).map((lvl) => {
                  const active = selectedDifficulties.includes(lvl);
                  return (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => toggleItem(selectedDifficulties, lvl, setSelectedDifficulties)}
                      className={`px-3 py-1.5 text-xs rounded-xl transition-all ${
                        active ? 'clay-chip-active' : 'clay-btn-soft'
                      }`}
                    >
                      {getDifficultyLabel(lvl)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="clay-inset px-4 py-3 flex items-center justify-between">
              <span className="text-xs font-bold text-[var(--text-primary)]">Official Papers Only</span>
              <ClayToggle
                checked={officialOnly}
                onChange={setOfficialOnly}
                ariaLabel="Official Papers Only"
              />
            </div>

            <button
              type="button"
              disabled={loading}
              onClick={() => void handleStartPractice()}
              className="clay-btn-primary w-full py-3 px-4 text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
              <span>Start Practice</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
