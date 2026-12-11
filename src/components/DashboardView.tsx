import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BookMarked,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Clock,
  FileSearch,
  FileSpreadsheet,
  Flame,
  Play,
  Target,
  TrendingDown,
  Zap,
} from 'lucide-react';
import { exportStudyReportExcel } from '../services/excelExportService';
import { useAuth } from '../context/AuthContext';
import {
  getResumeCandidates,
  listDailyLogs,
  listStudySessions,
  listWeaknessRecords,
  type ResumeCandidates,
} from '../services/studentDataService';
import type {
  ChapterItem,
  ConceptItem,
  DailyLogEntry,
  ExamFamily,
  MockAttempt,
  NavTab,
  PracticeSession,
  Rapid10Session,
  StudySessionLog,
  TaxonomyFacets,
  UserProgress,
  WeaknessRecord,
} from '../types/content';
import clayPractice from '../assets/images/clay_practice_abacus_1796970648325.jpg';
import clayMock from '../assets/images/clay_mock_timer_1796970648277.jpg';
import clayAnalytics from '../assets/images/clay_analytics_prism_1796970649829.jpg';

interface DashboardViewProps {
  chapters: ChapterItem[];
  concepts: ConceptItem[];
  facets: TaxonomyFacets;
  progress: UserProgress | null;
  onStartPracticeConcepts: (conceptIds: string[]) => void;
  onOpenConceptNotes: (chapterId: string, conceptId: string) => void;
  onResumeMock: (attempt: MockAttempt) => void;
  onResumePractice: (session: PracticeSession) => void;
  onResumeRapid10: (session: Rapid10Session) => void;
  onResumePyq: (canonicalId: string) => void;
  onNavigate: (tab: Exclude<NavTab, 'dashboard' | 'admin'>) => void;
}

export function formatDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return '0m';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function getModeLabel(mode: string): string {
  if (mode === 'PRACTICE') return 'Practice';
  if (mode === 'RAPID10') return 'Rapid 10';
  if (mode === 'MOCK') return 'Mock Test';
  return mode;
}

function getStatusLabel(status: string): string {
  if (status === 'COMPLETED' || status === 'SUBMITTED') return 'Completed';
  if (status === 'ACTIVE' || status === 'IN_PROGRESS') return 'In Progress';
  return status;
}

function getWeakLabel(cls: string): string {
  if (cls === 'WEAK') return 'Weak';
  if (cls === 'IMPROVING') return 'Improving';
  if (cls === 'STRONG') return 'Strong';
  return 'Insufficient Data';
}

