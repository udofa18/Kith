import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, CheckCircle2, Loader2, MailCheck, Send } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { auth } from '../firebase';
import KithLogo from '../components/KithLogo';
import {
  confirmEmailVerificationCode,
  confirmEmailVerificationToken,
  resendVerificationEmail,
  useEmailVerified,
  useResendCooldown,
} from '../features/auth/verification';

type TokenStage = 'idle' | 'checking' | 'done' | 'error';

export default function VerifyEmailPage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') || '';
  const user = auth.currentUser;
  const verified = useEmailVerified();
  const cooldown = useResendCooldown(user?.uid);

  const [code, setCode] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tokenStage, setTokenStage] = useState<TokenStage>(token ? 'checking' : 'idle');
  const [tokenError, setTokenError] = useState<string | null>(null);
  const startedToken = useRef<string | null>(null);

  useEffect(() => {
    if (!token || startedToken.current === token) return;
    startedToken.current = token;
    setTokenStage('checking');
    setTokenError(null);
    void confirmEmailVerificationToken(token).then((result) => {
      if (result.ok) {
        setTokenStage('done');
        toast.success('Email verified');
      } else {
        setTokenError(result.error || 'This verification link is invalid or has expired.');
        setTokenStage('error');
      }
    });
  }, [token]);

  useEffect(() => {
    if (verified && tokenStage === 'idle') setTokenStage('done');
  }, [verified, tokenStage]);

  const resend = async () => {
    setResending(true);
    setError(null);
    const result = await resendVerificationEmail();
    setResending(false);
    if (result.ok) {
      if (user && verified) toast.success('Email verified');
      else toast.success(`We sent a new code and link to ${user?.email || 'your inbox'}`);
    } else {
      setError(result.error || 'Could not send the verification email.');
    }
  };

  const submitCode = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setConfirming(true);
    const result = await confirmEmailVerificationCode(code);
    setConfirming(false);
    if (result.ok) {
      toast.success('Email verified');
      setTokenStage('done');
    } else {
      setError(result.error || 'That code is not correct. Check the email and try again.');
    }
  };

  const accountEmail = user?.email || user?.providerData?.find((entry) => entry.email)?.email || '';
  const done = tokenStage === 'done' || (verified && !token);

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
            <p className="text-[10px] font-bold uppercase tracking-[0.24em] text-[#c9452a]">Email verification</p>
            <h1 className="mt-2 font-display text-[clamp(1.9rem,6vw,2.4rem)] font-semibold leading-[1.02] tracking-[-0.055em] text-[#211a28]">
              Confirm your{' '}
              <span className="landing-serif font-normal text-[#c9452a]">inbox.</span>
            </h1>

            {token && tokenStage === 'checking' && (
              <div className="mt-7 flex items-center gap-3 text-sm text-[#211a28]/60">
                <Loader2 size={18} className="animate-spin" />
                Verifying your link…
              </div>
            )}

            {token && tokenStage === 'error' && (
              <div className="mt-7 space-y-4">
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-[#ff6b4a]/30 bg-[#ff6b4a]/10 px-3 py-3 text-xs font-medium leading-relaxed text-[#a83820]"
                >
                  <AlertCircle size={15} className="mt-px shrink-0" />
                  <span>{tokenError || 'This verification link is invalid or has expired.'}</span>
                </div>
                <p className="text-sm leading-relaxed text-[#211a28]/60">
                  {user
                    ? 'Request a new code below, or enter the latest 6-digit code from your inbox.'
                    : 'Sign in and request a fresh code from your account settings.'}
                </p>
                {!user && (
                  <Link
                    to="/login"
                    className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#171120] px-4 text-sm font-bold text-[#f7f2e8] transition-colors hover:bg-[#2c2233]"
                  >
                    Back to sign in
                  </Link>
                )}
              </div>
            )}

            {done && (
              <div className="mt-7 space-y-4">
                <div className="flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-3 text-xs font-medium leading-relaxed text-emerald-800">
                  <CheckCircle2 size={16} className="mt-px shrink-0" />
                  <span>
                    {accountEmail ? `${accountEmail} is verified.` : 'Your email is verified.'} You can now post,
                    comment, message, sell and request payouts.
                  </span>
                </div>
                <Link
                  to={user ? '/feed' : '/login'}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#171120] px-4 text-sm font-bold text-[#f7f2e8] transition-colors hover:bg-[#2c2233]"
                >
                  {user ? 'Continue to Kith' : 'Go to sign in'}
                </Link>
              </div>
            )}

            {!done && !token && !user && (
              <div className="mt-7 space-y-4">
                <p className="text-sm leading-relaxed text-[#211a28]/60">
                  Open the verification link from your inbox, or sign in to enter the 6-digit code.
                </p>
                <Link
                  to="/login"
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#171120] px-4 text-sm font-bold text-[#f7f2e8] transition-colors hover:bg-[#2c2233]"
                >
                  Sign in
                </Link>
              </div>
            )}

            {!done && user && !(token && tokenStage === 'checking') && (
              <form onSubmit={submitCode} className="mt-6 space-y-4">
                <p className="text-sm leading-relaxed text-[#211a28]/60">
                  We sent a 6-digit code and a verification link to{' '}
                  <span className="font-semibold text-[#211a28]">{accountEmail || 'your email'}</span>.
                </p>

                <div>
                  <label
                    htmlFor="verify-code"
                    className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.18em] text-[#211a28]/45"
                  >
                    Verification code
                  </label>
                  <div className="relative">
                    <MailCheck
                      size={16}
                      className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#211a28]/30"
                    />
                    <input
                      id="verify-code"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      pattern="\d{6}"
                      maxLength={6}
                      placeholder="123456"
                      value={code}
                      onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                      className="h-12 w-full rounded-xl border border-[#211a28]/12 bg-[#fffdf8] pl-10 pr-4 font-mono text-lg tracking-[0.35em] text-[#211a28] outline-none transition placeholder:tracking-normal placeholder:text-[#211a28]/25 focus:border-[#ff6b4a] focus:bg-white focus:ring-4 focus:ring-[#ff6b4a]/10"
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
                  disabled={confirming || code.length !== 6}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#171120] px-4 text-sm font-bold text-[#f7f2e8] transition-all hover:-translate-y-0.5 hover:bg-[#ff6b4a] hover:text-[#211a28] disabled:translate-y-0 disabled:opacity-50"
                >
                  {confirming ? <Loader2 size={18} className="animate-spin" /> : 'Verify email'}
                </button>

                <button
                  type="button"
                  onClick={resend}
                  disabled={resending || cooldown > 0}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[#211a28]/15 px-4 py-2.5 text-xs font-semibold text-[#211a28]/70 transition-colors hover:border-[#211a28]/30 hover:text-[#211a28] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {resending ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Send size={13} />
                  )}
                  {cooldown > 0 ? `Resend in ${cooldown}s` : 'Send a new code'}
                </button>
              </form>
            )}
          </div>
        </div>

        <Link
          to="/"
          className="mt-5 inline-flex items-center gap-1.5 text-xs font-medium text-[#f7f2e8]/60 transition-colors hover:text-[#f7f2e8]"
        >
          <ArrowLeft size={13} />
          Back to Kith
        </Link>
      </div>
    </div>
  );
}
