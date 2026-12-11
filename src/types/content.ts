export type ExamFamily = 'SSC CGL' | 'SSC CHSL' | 'SSC GD' | 'SSC CPO';
export type EligibilityStatus = 'READY' | 'REVIEW_REQUIRED' | 'INELIGIBLE';
export type AnswerStatus =
  | 'SOURCE_VERIFIED'
  | 'MATHEMATICALLY_VERIFIED'
  | 'VERIFIED_TEXT'
  | 'VERIFICATION_REQUIRED'
  | 'ANSWER_MISSING'
  | 'AMBIGUOUS';

export type DifficultyLevel = 'Easy' | 'Moderate' | 'Hard';

export interface ChapterItem {
  chapterId: string;
  nameEn: string;
  nameHi: string;
  domain: string;
  topicIds: string[];
  counts: {
    notes: number;
    formulas: number;
    rules: number;
    tricks: number;
    examples: number;
    pyqs: number;
    tables: number;
    diagrams: number;
  };
  readyPyqCount?: number;
  totalCanonicalCount?: number;
}

export interface TopicItem {
  topicId: string;
  chapterId: string;
  name: string;
  nameHi?: string;
  subtopicIds: string[];
  counts: Record<string, number>;
  readyPyqCount?: number;
}

export interface SubtopicItem {
  subtopicId: string;
  topicId: string;
  chapterId: string;
  name: string;
  nameHi?: string;
  conceptIds: string[];
  counts: Record<string, number>;
  readyPyqCount?: number;
}

export interface ConceptItem {
  conceptId: string;
  subtopicId: string;
  topicId: string;
  chapterId: string;
  name: string;
  nameHi?: string;
  summaryHi?: string;
  pyqMatchKeywords?: string[];
  readyPyqCount?: number;
  totalCanonicalCount?: number;
  formulaCount?: number;
  ruleCount?: number;
  trickCount?: number;
  exampleCount?: number;
}

export interface FormulaItem {
  formulaId: string;
  sourcePdfId: string;
  sourcePdf: string;
  pageNumber: number;
  chapterId: string;
  topicId: string;
  subtopicId: string;
  conceptId: string;
  formulaText: string;
  verificationStatus: string;
}

export interface RuleItem {
  ruleId: string;
  sourcePdfId: string;
  sourcePdf: string;
  pageNumber: number;
  chapterId: string;
  topicId: string;
  subtopicId: string;
  conceptId: string;
  ruleText: string;
  verificationStatus: string;
}

export interface TrickItem {
  trickId: string;
  sourcePdfId: string;
  sourcePdf: string;
  pageNumber: number;
  chapterId: string;
  topicId: string;
  subtopicId: string;
  conceptId: string;
  trickText: string;
  applicableKeywords?: string[];
  verificationStatus: string;
}

export interface SolvedExampleItem {
  exampleId: string;
  sourcePdfId: string;
  sourcePdf: string;
  pageNumber: number;
  chapterId: string;
  topicId: string;
  subtopicId: string;
  conceptId: string;
  exampleText: string;
  verificationStatus: string;
}

export interface ExamMetadata {
  examName: string;
  examFamily: ExamFamily | 'OTHER';
  examCycle: number | null;
  examYear: number | null;
  examDate: string | null;
  tier: string | null;
  shift: string | null;
  paperSection: string | null;
  paperAuthenticityCategory: string;
  metadataStatus: string;
  flags: string[];
}

export interface AppearanceRef {
  rawContentId: string;
  examName: string;
  examCycle: number | null;
  examYear: number | null;
  examDate: string | null;
  tier: string | null;
  shift: string | null;
  paperAuthenticityCategory: string;
  originalQuestionNumber: number | null;
  originalQuestionId: string | null;
}

export interface SourceReference {
  rawContentId: string;
  sourcePdfId: string;
  sourcePdf: string;
  repoPath: string;
  pageNumber: number | null;
  extractionMethod: string;
  phase2VerificationStatus: string;
}

