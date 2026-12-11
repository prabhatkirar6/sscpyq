import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  auth,
  db,
  getReadableErrorMessage,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import type { ExamFamily, UserProfile } from '../types/content';

const ADMIN_EMAILS = [
  'prabhatkirar1@gmail.com',
  'prabhatkirar6@gmail.com',
  'prabhatkirar12@gmail.com',
];
const GUEST_PREFS_KEY = 'ssc_math_guest_prefs_v1';

interface GuestPreferences {
  targetExam: ExamFamily;
  targetCycle: string;
}

function readGuestPreferences(): GuestPreferences {
  if (typeof window === 'undefined') {
    return { targetExam: 'SSC CGL', targetCycle: '2026-27' };
  }
  try {
    const raw = localStorage.getItem(GUEST_PREFS_KEY);
    if (!raw) return { targetExam: 'SSC CGL', targetCycle: '2026-27' };
    const parsed = JSON.parse(raw) as Partial<GuestPreferences>;
    const validExams: ExamFamily[] = ['SSC CGL', 'SSC CHSL', 'SSC GD', 'SSC CPO'];
    const targetExam =
      parsed.targetExam && validExams.includes(parsed.targetExam)
        ? parsed.targetExam
        : 'SSC CGL';
    const targetCycle =
      typeof parsed.targetCycle === 'string' && parsed.targetCycle.trim()
        ? parsed.targetCycle.trim()
        : '2026-27';
    return { targetExam, targetCycle };
  } catch {
    return { targetExam: 'SSC CGL', targetCycle: '2026-27' };
  }
}

