import { useQueryClient } from '@tanstack/react-query';
import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as firebaseSignOut,
  updateProfile as firebaseUpdateProfile,
  type User,
} from 'firebase/auth';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { auth } from './firebase';
import { checkAdminAccess, ensureUserProfile, getUserProfile } from './firestore.service';

type AuthValue = {
  user: User | null;
  loading: boolean;
  isAdmin: boolean;
  displayName: string | null;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  registerWithEmail: (email: string, password: string, displayName: string) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  sendPasswordReset: (email: string) => Promise<void>;
  sendVerification: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);
  const [displayName, setDisplayName] = useState<string | null>(null);

  const syncUserMetadata = useCallback(async (u: User | null) => {
    if (!u) {
      setIsAdmin(false);
      setDisplayName(null);
      return;
    }
    try {
      const profile = await ensureUserProfile(u);
      setDisplayName(profile?.displayName ?? u.displayName ?? u.email?.split('@')[0] ?? 'Customer');
      const tokenRes = await u.getIdTokenResult();
      const hasClaim = tokenRes.claims['admin'] === true;
      const isBootstrapAdmin = u.email === 'rrxoaky@gmail.com' && u.emailVerified;
      const hasAdminMarker = await checkAdminAccess(u.uid);
      setIsAdmin(hasClaim || isBootstrapAdmin || hasAdminMarker);
    } catch {
      setDisplayName(u.displayName ?? u.email?.split('@')[0] ?? 'Customer');
      setIsAdmin(false);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      void syncUserMetadata(nextUser).finally(() => {
        setLoading(false);
      });
    });
    return () => unsubscribe();
  }, [syncUserMetadata]);

  const refreshProfile = useCallback(async () => {
    const current = auth.currentUser;
    if (!current) return;
    await current.reload();
    const profile = await getUserProfile(current.uid);
    setDisplayName(profile?.displayName ?? current.displayName ?? current.email?.split('@')[0] ?? 'Customer');
    const tokenRes = await current.getIdTokenResult(true);
    const hasClaim = tokenRes.claims['admin'] === true;
    const isBootstrapAdmin = current.email === 'rrxoaky@gmail.com' && current.emailVerified;
    const hasAdminMarker = await checkAdminAccess(current.uid);
    setIsAdmin(hasClaim || isBootstrapAdmin || hasAdminMarker);
  }, []);

  const signInWithEmail = useCallback(async (email: string, password: string) => {
    await signInWithEmailAndPassword(auth, email.trim(), password);
  }, []);

  const registerWithEmail = useCallback(async (email: string, password: string, name: string) => {
    const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
    const cleanName = name.trim();
    if (cleanName) {
      await firebaseUpdateProfile(cred.user, { displayName: cleanName });
    }
    await ensureUserProfile(cred.user, cleanName);
    await sendEmailVerification(cred.user).catch(() => undefined);
    setDisplayName(cleanName || cred.user.email?.split('@')[0] || 'Customer');
  }, []);

  const signInWithGoogle = useCallback(async () => {
    const provider = new GoogleAuthProvider();
    await signInWithPopup(auth, provider);
  }, []);

  const sendPasswordReset = useCallback(async (email: string) => {
    await sendPasswordResetEmail(auth, email.trim());
  }, []);

  const sendVerification = useCallback(async () => {
    if (!auth.currentUser) return;
    await sendEmailVerification(auth.currentUser);
  }, []);

  const signOut = useCallback(async () => {
    await queryClient.cancelQueries();
    queryClient.clear();
    await firebaseSignOut(auth);
  }, [queryClient]);

  const value = useMemo<AuthValue>(
    () => ({
      user,
      loading,
      isAdmin,
      displayName,
      signInWithEmail,
      registerWithEmail,
      signInWithGoogle,
      sendPasswordReset,
      sendVerification,
      refreshProfile,
      signOut,
    }),
    [
      user,
      loading,
      isAdmin,
      displayName,
      signInWithEmail,
      registerWithEmail,
      signInWithGoogle,
      sendPasswordReset,
      sendVerification,
      refreshProfile,
      signOut,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
