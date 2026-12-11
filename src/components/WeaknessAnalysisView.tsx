import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, BookOpen, CheckCircle2, FileSpreadsheet, Loader2, TrendingDown, TrendingUp } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getReadableErrorMessage } from '../lib/firebase';
import { exportStudyReportExcel } from '../services/excelExportService';
import {
  listDailyLogs,
  listStudySessions,
  listWeaknessRecords,
} from '../services/studentDataService';
import type { ChapterItem, ConceptItem, UserProgress, WeaknessRecord } from '../types/content';
import { formatDuration } from './DashboardView';

interface WeaknessAnalysisViewProps {
  chapters: ChapterItem[];
  concepts: ConceptItem[];
  progress?: UserProgress | null;
  onStartPracticeConcepts: (conceptIds: string[]) => void;
}

function getClassificationLabel(cls: WeaknessRecord['classification']): string {
  if (cls === 'WEAK') return 'Weak';
  if (cls === 'IMPROVING') return 'Improving';
  if (cls === 'STRONG') return 'Strong';
  return 'Insufficient Data';
}

function getConfidenceLabel(conf: WeaknessRecord['confidence']): string {
  if (conf === 'HIGH') return 'High';
  if (conf === 'MEDIUM') return 'Medium';
  return 'Low';
}

