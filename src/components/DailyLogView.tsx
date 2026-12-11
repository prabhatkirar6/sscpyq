import { useEffect, useMemo, useState } from 'react';
import { Calendar, Clock, FileSpreadsheet, Flame } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getReadableErrorMessage } from '../lib/firebase';
import { exportStudyReportExcel } from '../services/excelExportService';
import {
  getTodayDateKey,
  listDailyLogs,
  listStudySessions,
  listWeaknessRecords,
} from '../services/studentDataService';
import type {
  ChapterItem,
  ConceptItem,
  DailyLogEntry,
  StudySessionLog,
  UserProgress,
  WeaknessRecord,
} from '../types/content';
import { formatDuration } from './DashboardView';

interface DailyLogViewProps {
  chapters: ChapterItem[];
  concepts: ConceptItem[];
  progress: UserProgress | null;
}

function summarizeWindow(logs: DailyLogEntry[], daysCount: number) {
  const today = getTodayDateKey();
  const cutoffMs = new Date(`${today}T00:00:00Z`).getTime() - (daysCount - 1) * 86400000;
  const matched = logs.filter((l) => new Date(`${l.dateKey}T00:00:00Z`).getTime() >= cutoffMs);

  let attempted = 0;
  let completed = 0;
  let correct = 0;
  let incorrect = 0;
  let durationSec = 0;
  const conceptSet = new Set<string>();

  for (const row of matched) {
    attempted += row.questionsAttempted;
    completed += row.questionsCompleted;
    correct += row.correctAnswers;
    incorrect += row.incorrectAnswers;
    durationSec += row.practiceDurationSec + row.mockDurationSec;
    for (const c of row.conceptsStudied ?? []) conceptSet.add(c);
  }

  return {
    activeDays: matched.length,
    attempted,
    completed,
    correct,
    incorrect,
    durationSec,
    conceptsCount: conceptSet.size,
  };
}

function getWeakLabel(cls: string): string {
  if (cls === 'WEAK') return 'Weak';
  if (cls === 'IMPROVING') return 'Improving';
  if (cls === 'STRONG') return 'Strong';
  return 'Insufficient Data';
}