interface AuthContextValue {
  authReady: boolean;
  user: User | null;
  profile: UserProfile | null;
  targetExam: ExamFamily;
  targetCycle: string;
  isAdmin: boolean;
  authError: string | null;
  signingIn: boolean;
  signInWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  updateTargetPreferences: (targetExam: ExamFamily, targetCycle: string) => Promise<void>;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function isBootstrappedAdmin(email: string | null | undefined, emailVerified: boolean): boolean {
  if (!email || !emailVerified) return false;
  return ADMIN_EMAILS.includes(email.toLowerCase());
}

const PROFILE_CACHE_PREFIX = 'ssc_math_user_profile_v1:';

function readCachedUserProfile(uid: string): UserProfile | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${PROFILE_CACHE_PREFIX}${uid}`);
    return raw ? (JSON.parse(raw) as UserProfile) : null;
  } catch {
    return null;
  }
}

function writeCachedUserProfile(uid: string, prof: UserProfile): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(`${PROFILE_CACHE_PREFIX}${uid}`, JSON.stringify(prof));
  } catch {
    // Ignore storage quota errors
  }
}

async function ensureUserRecords(firebaseUser: User): Promise<UserProfile> {
  const uid = firebaseUser.uid;
  const email = (firebaseUser.email ?? '').slice(0, 200);
  const safeDisplayName = (firebaseUser.displayName ?? (email.split('@')[0] || 'Student')).slice(0, 160);
  const safePhotoUrl = (firebaseUser.photoURL ?? '').slice(0, 1000);
  const isBootAdmin = isBootstrappedAdmin(email, firebaseUser.emailVerified);
  const userPath = `users/${uid}`;
  const progressPath = `user_progress/${uid}`;

  let existingSnap;
  let progSnap;
  let adminSnap = null;
  try {
    const [uSnap, pSnap, aSnap] = await Promise.all([
      getDoc(doc(db, 'users', uid)),
      getDoc(doc(db, 'user_progress', uid)),
      isBootAdmin ? getDoc(doc(db, 'admins', uid)).catch(() => null) : Promise.resolve(null),
    ]);
    existingSnap = uSnap;
    progSnap = pSnap;
    adminSnap = aSnap;
  } catch (err) {
    const cached = readCachedUserProfile(uid);
    if (cached) {
      return cached;
    }
    handleFirestoreError(err, OperationType.GET, userPath);
  }

  let resolvedProfile: UserProfile;
  const guestDefaults = readGuestPreferences();

  if (!existingSnap.exists()) {
    const newProfile: UserProfile = {
      uid,
      email,
      displayName: safeDisplayName,
      photoURL: safePhotoUrl,
      role: isBootAdmin ? 'admin' : 'student',
      targetExam: guestDefaults.targetExam,
      targetCycle: guestDefaults.targetCycle.slice(0, 32) || '2026-27',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lastLoginAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'users', uid), newProfile);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, userPath);
    }
    resolvedProfile = {
      ...newProfile,
      role: isBootAdmin ? 'admin' : 'student',
    };
  } else {
    const data = existingSnap.data() as UserProfile;
    const nextDisplayName = (firebaseUser.displayName ?? data.displayName ?? 'Student').slice(0, 160);
    const nextPhotoUrl = (firebaseUser.photoURL ?? data.photoURL ?? '').slice(0, 1000);
    resolvedProfile = {
      ...data,
      displayName: nextDisplayName,
      photoURL: nextPhotoUrl,
      role: isBootAdmin ? 'admin' : data.role,
    };
    // Update login timestamp without blocking initial UI render
    void updateDoc(doc(db, 'users', uid), {
      displayName: nextDisplayName,
      photoURL: nextPhotoUrl,
      lastLoginAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }).catch(() => {});
  }

  const backgroundCreates: Promise<unknown>[] = [];

  if (!progSnap.exists()) {
    backgroundCreates.push(
      setDoc(doc(db, 'user_progress', uid), {
        uid,
        pyqsSolved: 0,
        pyqsAttempted: 0,
        correctCount: 0,
        incorrectCount: 0,
        skippedCount: 0,
        totalStudySeconds: 0,
        currentStreak: 0,
        longestStreak: 0,
        lastStudyDate: '',
        completedConceptIds: [],
        chapterSolvedCounts: {},
        updatedAt: serverTimestamp(),
      }).catch((err) => {
        handleFirestoreError(err, OperationType.WRITE, progressPath);
      }),
    );
  }

  if (isBootAdmin && adminSnap && !adminSnap.exists()) {
    backgroundCreates.push(
      setDoc(doc(db, 'admins', uid), {
        uid,
        email,
        grantedAt: serverTimestamp(),
      }).catch(() => {}),
    );
  }

  if (backgroundCreates.length > 0) {
    await Promise.all(backgroundCreates);
  }

  writeCachedUserProfile(uid, {
    uid: resolvedProfile.uid,
    email: resolvedProfile.email,
    displayName: resolvedProfile.displayName,
    photoURL: resolvedProfile.photoURL,
    role: resolvedProfile.role,
    targetExam: resolvedProfile.targetExam,
    targetCycle: resolvedProfile.targetCycle,
  });

  return resolvedProfile;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [guestPrefs, setGuestPrefs] = useState<GuestPreferences>(() => readGuestPreferences());
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    let authSeq = 0;
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      const seq = ++authSeq;
      if (!fbUser) {
        setUser(null);
        setProfile(null);
        setAuthReady(true);
        return;
      }

      if (!fbUser.emailVerified) {
        setUser(null);
        setProfile(null);
        setAuthError('Please sign in with a verified Google email address.');
        setAuthReady(true);
        return;
      }

      const cached = readCachedUserProfile(fbUser.uid);
      if (cached) {
        setProfile(cached);
      }

      try {
        const prof = await ensureUserRecords(fbUser);
        if (seq !== authSeq) return;
        setUser(fbUser);
        setProfile(prof);
        setAuthError(null);
      } catch (err) {
        if (seq !== authSeq) return;
        if (cached) {
          setUser(fbUser);
          setProfile(cached);
          setAuthError(null);
        } else {
          setUser(null);
          setProfile(null);
          setAuthError(
            getReadableErrorMessage(err, 'Unable to initialize your account profile. Please try again.'),
          );
        }
      } finally {
        if (seq === authSeq) {
          setAuthReady(true);
        }
      }
    });
    return unsub;
  }, []);

  const signInWithGoogle = useCallback(async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Sign-In failed.';
      if (msg.includes('popup-closed-by-user') || msg.includes('cancelled-popup-request')) {
        setAuthError('Sign-in window was closed before completing login.');
      } else if (msg.includes('popup-blocked')) {
        setAuthError('Pop-up was blocked by your browser. Please allow pop-ups and try again.');
      } else {
        setAuthError(getReadableErrorMessage(err, 'Google Sign-In failed.'));
      }
    } finally {
      setSigningIn(false);
    }
  }, []);

  const logout = useCallback(async () => {
    setAuthError(null);
    await signOut(auth);
  }, []);

  const updateTargetPreferences = useCallback(
    async (nextExam: ExamFamily, nextCycle: string) => {
      if (!user) {
        const next: GuestPreferences = { targetExam: nextExam, targetCycle: nextCycle };
        setGuestPrefs(next);
        try {
          localStorage.setItem(GUEST_PREFS_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage quota issues
        }
        return;
      }
      const path = `users/${user.uid}`;
      try {
        await updateDoc(doc(db, 'users', user.uid), {
          targetExam: nextExam,
          targetCycle: nextCycle,
          updatedAt: serverTimestamp(),
        });
        setProfile((prev) =>
          prev ? { ...prev, targetExam: nextExam, targetCycle: nextCycle } : prev,
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    },
    [user],
  );

  const isAdmin = useMemo(() => {
    if (!user || !profile) return false;
    return (
      profile.role === 'admin' ||
      isBootstrappedAdmin(user.email, user.emailVerified)
    );
  }, [user, profile]);

  const targetExam = profile?.targetExam ?? guestPrefs.targetExam;
  const targetCycle = profile?.targetCycle ?? guestPrefs.targetCycle;

  const value = useMemo<AuthContextValue>(
    () => ({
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
      updateTargetPreferences,
      clearAuthError: () => setAuthError(null),
    }),
    [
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
      updateTargetPreferences,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
