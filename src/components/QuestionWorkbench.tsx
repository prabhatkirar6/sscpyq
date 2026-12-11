import { useEffect, useState } from 'react';
import {
  Bookmark,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  Lightbulb,
  Loader2,
  Send,
  Share2,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import { getReadableErrorMessage } from '../lib/firebase';
import { apiFetch } from '../services/apiClient';
import { isVerifiedAnswerStatus } from '../services/studentDataService';
import type { AskAiAction, AskAiResponse, CanonicalQuestion } from '../types/content';
import { buildShareUrl, copyLinkToClipboard } from '../utils/shareLink';
import { RichMathContent } from './RichMathContent';

interface QuestionWorkbenchProps {
  question: CanonicalQuestion;
  index: number;
  total: number;
  selectedOption: string | undefined;
  submittedOutcome?: 'CORRECT' | 'INCORRECT' | 'SKIPPED' | null;
  submittingAnswer?: boolean;
  isBookmarked: boolean;
  canGoPrevious: boolean;
  canGoNext: boolean;
  hideImmediateAnswer?: boolean;
  onSelectOption: (optionKey: 'a' | 'b' | 'c' | 'd') => void;
  onSubmitAnswer?: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onToggleBookmark: () => void;
}

const INLINE_AI_MODES: { action: AskAiAction; label: string }[] = [
  { action: 'DETAILED_SOLUTION', label: 'Detailed Steps' },
  { action: 'SHORT_TRICK', label: 'Short Trick' },
  { action: 'EXPLAIN_CONCEPT', label: 'Explain Concept' },
  { action: 'SIMPLE_HINDI', label: 'Simple Hindi' },
  { action: 'WHY_OTHERS_WRONG', label: 'Why Others Wrong' },
  { action: 'EXPLAIN_MISTAKE', label: 'Explain My Mistake' },
  { action: 'SIMILAR_EXAMPLE', label: 'Similar Example' },
];

export function getDifficultyLabel(level: string): string {
  if (level === 'Easy' || level === 'Moderate' || level === 'Hard') return level;
  return level || 'Moderate';
}

export function QuestionWorkbench({
  question,
  index,
  total,
  selectedOption,
  submittedOutcome,
  submittingAnswer = false,
  isBookmarked,
  canGoPrevious,
  canGoNext,
  hideImmediateAnswer = false,
  onSelectOption,
  onSubmitAnswer,
  onPrevious,
  onNext,
  onToggleBookmark,
}: QuestionWorkbenchProps) {
  const [showTrickPanel, setShowTrickPanel] = useState(false);
  const [showSolutionPanel, setShowSolutionPanel] = useState(false);
  const [copiedShare, setCopiedShare] = useState(false);

  const [aiOpen, setAiOpen] = useState(false);
  const [aiAction, setAiAction] = useState<AskAiAction>('DETAILED_SOLUTION');
  const [aiCustomPrompt, setAiCustomPrompt] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<AskAiResponse | null>(null);

  useEffect(() => {
    setShowTrickPanel(false);
    setShowSolutionPanel(false);
    setCopiedShare(false);
    setAiOpen(false);
    setAiAction('DETAILED_SOLUTION');
    setAiCustomPrompt('');
    setAiLoading(false);
    setAiError(null);
    setAiResult(null);
  }, [question.canonicalId]);

  const handleShareQuestion = async () => {
    const url = buildShareUrl({ tab: 'pyq_index', qId: question.canonicalId });
    const ok = await copyLinkToClipboard(url);
    if (ok) {
      setCopiedShare(true);
      window.setTimeout(() => setCopiedShare(false), 2000);
    }
  };

  const runInlineAi = async (action: AskAiAction, extraPrompt?: string) => {
    setAiOpen(true);
    setAiAction(action);
    setAiLoading(true);
    setAiError(null);
    try {
      const data = await apiFetch<AskAiResponse>('/api/ai/ask', {
        method: 'POST',
        body: JSON.stringify({
          canonicalId: question.canonicalId,
          action,
          userAnswer: selectedOption ?? null,
          customPrompt: extraPrompt ?? aiCustomPrompt,
        }),
      });
      setAiResult(data);
    } catch (err) {
      setAiError(getReadableErrorMessage(err, 'Unable to generate explanation.'));
    } finally {
      setAiLoading(false);
    }
  };

  const handleToggleInlineAi = () => {
    if (aiOpen) {
      setAiOpen(false);
      return;
    }
    const defaultAction: AskAiAction =
      submittedOutcome === 'INCORRECT' ? 'EXPLAIN_MISTAKE' : 'DETAILED_SOLUTION';
    if (aiResult && aiAction === defaultAction) {
      setAiOpen(true);
      return;
    }
    void runInlineAi(defaultAction);
  };

  const isAnswerAuthoritative = isVerifiedAnswerStatus(question.answerStatus);

  const hasSubmitted = Boolean(submittedOutcome);
  const optionKeys: ('a' | 'b' | 'c' | 'd')[] = ['a', 'b', 'c', 'd'];

  const chapterTitle = question.chapterNameEn ?? question.chapterNameHi ?? 'Mathematics';
  const conceptTitle = question.conceptNameEn ?? question.conceptNameHi;
  const matchedTricks = question.relatedTricks ?? [];
  const matchedFormulas = question.relatedFormulas ?? [];
  const matchedRules = question.relatedRules ?? [];

  return (
    <div key={question.canonicalId} className="clay-card p-4 sm:p-6 lg:p-8 space-y-5 sm:space-y-6 animate-question-enter">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 sm:gap-4 pb-4 border-b border-[var(--border-glow)]">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)] font-semibold">
            <span className="font-mono font-extrabold text-[var(--text-primary)] tabular-nums">
              Question {index + 1} / {total}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-bold text-[var(--deep-rose)]">{question.examMetadata.examName}</span>
            {question.examMetadata.examYear !== null && (
              <>
                <span aria-hidden="true">·</span>
                <span>{question.examMetadata.examYear}</span>
              </>
            )}
            {question.examMetadata.tier && (
              <>
                <span aria-hidden="true">·</span>
                <span>{question.examMetadata.tier}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="clay-inset px-2.5 py-0.5 text-[var(--text-primary)] text-[11px] font-bold">
              {getDifficultyLabel(question.derivedDifficulty)}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-muted)]">
            <span className="font-bold text-[var(--text-primary)]">{chapterTitle}</span>
            {conceptTitle && (
              <>
                <span aria-hidden="true">/</span>
                <span>{conceptTitle}</span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleShareQuestion()}
            className="clay-btn-soft min-h-[44px] sm:min-h-0 px-3.5 py-2 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
            aria-label="Share Question Link"
          >
            {copiedShare ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Share2 className="w-3.5 h-3.5 text-[var(--deep-rose)]" />
                <span>Share</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onToggleBookmark}
            className={`min-h-[44px] sm:min-h-0 px-4 py-2 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-all ${
              isBookmarked ? 'clay-chip-active rounded-2xl' : 'clay-btn-soft'
            }`}
          >
            <Bookmark className={`w-3.5 h-3.5 ${isBookmarked ? 'fill-current' : ''}`} />
            <span>{isBookmarked ? 'Saved' : 'Save'}</span>
          </button>
        </div>
      </div>

      {/* Question Statement (Pure Hindi Learning Content) */}
      <RichMathContent
        text={question.questionText}
        className="text-[15px] sm:text-[16px] leading-relaxed text-[var(--text-primary)] font-semibold"
      />

      {/* Four Options — Instant Answer Evaluation on Click */}
      {question.options ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {optionKeys.map((key) => {
            const val = question.options?.[key];
            const isSelected = selectedOption === key;
            const isCorrect =
              hasSubmitted && !hideImmediateAnswer && isAnswerAuthoritative && question.correctAnswer === key;
            const isWrongSelected =
              hasSubmitted &&
              !hideImmediateAnswer &&
              isAnswerAuthoritative &&
              isSelected &&
              question.correctAnswer !== key;

            let cardStyle = 'clay-card-sm hover:-translate-y-0.5 text-[var(--text-primary)]';
            if (isCorrect) {
              cardStyle = 'rounded-[20px] border-2 border-emerald-500 bg-emerald-500/15 text-emerald-900 dark:text-emerald-200 font-bold animate-option-pop';
            } else if (isWrongSelected) {
              cardStyle = 'rounded-[20px] border-2 border-red-500 bg-red-500/15 text-red-900 dark:text-red-200 font-bold animate-gentle-shake';
            } else if (isSelected) {
              cardStyle = 'clay-chip-active rounded-[20px]';
            }

            return (
              <button
                key={key}
                type="button"
                disabled={hasSubmitted && !hideImmediateAnswer}
                onClick={() => onSelectOption(key)}
                className={`text-left min-h-[48px] px-4 py-3.5 transition-all duration-150 active:scale-[0.99] flex items-start gap-3 ${cardStyle}`}
              >
                <span className="font-mono text-xs font-extrabold uppercase mt-0.5 shrink-0 px-2.5 py-1 rounded-xl clay-inset text-[var(--text-primary)]">
                  {key}
                </span>
                <div className="text-sm leading-snug flex-1">
                  <RichMathContent text={val} />
                </div>
                {isCorrect && <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />}
                {isWrongSelected && <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="clay-inset p-4 text-sm text-[var(--text-muted)]">
          इस प्रश्न के विकल्प उपलब्ध नहीं हैं।
        </div>
      )}

      {/* Immediate Feedback Banner */}
      {hasSubmitted && !hideImmediateAnswer && isAnswerAuthoritative && (
        <div
          className={`p-4 rounded-2xl border text-sm flex items-start gap-3 animate-panel-reveal ${
            submittedOutcome === 'CORRECT'
              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-900 dark:text-emerald-200'
              : 'border-red-500/40 bg-red-500/15 text-red-900 dark:text-red-200'
          }`}
        >
          {submittedOutcome === 'CORRECT' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
          ) : (
            <XCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
          )}
          <div>
            {submittedOutcome === 'CORRECT' ? (
              <span>
                <strong>Correct Answer!</strong> Option ({question.correctAnswer?.toUpperCase()}) is right.
              </span>
            ) : (
              <span>
                <strong>Incorrect Answer.</strong> You selected ({selectedOption?.toUpperCase() || '-'}). Correct option is ({question.correctAnswer?.toUpperCase()}).
              </span>
            )}
          </div>
        </div>
      )}

      {/* Primary Action Controls */}
      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-3 pt-4 border-t border-[var(--border-glow)]">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!canGoPrevious}
            onClick={onPrevious}
            className="clay-btn-soft min-h-[44px] sm:min-h-0 px-4 py-2 text-xs font-bold disabled:opacity-40 flex items-center gap-1.5 whitespace-nowrap"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>Previous</span>
          </button>

          {hideImmediateAnswer && !hasSubmitted && onSubmitAnswer && (
            <button
              type="button"
              disabled={!selectedOption || submittingAnswer}
              onClick={onSubmitAnswer}
              className="clay-btn-primary min-h-[44px] sm:min-h-0 px-5 py-2 text-xs font-bold disabled:opacity-40 whitespace-nowrap"
            >
              {submittingAnswer ? 'Checking...' : 'Check Answer'}
            </button>
          )}

          <button
            type="button"
            disabled={!canGoNext}
            onClick={onNext}
            className="clay-btn-soft min-h-[44px] sm:min-h-0 px-4 py-2 text-xs font-bold disabled:opacity-40 flex items-center gap-1.5 whitespace-nowrap"
          >
            <span>Next</span>
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowTrickPanel((v) => !v)}
            className={`min-h-[44px] sm:min-h-0 px-3.5 py-2 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap ${
              showTrickPanel ? 'clay-chip-active rounded-2xl' : 'clay-btn-soft'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5 text-[var(--accent-amber)]" />
            <span>Short Trick</span>
          </button>

          <button
            type="button"
            onClick={() => setShowSolutionPanel((v) => !v)}
            className={`min-h-[44px] sm:min-h-0 px-3.5 py-2 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap ${
              showSolutionPanel ? 'clay-chip-active rounded-2xl' : 'clay-btn-soft'
            }`}
          >
            <Eye className="w-3.5 h-3.5 text-[var(--accent-indigo)]" />
            <span>Detailed Steps</span>
          </button>

          <button
            type="button"
            onClick={handleToggleInlineAi}
            className="clay-btn-primary min-h-[44px] sm:min-h-0 px-4 py-2 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{aiOpen ? 'Hide AI' : 'Ask AI'}</span>
          </button>
        </div>
      </div>

      {/* Inline Ask AI Section — Directly Below Buttons */}
      {aiOpen && (
        <div className="clay-inset p-4 sm:p-5 space-y-4 animate-panel-reveal">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-extrabold text-[var(--accent-indigo)]">
              <Sparkles className="w-4 h-4" />
              <span>AI Math Tutor (Inline)</span>
            </div>
            <button
              type="button"
              onClick={() => setAiOpen(false)}
              className="clay-btn-soft p-1.5 rounded-xl"
              aria-label="Close Inline AI"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            {INLINE_AI_MODES.map((item) => (
              <button
                key={item.action}
                type="button"
                disabled={aiLoading}
                onClick={() => void runInlineAi(item.action)}
                className={`px-3 py-1.5 text-xs font-bold rounded-xl transition-all whitespace-nowrap shrink-0 ${
                  aiAction === item.action && (aiResult || aiLoading)
                    ? 'clay-chip-active'
                    : 'clay-btn-soft'
                } disabled:opacity-50`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {aiLoading && (
            <div className="clay-card-sm p-4 flex items-center gap-3 text-xs sm:text-sm font-semibold text-[var(--text-muted)]">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--deep-rose)]" />
              <span>शुद्ध हिंदी में हल तैयार हो रहा है...</span>
            </div>
          )}

          {aiError && (
            <div className="clay-card-sm p-3.5 text-xs sm:text-sm text-red-700 dark:text-red-300 font-semibold">
              {aiError}
            </div>
          )}

          {aiResult && !aiLoading && (
            <div className="clay-card-sm p-4 sm:p-5 space-y-3 animate-panel-reveal">
              <div className="flex items-center gap-2 pb-2.5 border-b border-[var(--border-glow)] text-xs font-bold text-[var(--deep-rose)]">
                <Lightbulb className="w-4 h-4" />
                <span>
                  {aiResult.hasExtractedSolution
                    ? 'Verified Solution Breakdown'
                    : 'Concept & Formula Analysis'}
                </span>
              </div>
              <RichMathContent
                text={aiResult.explanation}
                className="text-sm font-medium text-[var(--text-primary)] leading-relaxed"
              />
              {aiResult.kbReferencesUsed.length > 0 && (
                <div className="pt-3 border-t border-[var(--border-glow)] space-y-1.5">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--text-primary)]">
                    <BookOpen className="w-3.5 h-3.5 text-[var(--accent-indigo)]" />
                    <span>Referenced Formulas &amp; Rules</span>
                  </div>
                  {aiResult.kbReferencesUsed.map((ref) => (
                    <div key={ref.id} className="text-xs text-[var(--text-muted)]">
                      <RichMathContent text={ref.snippet} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!aiCustomPrompt.trim() && !aiAction) return;
              void runInlineAi(aiAction, aiCustomPrompt);
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              value={aiCustomPrompt}
              onChange={(e) => setAiCustomPrompt(e.target.value)}
              placeholder="कोई और डाउट पूछें (Hindi/English)..."
              maxLength={400}
              className="clay-card-sm flex-1 px-3.5 py-2 text-xs sm:text-sm font-medium text-[var(--text-primary)] focus:outline-none"
            />
            <button
              type="submit"
              disabled={aiLoading}
              className="clay-btn-primary px-4 py-2 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              {aiLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              <span>Ask</span>
            </button>
          </form>
        </div>
      )}

      {/* Expandable Short Trick & Formulas Panel */}
      {showTrickPanel && (
        <div className="clay-inset p-5 space-y-4 animate-panel-reveal">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-[var(--text-primary)]">Question-Specific Short Trick</span>
            <button
              type="button"
              onClick={() => void runInlineAi('SHORT_TRICK')}
              className="text-xs font-bold text-[var(--deep-rose)] hover:underline"
            >
              Show Short Trick in AI ↓
            </button>
          </div>

          {matchedTricks.length > 0 ? (
            <ul className="space-y-2 text-xs text-[var(--text-primary)]">
              {matchedTricks.map((t) => (
                <li key={t.trickId} className="clay-card-sm p-3.5 leading-relaxed">
                  <RichMathContent text={t.trickText} />
                </li>
              ))}
            </ul>
          ) : (
            <div className="clay-card-sm p-4 space-y-2.5">
              <p className="text-xs font-semibold text-[var(--text-primary)] leading-relaxed">
                इस प्रश्न के लिए शॉर्ट ट्रिक मेथड उपलब्ध नहीं है। कृपया सही हल के लिए नीचे AI में Detailed Steps या Short Trick देखें।
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void runInlineAi('SHORT_TRICK')}
                  className="clay-btn-soft px-3.5 py-1.5 text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[var(--deep-rose)]" />
                  <span>AI Short Trick</span>
                </button>
                <button
                  type="button"
                  onClick={() => void runInlineAi('DETAILED_SOLUTION')}
                  className="clay-btn-primary px-3.5 py-1.5 text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Detailed Steps in AI</span>
                </button>
              </div>
            </div>
          )}

          {(matchedFormulas.length > 0 || matchedRules.length > 0) && (
            <div className="space-y-3 pt-2 border-t border-[var(--border-glow)] text-xs text-[var(--text-primary)]">
              {matchedFormulas.length > 0 && (
                <div className="space-y-1.5">
                  <div className="font-bold text-[var(--deep-rose)]">Key Formulas</div>
                  <ul className="space-y-1.5">
                    {matchedFormulas.map((f) => (
                      <li key={f.formulaId} className="clay-card-sm p-3 leading-relaxed">
                        <RichMathContent text={f.formulaText} />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {matchedRules.length > 0 && (
                <div className="space-y-1.5">
                  <div className="font-bold text-[var(--deep-rose)]">Rules</div>
                  <ul className="space-y-1.5">
                    {matchedRules.map((r) => (
                      <li key={r.ruleId} className="clay-card-sm p-3 leading-relaxed">
                        <RichMathContent text={r.ruleText} />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Expandable Detailed Steps Panel */}
      {showSolutionPanel && (
        <div className="clay-inset p-5 space-y-2.5 animate-panel-reveal">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-[var(--text-primary)]">Detailed Steps (Solution)</span>
            <button
              type="button"
              onClick={() => void runInlineAi('DETAILED_SOLUTION')}
              className="text-xs font-bold text-[var(--deep-rose)] hover:underline"
            >
              Detailed Steps in AI ↓
            </button>
          </div>
          {question.hasSolution && question.solution ? (
            <div className="clay-card-sm p-4 text-sm text-[var(--text-primary)] leading-relaxed">
              <RichMathContent text={question.solution} />
            </div>
          ) : (
            <div className="clay-card-sm p-4 text-xs text-[var(--text-muted)]">
              विस्तृत हल के लिए ऊपर &quot;Detailed Steps in AI&quot; पर क्लिक करें।
            </div>
          )}
        </div>
      )}
    </div>
  );
}