export interface CanonicalQuestion {
  canonicalId: string;
  primaryRawId: string;
  memberRawIds: string[];
  questionText: string;
  options: Record<'a' | 'b' | 'c' | 'd', string> | null;
  correctAnswer: string | null;
  answerStatus: AnswerStatus;
  independentSolverResult: string | null;
  hasSolution: boolean;
  solutionStatus: string;
  solutionSource: string | null;
  solution: string | null;
  chapterId: string | null;
  chapterNameEn: string | null;
  chapterNameHi?: string | null;
  topicId: string | null;
  topicNameEn: string | null;
  topicNameHi?: string | null;
  subtopicId: string | null;
  subtopicNameEn: string | null;
  subtopicNameHi?: string | null;
  conceptId: string | null;
  conceptNameEn: string | null;
  conceptNameHi?: string | null;
  conceptAuditStatus: string;
  derivedDifficulty: DifficultyLevel;
  examMetadata: ExamMetadata;
  appearances: AppearanceRef[];
  sourceReferences: SourceReference[];
  isMathematics: boolean;
  eligibilityStatus: EligibilityStatus;
  eligibilityReasons: string[];
  relatedTricks?: TrickItem[];
  relatedRules?: RuleItem[];
  relatedFormulas?: FormulaItem[];
}

export interface TaxonomyFacets {
  exams: { family: ExamFamily; countReady: number; countTotal: number }[];
  years: { year: string; countReady: number }[];
  tiers: { tier: string; countReady: number; countTotal: number }[];
  shifts: { shift: string; countReady: number }[];
  difficulties: { level: DifficultyLevel; countReady: number }[];
  counts: {
    chapters: number;
    topics: number;
    subtopics: number;
    concepts: number;
    formulas: number;
    rules: number;
    tricks: number;
    solvedExamples: number;
    totalCanonicalQuestions: number;
    readyQuestions: number;
    reviewRequiredQuestions: number;
    ineligibleQuestions: number;
  };
}

export type AskAiAction =
  | 'SHORT_TRICK'
  | 'DETAILED_SOLUTION'
  | 'EXPLAIN_CONCEPT'
  | 'SIMPLE_HINDI'
  | 'WHY_OTHERS_WRONG'
  | 'EXPLAIN_MISTAKE'
  | 'SIMILAR_EXAMPLE';

export interface AskAiResponse {
  explanation: string;
  modelUsed: string;
  sourceGrounded: boolean;
  hasExtractedSolution: boolean;
  answerVerified: boolean;
  kbReferencesUsed: { type: string; id: string; snippet: string }[];
}

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
  role: 'student' | 'admin';
  targetExam: ExamFamily;
  targetCycle: string;
  createdAt?: unknown;
  updatedAt?: unknown;
  lastLoginAt?: unknown;
}

export type NavTab =
  | 'dashboard'
  | 'concepts'
  | 'practice'
  | 'rapid10'
  | 'mock'
  | 'pyq_index'
  | 'weakness'
  | 'daily_log'
  | 'admin';

export interface LastActivityState {
  type: 'PRACTICE' | 'RAPID10' | 'MOCK' | 'CONCEPT' | 'PYQ';
  tab: Exclude<NavTab, 'admin'>;
  title: string;
  subtitle?: string;
  sessionId?: string;
  chapterId?: string;
  conceptId?: string;
  canonicalId?: string;
  currentIndex?: number;
  totalCount?: number;
  updatedAtMs: number;
}

export interface UserProgress {
  uid: string;
  pyqsSolved: number;
  pyqsAttempted: number;
  correctCount: number;
  incorrectCount: number;
  skippedCount: number;
  totalStudySeconds: number;
  currentStreak: number;
  longestStreak: number;
  lastStudyDate: string;
  completedConceptIds: string[];
  chapterSolvedCounts: Record<string, number>;
  lastActivity?: LastActivityState;
  updatedAt?: unknown;
}

export interface QuestionLedgerEntry {
  uid: string;
  canonicalId: string;
  status: 'ALLOCATED' | 'COMPLETED';
  allocatedSessionId: string;
  allocatedMode: 'PRACTICE' | 'RAPID10' | 'MOCK';
  lastAnswer: string;
  lastOutcome: 'CORRECT' | 'INCORRECT' | 'SKIPPED' | 'UNATTEMPTED';
  attemptCount: number;
  timeSpentSec: number;
  conceptId: string;
  chapterId: string;
  allocatedAt?: unknown;
  completedAt?: unknown;
  updatedAt?: unknown;
}

