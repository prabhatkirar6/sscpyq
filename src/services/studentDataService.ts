import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import type {
  BookmarkEntry,
  CanonicalQuestion,
  ContentReviewOverride,
  DailyLogEntry,
  ExamFamily,
  LastActivityState,
  MockAttempt,
  PracticeSession,
  QuestionLedgerEntry,
  Rapid10Session,
  StudySessionLog,
  UserProgress,
  WeaknessRecord,
} from '../types/content';

export const APP_TIMEZONE = 'Asia/Kolkata';
const GUEST_STORAGE_KEY = 'ssc_math_guest_data_v1';

function isGuestUid(uid: string | null | undefined): uid is null | undefined | 'guest' {
  return !uid || uid === 'guest';
}

function toNonNegInt(value: number | undefined, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(max, Math.max(0, Math.round(value)));
}

function toValidDocId(raw: string | null | undefined, fallback = 'UNRESOLVED'): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  return cleaned || fallback;
}

function sanitizeBoundedStrings(arr: string[], maxCount: number, maxLen = 128): string[] {
  return arr
    .filter((s) => typeof s === 'string' && s.trim().length > 0)
    .map((s) => s.trim().slice(0, maxLen))
    .slice(0, maxCount);
}

export function isVerifiedAnswerStatus(status: string | undefined): boolean {
  return (
    status === 'SOURCE_VERIFIED' ||
    status === 'MATHEMATICALLY_VERIFIED' ||
    status === 'VERIFIED_TEXT'
  );
}

interface GuestStoreState {
  progress: UserProgress;
  ledger: Record<string, QuestionLedgerEntry>;
  practiceSessions: Record<string, PracticeSession>;
  rapid10Sessions: Record<string, Rapid10Session>;
  mockAttempts: Record<string, MockAttempt>;
  studySessions: Record<string, StudySessionLog>;
  dailyLogs: Record<string, DailyLogEntry>;
  weaknessRecords: Record<string, WeaknessRecord>;
  bookmarks: Record<string, BookmarkEntry>;
}

function createEmptyGuestState(): GuestStoreState {
  return {
    progress: {
      uid: 'guest',
      pyqsSolved: 0,
      pyqsAttempted: 0,
      correctCount: 0,
      incorrectCount: 0,
      skippedCount: 0,
      totalStudySeconds: 0,
      currentStreak: 0,
      longestStreak: 0,
      lastStudyDate: '',
      completedConceptIds: [],
      chapterSolvedCounts: {},
    },
    ledger: {},
    practiceSessions: {},
    rapid10Sessions: {},
    mockAttempts: {},
    studySessions: {},
    dailyLogs: {},
    weaknessRecords: {},
    bookmarks: {},
  };
}

function readGuestStore(): GuestStoreState {
  if (typeof window === 'undefined') return createEmptyGuestState();
  try {
    const raw = localStorage.getItem(GUEST_STORAGE_KEY);
    if (!raw) return createEmptyGuestState();
    const parsed = JSON.parse(raw) as Partial<GuestStoreState>;
    const empty = createEmptyGuestState();
    return {
      progress: parsed.progress ?? empty.progress,
      ledger: parsed.ledger ?? {},
      practiceSessions: parsed.practiceSessions ?? {},
      rapid10Sessions: parsed.rapid10Sessions ?? {},
      mockAttempts: parsed.mockAttempts ?? {},
      studySessions: parsed.studySessions ?? {},
      dailyLogs: parsed.dailyLogs ?? {},
      weaknessRecords: parsed.weaknessRecords ?? {},
      bookmarks: parsed.bookmarks ?? {},
    };
  } catch {
    return createEmptyGuestState();
  }
}

function writeGuestStore(state: GuestStoreState): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(GUEST_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

function toSortMillis(ts: unknown): number {
  if (typeof ts === 'number') return ts;
  if (typeof ts === 'string') {
    const n = Date.parse(ts);
    return Number.isNaN(n) ? 0 : n;
  }
  if (ts && typeof ts === 'object' && 'seconds' in ts && typeof (ts as { seconds: unknown }).seconds === 'number') {
    return (ts as { seconds: number }).seconds * 1000;
  }
  return 0;
}

export function getTodayDateKey(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function getPreviousDateKey(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - 1));
  return dt.toISOString().slice(0, 10);
}

export function computeWeaknessClassification(params: {
  attempts: number;
  correct: number;
  incorrect: number;
  recentOutcomes: string[];
}): {
  accuracy: number;
  classification: WeaknessRecord['classification'];
  confidence: WeaknessRecord['confidence'];
} {
  const { attempts, correct, incorrect, recentOutcomes } = params;
  const graded = correct + incorrect;
  const accuracy = graded > 0 ? Math.round((correct / graded) * 1000) / 10 : 0;

  if (attempts < 3 || graded < 3) {
    return {
      accuracy,
      classification: 'INSUFFICIENT_EVIDENCE',
      confidence: 'LOW',
    };
  }

  const confidence: WeaknessRecord['confidence'] = attempts >= 6 ? 'HIGH' : 'MEDIUM';
  const lastThree = recentOutcomes.slice(-3);
  const recentCorrectCount = lastThree.filter((o) => o === 'CORRECT').length;

  if (accuracy >= 75) {
    return { accuracy, classification: 'STRONG', confidence };
  }
  if (accuracy < 55) {
    return {
      accuracy,
      classification: lastThree.length === 3 && recentCorrectCount >= 2 ? 'IMPROVING' : 'WEAK',
      confidence,
    };
  }
  return {
    accuracy,
    classification: recentCorrectCount >= 2 ? 'IMPROVING' : incorrect >= 2 ? 'WEAK' : 'IMPROVING',
    confidence,
  };
}

