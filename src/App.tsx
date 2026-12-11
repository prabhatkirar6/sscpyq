import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  BookMarked,
  BookOpen,
  Calendar,
  Check,
  FileSearch,
  LayoutDashboard,
  Loader2,
  LogIn,
  LogOut,
  Menu,
  Moon,
  Share2,
  Shield,
  Sun,
  Target,
  X,
  Zap,
} from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider, useTheme } from './context/ThemeContext';
import { getReadableErrorMessage } from './lib/firebase';
import { apiFetch } from './services/apiClient';
import {
  cacheTaxonomyOffline,
  getOfflineQuestionCount,
  readTaxonomyLocalSync,
  readTaxonomyOffline,
  syncOfflineStudyPack,
  type CachedTaxonomyPayload,
} from './services/offlineCacheService';
import { getUserProgress, saveLastActivity } from './services/studentDataService';
import type {
  CanonicalQuestion,
  MockAttempt,
  NavTab,
  PracticeSession,
  Rapid10Session,
  UserProgress,
} from './types/content';
import { buildShareUrl, copyLinkToClipboard, parseShareUrl, type ShareableTab } from './utils/shareLink';
import { ClayToggle } from './components/RichMathContent';
import { DashboardView } from './components/DashboardView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OfflineIndicator } from './components/OfflineIndicator';

const ConceptsView = lazy(() =>
  import('./components/ConceptsView').then((m) => ({ default: m.ConceptsView })),
);
const ContentAdminView = lazy(() =>
  import('./components/ContentAdminView').then((m) => ({ default: m.ContentAdminView })),
);
const DailyLogView = lazy(() =>
  import('./components/DailyLogView').then((m) => ({ default: m.DailyLogView })),
);
const MockTestEngineView = lazy(() =>
  import('./components/MockTestEngineView').then((m) => ({ default: m.MockTestEngineView })),
);
const PracticeEngineView = lazy(() =>
  import('./components/PracticeEngineView').then((m) => ({ default: m.PracticeEngineView })),
);
const PyqIndexView = lazy(() =>
  import('./components/PyqIndexView').then((m) => ({ default: m.PyqIndexView })),
);
const Rapid10View = lazy(() =>
  import('./components/Rapid10View').then((m) => ({ default: m.Rapid10View })),
);
const WeaknessAnalysisView = lazy(() =>
  import('./components/WeaknessAnalysisView').then((m) => ({ default: m.WeaknessAnalysisView })),
);

function ViewFallback() {
  return (
    <div className="clay-card p-10 flex items-center justify-center gap-3 text-sm font-semibold text-[var(--text-muted)] animate-fade-in">
      <Loader2 className="w-5 h-5 animate-spin text-[var(--deep-rose)]" />
      <span>Loading section...</span>
    </div>
  );
}

function getInitialUrlState() {
  if (typeof window === 'undefined') {
    return {
      tab: 'dashboard' as NavTab,
      chapterId: undefined as string | undefined,
      conceptId: undefined as string | undefined,
      qId: undefined as string | undefined,
    };
  }
  const parsed = parseShareUrl(window.location.search);
  let tab: NavTab = parsed.tab ?? 'dashboard';
  if (!parsed.tab) {
    if (parsed.qId) tab = 'pyq_index';
    else if (parsed.conceptId || parsed.chapterId) tab = 'concepts';
  }
  return {
    tab,
    chapterId: parsed.chapterId,
    conceptId: parsed.conceptId,
    qId: parsed.qId,
  };
}

function getNavIconColor(tab: NavTab): string {
  switch (tab) {
    case 'concepts':
      return 'text-[var(--accent-indigo)]';
    case 'weakness':
      return 'text-[var(--accent-teal)]';
    case 'rapid10':
    case 'daily_log':
      return 'text-[var(--accent-amber)]';
    default:
      return 'text-[var(--deep-rose)]';
  }
}