export interface DailyLogEntry {
  uid: string;
  dateKey: string;
  timezone: string;
  questionsAttempted: number;
  questionsCompleted: number;
  correctAnswers: number;
  incorrectAnswers: number;
  practiceDurationSec: number;
  mockDurationSec: number;
  conceptsStudied: string[];
  sessionsCount: number;
  updatedAt?: unknown;
}

export interface WeaknessRecord {
  uid: string;
  conceptId: string;
  chapterId: string;
  attempts: number;
  correct: number;
  incorrect: number;
  skipped: number;
  totalTimeSec: number;
  formulaErrors: number;
  recentOutcomes: string[];
  accuracy: number;
  classification: 'STRONG' | 'IMPROVING' | 'WEAK' | 'INSUFFICIENT_EVIDENCE';
  confidence: 'LOW' | 'MEDIUM' | 'HIGH';
  updatedAt?: unknown;
}

export interface BookmarkEntry {
  uid: string;
  canonicalId: string;
  chapterId: string;
  conceptId: string;
  examName: string;
  note: string;
  createdAt?: unknown;
}

export interface StudySessionLog {
  uid: string;
  sessionId: string;
  mode: 'PRACTICE' | 'RAPID10' | 'MOCK';
  title: string;
  chapterNames: string[];
  questionCount: number;
  correctCount: number;
  accuracy: number;
  durationSeconds: number;
  status: 'ACTIVE' | 'COMPLETED';
  createdAt?: unknown;
  completedAt?: unknown;
  updatedAt?: unknown;
}

export interface MockAttempt {
  uid: string;
  mockId: string;
  examName: ExamFamily;
  targetCycle: string;
  tier: string;
  label: string;
  compositionSummary: string;
  questionIds: string[];
  responses: Record<string, string>;
  questionStatuses: Record<string, 'not_visited' | 'not_answered' | 'answered' | 'marked' | 'answered_marked'>;
  markedForReview: string[];
  timeLimitSeconds: number;
  remainingSeconds: number;
  currentIndex: number;
  status: 'IN_PROGRESS' | 'SUBMITTED';
  score: number;
  correctCount: number;
  incorrectCount: number;
  unattemptedCount: number;
  accuracy: number;
  createdAt?: unknown;
  updatedAt?: unknown;
  submittedAt?: unknown;
}

export interface Rapid10Session {
  uid: string;
  sessionId: string;
  chapterIds: string[];
  topicIds: string[];
  conceptIds: string[];
  questionIds: string[];
  answers: Record<string, string>;
  outcomes: Record<string, 'CORRECT' | 'INCORRECT' | 'SKIPPED'>;
  conceptBreakdown: Record<string, { correct: number; total: number }>;
  status: 'ACTIVE' | 'COMPLETED';
  currentIndex?: number;
  score: number;
  correctCount: number;
  incorrectCount: number;
  accuracy: number;
  durationSeconds: number;
  createdAt?: unknown;
  updatedAt?: unknown;
  completedAt?: unknown;
}

export interface PracticeSession {
  uid: string;
  sessionId: string;
  filters: Record<string, string | number | boolean>;
  questionIds: string[];
  answers: Record<string, string>;
  outcomes: Record<string, 'CORRECT' | 'INCORRECT' | 'SKIPPED'>;
  status: 'ACTIVE' | 'COMPLETED';
  currentIndex?: number;
  correctCount: number;
  incorrectCount: number;
  durationSeconds: number;
  createdAt?: unknown;
  updatedAt?: unknown;
  completedAt?: unknown;
}

export interface ContentReviewOverride {
  canonicalId: string;
  reviewDecision: 'APPROVED_READY' | 'KEEP_REVIEW_REQUIRED' | 'MARK_INELIGIBLE';
  reviewedByUid: string;
  reviewedByEmail: string;
  notes: string;
  correctedAnswer?: string;
  correctedConceptId?: string;
  updatedAt?: unknown;
}
