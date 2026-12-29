import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, BookOpen, CheckCircle2, LifeBuoy, Loader2, MessageCircle, ShieldCheck } from 'lucide-react';
import { toast } from 'react-hot-toast';
import PageHero from '../components/ui/PageHero';
import { Badge } from '../components/ui/Badge';
import { auth } from '../firebase';
import { notifySupportRequest } from '../lib/emailClient';

const TOPICS = [
  {
    icon: BookOpen,
    title: 'Getting started',
    body: 'Set up a profile, find a community, and learn how rooms, events and the journal fit together.',
    to: '/communities',
    action: 'Browse communities',
  },
  {
    icon: MessageCircle,
    title: 'Your account',
    body: 'Signing in, notifications, messages, and the settings that keep Kith feeling like yours.',
    to: '/login',
    action: 'Sign in',
  },
  {
    icon: ShieldCheck,
    title: 'Safety & moderation',
    body: 'How hosts moderate rooms, what private means, and how to report something that feels wrong.',
    to: '/communities',
    action: 'Read the community rules',
  },
];

export default function HelpPage() {
  const user = auth.currentUser;
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [referenceId, setReferenceId] = useState<string | null>(null);

  const submitSupport = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (subject.trim().length < 3) return setError('Add a short subject.');
    if (message.trim().length < 10) return setError('Tell us a little more about what happened.');
    setSending(true);
    const result = await notifySupportRequest({ subject: subject.trim(), message: message.trim() });
    setSending(false);
    if (!result.ok || !result.data?.ok) {
      setError(result.data?.error || 'Could not send your message. Try again or email hello@kith.community.');
      return;
    }
    setReferenceId(result.data.referenceId || 'sent');
    setSubject('');
    setMessage('');
    toast.success('Message sent. Check your inbox for a confirmation.');
  };

  return (
    <div className="bg-[#0e0b13] text-[#f7f2e8]">
      <PageHero
        containerClassName="max-w-[1100px]"
        eyebrow={
          <Badge variant="primary" dot>
            Help &amp; support
          </Badge>
        }
        title={
          <>
            A hand when you
            <br />
            <span className="font-serif font-normal italic tracking-[-0.03em] text-[#ffb65c]">need one.</span>
          </>
        }
        titleClassName="max-w-[18ch] text-[clamp(2.4rem,5.4vw,4rem)] font-semibold leading-[0.94] tracking-[-0.065em] md:text-[clamp(2.4rem,5.4vw,4rem)]"
        description="Most answers live here. If yours doesn't, write to us — a person reads it."
        actions={
          <a
            href="mailto:hello@kith.community"
            className="inline-flex items-center gap-2 rounded-full bg-[#f7f2e8] px-5 py-3 text-[13px] font-bold text-[#171120] transition-transform hover:-translate-y-0.5"
          >
            <LifeBuoy size={16} />
            Email support
          </a>
        }
      />

      <div className="mx-auto max-w-[1100px] px-5 pb-24 pt-10 md:px-8">
        <div className="grid gap-3 md:grid-cols-3">
          {TOPICS.map((topic) => (
            <article
              key={topic.title}
              className="flex h-full flex-col rounded-[24px] border border-[#ffffff0f] bg-[#141019] p-5"
            >
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-[#ff6b4a]/10 text-[#ff6b4a]">
                <topic.icon size={18} />
              </span>
              <h2 className="mt-4 font-display text-[18px] font-semibold tracking-[-0.02em]">
                {topic.title}
              </h2>
              <p className="mt-2 flex-1 text-sm leading-relaxed text-[#f7f2e8]/50">{topic.body}</p>
              <Link
                to={topic.to}
                className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-[#ffb65c] hover:text-[#ff6b4a]"
              >
                {topic.action}
                <ArrowRight size={14} />
              </Link>
            </article>
          ))}
        </div>

        <div className="mt-4 rounded-[26px] border border-[#ffffff0f] bg-[#141019] p-6 md:p-8">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-xl font-semibold tracking-[-0.03em]">Contact support</h2>
              <p className="mt-1.5 text-sm leading-relaxed text-[#f7f2e8]/50">
                Signed-in members can message the team here. We email you a receipt and reply to your account address.
              </p>
            </div>
            <a
              href="mailto:hello@kith.community"
              className="text-xs font-semibold text-[#ffb65c] hover:text-[#ff6b4a]"
            >
              hello@kith.community
            </a>
          </div>

          {referenceId ? (
            <div className="mt-5 flex items-start gap-2.5 rounded-2xl border border-emerald-500/25 bg-emerald-500/10 p-4 text-sm text-emerald-200">
              <CheckCircle2 size={17} className="mt-0.5 shrink-0" />
              <div>
                <p className="font-semibold">Your message is with the team.</p>
                <p className="mt-1 text-xs text-emerald-200/70">
                  Reference <span className="font-mono">{referenceId}</span>. We sent a confirmation to your inbox.
                </p>
                <button
                  type="button"
                  onClick={() => setReferenceId(null)}
                  className="mt-2 text-xs font-semibold text-emerald-200 underline underline-offset-2"
                >
                  Send another message
                </button>
              </div>
            </div>
          ) : user ? (
            <form onSubmit={submitSupport} className="mt-5 space-y-4">
              <div>
                <label htmlFor="support-subject" className="block text-[10px] font-bold uppercase tracking-[0.18em] text-[#f7f2e8]/45">
                  Subject
                </label>
                <input
                  id="support-subject"
                  value={subject}
                  onChange={(event) => setSubject(event.target.value)}
                  maxLength={160}
                  placeholder="What do you need help with?"
                  className="mt-1.5 h-11 w-full rounded-xl border border-[#ffffff14] bg-[#0e0b13] px-3.5 text-sm text-[#f7f2e8] outline-none placeholder:text-[#f7f2e8]/25 focus:border-[#ff6b4a]/70"
                />
              </div>
              <div>
                <label htmlFor="support-message" className="block text-[10px] font-bold uppercase tracking-[0.18em] text-[#f7f2e8]/45">
                  Message
                </label>
                <textarea
                  id="support-message"
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  maxLength={4000}
                  rows={4}
                  placeholder="Tell us what happened, with any links or order details."
                  className="mt-1.5 w-full resize-y rounded-xl border border-[#ffffff14] bg-[#0e0b13] px-3.5 py-3 text-sm text-[#f7f2e8] outline-none placeholder:text-[#f7f2e8]/25 focus:border-[#ff6b4a]/70"
                />
              </div>
              {error && (
                <p role="alert" className="rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300">
                  {error}
                </p>
              )}
              <button
                type="submit"
                disabled={sending}
                className="inline-flex items-center gap-2 rounded-full bg-[#f7f2e8] px-5 py-2.5 text-[13px] font-bold text-[#171120] transition-transform hover:-translate-y-0.5 disabled:opacity-60"
              >
                {sending ? <Loader2 size={15} className="animate-spin" /> : <LifeBuoy size={15} />}
                {sending ? 'Sending…' : 'Send message'}
              </button>
            </form>
          ) : (
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#ffffff0f] bg-[#0e0b13] p-4">
              <p className="text-sm text-[#f7f2e8]/55">Sign in to message support from your account.</p>
              <Link
                to="/login"
                className="inline-flex items-center gap-1.5 rounded-full bg-[#f7f2e8] px-4 py-2 text-xs font-bold text-[#171120]"
              >
                Sign in
                <ArrowRight size={13} />
              </Link>
            </div>
          )}
        </div>

        <div className="mt-4 rounded-[26px] border border-[#ffffff0f] bg-[#141019] p-6 md:p-8">
          <h2 className="font-display text-xl font-semibold tracking-[-0.03em]">Common questions</h2>
          <div className="mt-5 grid gap-5 md:grid-cols-2">
            {[
              ['Is Kith free?', 'Yes. Joining, following and most community activity are free. Some hosts charge for memberships, events or their work, and you always see the price in naira before you join.'],
              ['Do I need an account to look around?', 'No. Browse communities, events, the marketplace and the journal first. When you want to join a room or buy something, Open Kith will take you to sign in.'],
              ['What happens when I join a community?', 'You join as a member, see its rooms, and can take part in the conversation. You can leave quietly whenever you like.'],
              ['How do I sell my work?', 'Open your creator dashboard, add a product with a naira price, and share it with your circle. Checkout is built in.'],
            ].map(([question, answer]) => (
              <div key={question}>
                <p className="text-sm font-semibold">{question}</p>
                <p className="mt-1.5 text-sm leading-relaxed text-[#f7f2e8]/50">{answer}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
