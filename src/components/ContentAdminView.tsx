import { useCallback, useEffect, useMemo, useState } from 'react';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import {
  CheckCircle2,
  Database,
  Loader2,
  ShieldAlert,
  UploadCloud,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { db, getReadableErrorMessage, handleFirestoreError, OperationType } from '../lib/firebase';
import { apiFetch } from '../services/apiClient';
import { listContentReviews, saveContentReview } from '../services/studentDataService';
import type {
  CanonicalQuestion,
  ContentReviewOverride,
  TaxonomyFacets,
} from '../types/content';
import { RichMathContent } from './RichMathContent';

interface AdminOverviewResponse {
  facets: TaxonomyFacets;
  manifests: {
    phase4: Record<string, unknown>;
    duplicateSummary: Record<string, unknown>;
  };
  qualityBreakdown: {
    missingAnswers: number;
    missingSolutions: number;
    reviewRequired: number;
    ineligible: number;
  };
}

interface SeedTaxonomyPayload {
  subjects: Array<Record<string, unknown> & { subjectId: string }>;
  chapters: Array<Record<string, unknown> & { chapterId: string }>;
  topics: Array<Record<string, unknown> & { topicId: string }>;
  subtopics: Array<Record<string, unknown> & { subtopicId: string }>;
  concepts: Array<Record<string, unknown> & { conceptId: string }>;
  question_sources: Array<Record<string, unknown> & { fileId: string }>;
  exam_metadata: Array<Record<string, unknown> & { metaId: string }>;
  content_manifest: Array<Record<string, unknown> & { manifestId: string }>;
  tricks: Array<Record<string, unknown> & { trickId: string }>;
}

function sanitizeDocId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
}

