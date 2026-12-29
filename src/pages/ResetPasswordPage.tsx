import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { confirmPasswordReset, verifyPasswordResetCode } from 'firebase/auth';
import { AlertCircle, ArrowLeft, CheckCircle2, Loader2, Lock } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { auth } from '../firebase';
import KithLogo from '../components/KithLogo';

type Stage = 'checking' | 'ready' | 'invalid' | 'done';

function describeResetError(error: unknown): string {
  const code = (error as { code?: string } | null)?.code || '';
  switch (code) {
    case 'auth/expired-action-code':
      return 'This reset link has expired. Request a new one from the sign-in page.';
    case 'auth/invalid-action-code':
      return 'This reset link is invalid or has already been used. Request a new one from the sign-in page.';
    case 'auth/user-disabled':
      return 'This account has been disabled. Contact Kith support if you need help.';
    case 'auth/user-not-found':
      return 'This account no longer exists.';
    case 'auth/weak-password':
      return 'Choose a stronger password with at least 8 characters.';
    case 'auth/network-request-failed':
      return 'Network error. Check your connection and try again.';
    default:
      return 'We could not reset your password. Request a new link and try again.';
  }
}

export default function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const oobCode = searchParams.get('oobCode') || '';
  const requiresPassword = searchParams.get('mode') === 'resetPassword' || !!oobCode;

  const [stage, setStage] = useState<Stage>(oobCode ? 'checking' : 'invalid');
  const [email, setEmail] = useState<string | null>(null);
  const [message, setMessage] = useState<string>(
    oobCode ? '' : 'This reset link is missing its code. Request a new one from the sign-in page.',
  );
  const [passwords, setPasswords] = useState({ next: '', confirm: '' });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!oobCode || !requiresPassword) return;
    let cancelled = false;
    (async () => {
      try {
        const resolvedEmail = await verifyPasswordResetCode(auth, oobCode);
        if (cancelled) return;
        setEmail(resolvedEmail);
        setStage('ready');
      } catch (err) {
        if (cancelled) return;
        setMessage(describeResetError(err));
        setStage('invalid');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [oobCode, requiresPassword]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (passwords.next.length < 8) {
      setError('Use at least 8 characters for your new password.');
      return;
    }
    if (passwords.next !== passwords.confirm) {
      setError("New passwords don't match.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await confirmPasswordReset(auth, oobCode, passwords.next);
      setStage('done');
      toast.success('Password updated. You can sign in now.');
    } catch (err) {
      setError(describeResetError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="auth-page relative flex min-h-screen items-center justify-center overflow-hidden px-5 py-10">
      <div className="pointer-events-none absolute inset-0 -z-10">
        <div className="absolute -top-48 left-1/2 h-[640px] w-[980px] -translate-x-1/2 rounded-full bg-[radial-gradient(ellipse_at_top,rgba(255,107,74,0.19),transparent_70%)] blur-3xl" />
        <div className="absolute -left-48 bottom-[-20%] h-[540px] w-[540px] rounded-full bg-[radial-gradient(circle,rgba(182,156,255,0.14),transparent_68%)] blur-3xl" />
        <div className="landing-grid absolute inset-0 opacity-30" />
      </div>
      <div className="landing-grain" />

      <div className="relative z-10 w-full max-w-[460px]">
        <Link to="/" className="mb-6 inline-flex items-center gap-2.5" aria-label="Kith home">
          <span className="grid h-9 w-9 place-items-center overflow-hidden rounded-[11px] bg-[#f7f2e8]">
            <KithLogo size={30} />
          </span>
          <span className="font-display text-[22px] font-semibold tracking-[-0.05em] text-[#f7f2e8]">
            kith
          </span>
        </Link>

        <div className="relative overflow-hidden rounded-[30px] border border-[#ffffff1a] bg-[#f7f2e8] p-6 text-[#211a28] shadow-[0_45px_120px_-45px_rgba(0,0,0,0.95)] sm:p-8">
          <div className="pointer-events-none absolute -right-16 -top-16 h-44 w-44 rounded-full bg-[#ff6b4a]/15 blur-3xl" />
          <div className="pointer-events-none absolute -bottom-20 -left-16 h-44 w-44 rounded-full bg-[#ffb65c]/15 blur-3xl" />

          <div className="relative">
            <p className="text-[10px] font-bold uppercase tracking-[0.24em] text-[#c9452a]">
              Account recovery
            </p>
            <h1 className="mt-2 font-display text-[clamp(1.9rem,6vw,2.4rem)] font-semibold leading-[1.02] tracking-[-0.055em] text-[#211a28]">
              Choose a new{' '}
              <span className="landing-serif font-normal text-[#c9452a]">password.</span>
            </h1>

            {stage === 'checking' && (
              <div className="mt-7 flex items-center gap-3 text-sm text-[#211a28]/60">
                <Loader2 size={18} className="animate-spin" />
                Checking your reset link…
              </div>
            )}

            {stage === 'invalid' && (
              <div className="mt-7 space-y-4">
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-[#ff6b4a]/30 bg-[#ff6b4a]/10 px-3 py-3 text-xs font-medium leading-relaxed text-[#a83820]"
                >
                  <AlertCircle size={15} className="mt-px shrink-0" />
                  <span>{message || 'This reset link is no longer valid.'}</span>
                </div>
                <Link
                  to="/login"
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#171120] px-4 text-sm font-bold text-[#f7f2e8] transition-colors hover:bg-[#2c2233]"
                >
                  Back to sign in
                </Link>
              </div>
            )}

            {stage === 'ready' && (
              <form onSubmit={handleSubmit} className="mt-6 space-y-4">
                {email && (
                  <p className="text-sm leading-relaxed text-[#211a28]/55">
                    Resetting the password for <span className="font-semibold text-[#211a28]">{email}</span>.
                  </p>
                )}

                <div>
                  <label
                    htmlFor="reset-password"
                    className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.18em] text-[#211a28]/45"
                  >
                    New password
                  </label>
                  <div className="relative">
                    <Lock
                      size={16}
                      className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#211a28]/30"
                    />
                    <input
                      id="reset-password"
                      type="password"
                      placeholder="At least 8 characters"
                      autoComplete="new-password"
                      minLength={8}
                      value={passwords.next}
                      onChange={(event) => setPasswords({ ...passwords, next: event.target.value })}
                      required
                      className="h-12 w-full rounded-xl border border-[#211a28]/12 bg-[#fffdf8] pl-10 pr-4 text-sm font-medium text-[#211a28] outline-none transition placeholder:text-[#211a28]/30 focus:border-[#ff6b4a] focus:bg-white focus:ring-4 focus:ring-[#ff6b4a]/10"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="reset-password-confirm"
                    className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.18em] text-[#211a28]/45"
                  >
                    Confirm new password
                  </label>
                  <div className="relative">
                    <Lock
                      size={16}
                      className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#211a28]/30"
                    />
                    <input
                      id="reset-password-confirm"
                      type="password"
                      placeholder="Same password again"
                      autoComplete="new-password"
                      minLength={8}
                      value={passwords.confirm}
                      onChange={(event) => setPasswords({ ...passwords, confirm: event.target.value })}
                      required
                      className="h-12 w-full rounded-xl border border-[#211a28]/12 bg-[#fffdf8] pl-10 pr-4 text-sm font-medium text-[#211a28] outline-none transition placeholder:text-[#211a28]/30 focus:border-[#ff6b4a] focus:bg-white focus:ring-4 focus:ring-[#ff6b4a]/10"
                    />
                  </div>
                </div>

                {error && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-xl border border-[#ff6b4a]/30 bg-[#ff6b4a]/10 px-3 py-2.5 text-xs font-medium leading-relaxed text-[#a83820]"
                  >
                    <AlertCircle size={14} className="mt-px shrink-0" />
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={saving}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#171120] px-4 text-sm font-bold text-[#f7f2e8] transition-all hover:-translate-y-0.5 hover:bg-[#ff6b4a] hover:text-[#211a28] disabled:translate-y-0 disabled:opacity-60"
                >
                  {saving ? <Loader2 size={18} className="animate-spin" /> : 'Update password'}
                </button>
              </form>
            )}

            {stage === 'done' && (
              <div className="mt-7 space-y-4">
                <div className="flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-3 text-xs font-medium leading-relaxed text-emerald-800">
                  <CheckCircle2 size={16} className="mt-px shrink-0" />
                  <span>Your password has been updated. Sign in with your new password.</span>
                </div>
                <Link
                  to="/login"
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#171120] px-4 text-sm font-bold text-[#f7f2e8] transition-colors hover:bg-[#2c2233]"
                >
                  Go to sign in
                </Link>
              </div>
            )}
          </div>
        </div>

        <Link
          to="/login"
          className="mt-5 inline-flex items-center gap-1.5 text-xs font-medium text-[#f7f2e8]/60 transition-colors hover:text-[#f7f2e8]"
        >
          <ArrowLeft size={13} />
          Back to sign in
        </Link>
      </div>
    </div>
  );
}
