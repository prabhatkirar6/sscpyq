import * as XLSX from 'xlsx';
import { cleanMathArtifacts } from '../components/RichMathContent';
import type {
  CanonicalQuestion,
  ChapterItem,
  ConceptItem,
  DailyLogEntry,
  StudySessionLog,
  UserProgress,
  WeaknessRecord,
} from '../types/content';

function getTodayStamp(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function formatDurationHuman(seconds: number): string {
  if (!seconds || seconds <= 0) return '0m';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function formatCellText(raw: string | null | undefined, maxLen = 1800): string {
  if (!raw) return '';
  const noImages = raw.replace(/\[IMAGE:\s*https?:\/\/[^\]]+\]/gi, '[Diagram]');
  const cleaned = cleanMathArtifacts(noImages).replace(/\s+\n/g, '\n').trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 3)}...` : cleaned;
}

function setAutoColWidths(ws: XLSX.WorkSheet, widths: number[]): void {
  ws['!cols'] = widths.map((wch) => ({ wch }));
}

export interface StudyReportExportInput {
  studentName: string;
  targetExam: string;
  targetCycle: string;
  progress: UserProgress | null;
  chapters: ChapterItem[];
  concepts: ConceptItem[];
  weaknessRecords: WeaknessRecord[];
  dailyLogs: DailyLogEntry[];
  sessions: StudySessionLog[];
}

export function exportStudyReportExcel(input: StudyReportExportInput): string {
  const {
    studentName,
    targetExam,
    targetCycle,
    progress,
    chapters,
    concepts,
    weaknessRecords,
    dailyLogs,
    sessions,
  } = input;

  const wb = XLSX.utils.book_new();
  const today = getTodayStamp();
  const graded = (progress?.correctCount ?? 0) + (progress?.incorrectCount ?? 0);
  const accuracy = graded > 0 ? Math.round(((progress?.correctCount ?? 0) / graded) * 1000) / 10 : 0;

  // Sheet 1: Overview
  const overviewRows = [
    { Metric: 'Student Name', Value: studentName || 'Aspirant' },
    { Metric: 'Target Exam', Value: `${targetExam} (${targetCycle})` },
    { Metric: 'Export Date (IST)', Value: today },
    { Metric: 'Unique PYQs Solved', Value: progress?.pyqsSolved ?? 0 },
    { Metric: 'Total Questions Attempted', Value: progress?.pyqsAttempted ?? 0 },
    { Metric: 'Correct Answers', Value: progress?.correctCount ?? 0 },
    { Metric: 'Incorrect Answers', Value: progress?.incorrectCount ?? 0 },
    { Metric: 'Skipped Questions', Value: progress?.skippedCount ?? 0 },
    { Metric: 'Overall Accuracy (%)', Value: accuracy },
    { Metric: 'Total Study Time', Value: formatDurationHuman(progress?.totalStudySeconds ?? 0) },
    { Metric: 'Current Streak (Days)', Value: progress?.currentStreak ?? 0 },
    { Metric: 'Longest Streak (Days)', Value: progress?.longestStreak ?? 0 },
    { Metric: 'Mastered Concepts', Value: progress?.completedConceptIds?.length ?? 0 },
    { Metric: 'Total Concepts Available', Value: concepts.length },
  ];
  const wsOverview = XLSX.utils.json_to_sheet(overviewRows);
  setAutoColWidths(wsOverview, [30, 32]);
  XLSX.utils.book_append_sheet(wb, wsOverview, 'Overview');

  // Sheet 2: Chapter Progress
  const chapterRows = chapters.map((ch) => {
    const solved = progress?.chapterSolvedCounts?.[ch.chapterId] ?? 0;
    const ready = ch.readyPyqCount ?? 0;
    const pct = ready > 0 ? Math.min(100, Math.round((solved / ready) * 1000) / 10) : 0;
    return {
      'Chapter ID': ch.chapterId,
      'Chapter (English)': ch.nameEn,
      'Chapter (Hindi)': ch.nameHi,
      Domain: ch.domain,
      'PYQs Solved': solved,
      'Available PYQs': ready,
      'Completion (%)': pct,
    };
  });
  const wsChapters = XLSX.utils.json_to_sheet(chapterRows);
  setAutoColWidths(wsChapters, [14, 32, 28, 16, 14, 15, 16]);
  XLSX.utils.book_append_sheet(wb, wsChapters, 'Chapter Progress');

  // Sheet 3: Concept Mastery & Weakness
  const conceptMap = new Map(concepts.map((c) => [c.conceptId, c]));
  const chapterMap = new Map(chapters.map((c) => [c.chapterId, c]));
  const weaknessRows =
    weaknessRecords.length > 0
      ? [...weaknessRecords]
          .sort((a, b) => a.accuracy - b.accuracy)
          .map((w) => ({
            'Concept ID': w.conceptId,
            Concept: conceptMap.get(w.conceptId)?.name ?? w.conceptId,
            Chapter: chapterMap.get(w.chapterId)?.nameEn ?? w.chapterId,
            Classification: w.classification,
            Confidence: w.confidence,
            'Accuracy (%)': w.accuracy,
            Attempts: w.attempts,
            Correct: w.correct,
            Incorrect: w.incorrect,
            Skipped: w.skipped,
            'Avg Time (sec)': w.attempts > 0 ? Math.round(w.totalTimeSec / w.attempts) : 0,
            'Formula Errors': w.formulaErrors,
          }))
      : [
          {
            'Concept ID': '-',
            Concept: 'No concept attempts recorded yet',
            Chapter: '-',
            Classification: '-',
            Confidence: '-',
            'Accuracy (%)': 0,
            Attempts: 0,
            Correct: 0,
            Incorrect: 0,
            Skipped: 0,
            'Avg Time (sec)': 0,
            'Formula Errors': 0,
          },
        ];
  const wsWeakness = XLSX.utils.json_to_sheet(weaknessRows);
  setAutoColWidths(wsWeakness, [18, 36, 26, 20, 14, 14, 10, 10, 10, 10, 15, 15]);
  XLSX.utils.book_append_sheet(wb, wsWeakness, 'Concept Mastery');

  // Sheet 4: Daily Study Log
  const dailyRows =
    dailyLogs.length > 0
      ? dailyLogs.map((d) => {
          const dayGraded = d.correctAnswers + d.incorrectAnswers;
          const dayAcc = dayGraded > 0 ? Math.round((d.correctAnswers / dayGraded) * 1000) / 10 : 0;
          return {
            'Date (IST)': d.dateKey,
            'Questions Attempted': d.questionsAttempted,
            'Questions Completed': d.questionsCompleted,
            Correct: d.correctAnswers,
            Incorrect: d.incorrectAnswers,
            'Accuracy (%)': dayAcc,
            'Practice Time': formatDurationHuman(d.practiceDurationSec),
            'Mock Time': formatDurationHuman(d.mockDurationSec),
            'Concepts Studied': (d.conceptsStudied ?? []).length,
          };
        })
      : [
          {
            'Date (IST)': today,
            'Questions Attempted': 0,
            'Questions Completed': 0,
            Correct: 0,
            Incorrect: 0,
            'Accuracy (%)': 0,
            'Practice Time': '0m',
            'Mock Time': '0m',
            'Concepts Studied': 0,
          },
        ];
  const wsDaily = XLSX.utils.json_to_sheet(dailyRows);
  setAutoColWidths(wsDaily, [14, 20, 20, 10, 10, 14, 16, 14, 18]);
  XLSX.utils.book_append_sheet(wb, wsDaily, 'Daily Study Log');

  // Sheet 5: Recent Sessions
  const sessionRows =
    sessions.length > 0
      ? sessions.map((s) => ({
          'Session Title': s.title,
          Mode: s.mode,
          Questions: s.questionCount,
          'Correct Count': s.correctCount,
          'Accuracy (%)': s.accuracy,
          Duration: formatDurationHuman(s.durationSeconds),
          Status: s.status,
        }))
      : [
          {
            'Session Title': 'No sessions recorded yet',
            Mode: '-',
            Questions: 0,
            'Correct Count': 0,
            'Accuracy (%)': 0,
            Duration: '0m',
            Status: '-',
          },
        ];
  const wsSessions = XLSX.utils.json_to_sheet(sessionRows);
  setAutoColWidths(wsSessions, [36, 12, 12, 14, 14, 14, 14]);
  XLSX.utils.book_append_sheet(wb, wsSessions, 'Recent Sessions');

  const filename = `SSC_Math_Study_Report_${today}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