export async function getUserProgress(uid: string | null | undefined): Promise<UserProgress | null> {
  if (isGuestUid(uid)) {
    return readGuestStore().progress;
  }
  const path = `user_progress/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'user_progress', uid));
    return snap.exists() ? (snap.data() as UserProgress) : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

function sanitizeLastActivity(activity: Omit<LastActivityState, 'updatedAtMs'>): LastActivityState {
  const clean: LastActivityState = {
    type: activity.type,
    tab: activity.tab,
    title: activity.title.slice(0, 180) || 'Study Session',
    updatedAtMs: Date.now(),
  };
  if (activity.subtitle) clean.subtitle = activity.subtitle.slice(0, 200);
  if (activity.sessionId) clean.sessionId = activity.sessionId.slice(0, 128);
  if (activity.chapterId) clean.chapterId = activity.chapterId.slice(0, 64);
  if (activity.conceptId) clean.conceptId = activity.conceptId.slice(0, 64);
  if (activity.canonicalId) clean.canonicalId = activity.canonicalId.slice(0, 64);
  if (typeof activity.currentIndex === 'number' && Number.isFinite(activity.currentIndex)) {
    clean.currentIndex = Math.max(0, Math.min(199, Math.round(activity.currentIndex)));
  }
  if (typeof activity.totalCount === 'number' && Number.isFinite(activity.totalCount)) {
    clean.totalCount = Math.max(0, Math.min(200, Math.round(activity.totalCount)));
  }
  return clean;
}

export async function saveLastActivity(
  uid: string | null | undefined,
  activity: Omit<LastActivityState, 'updatedAtMs'>,
): Promise<void> {
  const clean = sanitizeLastActivity(activity);
  if (isGuestUid(uid)) {
    const store = readGuestStore();
    store.progress = {
      ...store.progress,
      lastActivity: clean,
    };
    writeGuestStore(store);
    return;
  }

  const ref = doc(db, 'user_progress', uid);
  const path = `user_progress/${uid}`;
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, {
        lastActivity: clean,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        uid,
        pyqsSolved: 0,
        pyqsAttempted: 0,
        correctCount: 0,
        incorrectCount: 0,
        skippedCount: 0,
        totalStudySeconds: 0,
        currentStreak: 0,
        longestStreak: 0,
        lastStudyDate: '',
        completedConceptIds: [],
        chapterSolvedCounts: {},
        lastActivity: clean,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function getLedgerEntries(uid: string | null | undefined): Promise<QuestionLedgerEntry[]> {
  if (isGuestUid(uid)) {
    return Object.values(readGuestStore().ledger);
  }
  const path = `question_history/${uid}/ledger`;
  try {
    const q = query(collection(db, 'question_history', uid, 'ledger'), where('uid', '==', uid), limit(3500));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as QuestionLedgerEntry);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

/**
 * Atomically reserves questions in question_history/{uid}/ledger inside a Firestore transaction
 * (or localStorage ledger for Guest users) to prevent duplicate allocation across sessions.
 */
export async function reserveQuestionsAtomically(params: {
  uid: string | null | undefined;
  sessionId: string;
  mode: 'PRACTICE' | 'RAPID10' | 'MOCK';
  candidates: CanonicalQuestion[];
  targetCount: number;
}): Promise<CanonicalQuestion[]> {
  const { uid, sessionId, mode, candidates, targetCount } = params;
  const reserved: CanonicalQuestion[] = [];
  const batchLimit = Math.min(candidates.length, 40);
  const chunk = candidates.slice(0, batchLimit);

  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const now = Date.now();
    for (let i = 0; i < chunk.length && reserved.length < targetCount; i++) {
      const q = chunk[i];
      if (store.ledger[q.canonicalId]) continue;
      reserved.push(q);
      store.ledger[q.canonicalId] = {
        uid: 'guest',
        canonicalId: q.canonicalId,
        status: 'ALLOCATED',
        allocatedSessionId: sessionId,
        allocatedMode: mode,
        lastAnswer: '',
        lastOutcome: 'UNATTEMPTED',
        attemptCount: 0,
        timeSpentSec: 0,
        conceptId: q.conceptId ?? 'UNRESOLVED',
        chapterId: q.chapterId ?? 'UNRESOLVED',
        allocatedAt: now,
        updatedAt: now,
      };
    }
    writeGuestStore(store);
    return reserved;
  }

  try {
    await runTransaction(db, async (tx) => {
      const refs = chunk.map((q) => doc(db, 'question_history', uid, 'ledger', q.canonicalId));
      const snaps = await Promise.all(refs.map((ref) => tx.get(ref)));

      for (let i = 0; i < chunk.length && reserved.length < targetCount; i++) {
        const q = chunk[i];
        const snap = snaps[i];
        if (snap.exists()) {
          continue;
        }
        reserved.push(q);
        tx.set(refs[i], {
          uid,
          canonicalId: q.canonicalId,
          status: 'ALLOCATED',
          allocatedSessionId: sessionId,
          allocatedMode: mode,
          lastAnswer: '',
          lastOutcome: 'UNATTEMPTED',
          attemptCount: 0,
          timeSpentSec: 0,
          conceptId: q.conceptId ?? 'UNRESOLVED',
          chapterId: q.chapterId ?? 'UNRESOLVED',
          allocatedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `question_history/${uid}/ledger`);
  }

  return reserved;
}

/**
 * Records an actual question attempt/completion outcome and atomically updates:
 * - question_history/{uid}/ledger/{canonicalId}
 * - user_progress/{uid}
 * - daily_logs/{uid}/days/{dateKey}
 * - weakness_records/{uid}/concepts/{conceptId}
 */
export async function recordQuestionAttempt(params: {
  uid: string | null | undefined;
  question: CanonicalQuestion;
  sessionId: string;
  mode: 'PRACTICE' | 'RAPID10' | 'MOCK';
  selectedOption: string;
  outcome: 'CORRECT' | 'INCORRECT' | 'SKIPPED';
  timeSpentSec: number;
  formulaErrorSuspected?: boolean;
}): Promise<void> {
  const {
    uid,
    question,
    sessionId,
    mode,
    selectedOption,
    outcome,
    timeSpentSec,
    formulaErrorSuspected = false,
  } = params;

  const dateKey = getTodayDateKey();
  const prevDateKey = getPreviousDateKey(dateKey);
  const conceptId = question.conceptId ?? 'UNRESOLVED';
  const chapterId = question.chapterId ?? 'UNRESOLVED';
  const deltaSec = Math.max(0, Math.round(timeSpentSec));

  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const now = Date.now();
    const existingLedger = store.ledger[question.canonicalId];
    const wasAlreadyCompleted = existingLedger?.status === 'COMPLETED';
    const prevAttemptCount = existingLedger?.attemptCount ?? 0;
    const prevLedgerTime = existingLedger?.timeSpentSec ?? 0;

    store.ledger[question.canonicalId] = {
      uid: 'guest',
      canonicalId: question.canonicalId,
      status: 'COMPLETED',
      allocatedSessionId: sessionId,
      allocatedMode: mode,
      lastAnswer: selectedOption.slice(0, 16),
      lastOutcome: outcome,
      attemptCount: prevAttemptCount + 1,
      timeSpentSec: prevLedgerTime + deltaSec,
      conceptId,
      chapterId,
      allocatedAt: existingLedger?.allocatedAt ?? now,
      completedAt: now,
      updatedAt: now,
    };

    const wData = store.weaknessRecords[conceptId];
    const wAttempts = (wData?.attempts ?? 0) + 1;
    const wCorrect = (wData?.correct ?? 0) + (outcome === 'CORRECT' ? 1 : 0);
    const wIncorrect = (wData?.incorrect ?? 0) + (outcome === 'INCORRECT' ? 1 : 0);
    const wSkipped = (wData?.skipped ?? 0) + (outcome === 'SKIPPED' ? 1 : 0);
    const wTime = (wData?.totalTimeSec ?? 0) + deltaSec;
    const wFormulaErrors =
      (wData?.formulaErrors ?? 0) +
      (outcome === 'INCORRECT' && (formulaErrorSuspected || (question.relatedFormulas?.length ?? 0) > 0) ? 1 : 0);
    const wRecent = [...(wData?.recentOutcomes ?? []), outcome].slice(-20);
    const computed = computeWeaknessClassification({
      attempts: wAttempts,
      correct: wCorrect,
      incorrect: wIncorrect,
      recentOutcomes: wRecent,
    });

    store.weaknessRecords[conceptId] = {
      uid: 'guest',
      conceptId,
      chapterId,
      attempts: wAttempts,
      correct: wCorrect,
      incorrect: wIncorrect,
      skipped: wSkipped,
      totalTimeSec: wTime,
      formulaErrors: wFormulaErrors,
      recentOutcomes: wRecent,
      accuracy: computed.accuracy,
      classification: computed.classification,
      confidence: computed.confidence,
    };

    const dData = store.dailyLogs[dateKey];
    const conceptsSet = new Set(dData?.conceptsStudied ?? []);
    if (conceptId !== 'UNRESOLVED') conceptsSet.add(conceptId);
    const conceptsArr = Array.from(conceptsSet).slice(0, 100);

    store.dailyLogs[dateKey] = {
      uid: 'guest',
      dateKey,
      timezone: APP_TIMEZONE,
      questionsAttempted: (dData?.questionsAttempted ?? 0) + 1,
      questionsCompleted: (dData?.questionsCompleted ?? 0) + (wasAlreadyCompleted ? 0 : 1),
      correctAnswers: (dData?.correctAnswers ?? 0) + (outcome === 'CORRECT' ? 1 : 0),
      incorrectAnswers: (dData?.incorrectAnswers ?? 0) + (outcome === 'INCORRECT' ? 1 : 0),
      practiceDurationSec: (dData?.practiceDurationSec ?? 0) + (mode !== 'MOCK' ? deltaSec : 0),
      mockDurationSec: (dData?.mockDurationSec ?? 0) + (mode === 'MOCK' ? deltaSec : 0),
      conceptsStudied: conceptsArr,
      sessionsCount: dData?.sessionsCount ?? 1,
    };

    const pData = store.progress;
    const prevLastDate = pData.lastStudyDate ?? '';
    let nextStreak = pData.currentStreak ?? 0;
    if (prevLastDate !== dateKey) {
      nextStreak = prevLastDate === prevDateKey ? nextStreak + 1 : 1;
    }
    const nextLongest = Math.max(pData.longestStreak ?? 0, nextStreak);
    const chapterSolved = { ...(pData.chapterSolvedCounts ?? {}) };
    if (!wasAlreadyCompleted && outcome !== 'SKIPPED' && chapterId !== 'UNRESOLVED') {
      chapterSolved[chapterId] = (chapterSolved[chapterId] ?? 0) + 1;
    }
    const completedConcepts = new Set(pData.completedConceptIds ?? []);
    if (computed.classification === 'STRONG' && wAttempts >= 3 && conceptId !== 'UNRESOLVED') {
      completedConcepts.add(conceptId);
    }

    store.progress = {
      uid: 'guest',
      pyqsSolved: (pData.pyqsSolved ?? 0) + (wasAlreadyCompleted ? 0 : 1),
      pyqsAttempted: (pData.pyqsAttempted ?? 0) + 1,
      correctCount: (pData.correctCount ?? 0) + (outcome === 'CORRECT' ? 1 : 0),
      incorrectCount: (pData.incorrectCount ?? 0) + (outcome === 'INCORRECT' ? 1 : 0),
      skippedCount: (pData.skippedCount ?? 0) + (outcome === 'SKIPPED' ? 1 : 0),
      totalStudySeconds: (pData.totalStudySeconds ?? 0) + deltaSec,
      currentStreak: nextStreak,
      longestStreak: nextLongest,
      lastStudyDate: dateKey,
      completedConceptIds: Array.from(completedConcepts).slice(0, 100),
      chapterSolvedCounts: chapterSolved,
    };

    writeGuestStore(store);
    return;
  }

  const ledgerRef = doc(db, 'question_history', uid, 'ledger', question.canonicalId);
  const progressRef = doc(db, 'user_progress', uid);
  const dailyRef = doc(db, 'daily_logs', uid, 'days', dateKey);
  const weaknessRef = doc(db, 'weakness_records', uid, 'concepts', conceptId);

  try {
    await runTransaction(db, async (tx) => {
      const [ledgerSnap, progSnap, dailySnap, weakSnap] = await Promise.all([
        tx.get(ledgerRef),
        tx.get(progressRef),
        tx.get(dailyRef),
        tx.get(weaknessRef),
      ]);

      const wasAlreadyCompleted =
        ledgerSnap.exists() && (ledgerSnap.data() as QuestionLedgerEntry).status === 'COMPLETED';
      const prevAttemptCount = ledgerSnap.exists()
        ? ((ledgerSnap.data() as QuestionLedgerEntry).attemptCount ?? 0)
        : 0;
      const prevLedgerTime = ledgerSnap.exists()
        ? ((ledgerSnap.data() as QuestionLedgerEntry).timeSpentSec ?? 0)
        : 0;

      // 1. Update Ledger
      if (ledgerSnap.exists()) {
        tx.update(ledgerRef, {
          status: 'COMPLETED',
          allocatedSessionId: sessionId,
          allocatedMode: mode,
          lastAnswer: selectedOption.slice(0, 16),
          lastOutcome: outcome,
          attemptCount: prevAttemptCount + 1,
          timeSpentSec: prevLedgerTime + deltaSec,
          completedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(ledgerRef, {
          uid,
          canonicalId: question.canonicalId,
          status: 'COMPLETED',
          allocatedSessionId: sessionId,
          allocatedMode: mode,
          lastAnswer: selectedOption.slice(0, 16),
          lastOutcome: outcome,
          attemptCount: 1,
          timeSpentSec: deltaSec,
          conceptId,
          chapterId,
          allocatedAt: serverTimestamp(),
          completedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      // 2. Update Weakness Record
      const wData = weakSnap.exists() ? (weakSnap.data() as WeaknessRecord) : null;
      const wAttempts = (wData?.attempts ?? 0) + 1;
      const wCorrect = (wData?.correct ?? 0) + (outcome === 'CORRECT' ? 1 : 0);
      const wIncorrect = (wData?.incorrect ?? 0) + (outcome === 'INCORRECT' ? 1 : 0);
      const wSkipped = (wData?.skipped ?? 0) + (outcome === 'SKIPPED' ? 1 : 0);
      const wTime = (wData?.totalTimeSec ?? 0) + deltaSec;
      const wFormulaErrors =
        (wData?.formulaErrors ?? 0) +
        (outcome === 'INCORRECT' && (formulaErrorSuspected || (question.relatedFormulas?.length ?? 0) > 0) ? 1 : 0);
      const wRecent = [...(wData?.recentOutcomes ?? []), outcome].slice(-20);
      const computed = computeWeaknessClassification({
        attempts: wAttempts,
        correct: wCorrect,
        incorrect: wIncorrect,
        recentOutcomes: wRecent,
      });

      if (wData) {
        tx.update(weaknessRef, {
          chapterId,
          attempts: wAttempts,
          correct: wCorrect,
          incorrect: wIncorrect,
          skipped: wSkipped,
          totalTimeSec: wTime,
          formulaErrors: wFormulaErrors,
          recentOutcomes: wRecent,
          accuracy: computed.accuracy,
          classification: computed.classification,
          confidence: computed.confidence,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(weaknessRef, {
          uid,
          conceptId,
          chapterId,
          attempts: wAttempts,
          correct: wCorrect,
          incorrect: wIncorrect,
          skipped: wSkipped,
          totalTimeSec: wTime,
          formulaErrors: wFormulaErrors,
          recentOutcomes: wRecent,
          accuracy: computed.accuracy,
          classification: computed.classification,
          confidence: computed.confidence,
          updatedAt: serverTimestamp(),
        });
      }

      // 3. Update Daily Log
      const dData = dailySnap.exists() ? (dailySnap.data() as DailyLogEntry) : null;
      const conceptsSet = new Set(dData?.conceptsStudied ?? []);
      if (conceptId !== 'UNRESOLVED') conceptsSet.add(conceptId);
      const conceptsArr = Array.from(conceptsSet).slice(0, 100);

      if (dData) {
        tx.update(dailyRef, {
          timezone: APP_TIMEZONE,
          questionsAttempted: dData.questionsAttempted + 1,
          questionsCompleted: dData.questionsCompleted + (wasAlreadyCompleted ? 0 : 1),
          correctAnswers: dData.correctAnswers + (outcome === 'CORRECT' ? 1 : 0),
          incorrectAnswers: dData.incorrectAnswers + (outcome === 'INCORRECT' ? 1 : 0),
          practiceDurationSec: dData.practiceDurationSec + (mode !== 'MOCK' ? deltaSec : 0),
          mockDurationSec: dData.mockDurationSec + (mode === 'MOCK' ? deltaSec : 0),
          conceptsStudied: conceptsArr,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(dailyRef, {
          uid,
          dateKey,
          timezone: APP_TIMEZONE,
          questionsAttempted: 1,
          questionsCompleted: wasAlreadyCompleted ? 0 : 1,
          correctAnswers: outcome === 'CORRECT' ? 1 : 0,
          incorrectAnswers: outcome === 'INCORRECT' ? 1 : 0,
          practiceDurationSec: mode !== 'MOCK' ? deltaSec : 0,
          mockDurationSec: mode === 'MOCK' ? deltaSec : 0,
          conceptsStudied: conceptsArr,
          sessionsCount: 1,
          updatedAt: serverTimestamp(),
        });
      }

      // 4. Update User Progress
      const pData = progSnap.exists() ? (progSnap.data() as UserProgress) : null;
      const prevLastDate = pData?.lastStudyDate ?? '';
      let nextStreak = pData?.currentStreak ?? 0;
      if (prevLastDate !== dateKey) {
        nextStreak = prevLastDate === prevDateKey ? nextStreak + 1 : 1;
      }
      const nextLongest = Math.max(pData?.longestStreak ?? 0, nextStreak);
      const chapterSolved = { ...(pData?.chapterSolvedCounts ?? {}) };
      if (!wasAlreadyCompleted && outcome !== 'SKIPPED' && chapterId !== 'UNRESOLVED') {
        chapterSolved[chapterId] = (chapterSolved[chapterId] ?? 0) + 1;
      }
      const completedConcepts = new Set(pData?.completedConceptIds ?? []);
      if (computed.classification === 'STRONG' && wAttempts >= 3 && conceptId !== 'UNRESOLVED') {
        completedConcepts.add(conceptId);
      }

      const nextProgPayload = {
        pyqsSolved: (pData?.pyqsSolved ?? 0) + (wasAlreadyCompleted ? 0 : 1),
        pyqsAttempted: (pData?.pyqsAttempted ?? 0) + 1,
        correctCount: (pData?.correctCount ?? 0) + (outcome === 'CORRECT' ? 1 : 0),
        incorrectCount: (pData?.incorrectCount ?? 0) + (outcome === 'INCORRECT' ? 1 : 0),
        skippedCount: (pData?.skippedCount ?? 0) + (outcome === 'SKIPPED' ? 1 : 0),
        totalStudySeconds: (pData?.totalStudySeconds ?? 0) + deltaSec,
        currentStreak: nextStreak,
        longestStreak: nextLongest,
        lastStudyDate: dateKey,
        completedConceptIds: Array.from(completedConcepts).slice(0, 100),
        chapterSolvedCounts: chapterSolved,
        updatedAt: serverTimestamp(),
      };

      if (pData) {
        tx.update(progressRef, nextProgPayload);
      } else {
        tx.set(progressRef, { uid, ...nextProgPayload });
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `question_history/${uid}/ledger/${question.canonicalId}`);
  }
}

export async function createPracticeSessionDoc(params: {
  uid: string | null | undefined;
  sessionId: string;
  filters: Record<string, string | number | boolean>;
  questionIds: string[];
  title: string;
  chapterNames: string[];
}): Promise<void> {
  const { uid, sessionId, filters, questionIds, title, chapterNames } = params;
  const safeChapterNames = sanitizeBoundedStrings(chapterNames, 40);
  const safeQuestionIds = sanitizeBoundedStrings(questionIds, 100);
  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const now = Date.now();
    store.practiceSessions[sessionId] = {
      uid: 'guest',
      sessionId,
      filters,
      questionIds: safeQuestionIds,
      answers: {},
      outcomes: {},
      status: 'ACTIVE',
      correctCount: 0,
      incorrectCount: 0,
      durationSeconds: 0,
      createdAt: now,
    };
    store.studySessions[sessionId] = {
      uid: 'guest',
      sessionId,
      mode: 'PRACTICE',
      title: title.slice(0, 160),
      chapterNames: safeChapterNames,
      questionCount: safeQuestionIds.length,
      correctCount: 0,
      accuracy: 0,
      durationSeconds: 0,
      status: 'ACTIVE',
      createdAt: now,
    };
    writeGuestStore(store);
    return;
  }

  try {
    await setDoc(doc(db, 'practice_attempts', uid, 'sessions', sessionId), {
      uid,
      sessionId,
      filters,
      questionIds: safeQuestionIds,
      answers: {},
      outcomes: {},
      status: 'ACTIVE',
      correctCount: 0,
      incorrectCount: 0,
      durationSeconds: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'study_sessions', uid, 'items', sessionId), {
      uid,
      sessionId,
      mode: 'PRACTICE',
      title: title.slice(0, 160),
      chapterNames: safeChapterNames,
      questionCount: safeQuestionIds.length,
      correctCount: 0,
      accuracy: 0,
      durationSeconds: 0,
      status: 'ACTIVE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `practice_attempts/${uid}/sessions/${sessionId}`);
  }
}

export async function updatePracticeSessionDoc(params: {
  uid: string | null | undefined;
  sessionId: string;
  answers: Record<string, string>;
  outcomes: Record<string, 'CORRECT' | 'INCORRECT' | 'SKIPPED'>;
  currentIndex?: number;
  correctCount: number;
  incorrectCount: number;
  durationSeconds: number;
  complete?: boolean;
  totalQuestions: number;
}): Promise<void> {
  const { uid, sessionId, answers, outcomes, currentIndex, correctCount, incorrectCount, durationSeconds, complete, totalQuestions } = params;
  const safeCorrect = toNonNegInt(correctCount);
  const safeIncorrect = toNonNegInt(incorrectCount);
  const safeDuration = toNonNegInt(durationSeconds);
  const accuracy = totalQuestions > 0 ? Math.min(100, Math.round((safeCorrect / totalQuestions) * 1000) / 10) : 0;
  const clampedIndex =
    typeof currentIndex === 'number' && Number.isFinite(currentIndex)
      ? Math.max(0, Math.min(199, Math.round(currentIndex)))
      : undefined;

  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const now = Date.now();
    const existing = store.practiceSessions[sessionId];
    if (existing && existing.status === 'ACTIVE') {
      store.practiceSessions[sessionId] = {
        ...existing,
        answers,
        outcomes,
        ...(clampedIndex !== undefined ? { currentIndex: clampedIndex } : {}),
        correctCount: safeCorrect,
        incorrectCount: safeIncorrect,
        durationSeconds: safeDuration,
        status: complete ? 'COMPLETED' : 'ACTIVE',
        updatedAt: now,
        ...(complete ? { completedAt: now } : {}),
      };
    }
    const existingLog = store.studySessions[sessionId];
    if (existingLog && existingLog.status === 'ACTIVE') {
      store.studySessions[sessionId] = {
        ...existingLog,
        correctCount: safeCorrect,
        accuracy,
        durationSeconds: safeDuration,
        status: complete ? 'COMPLETED' : 'ACTIVE',
        updatedAt: now,
        ...(complete ? { completedAt: now } : {}),
      };
    }
    writeGuestStore(store);
    return;
  }

  try {
    await updateDoc(doc(db, 'practice_attempts', uid, 'sessions', sessionId), {
      answers,
      outcomes,
      ...(clampedIndex !== undefined ? { currentIndex: clampedIndex } : {}),
      correctCount: safeCorrect,
      incorrectCount: safeIncorrect,
      durationSeconds: safeDuration,
      status: complete ? 'COMPLETED' : 'ACTIVE',
      ...(complete ? { completedAt: serverTimestamp() } : {}),
      updatedAt: serverTimestamp(),
    });
    await updateDoc(doc(db, 'study_sessions', uid, 'items', sessionId), {
      correctCount: safeCorrect,
      accuracy,
      durationSeconds: safeDuration,
      status: complete ? 'COMPLETED' : 'ACTIVE',
      ...(complete ? { completedAt: serverTimestamp() } : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `practice_attempts/${uid}/sessions/${sessionId}`);
  }
}

export async function createRapid10SessionDoc(params: {
  uid: string | null | undefined;
  sessionId: string;
  chapterIds: string[];
  topicIds: string[];
  conceptIds: string[];
  questionIds: string[];
  chapterNames: string[];
}): Promise<void> {
  const { uid, sessionId, chapterIds, topicIds, conceptIds, questionIds, chapterNames } = params;
  const safeChapterIds = sanitizeBoundedStrings(chapterIds, 40);
  const safeTopicIds = sanitizeBoundedStrings(topicIds, 60);
  const safeConceptIds = sanitizeBoundedStrings(conceptIds, 80);
  const safeQuestionIds = sanitizeBoundedStrings(questionIds, 20);
  const safeChapterNames = sanitizeBoundedStrings(chapterNames, 40);

  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const now = Date.now();
    store.rapid10Sessions[sessionId] = {
      uid: 'guest',
      sessionId,
      chapterIds: safeChapterIds,
      topicIds: safeTopicIds,
      conceptIds: safeConceptIds,
      questionIds: safeQuestionIds,
      answers: {},
      outcomes: {},
      conceptBreakdown: {},
      status: 'ACTIVE',
      score: 0,
      correctCount: 0,
      incorrectCount: 0,
      accuracy: 0,
      durationSeconds: 0,
      createdAt: now,
    };
    store.studySessions[sessionId] = {
      uid: 'guest',
      sessionId,
      mode: 'RAPID10',
      title: `Rapid 10 (${safeQuestionIds.length} Questions)`,
      chapterNames: safeChapterNames,
      questionCount: safeQuestionIds.length,
      correctCount: 0,
      accuracy: 0,
      durationSeconds: 0,
      status: 'ACTIVE',
      createdAt: now,
    };
    writeGuestStore(store);
    return;
  }

  try {
    await setDoc(doc(db, 'rapid10_history', uid, 'sessions', sessionId), {
      uid,
      sessionId,
      chapterIds: safeChapterIds,
      topicIds: safeTopicIds,
      conceptIds: safeConceptIds,
      questionIds: safeQuestionIds,
      answers: {},
      outcomes: {},
      conceptBreakdown: {},
      status: 'ACTIVE',
      score: 0,
      correctCount: 0,
      incorrectCount: 0,
      accuracy: 0,
      durationSeconds: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'study_sessions', uid, 'items', sessionId), {
      uid,
      sessionId,
      mode: 'RAPID10',
      title: `Rapid 10 (${safeQuestionIds.length} Questions)`,
      chapterNames: safeChapterNames,
      questionCount: safeQuestionIds.length,
      correctCount: 0,
      accuracy: 0,
      durationSeconds: 0,
      status: 'ACTIVE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `rapid10_history/${uid}/sessions/${sessionId}`);
  }
}

export async function updateRapid10ProgressDoc(params: {
  uid: string | null | undefined;
  sessionId: string;
  answers: Record<string, string>;
  outcomes: Record<string, 'CORRECT' | 'INCORRECT' | 'SKIPPED'>;
  currentIndex: number;
  correctCount: number;
  incorrectCount: number;
  durationSeconds: number;
  totalQuestions: number;
}): Promise<void> {
  const { uid, sessionId, answers, outcomes, currentIndex, correctCount, incorrectCount, durationSeconds, totalQuestions } = params;
  const safeCorrect = toNonNegInt(correctCount);
  const safeIncorrect = toNonNegInt(incorrectCount);
  const safeDuration = toNonNegInt(durationSeconds);
  const accuracy = totalQuestions > 0 ? Math.min(100, Math.round((safeCorrect / totalQuestions) * 1000) / 10) : 0;
  const clampedIndex = toNonNegInt(currentIndex, 49);

  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const now = Date.now();
    const existing = store.rapid10Sessions[sessionId];
    if (existing && existing.status === 'ACTIVE') {
      store.rapid10Sessions[sessionId] = {
        ...existing,
        answers,
        outcomes,
        currentIndex: clampedIndex,
        score: safeCorrect,
        correctCount: safeCorrect,
        incorrectCount: safeIncorrect,
        accuracy,
        durationSeconds: safeDuration,
        updatedAt: now,
      };
    }
    const existingLog = store.studySessions[sessionId];
    if (existingLog && existingLog.status === 'ACTIVE') {
      store.studySessions[sessionId] = {
        ...existingLog,
        correctCount: safeCorrect,
        accuracy,
        durationSeconds: safeDuration,
        updatedAt: now,
      };
    }
    writeGuestStore(store);
    return;
  }

  try {
    await updateDoc(doc(db, 'rapid10_history', uid, 'sessions', sessionId), {
      answers,
      outcomes,
      currentIndex: clampedIndex,
      score: safeCorrect,
      correctCount: safeCorrect,
      incorrectCount: safeIncorrect,
      accuracy,
      durationSeconds: safeDuration,
      updatedAt: serverTimestamp(),
    });
    await updateDoc(doc(db, 'study_sessions', uid, 'items', sessionId), {
      correctCount: safeCorrect,
      accuracy,
      durationSeconds: safeDuration,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `rapid10_history/${uid}/sessions/${sessionId}`);
  }
}

export async function completeRapid10SessionDoc(params: {
  uid: string | null | undefined;
  sessionId: string;
  answers: Record<string, string>;
  outcomes: Record<string, 'CORRECT' | 'INCORRECT' | 'SKIPPED'>;
  conceptBreakdown: Record<string, { correct: number; total: number }>;
  correctCount: number;
  incorrectCount: number;
  durationSeconds: number;
  totalQuestions: number;
}): Promise<void> {
  const { uid, sessionId, answers, outcomes, conceptBreakdown, correctCount, incorrectCount, durationSeconds, totalQuestions } = params;
  const safeCorrect = toNonNegInt(correctCount);
  const safeIncorrect = toNonNegInt(incorrectCount);
  const safeDuration = toNonNegInt(durationSeconds);
  const accuracy = totalQuestions > 0 ? Math.min(100, Math.round((safeCorrect / totalQuestions) * 1000) / 10) : 0;

  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const now = Date.now();
    const existing = store.rapid10Sessions[sessionId];
    if (existing) {
      store.rapid10Sessions[sessionId] = {
        ...existing,
        answers,
        outcomes,
        conceptBreakdown,
        status: 'COMPLETED',
        score: safeCorrect,
        correctCount: safeCorrect,
        incorrectCount: safeIncorrect,
        accuracy,
        durationSeconds: safeDuration,
        completedAt: now,
      };
    }
    const existingLog = store.studySessions[sessionId];
    if (existingLog) {
      store.studySessions[sessionId] = {
        ...existingLog,
        correctCount: safeCorrect,
        accuracy,
        durationSeconds: safeDuration,
        status: 'COMPLETED',
        completedAt: now,
      };
    }
    writeGuestStore(store);
    return;
  }

  try {
    await updateDoc(doc(db, 'rapid10_history', uid, 'sessions', sessionId), {
      answers,
      outcomes,
      conceptBreakdown,
      status: 'COMPLETED',
      score: safeCorrect,
      correctCount: safeCorrect,
      incorrectCount: safeIncorrect,
      accuracy,
      durationSeconds: safeDuration,
      completedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await updateDoc(doc(db, 'study_sessions', uid, 'items', sessionId), {
      correctCount: safeCorrect,
      accuracy,
      durationSeconds: safeDuration,
      status: 'COMPLETED',
      completedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `rapid10_history/${uid}/sessions/${sessionId}`);
  }
}

export async function createMockAttemptDoc(params: {
  uid: string | null | undefined;
  mockId: string;
  examName: ExamFamily;
  targetCycle: string;
  tier: string;
  label: string;
  compositionSummary: string;
  questionIds: string[];
  timeLimitSeconds: number;
  chapterNames: string[];
}): Promise<void> {
  const { uid, mockId, examName, targetCycle, tier, label, compositionSummary, questionIds, timeLimitSeconds, chapterNames } = params;
  const safeQuestionIds = sanitizeBoundedStrings(questionIds, 120);
  const safeChapterNames = sanitizeBoundedStrings(chapterNames, 40);
  const safeTimeLimit = Math.min(14400, Math.max(60, toNonNegInt(timeLimitSeconds, 14400)));
  const initialStatuses: MockAttempt['questionStatuses'] = {};
  safeQuestionIds.forEach((qid, idx) => {
    initialStatuses[qid] = idx === 0 ? 'not_answered' : 'not_visited';
  });

  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const now = Date.now();
    store.mockAttempts[mockId] = {
      uid: 'guest',
      mockId,
      examName,
      targetCycle: targetCycle.slice(0, 32) || '2026-27',
      tier: tier.slice(0, 32) || 'Tier I',
      label: label.slice(0, 120),
      compositionSummary: compositionSummary.slice(0, 400),
      questionIds: safeQuestionIds,
      responses: {},
      questionStatuses: initialStatuses,
      markedForReview: [],
      timeLimitSeconds: safeTimeLimit,
      remainingSeconds: safeTimeLimit,
      currentIndex: 0,
      status: 'IN_PROGRESS',
      score: 0,
      correctCount: 0,
      incorrectCount: 0,
      unattemptedCount: safeQuestionIds.length,
      accuracy: 0,
      createdAt: now,
    };
    store.studySessions[mockId] = {
      uid: 'guest',
      sessionId: mockId,
      mode: 'MOCK',
      title: label.slice(0, 160),
      chapterNames: safeChapterNames,
      questionCount: safeQuestionIds.length,
      correctCount: 0,
      accuracy: 0,
      durationSeconds: 0,
      status: 'ACTIVE',
      createdAt: now,
    };
    writeGuestStore(store);
    return;
  }

  try {
    await setDoc(doc(db, 'mock_attempts', uid, 'tests', mockId), {
      uid,
      mockId,
      examName,
      targetCycle: targetCycle.slice(0, 32) || '2026-27',
      tier: tier.slice(0, 32) || 'Tier I',
      label: label.slice(0, 120),
      compositionSummary: compositionSummary.slice(0, 400),
      questionIds: safeQuestionIds,
      responses: {},
      questionStatuses: initialStatuses,
      markedForReview: [],
      timeLimitSeconds: safeTimeLimit,
      remainingSeconds: safeTimeLimit,
      currentIndex: 0,
      status: 'IN_PROGRESS',
      score: 0,
      correctCount: 0,
      incorrectCount: 0,
      unattemptedCount: safeQuestionIds.length,
      accuracy: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'study_sessions', uid, 'items', mockId), {
      uid,
      sessionId: mockId,
      mode: 'MOCK',
      title: label.slice(0, 160),
      chapterNames: safeChapterNames,
      questionCount: safeQuestionIds.length,
      correctCount: 0,
      accuracy: 0,
      durationSeconds: 0,
      status: 'ACTIVE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `mock_attempts/${uid}/tests/${mockId}`);
  }
}

export async function autosaveMockAttemptDoc(params: {
  uid: string | null | undefined;
  mockId: string;
  responses: Record<string, string>;
  questionStatuses: MockAttempt['questionStatuses'];
  markedForReview: string[];
  remainingSeconds: number;
  currentIndex: number;
}): Promise<void> {
  const { uid, mockId, responses, questionStatuses, markedForReview, remainingSeconds, currentIndex } = params;
  const safeRemaining = toNonNegInt(remainingSeconds, 14400);
  const safeIndex = toNonNegInt(currentIndex, 119);
  const safeMarked = sanitizeBoundedStrings(markedForReview, 120);

  if (isGuestUid(uid)) {
    const store = readGuestStore();
    const existing = store.mockAttempts[mockId];
    if (existing && existing.status === 'IN_PROGRESS') {
      store.mockAttempts[mockId] = {
        ...existing,
        responses,
        questionStatuses,
        markedForReview: safeMarked,
        remainingSeconds: safeRemaining,
        currentIndex: safeIndex,
      };
      writeGuestStore(store);
    }
    return;
  }

  try {
    await updateDoc(doc(db, 'mock_attempts', uid, 'tests', mockId), {
      responses,
      questionStatuses,
      markedForReview: safeMarked,
      remainingSeconds: safeRemaining,
      currentIndex: safeIndex,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `mock_attempts/${uid}/tests/${mockId}`);
  }
}

export async function submitMockAttemptDoc(params: {
  uid: string | null | undefined;
  mockId: string;
  questions: CanonicalQuestion[];
  responses: Record<string, string>;
  questionStatuses: MockAttempt['questionStatuses'];
  markedForReview: string[];
  remainingSeconds: number;
  timeLimitSeconds: number;
  currentIndex: number;
}): Promise<{
  score: number;
  correctCount: number;
  incorrectCount: number;
  unattemptedCount: number;
  accuracy: number;
}> {
  const { uid, mockId, questions, responses, questionStatuses, markedForReview, remainingSeconds, timeLimitSeconds, currentIndex } = params;
  const safeRemaining = toNonNegInt(remainingSeconds, 14400);
  const safeTimeLimit = Math.max(60, toNonNegInt(timeLimitSeconds, 14400));
  const safeIndex = toNonNegInt(currentIndex, 119);
  const safeMarked = sanitizeBoundedStrings(markedForReview, 120);
  const perQuestionTime = Math.max(
    10,
    Math.round((safeTimeLimit - safeRemaining) / Math.max(1, questions.length)),
  );

  let correctCount = 0;
  let incorrectCount = 0;
  let unattemptedCount = 0;

  const evaluated = questions.map((q) => {
    const ans = responses[q.canonicalId];
    if (!ans) {
      unattemptedCount += 1;
      return {
        q,
        selectedOption: '',
        outcome: 'SKIPPED' as const,
        timeSpentSec: 5,
      };
    }
    if (isVerifiedAnswerStatus(q.answerStatus) && q.correctAnswer && ans === q.correctAnswer) {
      correctCount += 1;
      return {
        q,
        selectedOption: ans,
        outcome: 'CORRECT' as const,
        timeSpentSec: perQuestionTime,
      };
    }
    incorrectCount += 1;
    return {
      q,
      selectedOption: ans,
      outcome: 'INCORRECT' as const,
      timeSpentSec: perQuestionTime,
    };
  });

  // SSC standard marking: +2 for correct, -0.5 for incorrect
  const score = Math.round((correctCount * 2 - incorrectCount * 0.5) * 100) / 100;
  const attempted = correctCount + incorrectCount;
  const accuracy = attempted > 0 ? Math.min(100, Math.round((correctCount / attempted) * 1000) / 10) : 0;
  const elapsed = Math.max(0, safeTimeLimit - safeRemaining);

  if (isGuestUid(uid)) {
    for (const item of evaluated) {
      await recordQuestionAttempt({
        uid,
        question: item.q,
        sessionId: mockId,
        mode: 'MOCK',
        selectedOption: item.selectedOption,
        outcome: item.outcome,
        timeSpentSec: item.timeSpentSec,
      });
    }
    const store = readGuestStore();
    const now = Date.now();
    const existing = store.mockAttempts[mockId];
    if (existing) {
      store.mockAttempts[mockId] = {
        ...existing,
        responses,
        questionStatuses,
        markedForReview: safeMarked,
        remainingSeconds: safeRemaining,
        currentIndex: safeIndex,
        status: 'SUBMITTED',
        score,
        correctCount,
        incorrectCount,
        unattemptedCount,
        accuracy,
        submittedAt: now,
      };
    }
    const existingLog = store.studySessions[mockId];
    if (existingLog) {
      store.studySessions[mockId] = {
        ...existingLog,
        correctCount,
        accuracy,
        durationSeconds: elapsed,
        status: 'COMPLETED',
        completedAt: now,
      };
    }
    writeGuestStore(store);
    return { score, correctCount, incorrectCount, unattemptedCount, accuracy };
  }

  const dateKey = getTodayDateKey();
  const prevDateKey = getPreviousDateKey(dateKey);
  const mockRef = doc(db, 'mock_attempts', uid, 'tests', mockId);
  const studyRef = doc(db, 'study_sessions', uid, 'items', mockId);
  const progressRef = doc(db, 'user_progress', uid);
  const dailyRef = doc(db, 'daily_logs', uid, 'days', dateKey);

  try {
    const uniqueConceptIds = Array.from(
      new Set(evaluated.map((item) => toValidDocId(item.q.conceptId, 'UNRESOLVED'))),
    );
    const resultSummary = await runTransaction(db, async (tx) => {
      const ledgerRefs = evaluated.map((item) =>
        doc(db, 'question_history', uid, 'ledger', toValidDocId(item.q.canonicalId, item.q.canonicalId)),
      );
      const weaknessRefs = uniqueConceptIds.map((cid) =>
        doc(db, 'weakness_records', uid, 'concepts', cid),
      );

      const [mockSnap, studySnap, progSnap, dailySnap, ...restSnaps] = await Promise.all([
        tx.get(mockRef),
        tx.get(studyRef),
        tx.get(progressRef),
        tx.get(dailyRef),
        ...ledgerRefs.map((r) => tx.get(r)),
        ...weaknessRefs.map((r) => tx.get(r)),
      ]);

      if (mockSnap.exists() && (mockSnap.data() as MockAttempt).status === 'SUBMITTED') {
        const existingMock = mockSnap.data() as MockAttempt;
        return {
          score: existingMock.score,
          correctCount: existingMock.correctCount,
          incorrectCount: existingMock.incorrectCount,
          unattemptedCount: existingMock.unattemptedCount,
          accuracy: existingMock.accuracy,
        };
      }

      const ledgerSnaps = restSnaps.slice(0, ledgerRefs.length);
      const weaknessSnaps = restSnaps.slice(ledgerRefs.length);

      // Accumulate weakness stats per unique conceptId before writing once per concept
      const conceptAccMap = new Map<
        string,
        {
          exists: boolean;
          chapterId: string;
          attempts: number;
          correct: number;
          incorrect: number;
          skipped: number;
          totalTimeSec: number;
          formulaErrors: number;
          recentOutcomes: string[];
        }
      >();

      uniqueConceptIds.forEach((cid, i) => {
        const snap = weaknessSnaps[i];
        const existingW = snap.exists() ? (snap.data() as WeaknessRecord) : null;
        conceptAccMap.set(cid, {
          exists: Boolean(existingW),
          chapterId: (existingW?.chapterId ?? 'UNRESOLVED').slice(0, 64),
          attempts: existingW?.attempts ?? 0,
          correct: existingW?.correct ?? 0,
          incorrect: existingW?.incorrect ?? 0,
          skipped: existingW?.skipped ?? 0,
          totalTimeSec: existingW?.totalTimeSec ?? 0,
          formulaErrors: existingW?.formulaErrors ?? 0,
          recentOutcomes: [...(existingW?.recentOutcomes ?? [])],
        });
      });

      const dData = dailySnap.exists() ? (dailySnap.data() as DailyLogEntry) : null;
      const dailyConcepts = new Set(dData?.conceptsStudied ?? []);
      let newlyCompletedCount = 0;
      let totalDeltaSec = 0;

      const pData = progSnap.exists() ? (progSnap.data() as UserProgress) : null;
      const chapterSolved = { ...(pData?.chapterSolvedCounts ?? {}) };
      const completedConcepts = new Set(pData?.completedConceptIds ?? []);

      // 1. Apply each question to ledger & aggregate counters
      evaluated.forEach((item, idx) => {
        const lSnap = ledgerSnaps[idx];
        const lRef = ledgerRefs[idx];
        const existingL = lSnap.exists() ? (lSnap.data() as QuestionLedgerEntry) : null;
        const wasAlreadyCompleted = existingL?.status === 'COMPLETED';
        const cid = toValidDocId(item.q.conceptId, 'UNRESOLVED');
        const chId = (item.q.chapterId ?? 'UNRESOLVED').slice(0, 64);

        if (!wasAlreadyCompleted) {
          newlyCompletedCount += 1;
          if (item.outcome !== 'SKIPPED' && chId !== 'UNRESOLVED') {
            chapterSolved[chId] = (chapterSolved[chId] ?? 0) + 1;
          }
        }
        totalDeltaSec += item.timeSpentSec;
        if (cid !== 'UNRESOLVED') dailyConcepts.add(cid);

        if (existingL) {
          tx.update(lRef, {
            status: 'COMPLETED',
            allocatedSessionId: mockId,
            allocatedMode: 'MOCK',
            lastAnswer: item.selectedOption.slice(0, 16),
            lastOutcome: item.outcome,
            attemptCount: (existingL.attemptCount ?? 0) + 1,
            timeSpentSec: (existingL.timeSpentSec ?? 0) + item.timeSpentSec,
            completedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          tx.set(lRef, {
            uid,
            canonicalId: toValidDocId(item.q.canonicalId, item.q.canonicalId),
            status: 'COMPLETED',
            allocatedSessionId: mockId,
            allocatedMode: 'MOCK',
            lastAnswer: item.selectedOption.slice(0, 16),
            lastOutcome: item.outcome,
            attemptCount: 1,
            timeSpentSec: item.timeSpentSec,
            conceptId: cid,
            chapterId: chId,
            allocatedAt: serverTimestamp(),
            completedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        const acc = conceptAccMap.get(cid);
        if (acc) {
          if (chId !== 'UNRESOLVED') acc.chapterId = chId;
          acc.attempts += 1;
          if (item.outcome === 'CORRECT') acc.correct += 1;
          else if (item.outcome === 'INCORRECT') acc.incorrect += 1;
          else acc.skipped += 1;
          acc.totalTimeSec += item.timeSpentSec;
          if (item.outcome === 'INCORRECT' && (item.q.relatedFormulas?.length ?? 0) > 0) {
            acc.formulaErrors += 1;
          }
          acc.recentOutcomes = [...acc.recentOutcomes, item.outcome].slice(-20);
        }
      });

      // 2. Write aggregated weakness records
      uniqueConceptIds.forEach((cid, i) => {
        const acc = conceptAccMap.get(cid)!;
        const computed = computeWeaknessClassification({
          attempts: acc.attempts,
          correct: acc.correct,
          incorrect: acc.incorrect,
          recentOutcomes: acc.recentOutcomes,
        });
        if (computed.classification === 'STRONG' && acc.attempts >= 3 && cid !== 'UNRESOLVED') {
          completedConcepts.add(cid);
        }
        const wRef = weaknessRefs[i];
        if (acc.exists) {
          tx.update(wRef, {
            chapterId: acc.chapterId,
            attempts: acc.attempts,
            correct: acc.correct,
            incorrect: acc.incorrect,
            skipped: acc.skipped,
            totalTimeSec: acc.totalTimeSec,
            formulaErrors: acc.formulaErrors,
            recentOutcomes: acc.recentOutcomes,
            accuracy: computed.accuracy,
            classification: computed.classification,
            confidence: computed.confidence,
            updatedAt: serverTimestamp(),
          });
        } else {
          tx.set(wRef, {
            uid,
            conceptId: cid,
            chapterId: acc.chapterId,
            attempts: acc.attempts,
            correct: acc.correct,
            incorrect: acc.incorrect,
            skipped: acc.skipped,
            totalTimeSec: acc.totalTimeSec,
            formulaErrors: acc.formulaErrors,
            recentOutcomes: acc.recentOutcomes,
            accuracy: computed.accuracy,
            classification: computed.classification,
            confidence: computed.confidence,
            updatedAt: serverTimestamp(),
          });
        }
      });

      // 3. Write daily log
      const conceptsArr = Array.from(dailyConcepts).slice(0, 100);
      if (dData) {
        tx.update(dailyRef, {
          timezone: APP_TIMEZONE,
          questionsAttempted: dData.questionsAttempted + evaluated.length,
          questionsCompleted: dData.questionsCompleted + newlyCompletedCount,
          correctAnswers: dData.correctAnswers + correctCount,
          incorrectAnswers: dData.incorrectAnswers + incorrectCount,
          mockDurationSec: dData.mockDurationSec + totalDeltaSec,
          conceptsStudied: conceptsArr,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(dailyRef, {
          uid,
          dateKey,
          timezone: APP_TIMEZONE,
          questionsAttempted: evaluated.length,
          questionsCompleted: newlyCompletedCount,
          correctAnswers: correctCount,
          incorrectAnswers: incorrectCount,
          practiceDurationSec: 0,
          mockDurationSec: totalDeltaSec,
          conceptsStudied: conceptsArr,
          sessionsCount: 1,
          updatedAt: serverTimestamp(),
        });
      }

      // 4. Write user progress
      const prevLastDate = pData?.lastStudyDate ?? '';
      let nextStreak = pData?.currentStreak ?? 0;
      if (prevLastDate !== dateKey) {
        nextStreak = prevLastDate === prevDateKey ? nextStreak + 1 : 1;
      }
      const nextLongest = Math.max(pData?.longestStreak ?? 0, nextStreak);
      const nextProgPayload = {
        pyqsSolved: (pData?.pyqsSolved ?? 0) + newlyCompletedCount,
        pyqsAttempted: (pData?.pyqsAttempted ?? 0) + evaluated.length,
        correctCount: (pData?.correctCount ?? 0) + correctCount,
        incorrectCount: (pData?.incorrectCount ?? 0) + incorrectCount,
        skippedCount: (pData?.skippedCount ?? 0) + unattemptedCount,
        totalStudySeconds: (pData?.totalStudySeconds ?? 0) + totalDeltaSec,
        currentStreak: nextStreak,
        longestStreak: nextLongest,
        lastStudyDate: dateKey,
        completedConceptIds: Array.from(completedConcepts).slice(0, 100),
        chapterSolvedCounts: chapterSolved,
        updatedAt: serverTimestamp(),
      };
      if (pData) {
        tx.update(progressRef, nextProgPayload);
      } else {
        tx.set(progressRef, { uid, ...nextProgPayload });
      }

      // 5. Finalize mock attempt & study session log
      if (!mockSnap.exists()) {
        throw new Error('Mock test record could not be found.');
      }
      tx.update(mockRef, {
        responses,
        questionStatuses,
        markedForReview: safeMarked,
        remainingSeconds: safeRemaining,
        currentIndex: safeIndex,
        status: 'SUBMITTED',
        score,
        correctCount,
        incorrectCount,
        unattemptedCount,
        accuracy,
        submittedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      if (studySnap.exists()) {
        tx.update(studyRef, {
          correctCount,
          accuracy,
          durationSeconds: elapsed,
          status: 'COMPLETED',
          completedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      return { score, correctCount, incorrectCount, unattemptedCount, accuracy };
    });

    return resultSummary;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `mock_attempts/${uid}/tests/${mockId}`);
  }
}

export async function listStudySessions(uid: string | null | undefined, maxRows = 15): Promise<StudySessionLog[]> {
  if (isGuestUid(uid)) {
    return Object.values(readGuestStore().studySessions)
      .sort((a, b) => toSortMillis(b.createdAt) - toSortMillis(a.createdAt))
      .slice(0, maxRows);
  }
  const path = `study_sessions/${uid}/items`;
  try {
    const q = query(
      collection(db, 'study_sessions', uid, 'items'),
      where('uid', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(maxRows),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as StudySessionLog);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function listMockAttempts(uid: string | null | undefined, maxRows = 15): Promise<MockAttempt[]> {
  if (isGuestUid(uid)) {
    return Object.values(readGuestStore().mockAttempts)
      .sort((a, b) => toSortMillis(b.createdAt) - toSortMillis(a.createdAt))
      .slice(0, maxRows);
  }
  const path = `mock_attempts/${uid}/tests`;
  try {
    const q = query(
      collection(db, 'mock_attempts', uid, 'tests'),
      where('uid', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(maxRows),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as MockAttempt);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function listRapid10History(uid: string | null | undefined, maxRows = 15): Promise<Rapid10Session[]> {
  if (isGuestUid(uid)) {
    return Object.values(readGuestStore().rapid10Sessions)
      .sort((a, b) => toSortMillis(b.createdAt) - toSortMillis(a.createdAt))
      .slice(0, maxRows);
  }
  const path = `rapid10_history/${uid}/sessions`;
  try {
    const q = query(
      collection(db, 'rapid10_history', uid, 'sessions'),
      where('uid', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(maxRows),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as Rapid10Session);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function listPracticeHistory(uid: string | null | undefined, maxRows = 15): Promise<PracticeSession[]> {
  if (isGuestUid(uid)) {
    return Object.values(readGuestStore().practiceSessions)
      .sort((a, b) => toSortMillis(b.createdAt) - toSortMillis(a.createdAt))
      .slice(0, maxRows);
  }
  const path = `practice_attempts/${uid}/sessions`;
  try {
    const q = query(
      collection(db, 'practice_attempts', uid, 'sessions'),
      where('uid', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(maxRows),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as PracticeSession);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function listDailyLogs(uid: string | null | undefined, maxRows = 60): Promise<DailyLogEntry[]> {
  if (isGuestUid(uid)) {
    return Object.values(readGuestStore().dailyLogs)
      .sort((a, b) => b.dateKey.localeCompare(a.dateKey))
      .slice(0, maxRows);
  }
  const path = `daily_logs/${uid}/days`;
  try {
    const q = query(
      collection(db, 'daily_logs', uid, 'days'),
      where('uid', '==', uid),
      orderBy('dateKey', 'desc'),
      limit(maxRows),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as DailyLogEntry);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function listWeaknessRecords(uid: string | null | undefined): Promise<WeaknessRecord[]> {
  if (isGuestUid(uid)) {
    return Object.values(readGuestStore().weaknessRecords).slice(0, 100);
  }
  const path = `weakness_records/${uid}/concepts`;
  try {
    const q = query(
      collection(db, 'weakness_records', uid, 'concepts'),
      where('uid', '==', uid),
      limit(100),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as WeaknessRecord);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function listBookmarks(uid: string | null | undefined): Promise<BookmarkEntry[]> {
  if (isGuestUid(uid)) {
    return Object.values(readGuestStore().bookmarks)
      .sort((a, b) => toSortMillis(b.createdAt) - toSortMillis(a.createdAt))
      .slice(0, 200);
  }
  const path = `bookmarks/${uid}/items`;
  try {
    const q = query(
      collection(db, 'bookmarks', uid, 'items'),
      where('uid', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(200),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as BookmarkEntry);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function toggleBookmarkItem(
  uid: string | null | undefined,
  question: CanonicalQuestion,
  currentlyBookmarked: boolean,
): Promise<boolean> {
  if (isGuestUid(uid)) {
    const store = readGuestStore();
    if (currentlyBookmarked) {
      delete store.bookmarks[question.canonicalId];
      writeGuestStore(store);
      return false;
    }
    store.bookmarks[question.canonicalId] = {
      uid: 'guest',
      canonicalId: question.canonicalId,
      chapterId: question.chapterId ?? 'UNRESOLVED',
      conceptId: question.conceptId ?? 'UNRESOLVED',
      examName: question.examMetadata.examName.slice(0, 64),
      note: '',
      createdAt: Date.now(),
    };
    writeGuestStore(store);
    return true;
  }

  const ref = doc(db, 'bookmarks', uid, 'items', question.canonicalId);
  const path = `bookmarks/${uid}/items/${question.canonicalId}`;
  try {
    if (currentlyBookmarked) {
      await deleteDoc(ref);
      return false;
    }
    await setDoc(ref, {
      uid,
      canonicalId: question.canonicalId,
      chapterId: question.chapterId ?? 'UNRESOLVED',
      conceptId: question.conceptId ?? 'UNRESOLVED',
      examName: question.examMetadata.examName.slice(0, 64),
      note: '',
      createdAt: serverTimestamp(),
    });
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function listContentReviews(): Promise<ContentReviewOverride[]> {
  const path = 'content_reviews';
  try {
    const snap = await getDocs(query(collection(db, 'content_reviews'), limit(500)));
    return snap.docs.map((d) => d.data() as ContentReviewOverride);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveContentReview(params: {
  canonicalId: string;
  reviewDecision: ContentReviewOverride['reviewDecision'];
  reviewedByUid: string;
  reviewedByEmail: string;
  notes: string;
}): Promise<void> {
  const path = `content_reviews/${params.canonicalId}`;
  try {
    await setDoc(doc(db, 'content_reviews', params.canonicalId), {
      canonicalId: params.canonicalId,
      reviewDecision: params.reviewDecision,
      reviewedByUid: params.reviewedByUid,
      reviewedByEmail: params.reviewedByEmail,
      notes: params.notes.slice(0, 2000),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export interface ResumeCandidates {
  activeMock: MockAttempt | null;
  activePractice: PracticeSession | null;
  activeRapid10: Rapid10Session | null;
  lastActivity: LastActivityState | null;
}

export async function getResumeCandidates(uid: string | null | undefined): Promise<ResumeCandidates> {
  const [progress, mocks, practices, rapid10s] = await Promise.all([
    getUserProgress(uid),
    listMockAttempts(uid, 5),
    listPracticeHistory(uid, 5),
    listRapid10History(uid, 5),
  ]);

  return {
    activeMock: mocks.find((m) => m.status === 'IN_PROGRESS') ?? null,
    activePractice: practices.find((p) => p.status === 'ACTIVE') ?? null,
    activeRapid10: rapid10s.find((r) => r.status === 'ACTIVE') ?? null,
    lastActivity: progress?.lastActivity ?? null,
  };
}