export function ContentAdminView() {
  const { user, isAdmin } = useAuth();
  const [tab, setTab] = useState<'OVERVIEW' | 'REVIEW_QUEUE'>('OVERVIEW');

  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [reviews, setReviews] = useState<ContentReviewOverride[]>([]);
  const [reviewQuestions, setReviewQuestions] = useState<CanonicalQuestion[]>([]);
  const [reviewPage, setReviewPage] = useState(1);
  const [reviewTotalPages, setReviewTotalPages] = useState(1);
  const [reviewSearch, setReviewSearch] = useState('');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [decision, setDecision] = useState<ContentReviewOverride['reviewDecision']>('APPROVED_READY');
  const [notes, setNotes] = useState('');
  const [savingReview, setSavingReview] = useState(false);

  const [syncingTaxonomy, setSyncingTaxonomy] = useState(false);
  const [syncResult, setSyncResult] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAdminData = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const [ov, revList] = await Promise.all([
        apiFetch<AdminOverviewResponse>('/api/admin/overview'),
        listContentReviews(),
      ]);
      setOverview(ov);
      setReviews(revList);
    } catch (err) {
      setError(getReadableErrorMessage(err, 'Failed to load admin overview.'));
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  const loadReviewQueue = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const qs = new URLSearchParams({
        eligibility: 'READY',
        page: String(reviewPage),
        limit: '15',
      });
      if (reviewSearch.trim()) qs.set('search', reviewSearch.trim());
      const res = await apiFetch<{
        items: CanonicalQuestion[];
        totalPages: number;
      }>(`/api/content/questions?${qs.toString()}`);
      setReviewQuestions(res.items);
      setReviewTotalPages(res.totalPages);
    } catch (err) {
      setError(getReadableErrorMessage(err, 'Failed to load review queue.'));
    }
  }, [isAdmin, reviewPage, reviewSearch]);

  useEffect(() => {
    void loadAdminData();
  }, [loadAdminData]);

  useEffect(() => {
    if (tab === 'REVIEW_QUEUE') {
      void loadReviewQueue();
    }
  }, [tab, loadReviewQueue]);

  const reviewMap = useMemo(() => new Map(reviews.map((r) => [r.canonicalId, r])), [reviews]);

  const handleSaveReview = async (canonicalId: string) => {
    if (!user) return;
    setSavingReview(true);
    setError(null);
    try {
      await saveContentReview({
        canonicalId,
        reviewDecision: decision,
        reviewedByUid: user.uid,
        reviewedByEmail: user.email ?? '',
        notes,
      });
      const updated = await listContentReviews();
      setReviews(updated);
      setEditingId(null);
      setNotes('');
    } catch (err) {
      setError(getReadableErrorMessage(err, 'Failed to save content review.'));
    } finally {
      setSavingReview(false);
    }
  };

  const handleSyncTaxonomyToFirestore = async () => {
    if (!isAdmin) return;
    setSyncingTaxonomy(true);
    setSyncResult(null);
    setError(null);
    try {
      const payload = await apiFetch<SeedTaxonomyPayload>('/api/admin/seed-taxonomy');
      const writes: Array<{ col: string; id: string; data: Record<string, unknown> }> = [];

      for (const s of payload.subjects) writes.push({ col: 'subjects', id: sanitizeDocId(s.subjectId), data: s });
      for (const c of payload.chapters) writes.push({ col: 'chapters', id: sanitizeDocId(c.chapterId), data: c });
      for (const t of payload.topics) writes.push({ col: 'topics', id: sanitizeDocId(t.topicId), data: t });
      for (const st of payload.subtopics) writes.push({ col: 'subtopics', id: sanitizeDocId(st.subtopicId), data: st });
      for (const con of payload.concepts) writes.push({ col: 'concepts', id: sanitizeDocId(con.conceptId), data: con });
      for (const src of payload.question_sources) writes.push({ col: 'question_sources', id: sanitizeDocId(src.fileId), data: src });
      for (const em of payload.exam_metadata) writes.push({ col: 'exam_metadata', id: sanitizeDocId(em.metaId), data: em });
      for (const cm of payload.content_manifest) writes.push({ col: 'content_manifest', id: sanitizeDocId(cm.manifestId), data: cm });
      for (const tr of payload.tricks) writes.push({ col: 'tricks', id: sanitizeDocId(tr.trickId), data: tr });

      const CHUNK_SIZE = 400;
      for (let i = 0; i < writes.length; i += CHUNK_SIZE) {
        const chunk = writes.slice(i, i + CHUNK_SIZE);
        const batch = writeBatch(db);
        for (const item of chunk) {
          batch.set(doc(db, item.col, item.id), {
            ...item.data,
            syncedAt: serverTimestamp(),
          });
        }
        try {
          await batch.commit();
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, `${chunk[0]?.col ?? 'taxonomy'}_batch`);
        }
      }

      setSyncResult(`${writes.length} taxonomy records synchronized to Firestore.`);
    } catch (err) {
      setError(getReadableErrorMessage(err, 'Taxonomy sync failed.'));
    } finally {
      setSyncingTaxonomy(false);
    }
  };

  if (!isAdmin) {
    return (
      <div className="clay-card p-8 text-center space-y-2">
        <ShieldAlert className="w-8 h-8 text-[var(--deep-rose)] mx-auto" />
        <h2 className="text-base font-extrabold text-[var(--text-primary)]">Access Restricted</h2>
        <p className="text-sm text-[var(--text-muted)]">
          Sign in with an authorized administrator Google account to access Admin tools.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="clay-card p-6 sm:p-8 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-extrabold text-[var(--text-primary)]">Content &amp; Quality Admin</h1>
          <p className="text-sm text-[var(--text-muted)]">SSC CGL &amp; SSC CHSL (2022–2026) Database Status</p>
        </div>

        <button
          type="button"
          disabled={syncingTaxonomy}
          onClick={() => void handleSyncTaxonomyToFirestore()}
          className="clay-btn-primary px-5 py-2.5 text-xs font-bold flex items-center gap-2 disabled:opacity-50"
        >
          {syncingTaxonomy ? <Loader2 className="w-4 h-4 animate-spin" /> : <UploadCloud className="w-4 h-4" />}
          <span>Sync Taxonomy</span>
        </button>
      </div>

      {syncResult && (
        <div className="clay-inset p-4 text-sm font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{syncResult}</span>
        </div>
      )}

      {error && (
        <div className="clay-inset p-4 text-sm text-red-700 dark:text-red-300 font-semibold">{error}</div>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setTab('OVERVIEW')}
          className={`px-4 py-2 text-xs font-bold rounded-2xl ${
            tab === 'OVERVIEW' ? 'clay-chip-active' : 'clay-btn-soft'
          }`}
        >
          Overview
        </button>
        <button
          type="button"
          onClick={() => setTab('REVIEW_QUEUE')}
          className={`px-4 py-2 text-xs font-bold rounded-2xl ${
            tab === 'REVIEW_QUEUE' ? 'clay-chip-active' : 'clay-btn-soft'
          }`}
        >
          Question Review Queue
        </button>
      </div>

      {loading || !overview ? (
        <div className="clay-card p-10 flex items-center justify-center gap-2 text-sm font-semibold text-[var(--text-muted)]">
          <Loader2 className="w-4 h-4 animate-spin text-[var(--deep-rose)]" />
          <span>Loading admin overview...</span>
        </div>
      ) : tab === 'OVERVIEW' ? (
        <div className="space-y-6">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="clay-card-sm p-5">
              <div className="text-xs font-semibold text-[var(--text-muted)]">Unique Ready PYQs</div>
              <div className="text-2xl font-extrabold tabular-nums">
                {overview.facets.counts.readyQuestions.toLocaleString()}
              </div>
            </div>
            <div className="clay-card-sm p-5">
              <div className="text-xs font-semibold text-[var(--text-muted)]">Duplicates Collapsed</div>
              <div className="text-2xl font-extrabold tabular-nums">
                {String(overview.manifests.duplicateSummary?.duplicatesCollapsed ?? 0)}
              </div>
            </div>
            <div className="clay-card-sm p-5">
              <div className="text-xs font-semibold text-[var(--text-muted)]">Missing Answers</div>
              <div className="text-2xl font-extrabold tabular-nums">{overview.qualityBreakdown.missingAnswers}</div>
            </div>
            <div className="clay-card-sm p-5">
              <div className="text-xs font-semibold text-[var(--text-muted)]">Missing Solutions</div>
              <div className="text-2xl font-extrabold tabular-nums">
                {overview.qualityBreakdown.missingSolutions.toLocaleString()}
              </div>
            </div>
          </div>

          <div className="clay-card p-6 space-y-3">
            <div className="flex items-center gap-2 text-sm font-extrabold text-[var(--text-primary)]">
              <Database className="w-4 h-4 text-[var(--deep-rose)]" />
              <span>Knowledge Base Counts</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-semibold">
              <div className="clay-inset p-3.5">Chapters: <strong>{overview.facets.counts.chapters}</strong></div>
              <div className="clay-inset p-3.5">Concepts: <strong>{overview.facets.counts.concepts}</strong></div>
              <div className="clay-inset p-3.5">Formulas: <strong>{overview.facets.counts.formulas}</strong></div>
              <div className="clay-inset p-3.5">Short Tricks: <strong>{overview.facets.counts.tricks}</strong></div>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="clay-card p-4 flex flex-wrap items-center justify-between gap-3">
            <input
              type="text"
              value={reviewSearch}
              onChange={(e) => {
                setReviewSearch(e.target.value);
                setReviewPage(1);
              }}
              placeholder="Search questions..."
              className="clay-inset flex-1 min-w-60 px-4 py-2 text-xs font-medium text-[var(--text-primary)] focus:outline-none"
            />
            <div className="flex items-center gap-2 text-xs font-bold">
              <button
                type="button"
                disabled={reviewPage <= 1}
                onClick={() => setReviewPage((p) => Math.max(1, p - 1))}
                className="clay-btn-soft px-3 py-1.5 disabled:opacity-40"
              >
                Previous
              </button>
              <span className="font-mono tabular-nums">Page {reviewPage} / {reviewTotalPages}</span>
              <button
                type="button"
                disabled={reviewPage >= reviewTotalPages}
                onClick={() => setReviewPage((p) => Math.min(reviewTotalPages, p + 1))}
                className="clay-btn-soft px-3 py-1.5 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>

          <div className="space-y-3">
            {reviewQuestions.map((q) => {
              const existingReview = reviewMap.get(q.canonicalId);
              const isEditing = editingId === q.canonicalId;
              return (
                <div key={q.canonicalId} className="clay-card p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="font-mono font-bold text-[var(--deep-rose)]">
                      {q.examMetadata.examName} {q.examMetadata.examYear ?? ''} ({q.examMetadata.tier ?? ''})
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (isEditing) {
                          setEditingId(null);
                        } else {
                          setEditingId(q.canonicalId);
                          setDecision(existingReview?.reviewDecision ?? 'APPROVED_READY');
                          setNotes(existingReview?.notes ?? '');
                        }
                      }}
                      className="clay-btn-soft px-3.5 py-1.5 font-bold"
                    >
                      {isEditing ? 'Cancel' : 'Add Review'}
                    </button>
                  </div>

                  <RichMathContent text={q.questionText} className="text-sm font-medium text-[var(--text-primary)]" />

                  {isEditing && (
                    <div className="clay-inset p-4 space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <select
                          value={decision}
                          onChange={(e) => setDecision(e.target.value as ContentReviewOverride['reviewDecision'])}
                          className="clay-card-sm px-3 py-2 text-xs font-bold"
                        >
                          <option value="APPROVED_READY">Approve Ready</option>
                          <option value="KEEP_REVIEW_REQUIRED">Keep Review Required</option>
                          <option value="MARK_INELIGIBLE">Mark Ineligible</option>
                        </select>
                        <input
                          type="text"
                          value={notes}
                          onChange={(e) => setNotes(e.target.value)}
                          placeholder="Review notes..."
                          maxLength={2000}
                          className="clay-card-sm px-3 py-2 text-xs font-medium"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={savingReview}
                        onClick={() => void handleSaveReview(q.canonicalId)}
                        className="clay-btn-primary px-4 py-2 text-xs font-bold disabled:opacity-50"
                      >
                        {savingReview ? 'Saving...' : 'Save Review'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
