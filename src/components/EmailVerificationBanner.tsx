import { useState } from 'react';
import { Link } from 'react-router-dom';
import { MailWarning } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { auth } from '../firebase';
import {
  resendVerificationEmail,
  useEmailVerified,
  useResendCooldown,
} from '../features/auth/verification';

/**
 * Slim app-wide nudge for signed-in members with an unverified email. It does not block
 * browsing: only posting, commenting, messaging, selling and payouts are gated.
 */
export default function EmailVerificationBanner() {
  const user = auth.currentUser;
  const verified = useEmailVerified();
  const cooldown = useResendCooldown(user?.uid);
  const [sending, setSending] = useState(false);

  if (!user || verified) return null;

  const resend = async () => {
    setSending(true);
    const result = await resendVerificationEmail();
    setSending(false);
    if (result.ok) toast.success(`Verification email sent to ${user.email}`);
    else toast.error(result.error || 'Could not send the verification email.');
  };

  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 border-b border-warning/30 bg-warning/10 px-4 py-2 text-center text-xs text-foreground"
    >
      <MailWarning size={14} className="hidden shrink-0 text-warning sm:block" aria-hidden />
      <span>
        <strong className="font-semibold">Verify your email</strong> to post, comment, message, sell and withdraw.
        {user.email ? (
          <>
            {' '}
            We sent a 6-digit code and link to <span className="font-medium">{user.email}</span>.
          </>
        ) : (
          ' Add an email address to get started.'
        )}
      </span>
      {user.email ? (
        <button
          type="button"
          onClick={resend}
          disabled={sending || cooldown > 0}
          className="font-semibold text-primary underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:no-underline disabled:opacity-60"
        >
          {sending ? 'Sending…' : cooldown > 0 ? `Resend in ${cooldown}s` : 'Send new code'}
        </button>
      ) : null}
      <Link
        to={user.email ? '/verify-email' : '/settings?tab=account'}
        className="font-semibold text-primary underline-offset-2 hover:underline"
      >
        {user.email ? 'Enter code' : 'Add email'}
      </Link>
    </div>
  );
}