function WorkspaceShell() {
  const {
    authReady,
    user,
    profile,
    targetExam,
    targetCycle,
    isAdmin,
    authError,
    signingIn,
    signInWithGoogle,
    logout,
    clearAuthError,
  } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const initialUrl = useMemo(() => getInitialUrlState(), []);
  const syncCachedTaxonomy = useMemo(() => readTaxonomyLocalSync(), []);

  const [activeTab, setActiveTab] = useState<NavTab>(initialUrl.tab);
  const [taxonomy, setTaxonomy] = useState<CachedTaxonomyPayload | null>(syncCachedTaxonomy);
  const [progress, setProgress] = useState<UserProgress | null>(null);
  const [loadingData, setLoadingData] = useState(!syncCachedTaxonomy);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [offlineReadyCount, setOfflineReadyCount] = useState(0);
  const [syncingOffline, setSyncingOffline] = useState(false);

  const [preselectedConcepts, setPreselectedConcepts] = useState<string[]>([]);
  const [conceptTarget, setConceptTarget] = useState<{ chapterId?: string; conceptId?: string }>({
    chapterId: initialUrl.chapterId,
    conceptId: initialUrl.conceptId,
  });
  const [pyqTargetId, setPyqTargetId] = useState<string | undefined>(initialUrl.qId);
  const [inspectedQuestionId, setInspectedQuestionId] = useState<string | undefined>(initialUrl.qId);

  const [resumeMockRequest, setResumeMockRequest] = useState<MockAttempt | null>(null);
  const [resumePracticeRequest, setResumePracticeRequest] = useState<PracticeSession | null>(null);
  const [resumeRapid10Request, setResumeRapid10Request] = useState<Rapid10Session | null>(null);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [headerLinkCopied, setHeaderLinkCopied] = useState(false);

  const activeUid = authReady ? (user?.uid ?? null) : null;

  const refreshProgress = useCallback(async () => {
    try {
      const prog = await getUserProgress(activeUid);
      setProgress(prog);
    } catch (err) {
      console.error('Failed to refresh user progress:', err);
    }
  }, [activeUid]);

  // Fast non-blocking taxonomy boot: hydrate from local cache immediately and refresh from network
  useEffect(() => {
    let active = true;

    if (!taxonomy) {
      void readTaxonomyOffline().then((idbTax) => {
        if (active && idbTax) {
          setTaxonomy(idbTax);
          setLoadingData(false);
        }
      });
    }

    apiFetch<CachedTaxonomyPayload>('/api/content/taxonomy')
      .then((tax) => {
        if (!active) return;
        setTaxonomy(tax);
        setLoadError(null);
        void cacheTaxonomyOffline(tax);
      })
      .catch(async (err) => {
        if (!active) return;
        const fallback = await readTaxonomyOffline();
        if (fallback) {
          setTaxonomy(fallback);
          setLoadError(null);
        } else {
          setLoadError(getReadableErrorMessage(err, 'Failed to load mathematics content.'));
        }
      })
      .finally(() => {
        if (active) setLoadingData(false);
      });

    void getOfflineQuestionCount()
      .then((count) => {
        if (active) setOfflineReadyCount(count);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load user progress immediately (guest local store at 0ms, then Firestore when auth settles)
  useEffect(() => {
    let active = true;
    void getUserProgress(activeUid)
      .then((prog) => {
        if (active) setProgress(prog);
      })
      .catch((err) => {
        console.error('Progress hydration error:', err);
      });
    return () => {
      active = false;
    };
  }, [activeUid]);

  const handleSyncOfflinePack = useCallback(async () => {
    if (syncingOffline) return;
    setSyncingOffline(true);
    try {
      const res = await syncOfflineStudyPack(500);
      setOfflineReadyCount(res.questionCount);
    } catch (err) {
      setLoadError(getReadableErrorMessage(err, 'Unable to download offline study pack.'));
    } finally {
      setSyncingOffline(false);
    }
  }, [syncingOffline]);

  useEffect(() => {
    if (activeTab === 'admin' && !isAdmin) {
      setActiveTab('dashboard');
    }
  }, [activeTab, isAdmin]);

  useEffect(() => {
    if (typeof window === 'undefined' || activeTab === 'admin') return;
    const nextUrl = buildShareUrl({
      tab: activeTab as ShareableTab,
      chapterId: activeTab === 'concepts' ? conceptTarget.chapterId : undefined,
      conceptId: activeTab === 'concepts' ? conceptTarget.conceptId : undefined,
      qId: activeTab === 'pyq_index' ? inspectedQuestionId : undefined,
    });
    if (nextUrl && nextUrl !== window.location.href) {
      window.history.replaceState(null, '', nextUrl);
    }
  }, [activeTab, conceptTarget, inspectedQuestionId]);

  const handleCopyHeaderShareLink = async () => {
    const shareTab: ShareableTab = activeTab === 'admin' ? 'dashboard' : activeTab;
    const url = buildShareUrl({
      tab: shareTab,
      chapterId: shareTab === 'concepts' ? conceptTarget.chapterId : undefined,
      conceptId: shareTab === 'concepts' ? conceptTarget.conceptId : undefined,
      qId: shareTab === 'pyq_index' ? inspectedQuestionId : undefined,
    });
    const ok = await copyLinkToClipboard(url);
    if (ok) {
      setHeaderLinkCopied(true);
      window.setTimeout(() => setHeaderLinkCopied(false), 2000);
    }
  };

  const navItems: Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'concepts', label: 'Concepts', icon: BookMarked },
    { id: 'practice', label: 'Practice', icon: BookOpen },
    { id: 'rapid10', label: 'Rapid 10', icon: Zap },
    { id: 'mock', label: 'Mock Test', icon: Target },
    { id: 'pyq_index', label: 'PYQ Index', icon: FileSearch },
    { id: 'weakness', label: 'Weakness', icon: BarChart3 },
    { id: 'daily_log', label: 'Daily Log', icon: Calendar },
  ];
  if (isAdmin) {
    navItems.push({ id: 'admin', label: 'Admin', icon: Shield });
  }

  const selectTab = (tab: NavTab) => {
    setActiveTab(tab);
    setMobileMenuOpen(false);
  };

  const handleOpenPracticeWithConcepts = (conceptIds: string[]) => {
    setPreselectedConcepts(conceptIds);
    selectTab('practice');
  };

  const handleOpenConceptNotes = (chapterId?: string, conceptId?: string) => {
    setConceptTarget({ chapterId, conceptId });
    selectTab('concepts');
  };

  const handleConceptSelected = (
    chapterId: string,
    conceptId: string,
    conceptName: string,
    chapterName: string,
  ) => {
    setConceptTarget({ chapterId, conceptId });
    void saveLastActivity(activeUid, {
      type: 'CONCEPT',
      tab: 'concepts',
      chapterId,
      conceptId,
      title: conceptName,
      subtitle: chapterName,
    }).catch(() => {});
  };

  const handleOpenPyq = (canonicalId: string) => {
    setPyqTargetId(canonicalId);
    setInspectedQuestionId(canonicalId);
    selectTab('pyq_index');
  };

  const handleQuestionInspect = (q: CanonicalQuestion | null) => {
    setInspectedQuestionId(q?.canonicalId);
    if (q) {
      void saveLastActivity(activeUid, {
        type: 'PYQ',
        tab: 'pyq_index',
        canonicalId: q.canonicalId,
        chapterId: q.chapterId ?? undefined,
        conceptId: q.conceptId ?? undefined,
        title: `${q.examMetadata.examName}${q.examMetadata.examYear ? ` ${q.examMetadata.examYear}` : ''} · ${q.canonicalId}`,
        subtitle: q.chapterNameEn ?? q.conceptNameEn ?? 'PYQ Index',
      }).catch(() => {});
    }
  };

  const handleResumeMock = (attempt: MockAttempt) => {
    setResumeMockRequest(attempt);
    selectTab('mock');
  };

  const handleResumePractice = (session: PracticeSession) => {
    setResumePracticeRequest(session);
    selectTab('practice');
  };

  const handleResumeRapid10 = (session: Rapid10Session) => {
    setResumeRapid10Request(session);
    selectTab('rapid10');
  };

  return (
    <div className="min-h-screen text-[var(--text-primary)] flex flex-col">
      {/* Compact Sticky Header */}
      <header className="sticky top-0 z-30 px-3 sm:px-6 pt-2 sm:pt-3">
        <div className="max-w-7xl mx-auto glass-panel rounded-[20px] sm:rounded-[24px] px-3 sm:px-5 h-14 sm:h-16 flex items-center justify-between gap-2 sm:gap-4">
          <button
            type="button"
            onClick={() => selectTab('dashboard')}
            className="flex items-center gap-2.5 sm:gap-3 min-w-0 text-left clay-interactive"
          >
            <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl sm:rounded-2xl bg-gradient-to-br from-[#FFB3C6] to-[#D9537B] text-white flex items-center justify-center font-mono font-bold text-base sm:text-lg shadow-[4px_4px_10px_var(--shadow-dark),inset_0_2px_3px_rgba(255,255,255,0.65)] shrink-0">
              Σ
            </div>
            <div className="min-w-0">
              <div className="text-xs sm:text-sm font-extrabold tracking-tight text-[var(--text-primary)] truncate">
                SSC Math Intelligence
              </div>
              <div className="text-[10px] sm:text-[11px] font-medium text-[var(--text-muted)] truncate">
                {targetExam} · {targetCycle} {!user ? '· Guest' : ''}
              </div>
            </div>
          </button>

          {/* Desktop Inline Navigation */}
          <nav className="hidden xl:flex items-center gap-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectTab(item.id)}
                  className={`px-3 py-2 rounded-2xl text-xs font-semibold flex items-center gap-1.5 transition-all duration-150 active:scale-[0.97] whitespace-nowrap shrink-0 ${
                    active
                      ? 'clay-chip-active'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-white/35'
                  }`}
                >
                  <Icon className={`w-3.5 h-3.5 ${active ? 'text-[#3A1F28]' : getNavIconColor(item.id)}`} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Header Controls */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">

            <button
              type="button"
              onClick={() => void handleCopyHeaderShareLink()}
              aria-label="Share current view link"
              title="Copy shareable link"
              className={`min-h-[38px] px-2.5 sm:px-3 py-1.5 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                headerLinkCopied ? 'clay-chip-active rounded-2xl' : 'clay-btn-soft'
              }`}
            >
              {headerLinkCopied ? (
                <Check className="w-3.5 h-3.5 text-[var(--accent-teal)]" />
              ) : (
                <Share2 className="w-3.5 h-3.5 text-[var(--deep-rose)]" />
              )}
              <span className="hidden sm:inline">{headerLinkCopied ? 'Copied' : 'Share'}</span>
            </button>

            <div className="hidden sm:flex items-center gap-1.5">
              {theme === 'dark' ? (
                <Moon className="w-3.5 h-3.5 text-[var(--accent-indigo)]" />
              ) : (
                <Sun className="w-3.5 h-3.5 text-[var(--accent-amber)]" />
              )}
              <ClayToggle
                checked={theme === 'dark'}
                onChange={() => toggleTheme()}
                ariaLabel="Toggle theme"
              />
            </div>

            {user && profile ? (
              <button
                type="button"
                onClick={() => void logout()}
                className="clay-btn-soft min-h-[38px] px-2.5 sm:px-3.5 py-1.5 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
                title={profile.displayName}
              >
                <LogOut className="w-3.5 h-3.5 text-[var(--deep-rose)]" />
                <span className="hidden sm:inline">Sign Out</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={signingIn}
                onClick={() => void signInWithGoogle()}
                className="clay-btn-primary min-h-[38px] px-2.5 sm:px-3.5 py-1.5 text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{signingIn ? 'Signing in...' : 'Google Sign-In'}</span>
                <span className="sm:hidden">{signingIn ? '...' : 'Sign In'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Open navigation menu"
              className="md:hidden clay-btn-soft min-w-[40px] min-h-[38px] flex items-center justify-center"
            >
              {mobileMenuOpen ? (
                <X className="w-4 h-4 text-[var(--deep-rose)]" />
              ) : (
                <Menu className="w-4 h-4 text-[var(--deep-rose)]" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Slide-Down Drawer */}
      {mobileMenuOpen && (
        <div className="md:hidden fixed inset-x-3 top-[68px] z-40 glass-panel rounded-[24px] p-4 space-y-3 shadow-2xl animate-panel-reveal">
          <div className="flex items-center justify-between px-1 pb-2 border-b border-[var(--border-glow)]">
            <span className="text-xs font-bold text-[var(--text-muted)]">
              {user && profile ? profile.displayName : 'Guest Aspirant'}
            </span>
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-[var(--text-muted)]">
                {theme === 'dark' ? 'Dark' : 'Light'}
              </span>
              <ClayToggle
                checked={theme === 'dark'}
                onChange={() => toggleTheme()}
                ariaLabel="Toggle theme"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectTab(item.id)}
                  className={`min-h-[44px] px-3 py-2 rounded-2xl text-xs font-bold flex items-center gap-2 ${
                    active ? 'clay-chip-active' : 'clay-btn-soft'
                  }`}
                >
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#3A1F28]' : getNavIconColor(item.id)}`} />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Tablet & Mobile Quick Navigation Bar */}
      <div className="xl:hidden max-w-7xl w-full mx-auto px-3 sm:px-6 pt-3">
        <nav
          aria-label="Primary sections"
          className="glass-panel rounded-2xl px-2.5 py-2 flex items-center gap-1.5 overflow-x-auto no-scrollbar"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => selectTab(item.id)}
                className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                  active ? 'clay-chip-active' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${active ? 'text-[#3A1F28]' : getNavIconColor(item.id)}`} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 py-5 sm:py-7">
        {authError && (
          <div className="mb-5 p-4 clay-card-sm border-red-400/40 text-xs font-semibold text-red-700 dark:text-red-300 flex items-center justify-between gap-3 animate-panel-reveal">
            <span>{authError}</span>
            <button
              type="button"
              onClick={clearAuthError}
              className="p-1 text-[var(--deep-rose)] hover:opacity-80"
              aria-label="Dismiss authentication message"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {loadError && (
          <div className="mb-6 p-4 clay-card-sm border-red-400/40 text-sm text-red-700 dark:text-red-300 animate-panel-reveal">
            {loadError}
          </div>
        )}

        {loadingData || !taxonomy ? (
          <div className="space-y-6 animate-fade-in">
            <div className="clay-card p-7 space-y-3">
              <div className="h-6 w-56 skeleton-bar" />
              <div className="h-4 w-80 skeleton-bar" />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              {[0, 1, 2, 3].map((k) => (
                <div key={k} className="clay-card-sm p-5 space-y-2">
                  <div className="h-3 w-20 skeleton-bar" />
                  <div className="h-7 w-14 skeleton-bar" />
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div key={activeTab} className="animate-view-enter">
            <Suspense fallback={<ViewFallback />}>
              {activeTab === 'dashboard' && (
                <DashboardView
                  chapters={taxonomy.chapters}
                  concepts={taxonomy.concepts}
                  facets={taxonomy.facets}
                  progress={progress}
                  onStartPracticeConcepts={handleOpenPracticeWithConcepts}
                  onOpenConceptNotes={handleOpenConceptNotes}
                  onResumeMock={handleResumeMock}
                  onResumePractice={handleResumePractice}
                  onResumeRapid10={handleResumeRapid10}
                  onResumePyq={handleOpenPyq}
                  onNavigate={(tab) => selectTab(tab)}
                />
              )}

              {activeTab === 'concepts' && (
                <ConceptsView
                  chapters={taxonomy.chapters}
                  concepts={taxonomy.concepts}
                  completedConceptIds={progress?.completedConceptIds ?? []}
                  initialChapterId={conceptTarget.chapterId}
                  initialConceptId={conceptTarget.conceptId}
                  onSelectConcept={handleConceptSelected}
                  onStartPracticeConcepts={handleOpenPracticeWithConcepts}
                />
              )}

              {activeTab === 'practice' && (
                <PracticeEngineView
                  chapters={taxonomy.chapters}
                  concepts={taxonomy.concepts}
                  facets={taxonomy.facets}
                  preselectedConceptIds={preselectedConcepts}
                  resumeSessionRequest={resumePracticeRequest}
                  onClearPreselected={() => setPreselectedConcepts([])}
                  onClearResumeRequest={() => setResumePracticeRequest(null)}
                  onOpenConceptNotes={handleOpenConceptNotes}
                  onProgressUpdated={() => void refreshProgress()}
                />
              )}

              {activeTab === 'rapid10' && (
                <Rapid10View
                  chapters={taxonomy.chapters}
                  topics={taxonomy.topics}
                  resumeSessionRequest={resumeRapid10Request}
                  onClearResumeRequest={() => setResumeRapid10Request(null)}
                  onProgressUpdated={() => void refreshProgress()}
                  onStartRevisionConcepts={handleOpenPracticeWithConcepts}
                />
              )}

              {activeTab === 'mock' && (
                <MockTestEngineView
                  chapters={taxonomy.chapters}
                  facets={taxonomy.facets}
                  resumeMockRequest={resumeMockRequest}
                  onClearResumeRequest={() => setResumeMockRequest(null)}
                  onProgressUpdated={() => void refreshProgress()}
                />
              )}

              {activeTab === 'pyq_index' && (
                <PyqIndexView
                  chapters={taxonomy.chapters}
                  concepts={taxonomy.concepts}
                  facets={taxonomy.facets}
                  initialQuestionId={pyqTargetId}
                  onClearInitialQuestion={() => setPyqTargetId(undefined)}
                  onQuestionInspect={handleQuestionInspect}
                  onOpenConcepts={handleOpenConceptNotes}
                />
              )}

              {activeTab === 'weakness' && (
                <WeaknessAnalysisView
                  chapters={taxonomy.chapters}
                  concepts={taxonomy.concepts}
                  progress={progress}
                  onStartPracticeConcepts={handleOpenPracticeWithConcepts}
                />
              )}

              {activeTab === 'daily_log' && (
                <DailyLogView
                  chapters={taxonomy.chapters}
                  concepts={taxonomy.concepts}
                  progress={progress}
                />
              )}

              {activeTab === 'admin' && <ContentAdminView />}
            </Suspense>
          </div>
        )}
      </main>

      <OfflineIndicator offlineReadyCount={offlineReadyCount} />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <AuthProvider>
          <WorkspaceShell />
        </AuthProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
