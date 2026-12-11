import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Loader2,
  Play,
  RotateCcw,
  Search,
  X,
  Zap,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getReadableErrorMessage } from '../lib/firebase';
import { apiFetch } from '../services/apiClient';
import {
  completeRapid10SessionDoc,
  createRapid10SessionDoc,
  getLedgerEntries,
  isVerifiedAnswerStatus,
  listBookmarks,
  listRapid10History,
  recordQuestionAttempt,
  reserveQuestionsAtomically,
  saveLastActivity,
  toggleBookmarkItem,
  updateRapid10ProgressDoc,
} from '../services/studentDataService';
import type {
  CanonicalQuestion,
  ChapterItem,
  Rapid10Session,
  TopicItem,
} from '../types/content';
import { ButterflyCelebration } from './ButterflyCelebration';
import { formatDuration } from './DashboardView';
import { QuestionWorkbench } from './QuestionWorkbench';

interface Rapid10ViewProps {
  chapters: ChapterItem[];
  topics: TopicItem[];
  resumeSessionRequest?: Rapid10Session | null;
  onClearResumeRequest?: () => void;
  onProgressUpdated: () => void;
  onStartRevisionConcepts: (conceptIds: string[]) => void;
}

interface Rapid10SummaryData {
  correct: number;
  incorrect: number;
  accuracy: number;
  durationSec: number;
  conceptBreakdown: Record<string, { correct: number; total: number }>;
}