export function WeaknessAnalysisView({
  chapters,
  concepts,
  progress = null,
  onStartPracticeConcepts,
}: WeaknessAnalysisViewProps) {
  const { user, profile, targetExam, targetCycle } = useAuth();
  const activeUid = user?.uid ?? null;
  const [records, setRecords] = useState<WeaknessRecord[]>([]);
  const [filterClass, setFilterClass] = useState<
    'ALL' | 'WEAK' | 'IMPROVING' | 'STRONG' | 'INSUFFICIENT_EVIDENCE'
  >('ALL');
  const [loading, setLoading] = useState(true);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    listWeaknessRecords(activeUid)
      .then((data) => {
        setRecords(data);
        setError(null);
      })
      .catch((err) => setError(getReadableErrorMessage(err, 'Failed to load weakness data.')))
      .finally(() => setLoading(false));
  }, [activeUid]);

  const conceptMap = useMemo(() => new Map(concepts.map((c) => [c.conceptId, c])), [concepts]);
  const chapterMap = useMemo(() => new Map(chapters.map((c) => [c.chapterId, c])), [chapters]);

  const counts = useMemo(
    () => ({
      STRONG: records.filter((r) => r.classification === 'STRONG').length,
      IMPROVING: records.filter((r) => r.classification === 'IMPROVING').length,
      WEAK: records.filter((r) => r.classification === 'WEAK').length,
      INSUFFICIENT_EVIDENCE: records.filter((r) => r.classification === 'INSUFFICIENT_EVIDENCE').length,
    }),
    [records],
  );

  const visibleRecords = useMemo(() => {
    const list =
      filterClass === 'ALL' ? records : records.filter((r) => r.classification === filterClass);
    return [...list].sort((a, b) => a.accuracy - b.accuracy);
  }, [records, filterClass]);

  const weakConceptIds = useMemo(
    () => records.filter((r) => r.classification === 'WEAK').map((r) => r.conceptId),
    [records],
  );

  const handleDownloadExcel = async () => {
    setExportingExcel(true);
    try {
      const [dailyLogs, sessions] = await Promise.all([
        listDailyLogs(activeUid, 60),
        listStudySessions(activeUid, 25),
      ]);
      exportStudyReportExcel({
        studentName: profile?.displayName ?? 'Aspirant',
        targetExam,
        targetCycle: targetCycle || '2026-27',
        progress,
        chapters,
        concepts,
        weaknessRecords: records,
        dailyLogs,
        sessions,
      });
    } catch (err) {
      setError(getReadableErrorMessage(err, 'Failed to export Excel report.'));
    } finally {
      setExportingExcel(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="clay-card p-6 sm:p-8 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-extrabold text-[var(--text-primary)]">Weakness &amp; Mastery Analysis</h1>
          <p className="text-sm text-[var(--text-muted)]">
            Minimum 3 graded attempts per concept required for mastery classification
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={exportingExcel}
            onClick={() => void handleDownloadExcel()}
            className="clay-btn-soft min-h-[42px] px-4 py-2 text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
          >
            {exportingExcel ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-teal)]" />
            ) : (
              <FileSpreadsheet className="w-3.5 h-3.5 text-[var(--accent-teal)]" />
            )}
            <span>Download Excel</span>
          </button>

          {weakConceptIds.length > 0 && (
            <button
              type="button"
              onClick={() => onStartPracticeConcepts(weakConceptIds.slice(0, 10))}
              className="clay-btn-primary min-h-[42px] px-5 py-2 text-xs font-bold flex items-center gap-1.5"
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Practice Weak Concepts ({weakConceptIds.length})</span>
            </button>
          )}
        </div>
      </div>

      <div className="stagger-grid grid grid-cols-2 lg:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => setFilterClass(filterClass === 'WEAK' ? 'ALL' : 'WEAK')}
          className={`text-left p-5 space-y-1 transition-all ${
            filterClass === 'WEAK' ? 'clay-chip-active rounded-[24px]' : 'clay-card-sm'
          }`}
        >
          <div className="flex items-center gap-1.5 text-xs text-red-700 dark:text-red-300 font-bold">
            <TrendingDown className="w-3.5 h-3.5" />
            <span>Weak</span>
          </div>
          <div className="text-2xl font-extrabold tabular-nums">{counts.WEAK}</div>
          <div className="text-xs opacity-75">Accuracy &lt; 55%</div>
        </button>

        <button
          type="button"
          onClick={() => setFilterClass(filterClass === 'IMPROVING' ? 'ALL' : 'IMPROVING')}
          className={`text-left p-5 space-y-1 transition-all ${
            filterClass === 'IMPROVING' ? 'clay-chip-active rounded-[24px]' : 'clay-card-sm'
          }`}
        >
          <div className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-300 font-bold">
            <TrendingUp className="w-3.5 h-3.5" />
            <span>Improving</span>
          </div>
          <div className="text-2xl font-extrabold tabular-nums">{counts.IMPROVING}</div>
          <div className="text-xs opacity-75">Accuracy 55% – 74%</div>
        </button>

        <button
          type="button"
          onClick={() => setFilterClass(filterClass === 'STRONG' ? 'ALL' : 'STRONG')}
          className={`text-left p-5 space-y-1 transition-all ${
            filterClass === 'STRONG' ? 'clay-chip-active rounded-[24px]' : 'clay-card-sm'
          }`}
        >
          <div className="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-300 font-bold">
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>Strong</span>
          </div>
          <div className="text-2xl font-extrabold tabular-nums">{counts.STRONG}</div>
          <div className="text-xs opacity-75">Accuracy ≥ 75%</div>
        </button>

        <button
          type="button"
          onClick={() =>
            setFilterClass(
              filterClass === 'INSUFFICIENT_EVIDENCE' ? 'ALL' : 'INSUFFICIENT_EVIDENCE',
            )
          }
          className={`text-left p-5 space-y-1 transition-all ${
            filterClass === 'INSUFFICIENT_EVIDENCE' ? 'clay-chip-active rounded-[24px]' : 'clay-card-sm'
          }`}
        >
          <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)] font-bold">
            <AlertCircle className="w-3.5 h-3.5" />
            <span>Insufficient Data</span>
          </div>
          <div className="text-2xl font-extrabold tabular-nums">{counts.INSUFFICIENT_EVIDENCE}</div>
          <div className="text-xs opacity-75">&lt; 3 Attempts</div>
        </button>
      </div>

      {error && (
        <div className="clay-inset p-4 text-sm text-red-700 dark:text-red-300 font-semibold">{error}</div>
      )}

      {loading ? (
        <div className="clay-card p-8 text-center text-sm font-semibold text-[var(--text-muted)]">
          Loading analysis...
        </div>
      ) : records.length === 0 ? (
        <div className="clay-card p-8 text-center space-y-2">
          <div className="text-sm font-extrabold text-[var(--text-primary)]">No analysis data available yet</div>
          <p className="text-sm text-[var(--text-muted)] max-w-xl mx-auto">
            Solve questions in Practice, Rapid 10, or Mock Test to unlock concept-level mastery metrics.
          </p>
        </div>
      ) : (
        <div className="clay-card overflow-hidden">
          <div className="px-6 py-4 border-b border-[var(--border-glow)] flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-extrabold text-[var(--text-primary)]">
              Concept Breakdown ({visibleRecords.length})
            </h2>
            {filterClass !== 'ALL' && (
              <button
                type="button"
                onClick={() => setFilterClass('ALL')}
                className="text-xs font-bold text-[var(--deep-rose)]"
              >
                Show All ({records.length})
              </button>
            )}
          </div>

          <div className="md:hidden divide-y divide-[var(--border-glow)]">
            {visibleRecords.map((r) => {
              const con = conceptMap.get(r.conceptId);
              const ch = chapterMap.get(r.chapterId);
              const avgSec = r.attempts > 0 ? Math.round(r.totalTimeSec / r.attempts) : 0;

              const classColor =
                r.classification === 'WEAK'
                  ? 'text-red-700 dark:text-red-300 font-bold'
                  : r.classification === 'STRONG'
                    ? 'text-emerald-700 dark:text-emerald-300 font-bold'
                    : r.classification === 'IMPROVING'
                      ? 'text-amber-700 dark:text-amber-300 font-bold'
                      : 'text-[var(--text-muted)] font-semibold';

              return (
                <div key={r.conceptId} className="p-4 space-y-2.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-[var(--text-primary)]">
                        {con?.name ?? r.conceptId}
                      </div>
                      <div className="text-[var(--text-muted)]">{ch?.nameEn ?? r.chapterId}</div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-base font-mono font-extrabold tabular-nums">{r.accuracy}%</div>
                      <div className={classColor}>{getClassificationLabel(r.classification)}</div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="text-[var(--text-muted)] font-mono tabular-nums">
                      {r.attempts} tries (+{r.correct} / -{r.incorrect} / {r.skipped} skip) · {formatDuration(avgSec)} avg
                    </div>
                    {r.conceptId !== 'UNRESOLVED' && (
                      <button
                        type="button"
                        onClick={() => onStartPracticeConcepts([r.conceptId])}
                        className="clay-btn-soft min-h-[44px] px-4 py-2 text-xs font-bold whitespace-nowrap"
                      >
                        Practice
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-glow)] text-[var(--text-muted)]">
                <tr>
                  <th className="py-3.5 px-4 font-bold">Concept &amp; Chapter</th>
                  <th className="py-3.5 px-4 font-bold">Status</th>
                  <th className="py-3.5 px-4 font-bold">Confidence</th>
                  <th className="py-3.5 px-4 font-bold">Accuracy</th>
                  <th className="py-3.5 px-4 font-bold">Attempts (Correct / Wrong / Skip)</th>
                  <th className="py-3.5 px-4 font-bold">Avg Time</th>
                  <th className="py-3.5 px-4 font-bold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-glow)]">
                {visibleRecords.map((r) => {
                  const con = conceptMap.get(r.conceptId);
                  const ch = chapterMap.get(r.chapterId);
                  const avgSec = r.attempts > 0 ? Math.round(r.totalTimeSec / r.attempts) : 0;

                  const classColor =
                    r.classification === 'WEAK'
                      ? 'text-red-700 dark:text-red-300 font-bold'
                      : r.classification === 'STRONG'
                        ? 'text-emerald-700 dark:text-emerald-300 font-bold'
                        : r.classification === 'IMPROVING'
                          ? 'text-amber-700 dark:text-amber-300 font-bold'
                          : 'text-[var(--text-muted)]';

                  return (
                    <tr key={r.conceptId} className="hover:bg-white/25 transition-colors">
                      <td className="py-3 px-4">
                        <div className="font-bold text-[var(--text-primary)]">
                          {con?.name ?? r.conceptId}
                        </div>
                        <div className="text-[var(--text-muted)]">
                          {ch?.nameEn ?? r.chapterId}
                        </div>
                      </td>
                      <td className={`py-3 px-4 ${classColor}`}>{getClassificationLabel(r.classification)}</td>
                      <td className="py-3 px-4 font-semibold">{getConfidenceLabel(r.confidence)}</td>
                      <td className="py-3 px-4 font-mono font-extrabold tabular-nums">{r.accuracy}%</td>
                      <td className="py-3 px-4 font-mono tabular-nums">
                        {r.attempts} ({r.correct} / {r.incorrect} / {r.skipped})
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums">{formatDuration(avgSec)}</td>
                      <td className="py-3 px-4 text-right">
                        {r.conceptId !== 'UNRESOLVED' && (
                          <button
                            type="button"
                            onClick={() => onStartPracticeConcepts([r.conceptId])}
                            className="clay-btn-soft px-3.5 py-1.5 text-xs font-bold whitespace-nowrap"
                          >
                            Practice
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