export function DailyLogView({ chapters, concepts, progress }: DailyLogViewProps) {
  const { user, profile, targetExam, targetCycle } = useAuth();
  const activeUid = user?.uid ?? null;
  const [logs, setLogs] = useState<DailyLogEntry[]>([]);
  const [weaknessRecords, setWeaknessRecords] = useState<WeaknessRecord[]>([]);
  const [sessions, setSessions] = useState<StudySessionLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    Promise.all([
      listDailyLogs(activeUid, 60),
      listWeaknessRecords(activeUid),
      listStudySessions(activeUid, 25),
    ])
      .then(([dLogs, wRecs, sess]) => {
        setLogs(dLogs);
        setWeaknessRecords(wRecs);
        setSessions(sess);
        setError(null);
      })
      .catch((err) => setError(getReadableErrorMessage(err, 'Failed to load daily log.')))
      .finally(() => setLoading(false));
  }, [activeUid]);

  const todayKey = getTodayDateKey();
  const todayLog = useMemo(() => logs.find((l) => l.dateKey === todayKey) ?? null, [logs, todayKey]);
  const weekly = useMemo(() => summarizeWindow(logs, 7), [logs]);
  const monthly = useMemo(() => summarizeWindow(logs, 30), [logs]);
  const conceptMap = useMemo(() => new Map(concepts.map((c) => [c.conceptId, c])), [concepts]);

  return (
    <div className="space-y-6">
      <div className="clay-card p-6 sm:p-8 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-extrabold text-[var(--text-primary)]">Daily Study Log</h1>
          <p className="text-sm text-[var(--text-muted)]">
            Daily practice activity tracked in IST (Asia/Kolkata)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs font-bold">
          <div className="clay-inset px-4 py-2.5 flex items-center gap-2">
            <Flame className="w-4 h-4 text-[var(--accent-amber)]" />
            <span>
              Streak: <strong className="font-mono">{progress?.currentStreak ?? 0} days</strong> (Best {progress?.longestStreak ?? 0} days)
            </span>
          </div>
          <div className="clay-inset px-4 py-2.5 flex items-center gap-2">
            <Calendar className="w-4 h-4 text-[var(--accent-indigo)]" />
            <span>Today: <strong className="font-mono">{todayKey}</strong></span>
          </div>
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
                dailyLogs: logs,
                sessions,
              })
            }
            className="clay-btn-soft min-h-[42px] px-4 py-2 text-xs font-bold flex items-center gap-1.5"
            title="Download Study Report (.xlsx)"
          >
            <FileSpreadsheet className="w-4 h-4 text-[var(--accent-teal)]" />
            <span>Download Excel</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="clay-inset p-4 text-sm text-red-700 dark:text-red-300 font-semibold">{error}</div>
      )}

      <div className="stagger-grid grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className="clay-card p-6 space-y-2">
          <div className="text-xs font-extrabold text-[var(--deep-rose)]">Today ({todayKey})</div>
          <div className="text-2xl font-extrabold tabular-nums">
            {todayLog?.questionsCompleted ?? 0} Completed
          </div>
          <div className="text-xs text-[var(--text-muted)] space-y-0.5 tabular-nums font-semibold">
            <div>Attempts: {todayLog?.questionsAttempted ?? 0} ({todayLog?.correctAnswers ?? 0} Correct / {todayLog?.incorrectAnswers ?? 0} Incorrect)</div>
            <div>Time: {formatDuration((todayLog?.practiceDurationSec ?? 0) + (todayLog?.mockDurationSec ?? 0))}</div>
            <div>Concepts: {todayLog?.conceptsStudied?.length ?? 0}</div>
          </div>
        </div>

        <div className="clay-card p-6 space-y-2">
          <div className="text-xs font-extrabold text-[var(--accent-teal)]">Weekly Summary (7 Days)</div>
          <div className="text-2xl font-extrabold tabular-nums">{weekly.completed} Completed</div>
          <div className="text-xs text-[var(--text-muted)] space-y-0.5 tabular-nums font-semibold">
            <div>Active Days: {weekly.activeDays} / 7</div>
            <div>Accuracy: {weekly.correct + weekly.incorrect > 0 ? Math.round((weekly.correct / (weekly.correct + weekly.incorrect)) * 1000) / 10 : 0}%</div>
            <div>Total Time: {formatDuration(weekly.durationSec)} · {weekly.conceptsCount} Concepts</div>
          </div>
        </div>

        <div className="clay-card p-6 space-y-2">
          <div className="text-xs font-extrabold text-[var(--accent-indigo)]">Monthly Summary (30 Days)</div>
          <div className="text-2xl font-extrabold tabular-nums">{monthly.completed} Completed</div>
          <div className="text-xs text-[var(--text-muted)] space-y-0.5 tabular-nums font-semibold">
            <div>Active Days: {monthly.activeDays} / 30</div>
            <div>Accuracy: {monthly.correct + monthly.incorrect > 0 ? Math.round((monthly.correct / (monthly.correct + monthly.incorrect)) * 1000) / 10 : 0}%</div>
            <div>Total Time: {formatDuration(monthly.durationSec)} · {monthly.conceptsCount} Concepts</div>
          </div>
        </div>
      </div>

      <div className="clay-card overflow-hidden">
        <div className="px-6 py-4 border-b border-[var(--border-glow)] flex items-center gap-2">
          <Clock className="w-4 h-4 text-[var(--accent-indigo)]" />
          <h2 className="text-sm font-extrabold text-[var(--text-primary)]">
            Daily Activity ({logs.length} Active Days)
          </h2>
        </div>
        {loading ? (
          <div className="p-8 text-center text-sm font-semibold text-[var(--text-muted)]">Loading logs...</div>
        ) : logs.length === 0 ? (
          <div className="p-8 text-center text-sm font-semibold text-[var(--text-muted)]">
            No daily study activity recorded yet.
          </div>
        ) : (
          <>
            <div className="md:hidden divide-y divide-[var(--border-glow)]">
              {logs.map((row) => (
                <div key={row.dateKey} className="p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-sm font-extrabold text-[var(--text-primary)]">
                      {row.dateKey}
                    </span>
                    <span className="font-mono font-bold tabular-nums">
                      <span className="text-emerald-700 dark:text-emerald-300">+{row.correctAnswers}</span> /{' '}
                      <span className="text-red-700 dark:text-red-300">-{row.incorrectAnswers}</span>
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[var(--text-muted)] font-semibold tabular-nums">
                    <div>Attempts: {row.questionsAttempted} ({row.questionsCompleted} done)</div>
                    <div>Concepts: {(row.conceptsStudied ?? []).length}</div>
                    <div>Practice: {formatDuration(row.practiceDurationSec)}</div>
                    <div>Mock: {formatDuration(row.mockDurationSec)}</div>
                  </div>
                </div>
              ))}
            </div>

            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border-glow)] text-[var(--text-muted)]">
                  <tr>
                    <th className="py-3.5 px-4 font-bold">Date</th>
                    <th className="py-3.5 px-4 font-bold">Attempts</th>
                    <th className="py-3.5 px-4 font-bold">Completed</th>
                    <th className="py-3.5 px-4 font-bold">Correct / Incorrect</th>
                    <th className="py-3.5 px-4 font-bold">Practice Time</th>
                    <th className="py-3.5 px-4 font-bold">Mock Time</th>
                    <th className="py-3.5 px-4 font-bold">Concepts</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-glow)]">
                  {logs.map((row) => (
                    <tr key={row.dateKey} className="hover:bg-white/25">
                      <td className="py-3 px-4 font-mono font-bold">{row.dateKey}</td>
                      <td className="py-3 px-4 font-mono tabular-nums">{row.questionsAttempted}</td>
                      <td className="py-3 px-4 font-mono tabular-nums">{row.questionsCompleted}</td>
                      <td className="py-3 px-4 font-mono tabular-nums font-bold">
                        <span className="text-emerald-700 dark:text-emerald-300">{row.correctAnswers}</span> /{' '}
                        <span className="text-red-700 dark:text-red-300">{row.incorrectAnswers}</span>
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums">{formatDuration(row.practiceDurationSec)}</td>
                      <td className="py-3 px-4 font-mono tabular-nums">{formatDuration(row.mockDurationSec)}</td>
                      <td className="py-3 px-4 font-semibold">{(row.conceptsStudied ?? []).length}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="clay-card p-6 space-y-4">
          <h2 className="text-sm font-extrabold text-[var(--text-primary)]">Chapter Progress</h2>
          <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
            {chapters
              .filter((c) => (c.readyPyqCount ?? 0) > 0)
              .map((ch) => {
                const solved = progress?.chapterSolvedCounts?.[ch.chapterId] ?? 0;
                const totalReady = ch.readyPyqCount ?? 0;
                const pct = totalReady > 0 ? Math.min(100, Math.round((solved / totalReady) * 100)) : 0;
                return (
                  <div key={ch.chapterId} className="space-y-1 text-xs">
                    <div className="flex justify-between font-semibold">
                      <span className="truncate pr-3">{ch.nameEn}</span>
                      <span className="font-mono text-[var(--text-muted)] tabular-nums shrink-0">
                        {solved}/{totalReady} ({pct}%)
                      </span>
                    </div>
                    <div className="h-2.5 clay-inset rounded-full overflow-hidden p-0.5">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-[#FF9FB7] to-[#D9537B]"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
          </div>
        </div>

        <div className="clay-card p-6 space-y-4">
          <h2 className="text-sm font-extrabold text-[var(--text-primary)]">
            Concept Progress ({weaknessRecords.length})
          </h2>
          {weaknessRecords.length === 0 ? (
            <p className="text-sm text-[var(--text-muted)]">No concept progress recorded yet.</p>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {weaknessRecords.map((w) => (
                <div key={w.conceptId} className="clay-inset px-4 py-2.5 flex items-center justify-between text-xs">
                  <div className="min-w-0 pr-3">
                    <div className="font-bold text-[var(--text-primary)] truncate">
                      {conceptMap.get(w.conceptId)?.name ?? w.conceptId}
                    </div>
                    <div className="text-[var(--text-muted)]">
                      {getWeakLabel(w.classification)} · {w.attempts} attempts
                    </div>
                  </div>
                  <span className="font-mono font-extrabold tabular-nums shrink-0">{w.accuracy}%</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
