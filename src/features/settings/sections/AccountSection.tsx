import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Check, LogOut, Mail, RefreshCw, Send, ShieldCheck } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { signOut } from 'firebase/auth';
import { auth } from '../../../firebase';
import { AuthService } from '../../../lib/auth-service';
import {
  userEmailAddress,
  userProviderIds,
} from '../../../lib/authIdentity';
import {
  confirmEmailVerificationCode,
  notifyVerificationChanged,
  refreshEmailVerification,
  resendVerificationEmail,
  useEmailVerified,
  useResendCooldown,
} from '../../auth/verification';
import { Button } from '../../../components/ui/Button';
import { Field, Input, Select } from '../../../components/ui/Input';
import { SettingNote, SettingRow, SettingsSection, Switch } from '../components/controls';
import type { SectionProps } from './types';

const LANGUAGES = [
  { value: 'en', label: 'English (US)' },
  { value: 'en-GB', label: 'English (UK)' },
  { value: 'es', label: 'Spanish' },
  { value: 'fr', label: 'French' },
  { value: 'pt', label: 'Portuguese' },
];

export default function AccountSection({ settings, update, profile, updateProfile }: SectionProps) {
  const navigate = useNavigate();
  const [language, setLanguage] = useState(profile?.language || 'en');
  const [accountType, setAccountType] = useState(profile?.accountType || 'personal');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setLanguage(profile?.language || 'en');
    setAccountType(profile?.accountType || 'personal');
  }, [profile?.language, profile?.accountType]);

  const user = auth.currentUser;
  const verified = useEmailVerified();
  const providers = userProviderIds(user, Array.isArray(profile?.providers) ? profile.providers : []);
  const isGoogleAccount = providers.includes('google.com');
  // Legacy Google accounts may have lost the address on the Auth record; fall back to provider/profile.
  const accountEmail = userEmailAddress(user, typeof profile?.email === 'string' ? profile.email : null);
  const isVerified = verified || isGoogleAccount;
  const hasEmail = Boolean(accountEmail);
  const cooldown = useResendCooldown(user?.uid);
  const [resending, setResending] = useState(false);
  const [checking, setChecking] = useState(false);
  const [code, setCode] = useState('');
  const [verifyingCode, setVerifyingCode] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [addingEmail, setAddingEmail] = useState(false);
  const [emailForm, setEmailForm] = useState({ email: '', password: '' });
  const [emailError, setEmailError] = useState<string | null>(null);

  const resendEmail = async () => {
    setResending(true);
    const result = await resendVerificationEmail();
    setResending(false);
    if (result.ok) toast.success(`Verification email sent to ${accountEmail}`);
    else toast.error(result.error || 'Could not send the verification email.');
  };

  const checkVerified = async () => {
    setChecking(true);
    const result = await refreshEmailVerification();
    setChecking(false);
    if (result.error) return toast.error(result.error);
    if (result.verified) toast.success('Email verified');
    else toast('Not verified yet. Enter the code or open the link in your inbox, then check again.');
  };

  const verifyCode = async (event: React.FormEvent) => {
    event.preventDefault();
    setCodeError(null);
    if (!/^\d{6}$/.test(code)) return setCodeError('Enter the 6-digit code from your inbox.');
    setVerifyingCode(true);
    const result = await confirmEmailVerificationCode(code);
    setVerifyingCode(false);
    if (!result.ok) return setCodeError(result.error || 'That code is not correct. Try again.');
    setCode('');
    notifyVerificationChanged();
    toast.success('Email verified');
  };

  const addEmail = async (event: React.FormEvent) => {
    event.preventDefault();
    setEmailError(null);
    const email = emailForm.email.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return setEmailError('Enter a valid email address.');
    if (emailForm.password.length < 8) return setEmailError('Use at least 8 characters for your password.');

    setAddingEmail(true);
    try {
      await AuthService.addEmailToAccount(email, emailForm.password);
      setEmailForm({ email: '', password: '' });
      notifyVerificationChanged();
      toast.success('Email added.');
    } catch (error: any) {
      const code = error?.code;
      if (code === 'auth/email-already-in-use' || code === 'auth/credential-already-in-use') {
        setEmailError('That email is already used by another account.');
      } else if (code === 'auth/invalid-email') {
        setEmailError('Enter a valid email address.');
      } else if (code === 'auth/weak-password') {
        setEmailError('Use at least 8 characters for your password.');
      } else if (code === 'auth/requires-recent-login') {
        setEmailError('Sign in again, then add your email.');
      } else {
        setEmailError(error?.message || 'Could not add that email. Try again.');
      }
    } finally {
      setAddingEmail(false);
    }
  };

  const saveAccount = async () => {
    setSaving(true);
    const ok = await updateProfile({ language, accountType }, { message: 'Account updated' });
    setSaving(false);
    if (ok) toast.success('Account updated');
  };

  const chooseAccountType = async (value: string) => {
    if (value === accountType) return;
    const previous = accountType;
    setAccountType(value);
    const ok = await updateProfile({ accountType: value }, { silent: true });
    if (ok) toast.success(value === 'brand' ? 'Brand account enabled' : 'Personal account enabled');
    else setAccountType(previous);
  };

  const signOutNow = async () => {
    await signOut(auth);
    navigate('/');
  };

  return (
    <div className="space-y-5">
      <SettingsSection title="Sign-in details" description="The address and provider that identify this account.">
        <div className="flex flex-wrap items-center gap-4 py-5">
          <div className="grid h-11 w-11 shrink-0 place-items-center rounded-control bg-primary/12 text-primary">
            <Mail size={20} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground">Email address</p>
            <p className="truncate text-sm font-semibold text-foreground">{accountEmail || 'No email on this account'}</p>
          </div>
          {hasEmail && (
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-pill border px-3 py-1 text-[10px] font-bold uppercase tracking-[0.12em] ${
                isVerified
                  ? 'border-success/40 bg-success/10 text-success'
                  : 'border-warning/40 bg-warning/10 text-warning'
              }`}
            >
              <ShieldCheck size={12} />
              {isVerified ? 'Verified' : 'Unverified'}
            </span>
          )}
        </div>

        {hasEmail && !isVerified && (
          <div className="border-t border-border py-4">
            <p className="text-sm text-muted-foreground">
              We sent a 6-digit code and verification link to{' '}
              <span className="font-medium text-foreground">{accountEmail}</span>. Enter the code below or open the
              link in your inbox. Until then you can browse Kith, but posting, commenting, messaging, selling and
              payouts need a verified email.
            </p>
            <form onSubmit={verifyCode} className="mt-4 flex flex-wrap items-end gap-3">
              <Field label="Verification code">
                <Input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="123456"
                  value={code}
                  onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="w-36 font-mono tracking-[0.3em]"
                />
              </Field>
              <Button
                type="submit"
                size="sm"
                loading={verifyingCode}
                disabled={code.length !== 6 || resending || checking}
                leftIcon={<Check size={14} />}
              >
                Verify code
              </Button>
            </form>
            {codeError && (
              <p
                role="alert"
                className="mt-2 rounded-control border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive"
              >
                {codeError}
              </p>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={resendEmail}
                loading={resending}
                disabled={cooldown > 0 || checking}
                leftIcon={<Send size={13} />}
              >
                {cooldown > 0 ? `Resend in ${cooldown}s` : 'Send new code'}
              </Button>
              <Button
                size="sm"
                onClick={checkVerified}
                loading={checking}
                disabled={resending}
                leftIcon={<RefreshCw size={13} />}
              >
                I've verified — check again
              </Button>
            </div>
          </div>
        )}

        {hasEmail && isVerified && (
          <SettingNote tone="success">
            Your email is verified. You can post, comment, message, sell and request payouts.
          </SettingNote>
        )}

        {!hasEmail && isGoogleAccount && (
          <SettingNote tone="success">
            You sign in with Google. Your Google account is already verified, so there is no email or password to set
            up here.
          </SettingNote>
        )}

        {!hasEmail && !isGoogleAccount && (
          <div className="border-t border-border py-4">
            <p className="text-sm text-muted-foreground">
              {providers.includes('github.com')
                ? "Your GitHub account didn't share an email with Kith. Add one below and we'll send a verification code and link."
                : "This account doesn't have an email address yet. Add one below and we'll send a verification code and link."}
            </p>
            <form onSubmit={addEmail} className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field label="Email address">
                <Input
                  type="email"
                  value={emailForm.email}
                  onChange={(event) => setEmailForm({ ...emailForm, email: event.target.value })}
                  placeholder="you@example.com"
                  autoComplete="email"
                />
              </Field>
              <Field label="Password" hint="At least 8 characters. You can sign in with it too.">
                <Input
                  type="password"
                  value={emailForm.password}
                  onChange={(event) => setEmailForm({ ...emailForm, password: event.target.value })}
                  placeholder="Choose a password"
                  autoComplete="new-password"
                />
              </Field>
              {emailError && (
                <p
                  role="alert"
                  className="rounded-control border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive sm:col-span-2"
                >
                  {emailError}
                </p>
              )}
              <div className="flex justify-end sm:col-span-2">
                <Button type="submit" size="sm" loading={addingEmail} leftIcon={<Check size={14} />}>
                  Add email & send code
                </Button>
              </div>
            </form>
          </div>
        )}

        <SettingNote tone="info">
          Google accounts are verified by Google automatically. Email/password and GitHub accounts confirm a
          6-digit code or signed link sent to their inbox. To use a different address, add another sign-in provider
          that carries it.
        </SettingNote>
      </SettingsSection>

      <SettingsSection
        title="Language and region"
        description="Kith uses this for dates, times and the language of product copy."
      >
        <div className="grid gap-4 py-5 sm:grid-cols-2">
          <Field label="Language">
            <Select value={language} onChange={(event) => setLanguage(event.target.value)}>
              {LANGUAGES.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Timezone" hint="Detected from your location and updated automatically.">
            <div className="flex h-11 items-center rounded-control border border-border bg-muted/40 px-4 text-sm text-muted-foreground">
              {profile?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone}
            </div>
          </Field>
        </div>
        <div className="flex items-center justify-between border-t border-border py-4">
          <p className="text-[11px] text-faint">Saved to this account, not just this device.</p>
          <Button variant="secondary" onClick={saveAccount} loading={saving} leftIcon={<Check size={14} />}>
            Save changes
          </Button>
        </div>
      </SettingsSection>

      <SettingsSection title="Account type" description="Personal accounts and brands get different profile defaults.">
        <div className="grid gap-3 py-5 sm:grid-cols-2">
          {[
            {
              value: 'personal',
              title: 'Personal',
              body: 'You, your work and the communities you join.',
            },
            {
              value: 'brand',
              title: 'Brand',
              body: 'A studio, product or team. Storefront and announcements are surfaced first.',
            },
          ].map((option) => {
            const active = accountType === option.value;
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => chooseAccountType(option.value)}
                className={`rounded-control border p-4 text-left transition-colors ${
                  active
                    ? 'border-primary bg-primary/8'
                    : 'border-border bg-surface-raised hover:border-border-strong'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-foreground">{option.title}</p>
                  {active && <Check size={15} className="text-primary" />}
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{option.body}</p>
              </button>
            );
          })}
        </div>
        <SettingRow
          title="Discoverable by email"
          description="Let people who already know your email find your profile. Never shows your address."
        >
          <Button variant="ghost" size="sm" onClick={() => navigate('/settings?tab=privacy')} rightIcon={<ArrowRight size={13} />}>
            In Privacy
          </Button>
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Onboarding and setup" description="Review the interests and topics that shape your feed.">
        <SettingRow
          title="Profile setup"
          description={
            profile?.onboardingCompleted
              ? 'Your profile, interests and feed preferences are set up.'
              : 'Finish setup so the feed and marketplace fit you.'
          }
        >
          <Button
            variant={profile?.onboardingCompleted ? 'secondary' : 'primary'}
            size="sm"
            onClick={() => navigate('/onboarding')}
            rightIcon={<ArrowRight size={13} />}
          >
            {profile?.onboardingCompleted ? 'Review setup' : 'Finish setup'}
          </Button>
        </SettingRow>
        <SettingRow
          title="Anonymous usage data"
          description="Share non-identifying product analytics. You can turn this off without losing features."
        >
          <Switch
            checked={settings.data.personalization}
            onChange={(value) =>
              update((current) => ({ ...current, data: { ...current.data, personalization: value } }))
            }
            label="Anonymous usage data"
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Session" description="Signing out keeps your settings and content safe.">
        <SettingRow title="Sign out of this device" description="You can sign back in at any time.">
          <Button variant="secondary" onClick={signOutNow} leftIcon={<LogOut size={14} />}>
            Sign out
          </Button>
        </SettingRow>
      </SettingsSection>
    </div>
  );
}