export function exportPyqListExcel(
  questions: CanonicalQuestion[],
  filenamePrefix = 'SSC_Math_PYQs',
): string {
  const wb = XLSX.utils.book_new();
  const today = getTodayStamp();

  const rows = questions.map((q) => ({
    'PYQ ID': q.canonicalId,
    Exam: q.examMetadata.examName,
    Year: q.examMetadata.examYear ?? '',
    Tier: q.examMetadata.tier ?? '',
    Shift: q.examMetadata.shift ?? '',
    Chapter: q.chapterNameEn ?? q.chapterNameHi ?? '',
    Concept: q.conceptNameEn ?? q.conceptNameHi ?? '',
    Difficulty: q.derivedDifficulty,
    Question: formatCellText(q.questionText),
    'Option A': formatCellText(q.options?.a, 400),
    'Option B': formatCellText(q.options?.b, 400),
    'Option C': formatCellText(q.options?.c, 400),
    'Option D': formatCellText(q.options?.d, 400),
    'Correct Option': q.correctAnswer ? q.correctAnswer.toUpperCase() : '',
    Solution: formatCellText(q.hasSolution ? q.solution : 'Not Available', 2500),
  }));

  const ws = XLSX.utils.json_to_sheet(rows);
  setAutoColWidths(ws, [16, 14, 8, 10, 14, 24, 28, 12, 62, 22, 22, 22, 22, 14, 56]);
  XLSX.utils.book_append_sheet(wb, ws, 'SSC Math PYQs');

  const filename = `${filenamePrefix}_${today}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}
