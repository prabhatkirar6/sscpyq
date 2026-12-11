import type { NavTab } from '../types/content';

export type ShareableTab = Exclude<NavTab, 'admin'>;

const VALID_SHARE_TABS: Set<string> = new Set([
  'dashboard',
  'concepts',
  'practice',
  'rapid10',
  'mock',
  'pyq_index',
  'weakness',
  'daily_log',
]);

export interface ShareTarget {
  tab?: ShareableTab;
  chapterId?: string;
  conceptId?: string;
  qId?: string;
}

export function buildShareUrl(target: ShareTarget): string {
  if (typeof window === 'undefined') return '';
  const params = new URLSearchParams();
  if (target.tab && target.tab !== 'dashboard') {
    params.set('tab', target.tab);
  }
  if (target.chapterId) {
    params.set('chapter', target.chapterId);
  }
  if (target.conceptId) {
    params.set('concept', target.conceptId);
  }
  if (target.qId) {
    params.set('q', target.qId);
  }
  const queryString = params.toString();
  const base = `${window.location.origin}${window.location.pathname}`;
  return queryString ? `${base}?${queryString}` : base;
}

export function parseShareUrl(search: string): ShareTarget {
  const params = new URLSearchParams(search);
  const rawTab = params.get('tab') ?? '';
  const tab = VALID_SHARE_TABS.has(rawTab) ? (rawTab as ShareableTab) : undefined;
  const chapterId = params.get('chapter')?.trim() || undefined;
  const conceptId = params.get('concept')?.trim() || undefined;
  const qId = params.get('q')?.trim() || undefined;
  return { tab, chapterId, conceptId, qId };
}

export async function copyLinkToClipboard(url: string): Promise<boolean> {
  if (typeof window === 'undefined' || !url) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(url);
      return true;
    }
  } catch {
    // Fall back to textarea copy inside restricted iframe contexts
  }

  try {
    const el = document.createElement('textarea');
    el.value = url;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.top = '-9999px';
    el.style.left = '-9999px';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}
