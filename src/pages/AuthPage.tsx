import { Link, useRouter, useSearch } from "@tanstack/react-router";
import { KeyRound, Mail, UserPlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Logo } from "@/components/Logo";
import { Field, fieldClass } from "@/components/Page";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";

function safePath(v: unknown): string | null {
  if (typeof v !== "string") return null;
  if (!v.startsWith("/") || v.startsWith("//")) return null;
  if (v === "/auth" || v.startsWith("/auth?") || v.startsWith("/auth/")) return null;
  return v;
}

function GoogleLogo() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true" style={{ width: 18, height: 18 }}>
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

function friendlyAuthError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes("auth/invalid-credential") || msg.includes("auth/wrong-password") || msg.includes("auth/user-not-found")) {
    return "Invalid email or password.";
  }
  if (msg.includes("auth/email-already-in-use")) {
    return "An account with this email already exists.";
  }
  if (msg.includes("auth/weak-password")) {
    return "Password must be at least 6 characters.";
  }
  if (msg.includes("auth/too-many-requests")) {
    return "Too many attempts. Please wait a moment and try again.";
  }
  if (msg.includes("auth/popup-closed-by-user")) {
    return "Sign-in popup was closed before completing.";
  }
  if (msg.includes("auth/operation-not-allowed")) {
    return "Email/Password sign-in must be enabled in Firebase Console -> Authentication -> Sign-in method.";
  }
  return "Authentication failed. Please check your details and try again.";
}

type AuthMode = "signin" | "register" | "reset";

export function AuthPage() {
  const search = useSearch({ from: "/auth" }) as { redirect?: string };
  const router = useRouter();
  const { user, loading, signInWithEmail, registerWithEmail, signInWithGoogle, sendPasswordReset } = useAuth();

  const [mode, setMode] = useState<AuthMode>("signin");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const navigatedRef = useRef(false);

  useEffect(() => {
    if (loading || !user) {
      navigatedRef.current = false;
      return;
    }
    if (navigatedRef.current) return;
    navigatedRef.current = true;
    const target = safePath(search.redirect) ?? "/account";
    void router.navigate({ href: target, replace: true });
  }, [user, loading, search.redirect, router]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (mode === "signin") {
        await signInWithEmail(email, password);
        toast.success("Signed in.");
      } else if (mode === "register") {
        await registerWithEmail(email, password, displayName);
        toast.success("Account created! Please check your inbox to verify your email.");
      } else {
        await sendPasswordReset(email);
        toast.success("Password reset email sent. Check your inbox.");
        setMode("signin");
      }
    } catch (err) {
      toast.error(friendlyAuthError(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleGoogle() {
    setBusy(true);
    try {
      await signInWithGoogle();
      toast.success("Signed in with Google.");
    } catch (err) {
      toast.error(friendlyAuthError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page-enter mx-auto flex min-h-[75vh] max-w-md items-center px-4 py-12">
      <div className="glass w-full rounded-3xl p-8">
        <div className="text-center">
          <Logo className="justify-center" />
          <h1 className="mt-5 text-2xl font-bold">
            {mode === "signin" ? "Sign in to Decors" : mode === "register" ? "Create your account" : "Reset your password"}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {mode === "reset"
              ? "Enter your email and we'll send you a reset link."
              : "Track your orders, leave reviews and manage your account."}
          </p>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-1 rounded-xl border border-border bg-background/40 p-1">
          <button
            type="button"
            className={`rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${
              mode === "signin" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
            }`}
            onClick={() => setMode("signin")}
          >
            Sign in
          </button>
          <button
            type="button"
            className={`rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${
              mode === "register" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
            }`}
            onClick={() => setMode("register")}
          >
            Create account
          </button>
        </div>

        <form className="mt-5 space-y-4" onSubmit={(e) => void handleSubmit(e)}>
          {mode === "register" && (
            <Field label="Display name">
              <input
                className={fieldClass}
                required
                minLength={2}
                maxLength={40}
                placeholder="Aurora"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </Field>
          )}
          <Field label="Email">
            <input
              type="email"
              className={fieldClass}
              required
              maxLength={200}
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          {mode !== "reset" && (
            <Field label="Password">
              <input
                type="password"
                className={fieldClass}
                required
                minLength={6}
                maxLength={128}
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
          )}

          {mode === "signin" && (
            <div className="text-right">
              <button
                type="button"
                className="text-xs text-primary-glow underline-offset-4 hover:underline"
                onClick={() => setMode("reset")}
              >
                Forgot password?
              </button>
            </div>
          )}

          <Button type="submit" variant="glow" className="w-full" disabled={busy}>
            {mode === "signin" ? (
              <>
                <Mail className="size-4" /> {busy ? "Signing in…" : "Sign in with Email"}
              </>
            ) : mode === "register" ? (
              <>
                <UserPlus className="size-4" /> {busy ? "Creating account…" : "Create account"}
              </>
            ) : (
              <>
                <KeyRound className="size-4" /> {busy ? "Sending link…" : "Send reset link"}
              </>
            )}
          </Button>
        </form>

        {mode === "reset" ? (
          <button
            type="button"
            className="mt-4 w-full text-center text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setMode("signin")}
          >
            Back to sign in
          </button>
        ) : (
          <>
            <div className="my-5 flex items-center gap-3 text-xs text-muted-foreground">
              <div className="h-px flex-1 bg-border" />
              or
              <div className="h-px flex-1 bg-border" />
            </div>
            <Button
              type="button"
              variant="outline"
              className="h-11 w-full gap-2.5 rounded-xl border border-[#8E918F] bg-[#131314] px-3 text-sm font-medium text-[#E3E3E3] hover:bg-[#1f1f21] hover:text-[#E3E3E3]"
              disabled={busy}
              onClick={() => void handleGoogle()}
            >
              <GoogleLogo />
              Continue with Google
            </Button>
          </>
        )}

        <p className="mt-6 text-center text-xs text-muted-foreground">
          Just browsing?{" "}
          <Link to="/shop" className="font-medium text-primary-glow underline-offset-4 hover:underline">
            Back to the shop
          </Link>
        </p>
      </div>
    </div>
  );
}