export function Rapid10View({
  chapters,
  topics,
  resumeSessionRequest,
  onClearResumeRequest,
  onProgressUpdated,
  onStartRevisionConcepts,
}: Rapid10ViewProps) {
  const { user } = useAuth();
  const activeUid = user?.uid ?? null;

  const [selectedChapterFilter, setSelectedChapterFilter] = useState<string>('');
  const [topicSearch, setTopicSearch] = useState('');
  const [activeSprintLabel, setActiveSprintLabel] = useState<string>('Rapid 10');

  const [sessionId, setSessionId] = useState<string | null>(null);
  const [questions, setQuestions] = useState<CanonicalQuestion[]>([]);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [outcomes, setOutcomes] = useState<Record<string, 'CORRECT' | 'INCORRECT' | 'SKIPPED'>>({});
  const [startMs, setStartMs] = useState<number>(Date.now());
  const [questionStartMs, setQuestionStartMs] = useState<number>(Date.now());
  const [elapsedSec, setElapsedSec] = useState(0);

  const [pendingSummary, setPendingSummary] = useState<Rapid10SummaryData | null>(null);
  const [completedSummary, setCompletedSummary] = useState<Rapid10SummaryData | null>(null);
  const [showCelebration, setShowCelebration] = useState(false);

  const [history, setHistory] = useState<Rapid10Session[]>([]);
  const [bookmarkedIds, setBookmarkedIds] = useState<Set<string>>(new Set());
  const [cachedExcludeIds, setCachedExcludeIds] = useState<string[] | null>(null);
  const [availabilityNote, setAvailabilityNote] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingTargetLabel, setLoadingTargetLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sessionWriteQueuesRef = useRef<Map<string, Promise<void>>>(new Map());
  const completedSessionIdsRef = useRef<Set<string>>(new Set());

  const enqueueSessionWrite = useCallback((targetSessionId: string, task: () => Promise<void>) => {
    const prev = sessionWriteQueuesRef.current.get(targetSessionId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    sessionWriteQueuesRef.current.set(targetSessionId, next);
    return next;
  }, []);

  const chapterMap = useMemo(
    () => new Map(chapters.map((c) => [c.chapterId, c])),
    [chapters],
  );

  const refreshHistory = useCallback(() => {
    Promise.all([
      listRapid10History(activeUid, 10),
      listBookmarks(activeUid),
      getLedgerEntries(activeUid),
    ])
      .then(([hist, bms, ledger]) => {
        setHistory(hist);
        setBookmarkedIds(new Set(bms.map((b) => b.canonicalId)));
        setCachedExcludeIds(ledger.map((l) => l.canonicalId));
      })
      .catch((err) => console.error('Rapid 10 history error:', err));
  }, [activeUid]);

  useEffect(() => {
    refreshHistory();
  }, [refreshHistory, completedSummary]);

  const inProgressRapid10 = useMemo(
    () => history.find((h) => h.status === 'ACTIVE' && h.questionIds.length > 0) ?? null,
    [history],
  );

  const handleResumeRapid10 = useCallback(
    async (sess: Rapid10Session) => {
      setLoading(true);
      setLoadingTargetLabel('Resuming Sprint...');
      setError(null);
      setAvailabilityNote(null);
      try {
        const res = await apiFetch<{ items: CanonicalQuestion[] }>('/api/content/questions/by-ids', {
          method: 'POST',
          body: JSON.stringify({ ids: sess.questionIds }),
        });
        if (res.items.length === 0) {
          setError('Could not restore questions for this Rapid 10 session.');
          return;
        }
        const firstUnanswered = res.items.findIndex((item) => !sess.outcomes?.[item.canonicalId]);
        const savedIdx =
          typeof sess.currentIndex === 'number'
            ? Math.min(sess.currentIndex, Math.max(0, res.items.length - 1))
            : firstUnanswered >= 0
              ? firstUnanswered
              : 0;

        const chObj = chapters.find((c) => sess.chapterIds?.includes(c.chapterId));
        const label = chObj?.nameEn ?? res.items[0]?.topicNameEn ?? 'Sprint';

        completedSessionIdsRef.current.delete(sess.sessionId);
        setActiveSprintLabel(label);
        setQuestions(res.items);
        setSessionId(sess.sessionId);
        setCurrentIdx(savedIdx);
        setAnswers(sess.answers ?? {});
        setOutcomes(sess.outcomes ?? {});
        setPendingSummary(null);
        setCompletedSummary(null);
        setShowCelebration(false);
        setStartMs(Date.now() - (sess.durationSeconds ?? 0) * 1000);
        setQuestionStartMs(Date.now());
        setElapsedSec(sess.durationSeconds ?? 0);

        void saveLastActivity(activeUid, {
          type: 'RAPID10',
          tab: 'rapid10',
          sessionId: sess.sessionId,
          chapterId: chObj?.chapterId,
          title: `Rapid 10 · ${label}`,
          subtitle: `Question ${savedIdx + 1} of ${res.items.length}`,
          currentIndex: savedIdx,
          totalCount: res.items.length,
        }).catch(() => {});
      } catch (err) {
        setError(getReadableErrorMessage(err, 'Failed to resume Rapid 10 session.'));
      } finally {
        setLoading(false);
        setLoadingTargetLabel(null);
      }
    },
    [activeUid, chapters],
  );

  useEffect(() => {
    if (!resumeSessionRequest) return;
    void handleResumeRapid10(resumeSessionRequest);
    onClearResumeRequest?.();
  }, [resumeSessionRequest, handleResumeRapid10, onClearResumeRequest]);

  useEffect(() => {
    if (!sessionId || completedSummary) return;
    const timer = window.setInterval(() => {
      setElapsedSec(Math.round((Date.now() - startMs) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [sessionId, completedSummary, startMs]);

  const startRapid10 = async (target: { chapterId?: string; topicId?: string; label: string }) => {
    if (loading) return;
    setLoading(true);
    setLoadingTargetLabel(target.label);
    setError(null);
    setAvailabilityNote(null);
    try {
      const excludeIds = cachedExcludeIds ?? (await getLedgerEntries(activeUid)).map((l) => l.canonicalId);

      const res = await apiFetch<{
        allocated: CanonicalQuestion[];
        availableRemainingCount: number;
        totalMatchingPoolCount: number;
      }>('/api/content/questions/allocate', {
        method: 'POST',
        body: JSON.stringify({
          chapterIds: target.topicId ? undefined : target.chapterId ? [target.chapterId] : undefined,
          topicIds: target.topicId ? [target.topicId] : undefined,
          excludeIds,
          count: 12,
          shuffle: true,
          fast: true,
        }),
      });

      if (res.allocated.length === 0) {
        setError(
          res.totalMatchingPoolCount === 0
            ? `No verified questions available in "${target.label}".`
            : `All questions in "${target.label}" have already been completed.`,
        );
        return;
      }

      const newSessionId = `r10-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const reserved = await reserveQuestionsAtomically({
        uid: activeUid,
        sessionId: newSessionId,
        mode: 'RAPID10',
        candidates: res.allocated,
        targetCount: 10,
      });

      if (reserved.length === 0) {
        setError('Could not allocate questions. Please try again.');
        return;
      }

      if (reserved.length < 10) {
        setAvailabilityNote(`Only ${reserved.length} unattempted questions remained in "${target.label}".`);
      }

      const resolvedChapterId = target.chapterId ?? reserved[0]?.chapterId ?? '';
      const chapterObj = resolvedChapterId ? chapterMap.get(resolvedChapterId) : undefined;
      const chapterName = chapterObj?.nameEn ?? chapterObj?.nameHi ?? target.label;

      completedSessionIdsRef.current.delete(newSessionId);
      setActiveSprintLabel(target.label);
      setQuestions(reserved);
      setSessionId(newSessionId);
      setCurrentIdx(0);
      setAnswers({});
      setOutcomes({});
      setPendingSummary(null);
      setCompletedSummary(null);
      setShowCelebration(false);
      setStartMs(Date.now());
      setQuestionStartMs(Date.now());
      setElapsedSec(0);

      void enqueueSessionWrite(newSessionId, async () => {
        await createRapid10SessionDoc({
          uid: activeUid,
          sessionId: newSessionId,
          chapterIds: resolvedChapterId ? [resolvedChapterId] : [],
          topicIds: target.topicId ? [target.topicId] : [],
          conceptIds: [],
          questionIds: reserved.map((q) => q.canonicalId),
          chapterNames: [chapterName],
        });
      }).catch((err) => {
        console.error('Rapid 10 create session failed:', err);
        setError(getReadableErrorMessage(err, 'Failed to sync Rapid 10 session.'));
      });

      void saveLastActivity(activeUid, {
        type: 'RAPID10',
        tab: 'rapid10',
        sessionId: newSessionId,
        chapterId: resolvedChapterId || undefined,
        title: `Rapid 10 · ${target.label}`,
        subtitle: `Question 1 of ${reserved.length}`,
        currentIndex: 0,
        totalCount: reserved.length,
      }).catch(() => {});
    } catch (err) {
      setError(getReadableErrorMessage(err, 'Failed to start Rapid 10 session.'));
    } finally {
      setLoading(false);
      setLoadingTargetLabel(null);
    }
  };

  const navigateRapidIndex = (nextIdx: number) => {
    setCurrentIdx(nextIdx);
    setQuestionStartMs(Date.now());
    if (!sessionId || completedSummary || pendingSummary || completedSessionIdsRef.current.has(sessionId)) {
      return;
    }
    const targetSessionId = sessionId;
    const totalDuration = Math.max(1, Math.round((Date.now() - startMs) / 1000));
    const snapshotAnswers = answers;
    const snapshotOutcomes = outcomes;
    const totalQuestions = questions.length;
    const sprintLabel = activeSprintLabel;
    const correct = Object.values(snapshotOutcomes).filter((v) => v === 'CORRECT').length;
    const incorrect = Object.values(snapshotOutcomes).filter((v) => v === 'INCORRECT').length;
    void enqueueSessionWrite(targetSessionId, async () => {
      if (completedSessionIdsRef.current.has(targetSessionId)) return;
      await updateRapid10ProgressDoc({
        uid: activeUid,
        sessionId: targetSessionId,
        answers: snapshotAnswers,
        outcomes: snapshotOutcomes,
        currentIndex: nextIdx,
        correctCount: correct,
        incorrectCount: incorrect,
        durationSeconds: totalDuration,
        totalQuestions,
      });
    }).catch(() => {});
    void saveLastActivity(activeUid, {
      type: 'RAPID10',
      tab: 'rapid10',
      sessionId: targetSessionId,
      title: `Rapid 10 · ${sprintLabel}`,
      subtitle: `Question ${nextIdx + 1} of ${totalQuestions}`,
      currentIndex: nextIdx,
      totalCount: totalQuestions,
    }).catch(() => {});
  };

  const handleSelectOptionAndSubmit = (q: CanonicalQuestion, chosen: 'a' | 'b' | 'c' | 'd') => {
    if (!sessionId || outcomes[q.canonicalId] || completedSessionIdsRef.current.has(sessionId)) return;

    const isVerified = isVerifiedAnswerStatus(q.answerStatus);
    const outcome: 'CORRECT' | 'INCORRECT' =
      isVerified && q.correctAnswer && chosen === q.correctAnswer ? 'CORRECT' : 'INCORRECT';

    const nextAnswers = { ...answers, [q.canonicalId]: chosen };
    const nextOutcomes = { ...outcomes, [q.canonicalId]: outcome };

    setAnswers(nextAnswers);
    setOutcomes(nextOutcomes);
    setCachedExcludeIds((prev) =>
      prev ? Array.from(new Set([...prev, q.canonicalId])) : [q.canonicalId],
    );

    const targetSessionId = sessionId;
    const snapshotIdx = currentIdx;
    const totalQuestions = questions.length;
    const sprintLabel = activeSprintLabel;
    const qDuration = Math.max(1, Math.round((Date.now() - questionStartMs) / 1000));
    const totalDuration = Math.max(1, Math.round((Date.now() - startMs) / 1000));
    const correct = Object.values(nextOutcomes).filter((v) => v === 'CORRECT').length;
    const incorrect = Object.values(nextOutcomes).filter((v) => v === 'INCORRECT').length;
    const accuracy = Math.round((correct / totalQuestions) * 1000) / 10;
    const allAnswered = Object.keys(nextOutcomes).length >= totalQuestions;

    let computedSummary: Rapid10SummaryData | null = null;
    if (allAnswered) {
      completedSessionIdsRef.current.add(targetSessionId);
      const conceptBreakdown: Record<string, { correct: number; total: number }> = {};
      for (const item of questions) {
        const cid = item.conceptId ?? 'UNRESOLVED';
        const cur = conceptBreakdown[cid] ?? { correct: 0, total: 0 };
        cur.total += 1;
        if (nextOutcomes[item.canonicalId] === 'CORRECT') cur.correct += 1;
        conceptBreakdown[cid] = cur;
      }
      computedSummary = {
        correct,
        incorrect,
        accuracy,
        durationSec: totalDuration,
        conceptBreakdown,
      };
      setPendingSummary(computedSummary);
    }

    void enqueueSessionWrite(targetSessionId, async () => {
      try {
        await recordQuestionAttempt({
          uid: activeUid,
          question: q,
          sessionId: targetSessionId,
          mode: 'RAPID10',
          selectedOption: chosen,
          outcome,
          timeSpentSec: qDuration,
        });

        if (computedSummary) {
          await completeRapid10SessionDoc({
            uid: activeUid,
            sessionId: targetSessionId,
            answers: nextAnswers,
            outcomes: nextOutcomes,
            conceptBreakdown: computedSummary.conceptBreakdown,
            correctCount: correct,
            incorrectCount: incorrect,
            durationSeconds: totalDuration,
            totalQuestions,
          });
        } else if (!completedSessionIdsRef.current.has(targetSessionId)) {
          await updateRapid10ProgressDoc({
            uid: activeUid,
            sessionId: targetSessionId,
            answers: nextAnswers,
            outcomes: nextOutcomes,
            currentIndex: snapshotIdx,
            correctCount: correct,
            incorrectCount: incorrect,
            durationSeconds: totalDuration,
            totalQuestions,
          });
          void saveLastActivity(activeUid, {
            type: 'RAPID10',
            tab: 'rapid10',
            sessionId: targetSessionId,
            title: `Rapid 10 · ${sprintLabel}`,
            subtitle: `${Object.keys(nextOutcomes).length} / ${totalQuestions} answered`,
            currentIndex: snapshotIdx,
            totalCount: totalQuestions,
          }).catch(() => {});
        }
        onProgressUpdated();
      } catch (err) {
        if (computedSummary) {
          completedSessionIdsRef.current.delete(targetSessionId);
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

  const filteredTopics = useMemo(() => {
    let list = topics.filter((t) => (t.readyPyqCount ?? 0) > 0);
    if (selectedChapterFilter) {
      list = list.filter((t) => t.chapterId === selectedChapterFilter);
    }
    if (topicSearch.trim()) {
      const q = topicSearch.trim().toLowerCase();
      list = list.filter((t) => {
        const ch = chapterMap.get(t.chapterId);
        return (
          t.name.toLowerCase().includes(q) ||
          (t.nameHi ?? '').toLowerCase().includes(q) ||
          (ch?.nameEn ?? '').toLowerCase().includes(q) ||
          (ch?.nameHi ?? '').toLowerCase().includes(q)
        );
      });
    }
    return list;
  }, [topics, selectedChapterFilter, topicSearch, chapterMap]);

  if (completedSummary && sessionId) {
    const weakRevisionConcepts = Object.entries(completedSummary.conceptBreakdown)
      .filter(([, val]) => val.correct < val.total)
      .map(([cid]) => cid)
      .filter((cid) => cid !== 'UNRESOLVED');

    return (
      <div className="space-y-6">
        {showCelebration && (
          <ButterflyCelebration
            onComplete={() => {
              setShowCelebration(false);
              setSessionId(null);
              setQuestions([]);
              setPendingSummary(null);
              setCompletedSummary(null);
            }}
          />
        )}

        <div className="clay-card p-6 sm:p-8 space-y-6 animate-celebrate">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border-glow)] pb-4">
            <div>
              <h2 className="text-xl font-extrabold text-[var(--text-primary)]">
                Rapid 10 Summary · {activeSprintLabel}
              </h2>
              <p className="text-sm text-[var(--text-muted)]">All {questions.length} questions recorded</p>
            </div>
            <button
              type="button"
              onClick={() => setShowCelebration(true)}
              className="clay-btn-primary px-6 py-3 text-sm font-bold flex items-center gap-2"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Complete</span>
            </button>
          </div>

          <div className="stagger-grid grid grid-cols-2 sm:grid-cols-5 gap-4">
            <div className="clay-inset p-4">
              <div className="text-xs font-semibold text-[var(--text-muted)]">Score</div>
              <div className="text-2xl font-extrabold tabular-nums">
                {completedSummary.correct} / {questions.length}
              </div>
            </div>
            <div className="clay-inset p-4">
              <div className="text-xs font-semibold text-[var(--text-muted)]">Accuracy</div>
              <div className="text-2xl font-extrabold text-[var(--accent-teal)] tabular-nums">{completedSummary.accuracy}%</div>
            </div>
            <div className="clay-inset p-4">
              <div className="text-xs font-semibold text-[var(--text-muted)]">Correct</div>
              <div className="text-2xl font-extrabold text-emerald-600 tabular-nums">{completedSummary.correct}</div>
            </div>
            <div className="clay-inset p-4">
              <div className="text-xs font-semibold text-[var(--text-muted)]">Incorrect</div>
              <div className="text-2xl font-extrabold text-red-600 tabular-nums">{completedSummary.incorrect}</div>
            </div>
            <div className="clay-inset p-4">
              <div className="text-xs font-semibold text-[var(--text-muted)]">Total Time</div>
              <div className="text-2xl font-extrabold text-[var(--accent-indigo)] tabular-nums">{formatDuration(completedSummary.durationSec)}</div>
            </div>
          </div>

          {weakRevisionConcepts.length > 0 && (
            <div className="clay-inset p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs font-bold text-[var(--text-primary)]">
                Revision Suggestion: {weakRevisionConcepts.length} concept(s) need practice
              </div>
              <button
                type="button"
                onClick={() => onStartRevisionConcepts(weakRevisionConcepts)}
                className="clay-btn-soft px-4 py-2 text-xs font-bold"
              >
                Practice Weak Concepts
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (sessionId && questions.length > 0) {
    const q = questions[currentIdx];
    const answeredCount = Object.keys(outcomes).length;
    return (
      <div className="space-y-4">
        <div className="clay-card px-5 sm:px-6 py-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <Zap className="w-4 h-4 text-[var(--accent-amber)]" />
              <span className="text-sm font-extrabold text-[var(--text-primary)]">
                Rapid 10 · {activeSprintLabel} · Q {currentIdx + 1}/{questions.length}
              </span>
              <span className="font-mono text-xs font-bold text-[var(--text-muted)] tabular-nums">
                {formatDuration(elapsedSec)}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {pendingSummary && (
                <button
                  type="button"
                  onClick={() => setCompletedSummary(pendingSummary)}
                  className="clay-btn-primary min-h-[40px] sm:min-h-0 px-4 py-1.5 text-xs font-bold flex items-center gap-1.5 animate-option-pop"
                >
                  <Award className="w-3.5 h-3.5" />
                  <span>View Summary →</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setSessionId(null);
                  setQuestions([]);
                  setPendingSummary(null);
                  setError(null);
                  refreshHistory();
                }}
                className="clay-btn-soft min-h-[40px] sm:min-h-0 px-4 py-1.5 text-xs font-bold flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Exit</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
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
                  onClick={() => navigateRapidIndex(idx)}
                  className={`w-9 h-9 text-xs font-mono font-bold tabular-nums ${cls}`}
                >
                  {idx + 1}
                </button>
              );
            })}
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

        {availabilityNote && (
          <div className="clay-inset p-3 text-xs font-semibold text-[var(--text-primary)]">{availabilityNote}</div>
        )}

        <QuestionWorkbench
          question={q}
          index={currentIdx}
          total={questions.length}
          selectedOption={answers[q.canonicalId]}
          submittedOutcome={outcomes[q.canonicalId] ?? null}
          isBookmarked={bookmarkedIds.has(q.canonicalId)}
          canGoPrevious={currentIdx > 0}
          canGoNext={currentIdx < questions.length - 1}
          onSelectOption={(opt) => handleSelectOptionAndSubmit(q, opt)}
          onPrevious={() => navigateRapidIndex(Math.max(0, currentIdx - 1))}
          onNext={() => navigateRapidIndex(Math.min(questions.length - 1, currentIdx + 1))}
          onToggleBookmark={() => void handleToggleBookmark(q)}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="clay-card p-5 sm:p-7 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-extrabold text-[var(--accent-amber)]">
            <Zap className="w-4 h-4" />
            <span>Instant 1-Click Rapid 10</span>
          </div>
          <h1 className="text-xl font-extrabold text-[var(--text-primary)]">Rapid 10 Sprint</h1>
          <p className="text-xs sm:text-sm text-[var(--text-muted)]">
            Click any Topic or Chapter below to immediately open 10 Hindi PYQs — answer reveals instantly on option tick
          </p>
        </div>

        {loading && (
          <div className="clay-inset px-4 py-2.5 flex items-center gap-2 text-xs font-bold text-[var(--deep-rose)]">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Opening {loadingTargetLabel ?? 'Rapid 10'}...</span>
          </div>
        )}
      </div>

      {inProgressRapid10 && (
        <div className="clay-card p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-extrabold text-[var(--deep-rose)]">
              <AlertTriangle className="w-4 h-4" />
              <span>Paused Rapid 10 Sprint Available</span>
            </div>
            <div className="text-sm font-bold text-[var(--text-primary)]">
              {Object.keys(inProgressRapid10.outcomes ?? {}).length} / {inProgressRapid10.questionIds.length} Questions Answered · {formatDuration(inProgressRapid10.durationSeconds)}
            </div>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleResumeRapid10(inProgressRapid10)}
            className="clay-btn-primary min-h-[44px] sm:min-h-0 px-5 py-2.5 text-xs font-bold"
          >
            Resume Sprint
          </button>
        </div>
      )}

      {error && (
        <div className="clay-inset p-4 text-sm text-red-700 dark:text-red-300 font-semibold">{error}</div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 space-y-6">
          {/* 1-Click Topic Sprint */}
          <div className="clay-card p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-extrabold text-[var(--text-primary)]">
                  Topics — Click to Open Rapid 10 Instantly ({filteredTopics.length})
                </h2>
                <p className="text-xs text-[var(--text-muted)]">
                  No extra start button needed — click any topic card
                </p>
              </div>
              {selectedChapterFilter && (
                <button
                  type="button"
                  onClick={() => setSelectedChapterFilter('')}
                  className="text-xs font-bold text-[var(--deep-rose)] hover:underline"
                >
                  Show All Chapters
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="relative">
                <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-3.5" />
                <input
                  type="text"
                  value={topicSearch}
                  onChange={(e) => setTopicSearch(e.target.value)}
                  placeholder="Search any topic (e.g. Boat, Discount, Mensuration)..."
                  className="clay-inset w-full min-h-[44px] pl-10 pr-4 py-2 text-xs font-medium text-[var(--text-primary)] focus:outline-none"
                />
              </div>

              <select
                value={selectedChapterFilter}
                onChange={(e) => setSelectedChapterFilter(e.target.value)}
                aria-label="Filter topics by chapter"
                className="clay-inset min-h-[44px] px-3.5 py-2 text-xs font-bold text-[var(--text-primary)] focus:outline-none"
              >
                <option value="">All Chapters ({chapters.length})</option>
                {chapters.map((ch) => (
                  <option key={ch.chapterId} value={ch.chapterId}>
                    {ch.nameEn} ({ch.readyPyqCount ?? 0})
                  </option>
                ))}
              </select>
            </div>

            {filteredTopics.length === 0 ? (
              <div className="clay-inset p-6 text-center text-xs font-semibold text-[var(--text-muted)]">
                No topics matched your search.
              </div>
            ) : (
              <div className="stagger-grid grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[360px] overflow-y-auto p-1">
                {filteredTopics.map((topic) => {
                  const chName = chapterMap.get(topic.chapterId)?.nameEn ?? topic.chapterId;
                  return (
                    <button
                      key={topic.topicId}
                      type="button"
                      disabled={loading}
                      onClick={() =>
                        void startRapid10({
                          chapterId: topic.chapterId,
                          topicId: topic.topicId,
                          label: topic.name,
                        })
                      }
                      className="clay-card-sm clay-interactive text-left min-h-[54px] px-3.5 py-3 rounded-2xl flex items-center justify-between gap-2.5 disabled:opacity-50"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-xs font-bold text-[var(--text-primary)] truncate">
                          {topic.name}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)] truncate">
                          {chName}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="font-mono text-[11px] font-bold text-[var(--text-muted)] tabular-nums">
                          {topic.readyPyqCount ?? 0}
                        </span>
                        <span className="w-7 h-7 rounded-xl accent-well-amber flex items-center justify-center text-[var(--accent-amber)]">
                          <Play className="w-3.5 h-3.5 fill-current" />
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 1-Click Chapter Sprint */}
          <div className="clay-card p-5 sm:p-6 space-y-4">
            <h2 className="text-sm font-extrabold text-[var(--text-primary)]">
              Chapters — Click to Open Full Chapter Rapid 10
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5 max-h-[340px] overflow-y-auto p-1">
              {chapters.map((ch) => (
                <button
                  key={ch.chapterId}
                  type="button"
                  disabled={loading || (ch.readyPyqCount ?? 0) === 0}
                  onClick={() =>
                    void startRapid10({
                      chapterId: ch.chapterId,
                      label: ch.nameEn,
                    })
                  }
                  className="clay-card-sm text-left min-h-[44px] px-3.5 py-3 rounded-2xl text-xs flex justify-between items-center gap-2 transition-all duration-150 hover:-translate-y-0.5 active:scale-[0.98] text-[var(--text-primary)] disabled:opacity-40"
                >
                  <span className="truncate font-semibold">{ch.nameEn}</span>
                  <span className="font-mono opacity-80 tabular-nums shrink-0">{ch.readyPyqCount ?? 0}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="lg:col-span-4 clay-card p-5 sm:p-6 space-y-4 h-fit">
          <h2 className="text-sm font-extrabold text-[var(--text-primary)]">Previous Sessions</h2>
          {history.length === 0 ? (
            <p className="text-sm text-[var(--text-muted)]">No Rapid 10 sessions completed yet.</p>
          ) : (
            <div className="space-y-2.5">
              {history.map((h) => (
                <div key={h.sessionId} className="clay-inset px-4 py-3 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-bold text-[var(--text-primary)]">
                      {h.questionIds.length} Questions · {h.status === 'COMPLETED' ? 'Completed' : 'In Progress'}
                    </div>
                    <div className="text-[var(--text-muted)]">
                      {h.correctCount} Correct · {formatDuration(h.durationSeconds)}
                    </div>
                  </div>
                  {h.status === 'ACTIVE' ? (
                    <button
                      type="button"
                      onClick={() => void handleResumeRapid10(h)}
                      className="clay-btn-soft px-3 py-1.5 text-xs font-bold shrink-0"
                    >
                      Resume
                    </button>
                  ) : (
                    <div className="font-mono font-extrabold text-[var(--text-primary)] tabular-nums shrink-0">
                      {h.accuracy}%
                    </div>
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