export function DashboardView({
  chapters,
  concepts,
  facets,
  progress,
  onStartPracticeConcepts,
  onOpenConceptNotes,
  onResumeMock,
  onResumePractice,
  onResumeRapid10,
  onResumePyq,
  onNavigate,
}: DashboardViewProps) {
  const { user, profile, targetExam, targetCycle, updateTargetPreferences } = useAuth();
  const [recentSessions, setRecentSessions] = useState<StudySessionLog[]>([]);
  const [weaknessRecords, setWeaknessRecords] = useState<WeaknessRecord[]>([]);
  const [dailyLogs, setDailyLogs] = useState<DailyLogEntry[]>([]);
  const [resumeData, setResumeData] = useState<ResumeCandidates | null>(null);
  const [expandedChapterId, setExpandedChapterId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingTarget, setSavingTarget] = useState(false);

  const activeUid = user?.uid ?? null;

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([
      listStudySessions(activeUid, 8),
      listWeaknessRecords(activeUid),
      listDailyLogs(activeUid, 7),
      getResumeCandidates(activeUid),
    ])
      .then(([sessions, weaknesses, logs, resume]) => {
        if (!active) return;
        setRecentSessions(sessions);
        setWeaknessRecords(weaknesses);
        setDailyLogs(logs);
        setResumeData(resume);
      })
      .catch((err) => console.error('Dashboard load error:', err))
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeUid, progress?.pyqsAttempted, progress?.lastActivity?.updatedAtMs]);

  const conceptMap = useMemo(() => new Map(concepts.map((c) => [c.conceptId, c])), [concepts]);
  const chapterMap = useMemo(() => new Map(chapters.map((c) => [c.chapterId, c])), [chapters]);
  const conceptsByChapter = useMemo(() => {
    const map = new Map<string, ConceptItem[]>();
    for (const c of concepts) {
      const list = map.get(c.chapterId) ?? [];
      list.push(c);
      map.set(c.chapterId, list);
    }
    return map;
  }, [concepts]);

  const gradedTotal = (progress?.correctCount ?? 0) + (progress?.incorrectCount ?? 0);
  const accuracy =
    gradedTotal > 0 ? Math.round(((progress?.correctCount ?? 0) / gradedTotal) * 1000) / 10 : 0;

  const weakConcepts = useMemo(
    () =>
      weaknessRecords
        .filter((w) => w.classification === 'WEAK')
        .sort((a, b) => a.accuracy - b.accuracy),
    [weaknessRecords],
  );

  const recommendedConcepts = useMemo(
    () =>
      weaknessRecords
        .filter((w) => w.classification === 'WEAK' || w.classification === 'IMPROVING')
        .sort((a, b) => a.accuracy - b.accuracy)
        .slice(0, 5),
    [weaknessRecords],
  );

  const overallReadyProgress =
    facets.counts.readyQuestions > 0
      ? Math.round(((progress?.pyqsSolved ?? 0) / facets.counts.readyQuestions) * 1000) / 10
      : 0;

  const handleTargetChange = async (nextExam: ExamFamily) => {
    setSavingTarget(true);
    try {
      await updateTargetPreferences(nextExam, targetCycle || '2026-27');
    } finally {
      setSavingTarget(false);
    }
  };

  const hasResumeSection = Boolean(
    resumeData &&
      (resumeData.activeMock ||
        resumeData.activePractice ||
        resumeData.activeRapid10 ||
        resumeData.lastActivity?.type === 'CONCEPT' ||
        resumeData.lastActivity?.type === 'PYQ'),
  );

  return (
    <div className="space-y-6 sm:space-y-7">
      {/* Minimalist Hero Header */}
      <div className="clay-card p-5 sm:p-8 flex flex-wrap items-center justify-between gap-4 sm:gap-5">
        <div className="space-y-1.5">
          <h1 className="text-xl sm:text-2xl font-extrabold text-[var(--text-primary)]">
            Welcome, {profile?.displayName ?? 'Aspirant'}
          </h1>
          <p className="text-xs sm:text-sm text-[var(--text-muted)]">
            {facets.counts.readyQuestions.toLocaleString()} Verified PYQs · {chapters.length} Chapters · {concepts.length} Concepts · 2022–2026
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 w-full sm:w-auto">
          <select
            value={targetExam}
            disabled={savingTarget}
            onChange={(e) => void handleTargetChange(e.target.value as ExamFamily)}
            aria-label="Target Exam"
            className="clay-inset min-h-[44px] px-4 py-2 text-xs font-bold text-[var(--text-primary)] focus:outline-none"
          >
            <option value="SSC CGL">SSC CGL</option>
            <option value="SSC CHSL">SSC CHSL</option>
          </select>

          <button
            type="button"
            onClick={() =>
              exportStudyReportExcel({
                studentName: profile?.displayName ?? 'Aspirant',
                targetExam,
                targetCycle: targetCycle || '2026-27',
                progress,
                chapters,
                concepts,
                weaknessRecords,
                dailyLogs,
                sessions: recentSessions,
              })
            }
            className="clay-btn-soft min-h-[44px] px-4 py-2.5 text-xs font-bold whitespace-nowrap flex items-center gap-1.5"
            title="Download Study Report (.xlsx)"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[var(--accent-teal)]" />
            <span>Download Excel</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('concepts')}
            className="clay-btn-soft min-h-[44px] px-4 sm:px-5 py-2.5 text-xs font-bold whitespace-nowrap flex items-center gap-1.5"
          >
            <BookMarked className="w-3.5 h-3.5 text-[var(--accent-indigo)]" />
            <span>Concepts</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('practice')}
            className="clay-btn-primary min-h-[44px] px-4 sm:px-5 py-2.5 text-xs font-bold whitespace-nowrap"
          >
            Start Practice
          </button>
          <button
            type="button"
            onClick={() => onNavigate('rapid10')}
            className="clay-btn-soft min-h-[44px] px-4 sm:px-5 py-2.5 text-xs font-bold whitespace-nowrap"
          >
            Rapid 10
          </button>
        </div>
      </div>

      {/* Continue Where You Left Off */}
      {hasResumeSection && resumeData && (
        <section className="clay-card p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 text-xs font-extrabold text-[var(--deep-rose)]">
                <Clock className="w-3.5 h-3.5" />
                <span>Synced across Mobile, Tablet &amp; Desktop</span>
              </div>
              <h2 className="text-base font-extrabold text-[var(--text-primary)]">
                Continue Where You Left Off
              </h2>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {resumeData.activeMock && (
              <div className="clay-inset p-4 flex flex-col justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-extrabold text-[var(--deep-rose)]">
                    <span className="flex items-center gap-1">
                      <Target className="w-3.5 h-3.5" />
                      <span>CBT Mock Test · In Progress</span>
                    </span>
                    <span className="font-mono tabular-nums">
                      {formatDuration(resumeData.activeMock.remainingSeconds)} left
                    </span>
                  </div>
                  <div className="text-sm font-bold text-[var(--text-primary)] line-clamp-1">
                    {resumeData.activeMock.label}
                  </div>
                  <div className="text-xs text-[var(--text-muted)] tabular-nums">
                    Question {(resumeData.activeMock.currentIndex ?? 0) + 1} / {resumeData.activeMock.questionIds.length} ·{' '}
                    {Object.keys(resumeData.activeMock.responses ?? {}).length} answered
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-black/5 dark:bg-white/10 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#FF9FB7] to-[#D9537B]"
                      style={{
                        width: `${Math.round(
                          (Object.keys(resumeData.activeMock.responses ?? {}).length /
                            Math.max(1, resumeData.activeMock.questionIds.length)) *
                            100,
                        )}%`,
                      }}
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onResumeMock(resumeData.activeMock!)}
                  className="clay-btn-primary min-h-[44px] w-full py-2 px-4 text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Resume Mock Test</span>
                </button>
              </div>
            )}

            {resumeData.activePractice && (
              <div className="clay-inset p-4 flex flex-col justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-extrabold text-[var(--deep-rose)]">
                    <span className="flex items-center gap-1">
                      <BookOpen className="w-3.5 h-3.5" />
                      <span>Practice Session · Paused</span>
                    </span>
                    <span className="font-mono tabular-nums">
                      {Object.keys(resumeData.activePractice.outcomes ?? {}).length}/
                      {resumeData.activePractice.questionIds.length}
                    </span>
                  </div>
                  <div className="text-sm font-bold text-[var(--text-primary)] line-clamp-1">
                    Practice ({resumeData.activePractice.questionIds.length} PYQs)
                  </div>
                  <div className="text-xs text-[var(--text-muted)] tabular-nums">
                    Question {Math.min((resumeData.activePractice.currentIndex ?? 0) + 1, resumeData.activePractice.questionIds.length)} ·{' '}
                    {resumeData.activePractice.correctCount} correct
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-black/5 dark:bg-white/10 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#FF9FB7] to-[#D9537B]"
                      style={{
                        width: `${Math.round(
                          (Object.keys(resumeData.activePractice.outcomes ?? {}).length /
                            Math.max(1, resumeData.activePractice.questionIds.length)) *
                            100,
                        )}%`,
                      }}
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onResumePractice(resumeData.activePractice!)}
                  className="clay-btn-primary min-h-[44px] w-full py-2 px-4 text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Resume Practice</span>
                </button>
              </div>
            )}

            {resumeData.activeRapid10 && (
              <div className="clay-inset p-4 flex flex-col justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-extrabold text-[var(--deep-rose)]">
                    <span className="flex items-center gap-1">
                      <Zap className="w-3.5 h-3.5" />
                      <span>Rapid 10 · In Progress</span>
                    </span>
                    <span className="font-mono tabular-nums">
                      {Object.keys(resumeData.activeRapid10.outcomes ?? {}).length}/
                      {resumeData.activeRapid10.questionIds.length}
                    </span>
                  </div>
                  <div className="text-sm font-bold text-[var(--text-primary)]">
                    Rapid 10 Sprint ({resumeData.activeRapid10.questionIds.length} Questions)
                  </div>
                  <div className="text-xs text-[var(--text-muted)] tabular-nums">
                    Question {Math.min((resumeData.activeRapid10.currentIndex ?? 0) + 1, resumeData.activeRapid10.questionIds.length)} ·{' '}
                    Score {resumeData.activeRapid10.correctCount}
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-black/5 dark:bg-white/10 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#FF9FB7] to-[#D9537B]"
                      style={{
                        width: `${Math.round(
                          (Object.keys(resumeData.activeRapid10.outcomes ?? {}).length /
                            Math.max(1, resumeData.activeRapid10.questionIds.length)) *
                            100,
                        )}%`,
                      }}
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onResumeRapid10(resumeData.activeRapid10!)}
                  className="clay-btn-primary min-h-[44px] w-full py-2 px-4 text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Resume Rapid 10</span>
                </button>
              </div>
            )}

            {resumeData.lastActivity?.type === 'CONCEPT' && resumeData.lastActivity.conceptId && (
              <div className="clay-inset p-4 flex flex-col justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1 text-[11px] font-extrabold text-[var(--deep-rose)]">
                    <BookMarked className="w-3.5 h-3.5" />
                    <span>Last Concept Studied</span>
                  </div>
                  <div className="text-sm font-bold text-[var(--text-primary)] line-clamp-1">
                    {resumeData.lastActivity.title}
                  </div>
                  {resumeData.lastActivity.subtitle && (
                    <div className="text-xs text-[var(--text-muted)] line-clamp-1">
                      {resumeData.lastActivity.subtitle}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onOpenConceptNotes(
                      resumeData.lastActivity!.chapterId ?? '',
                      resumeData.lastActivity!.conceptId ?? '',
                    )
                  }
                  className="clay-btn-soft min-h-[44px] w-full py-2 px-4 text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <BookMarked className="w-3.5 h-3.5 text-[var(--deep-rose)]" />
                  <span>Continue Concept Notes</span>
                </button>
              </div>
            )}

            {resumeData.lastActivity?.type === 'PYQ' && resumeData.lastActivity.canonicalId && (
              <div className="clay-inset p-4 flex flex-col justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1 text-[11px] font-extrabold text-[var(--deep-rose)]">
                    <FileSearch className="w-3.5 h-3.5" />
                    <span>Last Viewed PYQ</span>
                  </div>
                  <div className="text-sm font-bold text-[var(--text-primary)] line-clamp-1">
                    {resumeData.lastActivity.title}
                  </div>
                  {resumeData.lastActivity.subtitle && (
                    <div className="text-xs text-[var(--text-muted)] line-clamp-1">
                      {resumeData.lastActivity.subtitle}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onResumePyq(resumeData.lastActivity!.canonicalId!)}
                  className="clay-btn-soft min-h-[44px] w-full py-2 px-4 text-xs font-bold flex items-center justify-center gap-1.5"
                >
                  <FileSearch className="w-3.5 h-3.5 text-[var(--deep-rose)]" />
                  <span>Open Question</span>
                </button>
              </div>
            )}
          </div>
        </section>
      )}

      {/* 3D Clay Product Showcase Cards */}
      <div className="stagger-grid grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 sm:gap-5">
        <button
          type="button"
          onClick={() => onNavigate('concepts')}
          className="clay-card clay-interactive p-4 sm:p-5 text-left flex items-center gap-4"
        >
          <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl accent-well-indigo flex items-center justify-center shrink-0">
            <BookMarked className="w-8 h-8 text-[var(--accent-indigo)]" />
          </div>
          <div className="space-y-1 min-w-0">
            <div className="text-base font-extrabold text-[var(--text-primary)]">Concepts &amp; Notes</div>
            <div className="text-xs text-[var(--text-muted)]">Hindi Notes, Formulas &amp; Tricks</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('practice')}
          className="clay-card clay-interactive p-4 sm:p-5 text-left flex items-center gap-4"
        >
          <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl overflow-hidden clay-inset p-1 shrink-0">
            <img src={clayPractice} alt="Chapter Practice" className="w-full h-full object-cover rounded-xl" />
          </div>
          <div className="space-y-1 min-w-0">
            <div className="text-base font-extrabold text-[var(--text-primary)]">Chapter-Wise Practice</div>
            <div className="text-xs text-[var(--text-muted)]">Zero Repetition · Hindi PYQs</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('mock')}
          className="clay-card clay-interactive p-4 sm:p-5 text-left flex items-center gap-4"
        >
          <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl overflow-hidden clay-inset p-1 shrink-0">
            <img src={clayMock} alt="CBT Mock Test" className="w-full h-full object-cover rounded-xl" />
          </div>
          <div className="space-y-1 min-w-0">
            <div className="text-base font-extrabold text-[var(--text-primary)]">CBT Mock Test</div>
            <div className="text-xs text-[var(--text-muted)]">SSC CGL &amp; SSC CHSL</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('weakness')}
          className="clay-card clay-interactive p-4 sm:p-5 text-left flex items-center gap-4"
        >
          <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl overflow-hidden clay-inset p-1 shrink-0">
            <img src={clayAnalytics} alt="Weakness Analysis" className="w-full h-full object-cover rounded-xl" />
          </div>
          <div className="space-y-1 min-w-0">
            <div className="text-base font-extrabold text-[var(--text-primary)]">Weakness Analysis</div>
            <div className="text-xs text-[var(--text-muted)]">Accuracy &amp; Concept Mastery</div>
          </div>
        </button>
      </div>

      {/* KPI Grid */}
      <div className="stagger-grid grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
        <div className="clay-card-sm clay-interactive p-4 space-y-1">
          <div className="text-xs font-semibold text-[var(--text-muted)]">Total Chapters</div>
          <div className="text-2xl font-extrabold text-[var(--accent-indigo)] tabular-nums">{chapters.length}</div>
          <div className="text-[11px] text-[var(--text-muted)]">{concepts.length} Concepts</div>
        </div>

        <div className="clay-card-sm clay-interactive p-4 space-y-1">
          <div className="text-xs font-semibold text-[var(--text-muted)]">Mastered Concepts</div>
          <div className="text-2xl font-extrabold text-[var(--accent-teal)] tabular-nums">
            {progress?.completedConceptIds?.length ?? 0}
          </div>
          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">out of {concepts.length}</div>
        </div>

        <div className="clay-card-sm clay-interactive p-4 space-y-1">
          <div className="text-xs font-semibold text-[var(--text-muted)]">PYQs Solved</div>
          <div className="text-2xl font-extrabold tabular-nums">{progress?.pyqsSolved ?? 0}</div>
          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">{overallReadyProgress}% Complete</div>
        </div>

        <div className="clay-card-sm clay-interactive p-4 space-y-1">
          <div className="text-xs font-semibold text-[var(--text-muted)]">Accuracy</div>
          <div className="text-2xl font-extrabold text-[var(--accent-teal)] tabular-nums">{accuracy}%</div>
          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
            {progress?.correctCount ?? 0} / {gradedTotal} Correct
          </div>
        </div>

        <div className="clay-card-sm clay-interactive p-4 space-y-1">
          <div className="text-xs font-semibold text-[var(--text-muted)]">Study Time</div>
          <div className="text-2xl font-extrabold text-[var(--accent-indigo)] tabular-nums">
            {formatDuration(progress?.totalStudySeconds ?? 0)}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">Total Duration</div>
        </div>

        <div className="clay-card-sm clay-interactive p-4 space-y-1">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-muted)]">
            <Flame className="w-3.5 h-3.5 text-[var(--accent-amber)]" />
            <span>Daily Streak</span>
          </div>
          <div className="text-2xl font-extrabold text-[var(--accent-amber)] tabular-nums">{progress?.currentStreak ?? 0} days</div>
          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
            Best: {progress?.longestStreak ?? 0} days
          </div>
        </div>
      </div>

      {/* Main Two-Column Content */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 space-y-6">
          <div className="clay-card p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-extrabold text-[var(--text-primary)]">
                  Chapters &amp; Concepts
                </h2>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Click a concept to study Hindi Notes &amp; Formulas or launch Practice
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('concepts')}
                className="text-xs font-bold text-[var(--deep-rose)] flex items-center gap-1 shrink-0"
              >
                <span>Open Concepts</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="space-y-2.5 max-h-96 overflow-y-auto pr-1">
              {chapters.map((ch) => {
                const solved = progress?.chapterSolvedCounts?.[ch.chapterId] ?? 0;
                const totalReady = ch.readyPyqCount ?? 0;
                const pct = totalReady > 0 ? Math.min(100, Math.round((solved / totalReady) * 100)) : 0;
                const chConcepts = conceptsByChapter.get(ch.chapterId) ?? [];
                const isExpanded = expandedChapterId === ch.chapterId;

                return (
                  <div key={ch.chapterId} className="clay-inset p-3 space-y-2">
                    <button
                      type="button"
                      onClick={() => setExpandedChapterId(isExpanded ? null : ch.chapterId)}
                      className="w-full text-left flex items-center justify-between text-xs gap-2 min-h-[36px]"
                    >
                      <span className="font-bold text-[var(--text-primary)] flex items-center gap-1.5 min-w-0 truncate">
                        {isExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5 text-[var(--deep-rose)] shrink-0" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5 text-[var(--deep-rose)] shrink-0" />
                        )}
                        <span className="truncate">{ch.nameEn}</span>
                        <span className="text-[11px] text-[var(--text-muted)] font-medium shrink-0">
                          ({chConcepts.length})
                        </span>
                      </span>
                      <span className="font-mono text-[var(--text-muted)] tabular-nums shrink-0">
                        {solved} / {totalReady} ({pct}%)
                      </span>
                    </button>

                    <div className="h-2 w-full bg-black/5 dark:bg-white/5 rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-[#FF9FB7] to-[#D9537B] transition-[width] duration-500 ease-out"
                        style={{ width: `${pct}%` }}
                      />
                    </div>

                    {isExpanded && chConcepts.length > 0 && (
                      <div className="pt-1.5 flex flex-wrap gap-2 animate-panel-reveal">
                        {chConcepts.map((con) => (
                          <div
                            key={con.conceptId}
                            className="clay-card-sm px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] flex items-center gap-2"
                          >
                            <button
                              type="button"
                              onClick={() => onOpenConceptNotes(ch.chapterId, con.conceptId)}
                              className="hover:text-[var(--deep-rose)] transition-colors text-left"
                              title="Open Concept Notes"
                            >
                              {con.name}
                            </button>
                            <button
                              type="button"
                              onClick={() => onStartPracticeConcepts([con.conceptId])}
                              className="clay-inset px-1.5 py-0.5 text-[10px] font-bold text-[var(--deep-rose)]"
                              title="Practice this concept"
                            >
                              Practice ({con.readyPyqCount ?? 0})
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="clay-card p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-extrabold text-[var(--text-primary)]">Recent Sessions</h2>
              <button
                type="button"
                onClick={() => onNavigate('daily_log')}
                className="text-xs font-bold text-[var(--deep-rose)] flex items-center gap-1"
              >
                <span>Daily Log ({dailyLogs.length})</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
            {loading ? (
              <div className="text-sm text-[var(--text-muted)] py-4">Loading sessions...</div>
            ) : recentSessions.length === 0 ? (
              <div className="text-sm text-[var(--text-muted)] py-4">No study sessions recorded yet.</div>
            ) : (
              <div className="space-y-2.5">
                {recentSessions.map((sess) => (
                  <div key={sess.sessionId} className="clay-inset px-4 py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-[var(--text-primary)] truncate">{sess.title}</div>
                      <div className="text-xs text-[var(--text-muted)]">
                        {getModeLabel(sess.mode)} · {sess.questionCount} Questions · {getStatusLabel(sess.status)}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-sm font-mono font-bold tabular-nums">{sess.accuracy}%</div>
                      <div className="text-xs text-[var(--text-muted)] tabular-nums">
                        {formatDuration(sess.durationSeconds)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="lg:col-span-5 space-y-6">
          <div className="clay-card p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <TrendingDown className="w-4 h-4 text-[var(--deep-rose)]" />
                <h2 className="text-base font-extrabold text-[var(--text-primary)]">Weak Concepts</h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('weakness')}
                className="text-xs font-bold text-[var(--deep-rose)]"
              >
                Full Analysis →
              </button>
            </div>
            {weakConcepts.length === 0 ? (
              <p className="text-sm text-[var(--text-muted)]">No weak concepts flagged yet.</p>
            ) : (
              <div className="space-y-2.5">
                {weakConcepts.slice(0, 5).map((w) => {
                  const con = conceptMap.get(w.conceptId);
                  const ch = chapterMap.get(w.chapterId);
                  return (
                    <div key={w.conceptId} className="clay-inset p-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-[var(--text-primary)] truncate">
                          {con?.name ?? w.conceptId}
                        </div>
                        <div className="text-xs text-[var(--text-muted)]">
                          {ch?.nameEn ?? w.chapterId} · {w.correct}/{w.attempts} attempts
                        </div>
                      </div>
                      <div className="text-sm font-mono font-extrabold text-red-600 dark:text-red-400 tabular-nums shrink-0">
                        {w.accuracy}%
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="clay-card p-6 space-y-4">
            <div className="flex items-center gap-2">
              <Target className="w-4 h-4 text-[var(--accent-indigo)]" />
              <h2 className="text-base font-extrabold text-[var(--text-primary)]">Recommended Revision</h2>
            </div>
            {recommendedConcepts.length === 0 ? (
              <div className="space-y-3">
                <p className="text-sm text-[var(--text-muted)]">
                  Begin with core Arithmetic concepts to build momentum.
                </p>
                <button
                  type="button"
                  onClick={() => onStartPracticeConcepts(['CON-05-01-01-01', 'CON-06-01-01-01'])}
                  className="clay-btn-primary px-4 py-2.5 text-xs font-bold flex items-center gap-2"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Start Core Practice</span>
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                {recommendedConcepts.map((w) => {
                  const con = conceptMap.get(w.conceptId);
                  return (
                    <div key={w.conceptId} className="clay-inset p-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-[var(--text-primary)] truncate">
                          {con?.name ?? w.conceptId}
                        </div>
                        <div className="text-xs text-[var(--text-muted)]">
                          {getWeakLabel(w.classification)} · Accuracy: {w.accuracy}%
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onStartPracticeConcepts([w.conceptId])}
                        className="clay-btn-soft px-3.5 py-1.5 text-xs font-bold whitespace-nowrap shrink-0"
                      >
                        Practice
                      </button>
                    </div>
                  );
                })}
                <button
                  type="button"
                  onClick={() => onStartPracticeConcepts(recommendedConcepts.map((w) => w.conceptId))}
                  className="clay-btn-primary w-full py-2.5 text-xs font-bold"
                >
                  Practice All Recommended ({recommendedConcepts.length})
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
