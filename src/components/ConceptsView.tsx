import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  FileText,
  Lightbulb,
  Play,
  Search,
  Share2,
  Sparkles,
} from 'lucide-react';
import { cachedApiGet } from '../services/apiClient';
import type {
  ChapterItem,
  ConceptItem,
  FormulaItem,
  RuleItem,
  SolvedExampleItem,
  TrickItem,
} from '../types/content';
import { buildShareUrl, copyLinkToClipboard } from '../utils/shareLink';
import { RichMathContent } from './RichMathContent';

interface ConceptsViewProps {
  chapters: ChapterItem[];
  concepts: ConceptItem[];
  completedConceptIds?: string[];
  initialChapterId?: string;
  initialConceptId?: string;
  onSelectConcept?: (chapterId: string, conceptId: string, conceptName: string, chapterName: string) => void;
  onStartPracticeConcepts: (conceptIds: string[]) => void;
}

type NoteSectionTab = 'ALL' | 'FORMULAS' | 'RULES' | 'TRICKS' | 'EXAMPLES';

export function ConceptsView({
  chapters,
  concepts,
  completedConceptIds = [],
  initialChapterId,
  initialConceptId,
  onSelectConcept,
  onStartPracticeConcepts,
}: ConceptsViewProps) {
  const defaultConcept = useMemo(() => {
    if (initialConceptId) {
      const exact = concepts.find((c) => c.conceptId === initialConceptId);
      if (exact) return exact;
    }
    if (initialChapterId) {
      const inChapter = concepts.find((c) => c.chapterId === initialChapterId);
      if (inChapter) return inChapter;
    }
    return concepts[0] ?? null;
  }, [concepts, initialChapterId, initialConceptId]);

  const [selectedChapterId, setSelectedChapterId] = useState<string>(
    defaultConcept?.chapterId ?? chapters[0]?.chapterId ?? '',
  );
  const [selectedConceptId, setSelectedConceptId] = useState<string>(
    defaultConcept?.conceptId ?? '',
  );
  const [searchTerm, setSearchTerm] = useState('');
  const [noteTab, setNoteTab] = useState<NoteSectionTab>('ALL');

  const [formulas, setFormulas] = useState<FormulaItem[]>([]);
  const [rules, setRules] = useState<RuleItem[]>([]);
  const [tricks, setTricks] = useState<TrickItem[]>([]);
  const [examples, setExamples] = useState<SolvedExampleItem[]>([]);
  const [isChapterFallback, setIsChapterFallback] = useState(false);
  const [loadingNotes, setLoadingNotes] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    if (initialConceptId) {
      const found = concepts.find((c) => c.conceptId === initialConceptId);
      if (found) {
        setSelectedChapterId(found.chapterId);
        setSelectedConceptId(found.conceptId);
        return;
      }
    }
    if (initialChapterId && chapters.some((ch) => ch.chapterId === initialChapterId)) {
      setSelectedChapterId(initialChapterId);
      const first = concepts.find((c) => c.chapterId === initialChapterId);
      if (first) setSelectedConceptId(first.conceptId);
    }
  }, [initialChapterId, initialConceptId, chapters, concepts]);

  const completedSet = useMemo(() => new Set(completedConceptIds), [completedConceptIds]);
  const chapterMap = useMemo(() => new Map(chapters.map((ch) => [ch.chapterId, ch])), [chapters]);

  const visibleConcepts = useMemo(() => {
    let list = selectedChapterId
      ? concepts.filter((c) => c.chapterId === selectedChapterId)
      : concepts;
    if (searchTerm.trim()) {
      const q = searchTerm.trim().toLowerCase();
      list = concepts.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          (c.nameHi ?? '').toLowerCase().includes(q) ||
          (chapterMap.get(c.chapterId)?.nameEn ?? '').toLowerCase().includes(q),
      );
    }
    return list;
  }, [concepts, selectedChapterId, searchTerm, chapterMap]);

  const activeConcept = useMemo(
    () => concepts.find((c) => c.conceptId === selectedConceptId) ?? visibleConcepts[0] ?? null,
    [concepts, selectedConceptId, visibleConcepts],
  );

  const activeChapter = activeConcept
    ? chapterMap.get(activeConcept.chapterId) ?? null
    : chapterMap.get(selectedChapterId) ?? null;

  useEffect(() => {
    if (!activeConcept) return;
    let active = true;
    setLoadingNotes(true);
    setIsChapterFallback(false);

    const cid = encodeURIComponent(activeConcept.conceptId);
    const chId = encodeURIComponent(activeConcept.chapterId);

    Promise.all([
      cachedApiGet<{ items: FormulaItem[] }>(`/api/content/formulas?conceptId=${cid}&limit=30`),
      cachedApiGet<{ items: RuleItem[] }>(`/api/content/rules?conceptId=${cid}&limit=30`),
      cachedApiGet<{ items: TrickItem[] }>(`/api/content/tricks?conceptId=${cid}&limit=30`),
      cachedApiGet<{ items: SolvedExampleItem[] }>(`/api/content/examples?conceptId=${cid}&limit=20`),
    ])
      .then(async ([fRes, rRes, tRes, eRes]) => {
        if (!active) return;
        const totalDirect =
          fRes.items.length + rRes.items.length + tRes.items.length + eRes.items.length;

        if (totalDirect > 0) {
          setFormulas(fRes.items);
          setRules(rRes.items);
          setTricks(tRes.items);
          setExamples(eRes.items);
          return;
        }

        const [cf, cr, ct, ce] = await Promise.all([
          cachedApiGet<{ items: FormulaItem[] }>(`/api/content/formulas?chapterId=${chId}&limit=20`),
          cachedApiGet<{ items: RuleItem[] }>(`/api/content/rules?chapterId=${chId}&limit=20`),
          cachedApiGet<{ items: TrickItem[] }>(`/api/content/tricks?chapterId=${chId}&limit=20`),
          cachedApiGet<{ items: SolvedExampleItem[] }>(`/api/content/examples?chapterId=${chId}&limit=12`),
        ]);
        if (!active) return;
        setIsChapterFallback(
          cf.items.length + cr.items.length + ct.items.length + ce.items.length > 0,
        );
        setFormulas(cf.items);
        setRules(cr.items);
        setTricks(ct.items);
        setExamples(ce.items);
      })
      .catch(() => {
        if (!active) return;
        setFormulas([]);
        setRules([]);
        setTricks([]);
        setExamples([]);
      })
      .finally(() => {
        if (active) setLoadingNotes(false);
      });

    return () => {
      active = false;
    };
  }, [activeConcept?.conceptId, activeConcept?.chapterId]);

  const handleChooseChapter = (chId: string) => {
    setSelectedChapterId(chId);
    setSearchTerm('');
    const first = concepts.find((c) => c.chapterId === chId);
    if (first) {
      setSelectedConceptId(first.conceptId);
      const ch = chapterMap.get(chId);
      onSelectConcept?.(chId, first.conceptId, first.name, ch?.nameEn ?? chId);
    }
  };

  const handleChooseConcept = (con: ConceptItem) => {
    setSelectedChapterId(con.chapterId);
    setSelectedConceptId(con.conceptId);
    setNoteTab('ALL');
    const ch = chapterMap.get(con.chapterId);
    onSelectConcept?.(con.chapterId, con.conceptId, con.name, ch?.nameEn ?? con.chapterId);
  };

  const handleShareConcept = async () => {
    if (!activeConcept) return;
    const url = buildShareUrl({
      tab: 'concepts',
      chapterId: activeConcept.chapterId,
      conceptId: activeConcept.conceptId,
    });
    const ok = await copyLinkToClipboard(url);
    if (ok) {
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2200);
    }
  };

  const showFormulas = noteTab === 'ALL' || noteTab === 'FORMULAS';
  const showRules = noteTab === 'ALL' || noteTab === 'RULES';
  const showTricks = noteTab === 'ALL' || noteTab === 'TRICKS';
  const showExamples = noteTab === 'ALL' || noteTab === 'EXAMPLES';

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Header Banner */}
      <div className="clay-card p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-extrabold text-[var(--accent-indigo)]">
            <BookOpen className="w-4 h-4" />
            <span>Study Notes &amp; Revision Hub</span>
          </div>
          <h1 className="text-xl font-extrabold text-[var(--text-primary)]">Concepts</h1>
          <p className="text-xs sm:text-sm text-[var(--text-muted)]">
            {chapters.length} Chapters · {concepts.length} Concepts · Pure Hindi Formulas, Rules, Tricks &amp; Solved Examples
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-3.5" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search chapters or concepts..."
            aria-label="Search concepts"
            className="clay-inset w-full min-h-[44px] pl-10 pr-4 py-2.5 text-xs sm:text-sm font-medium text-[var(--text-primary)] focus:outline-none"
          />
        </div>
      </div>

      {/* Mobile & Tablet Quick Pickers (< lg) */}
      <div className="lg:hidden clay-card p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-bold text-[var(--text-muted)]">Chapter</label>
            <select
              value={selectedChapterId}
              onChange={(e) => handleChooseChapter(e.target.value)}
              aria-label="Select Chapter"
              className="clay-inset w-full min-h-[44px] px-3.5 py-2.5 text-xs sm:text-sm font-bold text-[var(--text-primary)] focus:outline-none"
            >
              {chapters.map((ch) => (
                <option key={ch.chapterId} value={ch.chapterId}>
                  {ch.nameEn}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-bold text-[var(--text-muted)]">
              Concept ({visibleConcepts.length})
            </label>
            <select
              value={activeConcept?.conceptId ?? ''}
              onChange={(e) => {
                const found = concepts.find((c) => c.conceptId === e.target.value);
                if (found) handleChooseConcept(found);
              }}
              aria-label="Select Concept"
              className="clay-inset w-full min-h-[44px] px-3.5 py-2.5 text-xs sm:text-sm font-bold text-[var(--text-primary)] focus:outline-none"
            >
              {visibleConcepts.map((c) => (
                <option key={c.conceptId} value={c.conceptId}>
                  {c.name} ({c.readyPyqCount ?? 0} PYQs)
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Main Split Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Desktop Sidebar Navigator (lg+) */}
        <aside className="hidden lg:flex lg:col-span-4 clay-card p-5 flex-col gap-4 sticky top-24 max-h-[calc(100vh-7.5rem)]">
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-[var(--text-muted)]">Chapter</label>
            <select
              value={selectedChapterId}
              onChange={(e) => handleChooseChapter(e.target.value)}
              aria-label="Filter by Chapter"
              className="clay-inset w-full px-3.5 py-2.5 text-xs font-bold text-[var(--text-primary)] focus:outline-none"
            >
              {chapters.map((ch) => (
                <option key={ch.chapterId} value={ch.chapterId}>
                  {ch.nameEn} ({ch.readyPyqCount ?? 0})
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center justify-between text-xs font-bold text-[var(--text-muted)]">
            <span>{searchTerm.trim() ? 'Matching Concepts' : 'Chapter Concepts'}</span>
            <span className="font-mono tabular-nums">{visibleConcepts.length}</span>
          </div>

          <div className="space-y-1.5 overflow-y-auto pr-1 flex-1">
            {visibleConcepts.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)] py-4 text-center">No concepts matched.</p>
            ) : (
              visibleConcepts.map((con) => {
                const isSelected = activeConcept?.conceptId === con.conceptId;
                const isMastered = completedSet.has(con.conceptId);
                return (
                  <button
                    key={con.conceptId}
                    type="button"
                    onClick={() => handleChooseConcept(con)}
                    className={`w-full text-left px-3.5 py-2.5 rounded-2xl text-xs transition-all flex items-center justify-between gap-2 ${
                      isSelected ? 'clay-chip-active' : 'clay-card-sm text-[var(--text-primary)] hover:-translate-y-0.5'
                    }`}
                  >
                    <span className="font-semibold truncate">{con.name}</span>
                    <span className="font-mono opacity-80 tabular-nums shrink-0 flex items-center gap-1">
                      {isMastered && <Check className="w-3 h-3 text-emerald-600" />}
                      <span>{con.readyPyqCount ?? 0}</span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Concept Study Notes Workspace */}
        <section className="lg:col-span-8 space-y-5">
          {!activeConcept ? (
            <div className="clay-card p-10 text-center text-sm text-[var(--text-muted)]">
              Select a concept to view Hindi study notes, formulas, rules, and short tricks.
            </div>
          ) : (
            <>
              {/* Concept Title & Actions */}
              <div className="clay-card p-5 sm:p-7 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="text-xs font-bold text-[var(--deep-rose)]">
                      {activeChapter?.nameEn ?? activeConcept.chapterId}
                      {activeChapter?.nameHi ? ` · ${activeChapter.nameHi}` : ''}
                    </div>
                    <h2 className="text-lg sm:text-xl font-extrabold text-[var(--text-primary)]">
                      {activeConcept.name}
                    </h2>
                    {activeConcept.nameHi && activeConcept.nameHi !== activeConcept.name && (
                      <div className="text-xs font-semibold text-[var(--text-muted)]">
                        {activeConcept.nameHi}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleShareConcept()}
                      className="clay-btn-soft min-h-[44px] sm:min-h-0 px-4 py-2 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
                    >
                      {copiedLink ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Link Copied</span>
                        </>
                      ) : (
                        <>
                          <Share2 className="w-3.5 h-3.5 text-[var(--deep-rose)]" />
                          <span>Share Concept</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => onStartPracticeConcepts([activeConcept.conceptId])}
                      className="clay-btn-primary min-h-[44px] sm:min-h-0 px-4 py-2 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>Practice ({activeConcept.readyPyqCount ?? 0} PYQs)</span>
                    </button>
                  </div>
                </div>

                {/* Concept Overview (Pure Hindi) */}
                {activeConcept.summaryHi && (
                  <div className="clay-inset p-4 sm:p-5 space-y-1.5">
                    <div className="text-xs font-extrabold text-[var(--deep-rose)]">
                      Concept Overview
                    </div>
                    <RichMathContent
                      text={activeConcept.summaryHi}
                      className="text-sm leading-relaxed text-[var(--text-primary)] font-medium"
                    />
                  </div>
                )}

                {/* Section Filter Tabs */}
                <div className="flex flex-wrap gap-2 pt-1">
                  {(
                    [
                      { id: 'ALL', label: 'All Notes' },
                      { id: 'FORMULAS', label: `Formulas (${formulas.length})` },
                      { id: 'RULES', label: `Rules (${rules.length})` },
                      { id: 'TRICKS', label: `Short Tricks (${tricks.length})` },
                      { id: 'EXAMPLES', label: `Solved Examples (${examples.length})` },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setNoteTab(item.id)}
                      className={`min-h-[40px] sm:min-h-0 px-3.5 py-2 text-xs font-bold rounded-2xl transition-all whitespace-nowrap ${
                        noteTab === item.id ? 'clay-chip-active' : 'clay-btn-soft'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {isChapterFallback && (
                <div className="clay-inset px-4 py-3 text-xs font-semibold text-[var(--text-muted)]">
                  Showing chapter-level study notes for {activeChapter?.nameEn ?? 'this chapter'}.
                </div>
              )}

              {loadingNotes ? (
                <div className="clay-card p-6 space-y-3">
                  <div className="h-4 w-40 skeleton-bar" />
                  <div className="h-16 w-full skeleton-bar" />
                  <div className="h-16 w-full skeleton-bar" />
                </div>
              ) : (
                <div className="space-y-5">
                  {showFormulas && formulas.length > 0 && (
                    <div className="clay-card p-5 sm:p-6 space-y-3">
                      <div className="flex items-center gap-2 text-sm font-extrabold text-[var(--text-primary)]">
                        <FileText className="w-4 h-4 text-[var(--accent-indigo)]" />
                        <span>Key Formulas ({formulas.length})</span>
                      </div>
                      <div className="stagger-grid grid grid-cols-1 md:grid-cols-2 gap-3">
                        {formulas.map((f) => (
                          <div key={f.formulaId} className="clay-inset p-4">
                            <RichMathContent
                              text={f.formulaText}
                              className="text-sm leading-relaxed text-[var(--text-primary)]"
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {showRules && rules.length > 0 && (
                    <div className="clay-card p-5 sm:p-6 space-y-3">
                      <div className="flex items-center gap-2 text-sm font-extrabold text-[var(--text-primary)]">
                        <BookOpen className="w-4 h-4 text-[var(--accent-indigo)]" />
                        <span>Rules &amp; Theorems ({rules.length})</span>
                      </div>
                      <div className="space-y-3">
                        {rules.map((r) => (
                          <div key={r.ruleId} className="clay-inset p-4">
                            <RichMathContent
                              text={r.ruleText}
                              className="text-sm leading-relaxed text-[var(--text-primary)]"
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {showTricks && tricks.length > 0 && (
                    <div className="clay-card p-5 sm:p-6 space-y-3">
                      <div className="flex items-center gap-2 text-sm font-extrabold text-[var(--text-primary)]">
                        <Sparkles className="w-4 h-4 text-[var(--accent-amber)]" />
                        <span>Short Tricks ({tricks.length})</span>
                      </div>
                      <div className="space-y-3">
                        {tricks.map((t) => (
                          <div key={t.trickId} className="clay-inset p-4">
                            <RichMathContent
                              text={t.trickText}
                              className="text-sm leading-relaxed text-[var(--text-primary)]"
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {showExamples && examples.length > 0 && (
                    <div className="clay-card p-5 sm:p-6 space-y-3">
                      <div className="flex items-center gap-2 text-sm font-extrabold text-[var(--text-primary)]">
                        <Lightbulb className="w-4 h-4 text-[var(--accent-amber)]" />
                        <span>Solved Examples ({examples.length})</span>
                      </div>
                      <div className="space-y-3">
                        {examples.map((ex) => (
                          <div key={ex.exampleId} className="clay-inset p-4">
                            <RichMathContent
                              text={ex.exampleText}
                              className="text-sm leading-relaxed text-[var(--text-primary)]"
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {formulas.length === 0 &&
                    rules.length === 0 &&
                    tricks.length === 0 &&
                    examples.length === 0 &&
                    !activeConcept.summaryHi && (
                      <div className="clay-card p-8 text-center text-sm text-[var(--text-muted)]">
                        No study notes available for this concept yet.
                      </div>
                    )}
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
