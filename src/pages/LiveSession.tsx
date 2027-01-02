import { useState, useEffect, useRef, useMemo, useCallback, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { doc, getDoc, onSnapshot, setDoc, deleteDoc, collection, query, where, getDocs, addDoc, serverTimestamp, writeBatch, increment } from 'firebase/firestore';
import { db, auth, handleFirestoreError, OperationType } from '../firebase';
import { getUserProfile } from '../lib/firestoreCache';
import { 
  VideoConference, 
  ControlBar, 
  GridLayout,
  ParticipantTile,
  VideoTrack,
  useTracks,
  useTrackRefContext,
  useLocalParticipant,
  useTrackToggle,
  TrackRefContext,
  LayoutContextProvider,
  Chat,
  TrackToggle,
  ParticipantContext,
  ParticipantName,
  ParticipantPlaceholder,
  ConnectionQualityIndicator,
  useConnectionState,
  useRoomContext,
  useParticipants
} from '@livekit/components-react';
import { ConnectionState, Track, Participant } from 'livekit-client';
import { motion, AnimatePresence } from 'motion/react';
import { 
  MessageSquare as ChatIcon, 
  BarChart2, 
  HelpCircle, 
  Users, 
  UserPlus,
  UserMinus,
  Settings, 
  LogOut,
  Shield,
  Hand,
  Smile,
  X,
  Mic,
  MicOff,
  Video,
  VideoOff,
  MonitorUp,
  User,
  Pin,
  Clock,
  Share2,
  Copy,
  Check,
  Loader2,
  Search,
  MessageSquare,
  Globe,
  Minimize2,
  MonitorPlay,
  Settings2,
  Timer,
  UserX,
  VolumeX,
  Star,
  Lock,
  Unlock,
  Sparkles,
  Gift,
  Maximize2,
  ChevronRight
} from 'lucide-react';
import LiveChat from '../components/live/LiveChat';
import LivePolls from '../components/live/LivePolls';
import LiveQA from '../components/live/LiveQA';
import LiveLobby from '../components/live/LiveLobby';
import HostTag from '../components/live/HostTag';
import UnreadBadge from '../components/live/UnreadBadge';
import { useLiveChatUnread } from '../hooks/useLiveChatUnread';
import LiveGiftSheet from '../components/live/LiveGiftSheet';
import GiftMomentLayer, { type GiftMoment } from '../components/live/GiftMomentLayer';
import { collectibleBySlug } from '../lib/giftCatalog';
import { liveGiftHeadline, type LiveGiftAnnouncement } from '../lib/liveGifts';
import Avatar from '../components/ui/Avatar';
import { LoadingBot } from '../components/loading/LoadingBot';
import axios from 'axios';
import { createNotification } from '../lib/notifications';
import { gainXP } from '../lib/xp';
import ConfirmModal from '../components/ConfirmModal';
import { toast } from 'react-hot-toast';
import { useLiveSession } from '../contexts/LiveSessionContext';
import { sendDirectMessage } from '../features/messages/api';
import { DEFAULT_LIVE_SETTINGS, normalizeLiveSettings, type LiveSessionSettings } from '../lib/liveSessionSettings';
import { liveExitHref } from '../lib/eventLinks';
import { effectiveRoomDeadlineMs, extensionButtonLabel } from '../lib/liveRoomLimits';
import { fetchLiveSessionInfo } from '../lib/liveSessionInfo';
import { LIVE_HEARTBEAT_STALE_MS } from '../lib/livePresence';
import { QUIET_REACTIONS, SOUND_REACTIONS } from '../lib/liveReactions';
import { playReactionSound, type ReactionSound } from '../lib/reactionSounds';

export default function LiveSession() {
  const { eventId } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const {
    session,
    guestName,
    minimizeSession,
    expandSession,
    endSession,
    endSessionForEveryone,
    updateRoomPolicy,
    startSession,
    setGuestName: setGlobalGuestName,
  } = useLiveSession();
  const [loading, setLoading] = useState(!session.isActive);
  const [error, setError] = useState<string | null>(null);
  const [audioNeedsActivation, setAudioNeedsActivation] = useState(false);
  const [activeTab, setActiveTab] = useState<'chat' | 'polls' | 'qa' | 'participants'>('chat');
  const [showSidebar, setShowSidebar] = useState(() =>
    typeof window === 'undefined' ? true : window.matchMedia('(min-width: 1024px)').matches,
  );
  const [isHost, setIsHost] = useState(false);
  const [isCoHost, setIsCoHost] = useState(false);
  const canManage = isHost || isCoHost;
  const [showEndSessionConfirm, setShowEndSessionConfirm] = useState(false);
  const [ending, setEnding] = useState(false);
  const [manualPinnedTrack, setManualPinnedTrack] = useState<{ identity: string; source: Track.Source } | null>(null);
  const [notifications, setNotifications] = useState<{ id: number; message: string; type: 'info' | 'hand' | 'join' | 'leave' | 'gift' }[]>([]);
  const [timeRemaining, setTimeRemaining] = useState<number | null>(null);
  const [showShareModal, setShowShareModal] = useState(false);
  const [liveEvent, setLiveEvent] = useState<any>(null);
  const [settings, setSettings] = useState<LiveSessionSettings>(DEFAULT_LIVE_SETTINGS);
  const [showStudio, setShowStudio] = useState(false);
  const [extending, setExtending] = useState(false);
  /** Latest server-recorded extension count from the session document. */
  const [extensionCount, setExtensionCount] = useState<number | null>(null);
  const [spotlightIdentity, setSpotlightIdentity] = useState<string | null>(null);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window === 'undefined' ? true : window.matchMedia('(min-width: 1024px)').matches,
  );
  // Direct links (`?join=1`) and the lobby's join button mount the room; plain
  // `/live/:id` links stay in the lobby until the viewer chooses to join.
  const [joinRequested, setJoinRequested] = useState(false);

  const event = liveEvent || session.eventData;
  const exitHref = liveExitHref(event || (eventId ? { id: eventId } : null));
  const storedSession = session.isActive && session.eventId === eventId && !!session.token;
  /** The server-decided room-time plan for this room (null until the token/info loads). */
  const roomPolicy = storedSession ? session.roomPolicy : null;
  // Countdown deadline derived from the latest event + session snapshots and the
  // policy: null for unlimited Premium rooms, capped for free rooms.
  const roomDeadlineMs = useMemo(
    () => effectiveRoomDeadlineMs(event, extensionCount === null ? null : { extensionCount }, roomPolicy),
    [event, extensionCount, roomPolicy],
  );
  const isUnlimitedRoom = roomDeadlineMs === null && roomPolicy?.unlimited === true;
  const explicitJoin = searchParams.get('join') === '1';
  const needsGuestName = !auth.currentUser && !guestName.trim() && !storedSession;
  const wantsRoom = joinRequested || explicitJoin || storedSession;
  const showLobby = !!eventId && (!wantsRoom || needsGuestName);
  const chatVisible = !showLobby && !session.isMinimized && showSidebar && activeTab === 'chat';
  const chatUnread = useLiveChatUnread(showLobby ? undefined : eventId, chatVisible);
  const startedForRef = useRef<string | null>(null);
  // True once this page has actually been connected to its room. Clearing the
  // session afterwards (disconnect, host end) should navigate away; a failed
  // join should show the error instead.
  const joinedRef = useRef(false);
  // Room-end signals can arrive from several listeners at once (Firestore
  // session status, host presence and the LiveKit disconnect). Run the exit
  // path exactly once so participants do not get a stack of end toasts.
  const endedForRef = useRef<string | null>(null);
  // Set while this tab is calling the end API itself, so its own session
  // update does not look like someone else ended the room.
  const endingByMeRef = useRef(false);
  // Millisecond timestamps collide when several people join or leave together.
  const notificationSeq = useRef(0);

  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)');
    const sync = () => setIsDesktop(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  // Keep the room's event document live so extensions and host changes land instantly.
  useEffect(() => {
    if (!eventId) return;
    return onSnapshot(
      doc(db, 'events', eventId),
      snap => { if (snap.exists()) setLiveEvent({ id: snap.id, ...snap.data() }); },
      () => undefined,
    );
  }, [eventId]);

  // Host-controlled room settings and the room's extension counter are shared
  // by every participant.
  useEffect(() => {
    if (!eventId) return;
    setExtensionCount(null);
    return onSnapshot(
      doc(db, 'eventSessions', eventId),
      snap => {
        const data = snap.exists() ? snap.data() : null;
        setSettings(normalizeLiveSettings(data?.settings));
        setExtensionCount(
          typeof data?.extensionCount === 'number' && Number.isFinite(data.extensionCount)
            ? Math.max(0, Math.floor(data.extensionCount))
            : 0,
        );
      },
      () => undefined,
    );
  }, [eventId]);

  const updateSetting = async (key: keyof LiveSessionSettings, value: boolean) => {
    if (!eventId || !canManage) return;
    const previous = settings;
    const next = { ...settings, [key]: value };
    setSettings(next);
    try {
      await setDoc(
        doc(db, 'eventSessions', eventId),
        { settings: next, updatedAt: new Date().toISOString() },
        { merge: true },
      );
    } catch {
      setSettings(previous);
      toast.error('Could not update the room setting');
    }
  };

  // Extending is server-authoritative: the extend API checks the room clock,
  // charges the caller's XP (200 per 15 minutes, free for Premium hosts) and
  // updates the event + session together. The response carries the new policy.
  const extendSession = async () => {
    if (!eventId || !canManage || extending || isUnlimitedRoom) return;
    const idToken = await auth.currentUser?.getIdToken().catch(() => null);
    if (!idToken) {
      toast.error('Sign in to extend this room');
      return;
    }
    setExtending(true);
    try {
      const response = await axios.post(
        '/api/live-session/extend',
        { eventId },
        { headers: { Authorization: `Bearer ${idToken}` } },
      );
      const data = response.data ?? {};
      if (data.roomPolicy) updateRoomPolicy(data.roomPolicy);
      const charged = Number(data.chargedXp) || 0;
      if (data.unlimited) {
        toast.success('Your room has unlimited minutes');
      } else {
        toast.success(charged > 0 ? `Room extended by 15 minutes · ${charged} XP` : 'Room extended by 15 minutes');
      }
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Could not extend this session');
    } finally {
      setExtending(false);
    }
  };

  const moderatorIds = useMemo(
    () => [event?.hostId, ...(event?.coHostIds || [])].filter(Boolean) as string[],
    [event?.hostId, event?.coHostIds],
  );

  useEffect(() => {
    if (!eventId) return;

    // The lobby (or the guest-name step) is still on screen; do not mint a
    // token until the viewer explicitly chooses to join.
    if (showLobby) {
      setLoading(false);
      return;
    }

    // Already connected to this room.
    if (session.isActive && session.eventId === eventId) {
      joinedRef.current = true;
      setLoading(false);
      return;
    }

    if (startedForRef.current === eventId) {
      // The room we joined is over (ended by the host, disconnected, or cleared
      // because another account signed in). Leave instead of reconnecting.
      if (joinedRef.current && !loading && !error) navigate(exitHref, { replace: true });
      return;
    }

    startedForRef.current = eventId;
    joinedRef.current = false;
    setLoading(true);
    startSession(eventId)
      .then(() => setError(null))
      .catch((err: any) => setError(err?.message || 'We could not open this room'))
      .finally(() => setLoading(false));
  }, [eventId, showLobby, session.isActive, session.eventId, guestName, loading, error, navigate, exitHref, startSession]);

  const handleLobbyJoin = (name?: string) => {
    if (!eventId) return;
    if (name) setGlobalGuestName(name);
    setJoinRequested(true);
    navigate(`/live/${eventId}?join=1`, { replace: true });
  };

  // Opening the room page brings a minimized call back into the tab, so the
  // full room and the floating mini-player never render at the same time.
  const expandedOnMountRef = useRef(false);
  useEffect(() => {
    if (expandedOnMountRef.current) return;
    expandedOnMountRef.current = true;
    if (session.isMinimized) expandSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (event) {
      const hostId = event.hostId;
      const currentIsHost = auth.currentUser ? hostId === auth.currentUser.uid : false;
      const currentIsCoHost = auth.currentUser ? event.coHostIds?.includes(auth.currentUser.uid) : false;
      setIsHost(currentIsHost);
      setIsCoHost(currentIsCoHost);
    }
  }, [event]);

  const addNotification = (message: string, type: 'info' | 'hand' | 'join' | 'leave' | 'gift' = 'info', isLocal: boolean = false) => {
    const id = (notificationSeq.current += 1);
    setNotifications(prev => [...prev, { id, message, type }]);
    
    if (type === 'hand' && !isLocal) {
      const audio = new Audio('https://assets.mixkit.co/active_storage/sfx/2358/2358-preview.mp3');
      audio.volume = 0.4;
      audio.play().catch(e => console.warn('Audio play deferred until user interaction', e));
    }

    setTimeout(() => {
      setNotifications(prev => prev.filter(n => n.id !== id));
    }, 5000);
  };

  /**
   * Leave the room once, no matter how many end signals arrive. The session
   * document, the host heartbeat and the LiveKit disconnect all fire during a
   * host-initiated end; without this guard each one queued another toast.
   */
  const handleSessionEnded = useCallback(
    (message?: string) => {
      if (!eventId || endedForRef.current === eventId) return;
      // This tab pressed "End room"; its own request is not a surprise.
      if (endingByMeRef.current) return;
      endedForRef.current = eventId;
      setNotifications([]);
      if (message) toast.error(message);
      endSession();
      navigate(exitHref, { replace: true });
    },
    [eventId, endSession, navigate, exitHref],
  );

  // Every room with a finite deadline (free hourly rooms, scheduled events, and
  // extended rooms) keeps a countdown and wraps up when the policy deadline is
  // reached. Premium unlimited rooms have no deadline and no timer.
  useEffect(() => {
    if (roomDeadlineMs === null) {
      setTimeRemaining(null);
      return;
    }

    const endSessionFunc = async () => {
      if (endedForRef.current === eventId) return;
      if (canManage && !ending) {
        setEnding(true);
        endingByMeRef.current = true;
        try {
          const endedNow = await endSessionForEveryone(eventId);
          if (!endedNow) return;
          endedForRef.current = eventId;
          setNotifications([]);
          toast('The room has wrapped up');
          navigate(exitHref, { replace: true });
        } catch (error) {
          console.error("Error auto-ending session:", error);
        } finally {
          endingByMeRef.current = false;
          setEnding(false);
        }
      } else if (!canManage) {
        handleSessionEnded('The room has wrapped up');
      }
    };

    const tick = () => {
      const diff = Math.max(0, Math.floor((roomDeadlineMs - Date.now()) / 1000));
      setTimeRemaining(diff);
      if (diff <= 0) endSessionFunc();
    };

    tick();
    const interval = setInterval(tick, 1000);

    return () => clearInterval(interval);
  }, [roomDeadlineMs, eventId, canManage, ending, endSessionForEveryone, handleSessionEnded, navigate, exitHref]);

  useEffect(() => {
    if (!eventId) return;

    const unsubscribe = onSnapshot(doc(db, 'eventSessions', eventId), (snap) => {
      if (snap.exists() && snap.data().status === 'ended') {
        handleSessionEnded(
          canManage
            ? 'This session has ended'
            : 'The host or co-host has ended this session',
        );
      }
    });

    return () => unsubscribe();
  }, [eventId, canManage, handleSessionEnded]);

  // A room restored from an older build's sessionStorage has no room policy yet.
  // Fetch it so Premium hosts are not shown a free-room countdown (or auto-ended
  // by one) while their stored token is still valid.
  useEffect(() => {
    if (!eventId || !storedSession || session.roomPolicy) return;
    let cancelled = false;
    fetchLiveSessionInfo(eventId)
      .then(info => {
        if (!cancelled && info.roomPolicy) updateRoomPolicy(info.roomPolicy);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [eventId, storedSession, session.roomPolicy, updateRoomPolicy]);

  // If the host disappears (closed tab, lost connection, crashed browser), the
  // heartbeat goes stale. Attendees should leave instead of waiting in a room
  // that can no longer be managed.
  useEffect(() => {
    if (!eventId || canManage || !event?.hostId) return;

    let sawActive = false;
    const unsubscribe = onSnapshot(doc(db, 'liveStatus', event.hostId), (snap) => {
      const data = snap.data();
      const active = snap.exists() && data?.active === true;

      if (!active) {
        // The document is created when the host starts. If it disappears after
        // we've seen it, the host ended the room.
        if (!sawActive) return;
        handleSessionEnded('The host has ended this session');
        return;
      }

      sawActive = true;
      const beat = typeof data.heartbeatAt === 'number' ? data.heartbeatAt : null;
      if (beat === null || Date.now() - beat <= LIVE_HEARTBEAT_STALE_MS) return;

      handleSessionEnded('The host lost connection, so this room has closed');
    });

    return () => unsubscribe();
  }, [eventId, canManage, event?.hostId, handleSessionEnded]);

  const handleMinimize = async () => {
    await minimizeSession();
    // Leave the room page so the user can browse; the floating player keeps the call alive.
    navigate(exitHref, { replace: true });
  };

  const handleLeave = () => {
    // For a host/co-host, leaving without ending strands everyone in a room
    // that can no longer be managed. Make them choose to end it.
    if (canManage) {
      setShowEndSessionConfirm(true);
      return;
    }
    endSession();
    navigate(exitHref, { replace: true });
  };

  const handleEndForEveryone = async () => {
    setEnding(true);
    endingByMeRef.current = true;
    try {
      const ended = await endSessionForEveryone(eventId);
      if (!ended) {
        toast.error('Could not end the session. You are still live.');
        return;
      }
      endedForRef.current = eventId;
      setNotifications([]);
      navigate(exitHref, { replace: true });
    } finally {
      endingByMeRef.current = false;
      setEnding(false);
    }
  };

  // Document PiP can pop out automatically when the tab is hidden. Skip this
  // on browsers without it: the explicit minimize button uses the in-app
  // fallback instead.
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (
        document.visibilityState === 'hidden' &&
        session.isActive &&
        !session.isMinimized &&
        'documentPictureInPicture' in window
      ) {
        // It may still fail without a user gesture; that is fine.
        minimizeSession().catch(() => undefined);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [session.isActive, session.isMinimized, minimizeSession]);

  // Kept below every hook so joining the room never changes the hook order.
  if (showLobby && eventId) {
    return (
      <LiveLobby
        eventId={eventId}
        initialGuestName={guestName}
        onJoin={handleLobbyJoin}
      />
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-[#050505] flex items-center justify-center" role="status" aria-live="polite" aria-busy="true" aria-label="Connecting to the live room">
        <div className="flex flex-col items-center gap-4">
          <LoadingBot segment="live" size={80} theme="dark" decorative />
          <p className="font-mono text-primary animate-pulse">ESTABLISHING_SECURE_CONNECTION...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-[#050505] flex flex-col items-center justify-center p-6 text-center">
        <div className="w-20 h-20 bg-red-500/10 rounded-full flex items-center justify-center text-red-500 mb-6">
          <Shield size={40} />
        </div>
        <h1 className="text-2xl font-bold mb-2">Can’t join this room</h1>
        <p className="text-white/40 mb-8 max-w-md">{error}</p>
        <button 
          onClick={() => navigate(exitHref, { replace: true })}
          className="bg-white text-black px-8 py-3 rounded-xl font-bold hover:scale-105 transition-all"
        >
          Leave room
        </button>
      </div>
    );
  }

  // Room hooks below require a connected LiveKit room.
  if (!session.token) {
    return (
      <div className="min-h-screen bg-[#050505] flex items-center justify-center" role="status" aria-live="polite" aria-busy="true" aria-label="Preparing the room">
        <div className="flex flex-col items-center gap-4">
          <LoadingBot segment="live" size={64} theme="dark" decorative />
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-white/35">Preparing the room</p>
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden bg-[#050505] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      {/* Placeholder screen when PiP is active */}
      <AnimatePresence>
        {session.isActive && session.isMinimized && session.pipWindow && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 z-[100] bg-[#0a0a0a] flex items-center justify-center p-6 overflow-hidden"
          >
            <motion.div 
              initial={{ scale: 0.9 }}
              animate={{ scale: 1 }}
              className="w-full max-w-2xl flex flex-col items-center text-center space-y-8"
            >
              {/* Visual Illustration */}
              <div className="relative w-full aspect-video max-w-lg">
                 <div className="absolute inset-0 bg-primary/5 rounded-[3rem] border border-white/5 overflow-hidden">
                    {/* Abstract Shapes */}
                    <div className="absolute top-1/4 left-1/4 w-32 h-32 border-2 border-primary/20 rounded-xl rotate-12" />
                    <div className="absolute top-1/3 right-1/4 w-40 h-40 border-2 border-primary/20 rounded-full" />
                    <div className="absolute bottom-1/4 left-1/3 w-24 h-24 border-2 border-primary/20 rounded-lg -rotate-12" />
                    
                    {/* Icon Overlay */}
                    <div className="absolute inset-0 flex items-center justify-center">
                       <div className="relative">
                          <motion.div 
                            animate={{ 
                              scale: [1, 1.05, 1],
                              opacity: [0.5, 0.8, 0.5]
                            }}
                            transition={{ duration: 4, repeat: Infinity }}
                            className="absolute inset-0 bg-primary/20 blur-3xl rounded-full" 
                          />
                          <div className="relative bg-zinc-900/50 backdrop-blur-xl border border-white/10 p-8 rounded-[2.5rem] shadow-2xl">
                             <div className="w-16 h-16 rounded-2xl bg-primary flex items-center justify-center text-white shadow-xl shadow-primary/20">
                                <MonitorPlay size={32} />
                             </div>
                          </div>
                       </div>
                    </div>
                 </div>
              </div>

              <div className="space-y-4 max-w-md">
                <h1 className="text-3xl font-black tracking-tight text-white mb-2 italic">Meeting in progress in another window</h1>
                <p className="text-white/50 font-medium tracking-tight leading-relaxed">
                  You are currently using multi-window mode. This allows you to stay active in the session while multitasking across your workspace.
                </p>
              </div>

              <button 
                onClick={() => expandSession()}
                className="group flex items-center gap-4 px-10 py-5 bg-white text-black rounded-[2rem] font-black text-[11px] uppercase tracking-[0.2em] hover:bg-primary hover:text-white transition-all shadow-2xl shadow-primary/20 active:scale-95"
              >
                Return call to this tab
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Header */}
      <header className="z-10 flex min-h-16 items-center justify-between gap-3 border-b border-white/[0.06] bg-[#08060b]/85 px-3 backdrop-blur-xl sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex shrink-0 items-center gap-2">
            <div className="h-2 w-2 animate-pulse rounded-full bg-red-500 shadow-[0_0_10px_rgba(239,68,68,0.7)]" />
            <span className="text-[10px] font-black uppercase tracking-[0.18em] text-red-400">Live</span>
          </div>
          {isUnlimitedRoom ? (
            <div
              className="flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-400/20 bg-emerald-400/10 px-2.5 py-1 text-emerald-300"
              title="This room has unlimited minutes"
            >
              <Clock size={11} />
              <span className="font-mono text-[10px] font-bold">Unlimited</span>
            </div>
          ) : timeRemaining !== null && (
            <div className="flex shrink-0 items-center gap-1.5 rounded-full border border-amber-400/20 bg-amber-400/10 py-1 pl-2.5 pr-1 text-amber-300">
              <Clock size={11} className="animate-pulse" />
              <span className="font-mono text-[10px] font-bold">
                {Math.floor(timeRemaining / 60)}:{String(timeRemaining % 60).padStart(2, '0')}
              </span>
              {canManage && (
                <button
                  onClick={extendSession}
                  disabled={extending || !roomPolicy || timeRemaining <= 0}
                  title={`Extend the room by 15 minutes (${extensionButtonLabel(roomPolicy)})`}
                  className="ml-0.5 flex items-center gap-1 rounded-full bg-amber-400/15 px-1.5 py-0.5 text-[9px] font-bold text-amber-200 transition-colors hover:bg-amber-400/30 disabled:opacity-50"
                >
                  {extending ? <Loader2 size={9} className="animate-spin" /> : <Timer size={9} />} {extensionButtonLabel(roomPolicy)}
                </button>
              )}
            </div>
          )}
          <span className="hidden h-4 w-px bg-white/10 sm:block" />
          <h1 className="truncate text-[13px] font-semibold text-white/90 sm:max-w-[38vw] sm:text-sm">{event?.title}</h1>
          <SessionHostName hostId={event?.hostId} hostName={event?.hostName} />
          <RoomPresence />
        </div>

        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          <button
            onClick={handleMinimize}
            className="rounded-xl p-2 text-white/45 transition-colors hover:bg-white/5 hover:text-white"
            title="Minimize and keep browsing"
          >
            <Minimize2 size={18} />
          </button>
          <button
            onClick={() => setShowShareModal(true)}
            className="rounded-xl p-2 text-white/45 transition-colors hover:bg-white/5 hover:text-white"
            title="Share this room"
          >
            <Share2 size={18} />
          </button>
          {canManage && (
            <button
              onClick={() => setShowStudio(true)}
              className="flex items-center gap-1.5 rounded-xl border border-primary/25 bg-primary/10 px-2.5 py-2 text-[11px] font-bold text-primary transition-colors hover:bg-primary/20"
              title="Creator studio"
            >
              <Settings2 size={16} />
              <span className="hidden md:inline">Studio</span>
            </button>
          )}
          <button
            onClick={() => setShowSidebar(!showSidebar)}
            className={`relative rounded-xl p-2 transition-colors ${showSidebar ? 'bg-primary text-white' : 'text-white/45 hover:bg-white/5 hover:text-white'}`}
            title={
              showSidebar
                ? 'Hide the side panel'
                : chatUnread > 0
                  ? `Open the side panel · ${chatUnread} unread ${chatUnread === 1 ? 'message' : 'messages'}`
                  : 'Open the side panel'
            }
          >
            <ChatIcon size={18} />
            {!showSidebar && (
              <UnreadBadge
                count={chatUnread}
                className="absolute -right-1 -top-1 h-[18px] min-w-[18px] px-1 text-[9px] ring-2 ring-[#08060b]"
              />
            )}
          </button>
          {canManage && (
            <button
              onClick={() => setShowEndSessionConfirm(true)}
              className="hidden rounded-xl border border-red-500/30 bg-red-500/15 px-3 py-2 text-[11px] font-bold text-red-300 transition-colors hover:bg-red-500 hover:text-white sm:block"
            >
              End room
            </button>
          )}
          <button
            onClick={handleLeave}
            className="flex items-center gap-1.5 rounded-xl bg-white/[0.06] px-2.5 py-2 text-[11px] font-bold text-white/55 transition-colors hover:bg-white/10 hover:text-white"
          >
            <LogOut size={16} /> <span className="hidden sm:inline">Leave</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <div className="flex flex-1 overflow-hidden">
        <div className="relative flex flex-1 flex-col bg-[#050409]">
          <LayoutContextProvider>
            <AutoPublish enabled={canManage} />
            <AudioActivationGate
              audioNeedsActivation={audioNeedsActivation}
              setAudioNeedsActivation={setAudioNeedsActivation}
            />
            <div className="relative flex-1 overflow-hidden">
              <SessionLayout
                hostId={event?.hostId}
                spotlightIdentity={spotlightIdentity}
                manualPinnedTrack={manualPinnedTrack}
                onPin={(identity, source) => setManualPinnedTrack({ identity, source })}
                onOpenPeople={() => {
                  setActiveTab('participants');
                  setShowSidebar(true);
                }}
              />
              {/* Floating reactions rise over the video from random points near the
                  floor. The layer sits below the controls so bubbles pass behind them. */}
              <div
                id="live-reaction-layer"
                className="pointer-events-none absolute inset-0 z-[45] overflow-hidden"
              />
            </div>

            {/* Notifications Overlay */}
            <div className="pointer-events-none absolute left-1/2 top-20 z-[60] flex -translate-x-1/2 flex-col gap-2 landscape:top-4 lg:top-4">
              <AnimatePresence>
                {notifications.map(n => {
                  const tone =
                    n.type === 'hand'
                      ? 'border-amber-400/30 bg-amber-400/20 text-amber-300'
                      : n.type === 'join'
                        ? 'border-emerald-400/25 bg-emerald-400/15 text-emerald-200'
                        : n.type === 'leave'
                          ? 'border-rose-400/25 bg-rose-400/15 text-rose-200'
                          : n.type === 'gift'
                            ? 'border-amber-300/40 bg-amber-400/15 text-amber-100'
                            : 'border-white/10 bg-white/10 text-white';
                  return (
                    <motion.div
                      key={n.id}
                      initial={{ y: -20, opacity: 0, scale: 0.9 }}
                      animate={{ y: 0, opacity: 1, scale: 1 }}
                      exit={{ y: -20, opacity: 0, scale: 0.9 }}
                      className={`flex items-center gap-3 rounded-2xl border px-5 py-3 shadow-2xl backdrop-blur-xl ${tone}`}
                    >
                      {n.type === 'hand' ? (
                        <Hand size={18} fill="currentColor" />
                      ) : n.type === 'join' ? (
                        <UserPlus size={17} />
                      ) : n.type === 'leave' ? (
                        <UserMinus size={17} />
                      ) : n.type === 'gift' ? (
                        <Gift size={17} />
                      ) : (
                        <Sparkles size={17} />
                      )}
                      <span className="text-sm font-bold">{n.message}</span>
                    </motion.div>
                  );
                })}
              </AnimatePresence>
            </div>

            <ParticipantListener
              onHandRaise={(name, identity) => {
                const isLocal = identity === auth.currentUser?.uid;
                addNotification(`${isLocal ? 'You' : name} raised ${isLocal ? 'your' : 'their'} hand!`, 'hand', isLocal);
              }}
              onJoin={name => addNotification(`${name} joined the room`, 'join')}
              onLeave={name => addNotification(`${name} left the room`, 'leave')}
              onGift={gift => addNotification(liveGiftHeadline(gift), 'gift')}
            />

            <ModerationBridge
              moderatorIds={moderatorIds}
              onSpotlight={setSpotlightIdentity}
              onLeave={handleLeave}
              onNotice={message => addNotification(message, 'info')}
            />

            {/* Custom Controls Overlay */}
            <div className="pointer-events-none absolute bottom-0 left-0 right-0 z-50 flex justify-center p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:p-4">
              <div className="pointer-events-auto max-w-full">
                <CustomControlBar
                  allowReactions={settings.reactions}
                  allowHands={settings.handRaise}
                  onLeave={handleLeave}
                  hostId={event?.hostId}
                  eventId={eventId}
                  onGiftSent={gift => addNotification(liveGiftHeadline(gift), 'gift')}
                />
              </div>
            </div>
          </LayoutContextProvider>

          {/* Share Modal */}
          <AnimatePresence>
            {showShareModal && (
              <ShareModal
                isOpen={showShareModal}
                onClose={() => setShowShareModal(false)}
                eventId={eventId!}
                eventTitle={event?.title}
              />
            )}
          </AnimatePresence>

          <HostStudio
            open={showStudio}
            onClose={() => setShowStudio(false)}
            settings={settings}
            onChange={updateSetting}
            hasTimer={roomDeadlineMs !== null}
            unlimited={isUnlimitedRoom}
            extensionCost={roomPolicy?.extensionXpCost ?? null}
            timeRemaining={timeRemaining}
            onExtend={extendSession}
            extending={extending}
            onOpenPeople={() => { setShowStudio(false); setShowSidebar(true); setActiveTab('participants'); }}
            onOpenConsole={() => { setShowStudio(false); navigate(`/live/${eventId}/console`); }}
          />
        </div>

        {/* Side panel: docked on desktop, a drawer on mobile */}
        <AnimatePresence>
          {showSidebar && (isDesktop ? (
            <motion.aside
              key="sidebar-dock"
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: 392, opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
              className="flex shrink-0 flex-col overflow-hidden border-l border-white/[0.06] bg-[#09070c]"
            >
              <SidebarPanel
                eventId={eventId!}
                activeTab={activeTab}
                setActiveTab={setActiveTab}
                canManage={canManage}
                settings={settings}
                spotlightIdentity={spotlightIdentity}
                chatUnread={chatUnread}
                hostId={event?.hostId}
                onSpotlight={setSpotlightIdentity}
                onClose={() => setShowSidebar(false)}
                isDesktop
              />
            </motion.aside>
          ) : (
            <motion.div key="sidebar-drawer" className="fixed inset-0 z-[90] flex items-end justify-center">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setShowSidebar(false)}
                className="absolute inset-0 bg-black/60 backdrop-blur-sm"
              />
              <motion.aside
                initial={{ y: '100%' }}
                animate={{ y: 0 }}
                exit={{ y: '100%' }}
                transition={{ type: 'spring', damping: 34, stiffness: 320 }}
                className="relative flex h-[min(82dvh,680px)] w-full flex-col overflow-hidden rounded-t-[28px] border-t border-white/[0.08] bg-[#09070c] pb-[env(safe-area-inset-bottom)] shadow-[0_-30px_90px_-20px_rgba(0,0,0,0.8)]"
              >
                <div className="mx-auto mt-2 h-1 w-11 shrink-0 rounded-full bg-white/15" aria-hidden />
                <SidebarPanel
                  eventId={eventId!}
                  activeTab={activeTab}
                  setActiveTab={setActiveTab}
                  canManage={canManage}
                  settings={settings}
                  spotlightIdentity={spotlightIdentity}
                  chatUnread={chatUnread}
                  hostId={event?.hostId}
                  onSpotlight={setSpotlightIdentity}
                  onClose={() => setShowSidebar(false)}
                  isDesktop={false}
                />
              </motion.aside>
            </motion.div>
          ))}
        </AnimatePresence>

        <ConfirmModal 
          isOpen={showEndSessionConfirm}
          onClose={() => setShowEndSessionConfirm(false)}
          onConfirm={handleEndForEveryone}
          title="End Session"
          message="Are you sure you want to end this session for everyone? This action cannot be undone."
          confirmText="End Session"
          loading={ending}
        />
      </div>
    </div>
  );
}

/**
 * Hosts and co-hosts are on stage: publish microphone and camera once the room
 * connects. Attendees stay muted with their camera off until they choose.
 */
function AutoPublish({ enabled }: { enabled: boolean }) {
  const connectionState = useConnectionState();
  const { localParticipant } = useLocalParticipant();
  const started = useRef(false);

  useEffect(() => {
    if (!enabled || started.current || !localParticipant) return;
    if (connectionState !== ConnectionState.Connected) return;

    started.current = true;
    (async () => {
      try {
        await localParticipant.setMicrophoneEnabled(true);
      } catch {
        // The browser may block the microphone until the host grants it.
      }
      try {
        await localParticipant.setCameraEnabled(true);
      } catch {
        // No camera, or permission was denied. The room still works without it.
      }
    })();
  }, [enabled, localParticipant, connectionState]);

  return null;
}

function AudioActivationGate({ 
  audioNeedsActivation, 
  setAudioNeedsActivation 
}: { 
  audioNeedsActivation: boolean; 
  setAudioNeedsActivation: (val: boolean) => void;
}) {
  const room = useRoomContext();

  const handleAudioActivation = async () => {
    try {
      await room.startAudio();
      setAudioNeedsActivation(false);
    } catch (error) {
      console.error("Failed to start audio:", error);
    }
  };

  useEffect(() => {
    const handleFirstInteraction = () => {
      handleAudioActivation();
    };
    window.addEventListener('click', handleFirstInteraction, { once: true });
    return () => window.removeEventListener('click', handleFirstInteraction);
  }, [room]);

  if (!audioNeedsActivation) return null;

  return (
    <div className="absolute inset-0 z-[70] bg-black/60 backdrop-blur-md flex items-center justify-center p-6">
       <div className="bg-zinc-900 border border-white/10 p-8 rounded-[2.5rem] flex flex-col items-center text-center shadow-2xl space-y-6 max-w-sm">
          <div className="w-16 h-16 rounded-2xl bg-primary flex items-center justify-center text-white">
             <MicOff size={32} />
          </div>
          <div>
            <h2 className="text-xl font-bold text-white">Audio is currently blocked</h2>
            <p className="text-white/40 text-sm mt-2">Browser security requires a click to enable audio for this session.</p>
          </div>
          <button 
            onClick={handleAudioActivation}
            className="w-full py-4 bg-white text-black rounded-2xl font-black text-xs uppercase tracking-widest hover:bg-primary hover:text-white transition-all shadow-xl shadow-primary/20"
          >
            Start Listening
          </button>
       </div>
    </div>
  );
}

function ParticipantListener({
  onHandRaise,
  onJoin,
  onLeave,
  onGift,
}: {
  onHandRaise: (name: string, identity: string) => void;
  onJoin: (name: string, identity: string) => void;
  onLeave: (name: string, identity: string) => void;
  onGift: (announcement: LiveGiftAnnouncement) => void;
}) {
  const room = useRoomContext();
  const { session } = useLiveSession();
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const lastHandRaiseRef = useRef<Record<string, boolean>>({});
  const presentRef = useRef<Set<string>>(new Set());
  // Leaving is delayed briefly so a mass disconnect (the host ending the room
  // deletes the LiveKit room for everyone) does not produce one "left the
  // room" banner per participant before the page has a chance to close.
  const leaveTimersRef = useRef<Map<string, number>>(new Map());
  const handlersRef = useRef({ onHandRaise, onJoin, onLeave, onGift });

  // The page passes inline callbacks, so keep them in a ref rather than
  // resubscribing — and re-seeding presence — on every render.
  useEffect(() => {
    handlersRef.current = { onHandRaise, onJoin, onLeave, onGift };
  });

  useEffect(() => {
    // People already in the room when we arrive are not new joins. Their
    // connection events arrive just after mount, so seed the set and ignore
    // the first couple of seconds.
    presentRef.current = new Set(room.remoteParticipants.keys());
    const settleUntil = Date.now() + 2500;
    const roomId = room.name;
    const leaveTimers = leaveTimersRef.current;

    const cancelPendingLeave = (identity: string) => {
      const timer = leaveTimers.get(identity);
      if (timer === undefined) return;
      window.clearTimeout(timer);
      leaveTimers.delete(identity);
    };

    const handleConnected = (participant: Participant) => {
      // A reconnect within the leave delay means the person never really left.
      cancelPendingLeave(participant.identity);
      if (presentRef.current.has(participant.identity)) return;
      presentRef.current.add(participant.identity);
      if (Date.now() < settleUntil) return;
      handlersRef.current.onJoin(participant.name || 'Someone', participant.identity);
    };

    const handleDisconnected = (participant: Participant) => {
      if (!presentRef.current.has(participant.identity)) return;
      presentRef.current.delete(participant.identity);
      const identity = participant.identity;
      const name = participant.name || 'Someone';
      cancelPendingLeave(identity);

      const timer = window.setTimeout(() => {
        leaveTimers.delete(identity);
        const live = sessionRef.current;
        // The room already ended (or switched): this is teardown, not someone
        // walking out, so stay quiet.
        if (room.state !== ConnectionState.Connected) return;
        if (!live.isActive) return;
        if (roomId && live.eventId && live.eventId !== roomId) return;
        handlersRef.current.onLeave(name, identity);
      }, 1500);
      leaveTimers.set(identity, timer);
    };

    // LiveKit passes the PREVIOUS metadata as the first argument; the
    // participant object already carries the new metadata. Reading the
    // argument meant the toast fired on the way down, not on the way up.
    const handleMetadataChanged = (_previous: string | undefined, participant: Participant) => {
      try {
        const metadata = participant.metadata;
        if (!metadata) {
          lastHandRaiseRef.current[participant.identity] = false;
          return;
        }
        const data = JSON.parse(metadata);
        const wasRaised = lastHandRaiseRef.current[participant.identity];
        const isRaised = !!data.handRaised;

        if (isRaised && !wasRaised) {
          handlersRef.current.onHandRaise(participant.name || participant.identity, participant.identity);
        }
        lastHandRaiseRef.current[participant.identity] = isRaised;
      } catch (e) {
        // Ignore parsing errors
      }
    };

    room.on('participantMetadataChanged', handleMetadataChanged);
    room.on('participantConnected', handleConnected);
    room.on('participantDisconnected', handleDisconnected);

    // Gifts arrive on the same data channel as reactions, but everyone should
    // see who sent what to whom, not just a floating emoji.
    const handleData = (payload: Uint8Array) => {
      try {
        const data = JSON.parse(new TextDecoder().decode(payload));
        if (
          data?.type === 'gift' &&
          (typeof data.emoji === 'string' || typeof data.giftSlug === 'string') &&
          typeof data.senderName === 'string'
        ) {
          handlersRef.current.onGift(data as LiveGiftAnnouncement);
        }
      } catch {
        // Ignore parsing errors
      }
    };
    room.on('dataReceived', handleData);

    return () => {
      leaveTimers.forEach(timer => window.clearTimeout(timer));
      leaveTimers.clear();
      room.off('participantMetadataChanged', handleMetadataChanged);
      room.off('participantConnected', handleConnected);
      room.off('participantDisconnected', handleDisconnected);
      room.off('dataReceived', handleData);
    };
  }, [room]);

  return null;
}

/* ---------------------------------------------------------------- */
/* Room presence, moderation, side panel and creator studio          */
/* ---------------------------------------------------------------- */

const roomEncoder = new TextEncoder();

async function sendRoomData(
  sender: { publishData: (data: Uint8Array, options?: any) => Promise<unknown> },
  payload: Record<string, unknown>,
  destinations?: string[],
) {
  await sender.publishData(roomEncoder.encode(JSON.stringify(payload)), {
    reliable: true,
    ...(destinations ? { destinationIdentities: destinations } : {}),
  });
}

function RoomPresence() {
  const participants = useParticipants();
  return (
    <span className="ml-1 hidden shrink-0 items-center gap-1.5 rounded-full border border-white/[0.06] bg-white/[0.04] px-2.5 py-1 text-[10px] font-medium text-white/50 md:flex">
      <Users size={11} /> {participants.length}
    </span>
  );
}

function ModerationBridge({
  moderatorIds,
  onSpotlight,
  onLeave,
  onNotice,
}: {
  moderatorIds: string[];
  onSpotlight: (identity: string | null) => void;
  onLeave: () => void;
  onNotice: (message: string) => void;
}) {
  const room = useRoomContext();
  const { localParticipant } = useLocalParticipant();
  const moderatorSet = useMemo(() => new Set(moderatorIds), [moderatorIds]);

  useEffect(() => {
    if (!localParticipant) return;

    const handleData = (payload: Uint8Array, participant?: Participant) => {
      try {
        if (!participant || !moderatorSet.has(participant.identity)) return;
        const data = JSON.parse(new TextDecoder().decode(payload));

        if (data.type === 'spotlight') {
          onSpotlight(data.target || null);
          return;
        }

        if (data.type !== 'moderation' || data.target !== localParticipant.identity) return;

        if (data.action === 'mute') {
          localParticipant.setMicrophoneEnabled(false).catch(() => undefined);
          onNotice('The host muted your microphone');
        }

        if (data.action === 'remove') {
          onNotice('The host removed you from the room');
          setTimeout(onLeave, 1200);
        }
      } catch {
        // Ignore malformed data packets.
      }
    };

    room.on('dataReceived', handleData);
    return () => {
      room.off('dataReceived', handleData);
    };
  }, [room, localParticipant, moderatorSet, onSpotlight, onLeave, onNotice]);

  return null;
}

function SidebarPanel({
  eventId,
  activeTab,
  setActiveTab,
  canManage,
  settings,
  spotlightIdentity,
  chatUnread,
  hostId,
  onSpotlight,
  onClose,
  isDesktop,
}: {
  eventId: string;
  activeTab: 'chat' | 'polls' | 'qa' | 'participants';
  setActiveTab: (tab: 'chat' | 'polls' | 'qa' | 'participants') => void;
  canManage: boolean;
  settings: LiveSessionSettings;
  spotlightIdentity: string | null;
  chatUnread: number;
  hostId?: string;
  onSpotlight: (identity: string | null) => void;
  onClose: () => void;
  isDesktop: boolean;
}) {
  const tabs: { id: 'chat' | 'polls' | 'qa' | 'participants'; label: string; icon: ReactNode; locked?: boolean }[] = [
    { id: 'chat', label: 'Chat', icon: <MessageSquare size={16} />, locked: !settings.chat },
    { id: 'qa', label: 'Q&A', icon: <HelpCircle size={16} />, locked: !settings.qa },
    { id: 'polls', label: 'Polls', icon: <BarChart2 size={16} />, locked: !settings.polls },
    { id: 'participants', label: 'People', icon: <Users size={16} /> },
  ];

  return (
    <>
      <div className="flex items-center border-b border-white/[0.06] px-1">
        {tabs.map(tab => {
          const on = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`relative flex flex-1 flex-col items-center gap-1 py-3 text-[9px] font-bold uppercase tracking-[0.13em] transition-colors ${
                on ? 'text-primary' : 'text-white/30 hover:text-white/60'
              }`}
            >
              {tab.icon}
              <span className="flex items-center gap-1">
                {tab.label}
                {tab.id === 'chat' && <UnreadBadge count={chatUnread} />}
              </span>
              {tab.locked && <Lock size={8} className="absolute right-2 top-2 text-amber-400/70" />}
              {on && <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-primary" />}
            </button>
          );
        })}
        {!isDesktop && (
          <button onClick={onClose} aria-label="Close panel" className="ml-0.5 p-2 text-white/40 transition-colors hover:text-white">
            <X size={18} />
          </button>
        )}
      </div>

      <div className="flex-1 overflow-hidden">
        {activeTab === 'chat' && <LiveChat eventId={eventId} locked={!settings.chat} />}
        {activeTab === 'qa' && <LiveQA eventId={eventId} isHost={canManage} locked={!settings.qa} />}
        {activeTab === 'polls' && <LivePolls eventId={eventId} isHost={canManage} locked={!settings.polls} />}
        {activeTab === 'participants' && (
          <ParticipantsPanel
            canManage={canManage}
            spotlightIdentity={spotlightIdentity}
            hostId={hostId}
            onSpotlight={onSpotlight}
          />
        )}
      </div>
    </>
  );
}

function ParticipantsPanel({
  canManage,
  spotlightIdentity,
  hostId,
  onSpotlight,
}: {
  canManage: boolean;
  spotlightIdentity: string | null;
  hostId?: string;
  onSpotlight: (identity: string | null) => void;
}) {
  const participants = useParticipants();
  const { localParticipant } = useLocalParticipant();
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const sorted = [...participants].sort((a, b) => {
    if (a.identity === localParticipant?.identity) return -1;
    if (b.identity === localParticipant?.identity) return 1;
    return Number(b.isSpeaking) - Number(a.isSpeaking) || (a.name || '').localeCompare(b.name || '');
  });

  const send = async (target: string, action: 'mute' | 'remove') => {
    if (!localParticipant) return;
    setBusyId(target);
    try {
      await sendRoomData(localParticipant, { type: 'moderation', action, target }, [target]);
      toast.success(action === 'mute' ? 'Mute request sent' : 'Removal request sent');
    } catch {
      toast.error('Could not reach that participant');
    } finally {
      setBusyId(null);
      setConfirmRemove(null);
    }
  };

  const spotlight = async (target: string) => {
    if (!localParticipant) return;
    const next = spotlightIdentity === target ? null : target;
    try {
      await sendRoomData(localParticipant, { type: 'spotlight', target: next });
      onSpotlight(next);
      toast.success(next ? 'Spotlight shared with the room' : 'Spotlight cleared');
    } catch {
      toast.error('Could not update the spotlight');
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 space-y-1 overflow-y-auto p-2.5 custom-scrollbar">
        {sorted.map(participant => {
          let meta: any = {};
          try { meta = participant.metadata ? JSON.parse(participant.metadata) : {}; } catch { meta = {}; }
          const isMe = participant.identity === localParticipant?.identity;
          const isSpotlight = spotlightIdentity === participant.identity;
          const isHost = !!hostId && participant.identity === hostId;

          return (
            <div
              key={participant.identity}
              className={`flex items-center gap-2.5 rounded-2xl px-2 py-2 transition-colors ${
                isSpotlight ? 'bg-primary/[0.08] ring-1 ring-primary/20' : 'hover:bg-white/[0.04]'
              }`}
            >
              <span className={`relative shrink-0 rounded-full ${participant.isSpeaking ? 'ring-2 ring-primary ring-offset-2 ring-offset-[#09070c]' : ''}`}>
                <Avatar src={meta.photoURL || meta.avatar} seed={participant.identity} size={34} />
              </span>

              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1.5 truncate text-[12px] font-semibold text-white/90">
                  <span className="truncate">{participant.name || participant.identity}</span>
                  {isHost && <HostTag />}
                  {isMe && <span className="shrink-0 text-[9px] font-medium text-white/35">you</span>}
                  {isSpotlight && <Star size={10} className="shrink-0 fill-amber-400 text-amber-400" />}
                </p>
                <p className="mt-0.5 flex items-center gap-2 text-[10px] text-white/35">
                  {participant.isMicrophoneEnabled ? <Mic size={10} /> : <MicOff size={10} className="text-red-400/80" />}
                  <span>{participant.isCameraEnabled ? 'Camera on' : 'Camera off'}</span>
                  {participant.isSpeaking && <span className="text-primary">Speaking</span>}
                </p>
              </div>

              {canManage && !isMe && (
                confirmRemove === participant.identity ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <button onClick={() => send(participant.identity, 'remove')} disabled={busyId === participant.identity} className="rounded-full bg-red-500 px-2 py-1 text-[9px] font-bold text-white disabled:opacity-50">
                      Remove
                    </button>
                    <button onClick={() => setConfirmRemove(null)} className="rounded-full px-1.5 py-1 text-[9px] font-semibold text-white/50">
                      No
                    </button>
                  </div>
                ) : (
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      onClick={() => send(participant.identity, 'mute')}
                      disabled={busyId === participant.identity}
                      title="Mute microphone"
                      className="rounded-lg p-1.5 text-white/35 transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-40"
                    >
                      <VolumeX size={14} />
                    </button>
                    <button
                      onClick={() => spotlight(participant.identity)}
                      title={isSpotlight ? 'Clear spotlight' : 'Spotlight this person'}
                      className={`rounded-lg p-1.5 transition-colors hover:bg-white/[0.06] ${isSpotlight ? 'text-amber-400' : 'text-white/35 hover:text-amber-300'}`}
                    >
                      <Star size={14} fill={isSpotlight ? 'currentColor' : 'none'} />
                    </button>
                    <button
                      onClick={() => setConfirmRemove(participant.identity)}
                      title="Remove from room"
                      className="rounded-lg p-1.5 text-white/35 transition-colors hover:bg-red-500/10 hover:text-red-400"
                    >
                      <UserX size={14} />
                    </button>
                  </div>
                )
              )}
            </div>
          );
        })}
      </div>

      <div className="shrink-0 border-t border-white/[0.06] px-3.5 py-3">
        <p className="text-[10px] leading-relaxed text-white/25">
          {canManage
            ? 'Mute and spotlight requests are sent to each person in the room.'
            : 'Only the host and co-hosts can moderate this room.'}
        </p>
      </div>
    </div>
  );
}

function HostStudio({
  open,
  onClose,
  settings,
  onChange,
  hasTimer,
  unlimited,
  extensionCost,
  timeRemaining,
  onExtend,
  extending,
  onOpenPeople,
  onOpenConsole,
}: {
  open: boolean;
  onClose: () => void;
  settings: LiveSessionSettings;
  onChange: (key: keyof LiveSessionSettings, value: boolean) => void;
  hasTimer: boolean;
  unlimited: boolean;
  extensionCost: number | null;
  timeRemaining: number | null;
  onExtend: () => void;
  extending: boolean;
  onOpenPeople: () => void;
  onOpenConsole: () => void;
}) {
  const controls: { key: keyof LiveSessionSettings; label: string; description: string; icon: ReactNode }[] = [
    { key: 'chat', label: 'Live chat', description: 'Let the audience talk between themselves.', icon: <MessageSquare size={16} /> },
    { key: 'qa', label: 'Questions', description: 'Let people ask and upvote questions.', icon: <HelpCircle size={16} /> },
    { key: 'polls', label: 'Polls', description: 'Let the audience vote on prompts.', icon: <BarChart2 size={16} /> },
    { key: 'reactions', label: 'Reactions', description: 'Floating emoji and quick reactions.', icon: <Smile size={16} /> },
    { key: 'handRaise', label: 'Hand raises', description: 'Let people ask to speak.', icon: <Hand size={16} /> },
  ];

  const timerLabel = unlimited
    ? 'Unlimited minutes'
    : hasTimer && timeRemaining !== null
      ? `${Math.floor(timeRemaining / 60)}:${String(timeRemaining % 60).padStart(2, '0')} left`
      : 'This room has no countdown';
  const extensionLabel =
    extensionCost === null ? '+15 min' : extensionCost > 0 ? `+15 min · ${extensionCost} XP` : '+15 min · Free';
  const timerHint = unlimited
    ? 'Premium rooms stay open for as long as you need.'
    : extensionCost === null
      ? 'Loading room time…'
      : extensionCost > 0
        ? `Add 15 minutes for ${extensionCost} XP.`
        : 'Add 15 minutes, included with Premium.';

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[120] flex items-end justify-center sm:items-center sm:p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-black/70 backdrop-blur-sm"
          />
          <motion.div
            initial={{ y: 40, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 40, opacity: 0 }}
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
            className="relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[28px] border border-white/10 bg-[#0c0910] shadow-2xl sm:max-w-lg sm:rounded-[28px]"
          >
            <div className="flex items-center justify-between border-b border-white/[0.07] px-5 py-4">
              <div className="flex items-center gap-3">
                <span className="grid h-9 w-9 place-items-center rounded-xl border border-primary/25 bg-primary/10 text-primary">
                  <Sparkles size={16} />
                </span>
                <div>
                  <p className="text-[13px] font-bold text-white">Creator studio</p>
                  <p className="text-[10px] text-white/35">Shape the room while you’re live</p>
                </div>
              </div>
              <button onClick={onClose} aria-label="Close studio" className="rounded-full p-2 text-white/40 transition-colors hover:bg-white/5 hover:text-white">
                <X size={18} />
              </button>
            </div>

            <div className="space-y-6 overflow-y-auto p-5 custom-scrollbar">
              <section>
                <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-white/30">Room controls</p>
                <div className="mt-2 divide-y divide-white/[0.06] overflow-hidden rounded-2xl border border-white/[0.07] bg-white/[0.02]">
                  {controls.map(control => (
                    <StudioToggle
                      key={control.key}
                      icon={control.icon}
                      label={control.label}
                      description={control.description}
                      checked={settings[control.key]}
                      onChange={value => onChange(control.key, value)}
                    />
                  ))}
                </div>
              </section>

              <section>
                <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-white/30">Session timer</p>
                <div className="mt-2 flex items-center justify-between gap-4 rounded-2xl border border-white/[0.07] bg-white/[0.02] px-4 py-3.5">
                  <div>
                    <p className="text-[12px] font-semibold text-white">{timerLabel}</p>
                    <p className="mt-0.5 text-[10px] text-white/35">{timerHint}</p>
                  </div>
                  {!unlimited && (
                    <button
                      onClick={onExtend}
                      disabled={!hasTimer || extending || extensionCost === null}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-amber-400/15 px-3 py-2 text-[11px] font-bold text-amber-300 transition-colors hover:bg-amber-400/25 disabled:opacity-40"
                    >
                      {extending ? <Loader2 size={12} className="animate-spin" /> : <Timer size={12} />} {extensionLabel}
                    </button>
                  )}
                </div>
              </section>

              <section>
                <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-white/30">Quick actions</p>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <MuteAllControl />
                  <button
                    onClick={onOpenPeople}
                    className="flex items-center justify-center gap-2 rounded-2xl border border-white/[0.07] bg-white/[0.02] px-3 py-3 text-[11px] font-semibold text-white/65 transition-colors hover:bg-white/[0.05] hover:text-white"
                  >
                    <Users size={15} /> Manage people <ChevronRight size={13} className="text-white/25" />
                  </button>
                  <button
                    onClick={onOpenConsole}
                    className="col-span-2 flex items-center justify-center gap-2 rounded-2xl border border-primary/25 bg-primary/10 px-3 py-3 text-[11px] font-bold text-primary transition-colors hover:bg-primary/20"
                  >
                    <Settings2 size={15} /> Open host console <ChevronRight size={13} className="text-primary/50" />
                  </button>
                </div>
              </section>

              <p className="flex items-start gap-2 rounded-2xl bg-primary/[0.06] px-3.5 py-3 text-[10px] leading-relaxed text-white/40">
                <Lock size={12} className="mt-0.5 shrink-0 text-primary/70" />
                Controls apply instantly for everyone in the room. You can change them at any time.
              </p>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

function StudioToggle({
  icon,
  label,
  description,
  checked,
  onChange,
}: {
  icon: ReactNode;
  label: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <span className="text-white/40">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-[12px] font-semibold text-white/90">{label}</p>
        <p className="mt-0.5 text-[10px] text-white/35">{description}</p>
      </div>
      <button
        role="switch"
        aria-checked={checked}
        aria-label={`${checked ? 'Disable' : 'Enable'} ${label}`}
        onClick={() => onChange(!checked)}
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${checked ? 'bg-primary' : 'bg-white/15'}`}
      >
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${checked ? 'left-[18px]' : 'left-0.5'}`} />
      </button>
    </div>
  );
}

function MuteAllControl() {
  const participants = useParticipants();
  const { localParticipant } = useLocalParticipant();
  const [busy, setBusy] = useState(false);

  const muteAll = async () => {
    if (!localParticipant) return;
    setBusy(true);
    try {
      const targets = participants.filter(p => p.identity !== localParticipant.identity && p.isMicrophoneEnabled);
      await Promise.all(
        targets.map(p => sendRoomData(localParticipant, { type: 'moderation', action: 'mute', target: p.identity }, [p.identity])),
      );
      toast.success(
        targets.length > 0
          ? `Muted ${targets.length} microphone${targets.length === 1 ? '' : 's'}`
          : 'Everyone is already muted',
      );
    } catch {
      toast.error('Could not mute everyone');
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      onClick={muteAll}
      disabled={busy}
      className="flex items-center justify-center gap-2 rounded-2xl border border-white/[0.07] bg-white/[0.02] px-3 py-3 text-[11px] font-semibold text-white/65 transition-colors hover:bg-white/[0.05] hover:text-white disabled:opacity-50"
    >
      {busy ? <Loader2 size={15} className="animate-spin" /> : <VolumeX size={15} />} Mute everyone
    </button>
  );
}

/** Tracks whether the viewport is taller than it is wide. */
function useViewportOrientation() {
  const [portrait, setPortrait] = useState(() =>
    typeof window === 'undefined' ? true : window.innerHeight >= window.innerWidth,
  );

  useEffect(() => {
    const query = window.matchMedia('(orientation: portrait)');
    const update = () => setPortrait(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  return portrait;
}

/** Shows who is hosting next to the room title, using the event doc or the live room roster. */
function SessionHostName({ hostId, hostName }: { hostId?: string; hostName?: string }) {
  const participants = useParticipants();
  const hostParticipant = hostId
    ? participants.find(participant => participant.identity === hostId)
    : undefined;
  const name = hostName || hostParticipant?.name || '';
  if (!name) return null;

  return (
    <span className="hidden min-w-0 items-center gap-1.5 text-[11px] text-white/45 sm:flex">
      <span className="h-3 w-px bg-white/10" />
      <span className="max-w-[10rem] truncate">{name}</span>
      <HostTag />
    </span>
  );
}

function readParticipantMeta(participant?: Participant): Record<string, any> {
  if (!participant?.metadata) return {};
  try {
    return JSON.parse(participant.metadata);
  } catch {
    return {};
  }
}

function SessionLayout({ 
  hostId, 
  spotlightIdentity,
  manualPinnedTrack, 
  onPin,
  onOpenPeople,
}: { 
  hostId?: string; 
  spotlightIdentity?: string | null;
  manualPinnedTrack: { identity: string; source: Track.Source } | null;
  onPin: (identity: string, source: Track.Source) => void;
  onOpenPeople?: () => void;
}) {
  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { onlySubscribed: false },
  );

  const screenShareTrack = tracks.find(t => t.source === Track.Source.ScreenShare);
  const cameraTracks = tracks.filter(t => t.source === Track.Source.Camera);
  const viewportPortrait = useViewportOrientation();
  const [stageDimensions, setStageDimensions] = useState<{ width: number; height: number } | null>(null);
  // null follows the host's orientation; the viewer can override it.
  const [fitOverride, setFitOverride] = useState<boolean | null>(null);

  const handleVideoDimensions = useCallback((next: { width: number; height: number }) => {
    setStageDimensions(previous =>
      previous && previous.width === next.width && previous.height === next.height ? previous : next,
    );
  }, []);
  
  // Determine the pinned track: 
  // 1. Manual pin takes priority
  // 2. Screen share takes priority
  // 3. Host takes priority
  // 4. First available
  const manualTrack = manualPinnedTrack 
    ? tracks.find(t => t.participant.identity === manualPinnedTrack.identity && t.source === manualPinnedTrack.source)
    : null;
    
  const hostTrack = cameraTracks.find(t => t.participant.identity === hostId);
  const spotlightTrack = spotlightIdentity
    ? cameraTracks.find(t => t.participant.identity === spotlightIdentity)
    : null;
  const pinnedTrack = manualTrack || screenShareTrack || spotlightTrack || hostTrack || cameraTracks[0];

  const pinnedKey = pinnedTrack ? `${pinnedTrack.participant.identity}:${pinnedTrack.source}` : '';

  useEffect(() => {
    // A new stage means a new camera: forget the previous measurements and let
    // the layout choose fit/fill for this person.
    setStageDimensions(null);
    setFitOverride(null);
  }, [pinnedKey]);

  const publicationDimensions =
    pinnedTrack && 'publication' in pinnedTrack ? pinnedTrack.publication?.dimensions : undefined;
  const dimensions = stageDimensions || publicationDimensions;

  // A laptop camera is landscape, a phone held upright is portrait. Portrait
  // video on a portrait phone fills the screen; anything crossed over is
  // letterboxed over a blurred copy instead of being cropped.
  const hostIsLandscape = dimensions ? dimensions.width >= dimensions.height : !viewportPortrait;
  const isScreenSharePinned = pinnedTrack?.source === Track.Source.ScreenShare;
  const autoContain = hostIsLandscape ? viewportPortrait : !viewportPortrait;
  const contain = isScreenSharePinned || (fitOverride ?? autoContain);
  
  // Other tracks to show in the sidebar / filmstrip (excluding the pinned one)
  const sidebarTracks = tracks.filter(t => t !== pinnedTrack);
  const stripTracks = cameraTracks
    .filter(t => t !== pinnedTrack)
    .sort(
      (a, b) =>
        Number(b.participant.identity === hostId) - Number(a.participant.identity === hostId),
    );

  return (
    <div className="flex h-full w-full flex-row gap-0 overflow-hidden bg-black p-0 lg:gap-4 lg:p-4 lg:pb-24">
      {/* Main Focus Area */}
      <div className="group relative min-w-0 flex-1 overflow-hidden bg-black lg:rounded-2xl lg:border lg:border-white/10 lg:shadow-2xl">
        {pinnedTrack ? (
          <TrackRefContext.Provider value={pinnedTrack}>
            <CustomParticipantTile
              hostId={hostId}
              onPin={() => onPin(pinnedTrack.participant.identity, pinnedTrack.source)}
              isPinned
              fitMode={contain ? 'contain' : 'cover'}
              onVideoDimensions={handleVideoDimensions}
            />
          </TrackRefContext.Provider>
        ) : (
          <div className="h-full w-full flex items-center justify-center text-white/20">
            <div className="flex flex-col items-center gap-4">
              <Users size={48} className="opacity-20" />
              <p className="text-sm font-medium">Waiting for presenter...</p>
            </div>
          </div>
        )}

        {/* Mobile: people collapse into a thin avatar strip; tapping a face
            promotes them to the stage. Hidden once there is room for tiles. */}
        {stripTracks.length > 0 && (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-30 flex bg-gradient-to-b from-black/60 to-transparent px-3 pb-7 pt-2 landscape:hidden lg:hidden">
            <div className="pointer-events-auto flex w-full items-center gap-2 overflow-x-auto no-scrollbar">
              {stripTracks.map(track => {
                const participant = track.participant;
                const metadata = readParticipantMeta(participant);
                const photo = metadata.photoURL || metadata.avatar || '';
                const isHost = participant.identity === hostId;
                return (
                  <button
                    key={`${participant.identity}-${track.source}`}
                    onClick={() => onPin(participant.identity, track.source)}
                    title={isHost ? `${participant.name || 'Host'} · Host` : participant.name || 'Guest'}
                    className={`flex shrink-0 flex-col items-center gap-1 ${isHost ? 'w-16' : 'w-12'}`}
                  >
                    <span
                      className={`relative grid h-9 w-9 place-items-center overflow-hidden rounded-full bg-white/10 text-[11px] font-bold uppercase text-white/75 ring-2 transition-all ${
                        participant.isSpeaking ? 'ring-emerald-400' : 'ring-white/10'
                      }`}
                    >
                      {photo ? (
                        <img src={photo} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
                      ) : (
                        (participant.name || participant.identity).slice(0, 1)
                      )}
                      {metadata.handRaised && (
                        <span className="absolute -right-0.5 -top-0.5 grid h-4 w-4 place-items-center rounded-full bg-amber-400 text-black">
                          <Hand size={9} fill="currentColor" />
                        </span>
                      )}
                    </span>
                    <span
                      className={`flex w-full flex-col items-center gap-0.5 text-center text-[9px] font-semibold ${
                        isHost ? 'text-amber-300' : 'text-white/60'
                      }`}
                    >
                      <span className="w-full truncate">
                        {participant.name || (isHost ? 'Host' : 'Guest')}
                      </span>
                      {isHost && <HostTag className="px-1 py-0.5 text-[7px]" />}
                    </span>
                  </button>
                );
              })}

              {onOpenPeople && (
                <button
                  onClick={onOpenPeople}
                  className="flex w-12 shrink-0 flex-col items-center gap-1"
                >
                  <span className="grid h-9 w-9 place-items-center rounded-full border border-dashed border-white/25 bg-white/5 text-white/60">
                    <Users size={15} />
                  </span>
                  <span className="text-[9px] font-semibold text-white/60">People</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Let the viewer override the automatic fit/fill choice. */}
        {pinnedTrack && !isScreenSharePinned && dimensions && (
          <button
            onClick={() => setFitOverride(!contain)}
            className="absolute bottom-28 right-3 z-30 flex items-center gap-1 rounded-full border border-white/10 bg-black/55 px-2.5 py-1.5 text-[10px] font-bold text-white/70 backdrop-blur-md transition-colors hover:bg-black/75 hover:text-white lg:bottom-4 lg:right-4"
            title={contain ? 'Fill the stage' : 'Fit the whole frame'}
          >
            {contain ? <Maximize2 size={12} /> : <Minimize2 size={12} />}
            {contain ? 'Fill' : 'Fit'}
          </button>
        )}
      </div>

      {/* Participants rail: a vertical filmstrip on mobile landscape, the full
          rail from lg up. Portrait phones use the avatar strip above. */}
      {sidebarTracks.length > 0 && (
        <div className="hidden w-24 shrink-0 flex-col gap-2 overflow-y-auto scrollbar-hide pb-24 landscape:flex lg:flex lg:w-64 lg:gap-3 lg:pb-4">
          <AnimatePresence>
            {sidebarTracks.map((track) => (
              <motion.div 
                key={`${track.participant.identity}-${track.source}`} 
                initial={{ x: 20, opacity: 0 }}
                animate={{ x: 0, opacity: 1 }}
                exit={{ x: 20, opacity: 0 }}
                className="aspect-video w-full rounded-xl overflow-hidden border border-white/10 shadow-lg bg-zinc-900/80 backdrop-blur-md shrink-0 cursor-pointer hover:border-primary/50 transition-colors"
                onClick={() => onPin(track.participant.identity, track.source)}
              >
                <TrackRefContext.Provider value={track}>
                  <CustomParticipantTile isSmall hostId={hostId} onPin={() => onPin(track.participant.identity, track.source)} />
                </TrackRefContext.Provider>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
}

function CustomParticipantTile({ 
  isSmall = false, 
  onPin,
  isPinned = false,
  fitMode = 'cover',
  hostId,
  onVideoDimensions,
}: { 
  isSmall?: boolean; 
  onPin?: () => void;
  isPinned?: boolean;
  fitMode?: 'contain' | 'cover';
  hostId?: string;
  onVideoDimensions?: (dimensions: { width: number; height: number }) => void;
}) {
  const trackRef = useTrackRefContext();
  const participant = trackRef?.participant;
  const isScreenShare = trackRef?.source === Track.Source.ScreenShare;
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const reportDimensions = useCallback(() => {
    const element = videoRef.current;
    if (!element || !onVideoDimensions) return;
    if (element.videoWidth > 0 && element.videoHeight > 0) {
      onVideoDimensions({ width: element.videoWidth, height: element.videoHeight });
    }
  }, [onVideoDimensions]);

  useEffect(() => {
    reportDimensions();
  }, [reportDimensions, trackRef]);

  if (!participant || !trackRef) return null;

  const isLocal = participant.identity === auth.currentUser?.uid;
  const isHost = !!hostId && participant.identity === hostId;
  const participantMetadata = readParticipantMeta(participant);
  const avatarUrl = participantMetadata.photoURL || participantMetadata.avatar || (participant.identity.startsWith('guest_') ? `https://api.dicebear.com/7.x/initials/svg?seed=${participant.identity}` : null);
  const handRaised = participantMetadata.handRaised;
  const contain = isScreenShare || fitMode === 'contain';
  const mirrored = isLocal && !isScreenShare;
  const showBackdrop = contain && !isScreenShare && participant.isCameraEnabled;
  
  return (
    <div className={`relative overflow-hidden bg-zinc-900 group h-full w-full shadow-2xl ${
      isSmall
        ? 'rounded-xl border border-white/10'
        : 'rounded-none border-0 lg:rounded-2xl lg:border lg:border-white/10'
    } ${handRaised ? 'ring-2 ring-yellow-500' : ''}`}>
      {/* Video Track */}
      {(trackRef.source === Track.Source.Camera || trackRef.source === Track.Source.ScreenShare) && 'publication' in trackRef && trackRef.publication && (
        <>
          {/* A blurred copy fills the letterbox so a laptop host on a phone
              does not sit in a slab of black. */}
          {showBackdrop && (
            <VideoTrack
              trackRef={trackRef as any}
              muted
              aria-hidden
              className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-40 blur-2xl"
              style={mirrored ? { transform: 'scaleX(-1) scale(1.1)' } : { transform: 'scale(1.1)' }}
              disablePictureInPicture
              playsInline
            />
          )}
          <VideoTrack 
            ref={videoRef}
            trackRef={trackRef as any} 
            className={`relative w-full h-full ${contain ? 'object-contain' : 'object-cover'}`} 
            // Mirror the local camera so the preview matches a mirror, the way
            // every self-view does. Screen shares and remote feeds stay untouched.
            style={mirrored ? { transform: 'scaleX(-1)' } : undefined}
            onLoadedMetadata={reportDimensions}
            onLoadedData={reportDimensions}
            disablePictureInPicture
            playsInline
          />
        </>
      )}

      {/* Placeholder for Camera Off */}
      {!isScreenShare && !participant.isCameraEnabled && (
        <div className="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-zinc-800 to-zinc-900 z-0">
          <div className="flex flex-col items-center gap-4">
            <div className={`${isSmall ? 'w-12 h-12' : 'w-24 h-24'} rounded-full bg-white/5 flex items-center justify-center border border-white/10 shadow-2xl backdrop-blur-md overflow-hidden ring-4 ring-primary/20`}>
              {avatarUrl || participant ? (
                <img 
                  src={avatarUrl || `https://api.dicebear.com/7.x/avataaars/svg?seed=${participant.identity}`} 
                  alt={participant.name || participant.identity} 
                  className="w-full h-full object-cover" 
                  referrerPolicy="no-referrer" 
                />
              ) : (
                <User size={isSmall ? 24 : 48} className="text-white/20" />
              )}
            </div>
            {!isSmall && (
              <div className="flex items-center gap-2 px-4 py-1.5 rounded-full bg-black/40 backdrop-blur-md border border-white/10">
                <span className="text-sm font-medium text-white/80">
                  {participant.name || participant.identity}
                </span>
                {isHost && <HostTag />}
              </div>
            )}
          </div>
        </div>
      )}
      
      {/* Overlays */}
      <div className={`absolute ${isSmall ? 'top-2 right-2' : 'top-3 right-3'} flex items-center gap-2 z-20 transition-opacity`}>
        {handRaised && (
          <div className={`${isSmall ? 'p-1' : 'p-1.5'} rounded-lg bg-yellow-500 text-black shadow-lg`}>
            <Hand size={isSmall ? 12 : 14} fill="currentColor" />
          </div>
        )}
        {!isPinned && onPin && (
          <button 
            onClick={(e) => {
              e.stopPropagation();
              onPin();
            }}
            className={`p-1.5 rounded-lg bg-black/60 backdrop-blur-md border border-white/10 text-white/70 hover:text-primary transition-all opacity-0 group-hover:opacity-100`}
            title="Pin participant"
          >
            <Pin size={isSmall ? 12 : 14} />
          </button>
        )}
      </div>

      <div className={`absolute ${isSmall ? 'bottom-2 left-2 right-2' : 'bottom-24 left-3 right-3 lg:bottom-3'} flex items-center justify-between z-10`}>
        <div className={`flex items-center gap-2 ${isSmall ? 'px-2 py-1' : 'px-3 py-1.5'} bg-black/60 backdrop-blur-md border border-white/10 rounded-xl`}>
          <span className={`${isSmall ? 'text-[10px]' : 'text-xs'} font-bold text-white truncate max-w-[150px]`}>
            {participant.name || participant.identity}
          </span>
          {isHost && <HostTag className={isSmall ? 'px-1 py-0.5 text-[7px]' : undefined} />}
          {!participant.isMicrophoneEnabled && (
            <MicOff size={isSmall ? 10 : 12} className="text-red-500" />
          )}
          {isScreenShare && (
            <div className={`flex items-center gap-1 ${isSmall ? 'px-1 py-0.5' : 'px-2 py-0.5'} bg-primary/20 rounded ${isSmall ? 'text-[8px]' : 'text-[10px]'} text-primary font-bold uppercase tracking-wider`}>
              <MonitorUp size={isSmall ? 8 : 10} /> {isSmall ? 'Live' : 'Presenting'}
            </div>
          )}
        </div>
        {!isSmall && (
          <div className="flex items-center gap-2">
            <ConnectionQualityIndicator className="w-5 h-5" />
          </div>
        )}
      </div>

      {/* Speaking Indicator */}
      {!isScreenShare && participant.isSpeaking && (
        <div className={`absolute ${isSmall ? 'top-2 right-2 w-6 h-6' : 'top-3 right-3 w-8 h-8'} flex items-center justify-center bg-primary/20 backdrop-blur-md rounded-full border border-white/10`}>
          <motion.div
            animate={{ scale: [1, 1.2, 1], opacity: [0.5, 1, 0.5] }}
            transition={{ repeat: Infinity, duration: 1.5 }}
            className={`${isSmall ? 'w-2 h-2' : 'w-2.5 h-2.5'} bg-primary rounded-full shadow-[0_0_15px_rgba(139,92,246,0.6)]`}
          />
        </div>
      )}
    </div>
  );
}

interface FloatingReaction {
  id: number;
  emoji: string;
  name: string;
  photo: string;
  startX: number;
  drift: number;
  duration: number;
  delay: number;
  /** Gifts get a richer bubble and a slightly slower rise. */
  kind?: 'reaction' | 'gift';
  amount?: number;
}

/**
 * Avatar + emoji bubble rising over the video. One bubble per tap, launched
 * from a random point along the floor and wobbling on the way to the top.
 */
function LiveReactionLayer({ reactions }: { reactions: FloatingReaction[] }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState(640);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const measure = () => setHeight(host.clientHeight || 640);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={hostRef} className="pointer-events-none absolute inset-0 overflow-hidden">
      <AnimatePresence>
        {reactions.map(reaction => (
          <motion.div
            key={reaction.id}
            initial={{ opacity: 0, y: 0, scale: 0.5 }}
            animate={
              reaction.kind === 'gift'
                ? {
                    y: -(height + 140),
                    x: [0, reaction.drift, -reaction.drift * 0.7, reaction.drift * 0.45, -reaction.drift * 0.2],
                    opacity: [0, 1, 1, 1, 0],
                    scale: [0.45, 1.2, 1.05, 1, 0.95],
                    rotate: [0, -4, 5, -2, 0],
                  }
                : {
                    // Travel the full height of the video area and keep going a little
                    // past the top so the fade-out happens off stage.
                    y: -(height + 120),
                    x: [
                      0,
                      reaction.drift,
                      -reaction.drift * 0.7,
                      reaction.drift * 0.45,
                      -reaction.drift * 0.2,
                    ],
                    opacity: [0, 1, 1, 1, 0],
                    scale: [0.5, 1, 1, 0.95],
                  }
            }
            exit={{ opacity: 0 }}
            transition={{ duration: reaction.duration, ease: 'easeOut', delay: reaction.delay }}
            className="absolute select-none"
            style={{ left: `${reaction.startX}%`, bottom: 4 }}
          >
            <div
              className={`flex items-center gap-1 rounded-full p-1 shadow-[0_16px_40px_-12px_rgba(0,0,0,0.85)] ring-1 backdrop-blur-md ${
                reaction.kind === 'gift'
                  ? 'bg-[#1a1308]/95 ring-amber-300/55'
                  : 'bg-[#141416]/95 ring-white/10'
              }`}
            >
              <span className="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-full bg-white/10 text-[11px] font-bold uppercase text-white/70">
                {reaction.photo ? (
                  <img
                    src={reaction.photo}
                    alt=""
                    className="h-full w-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  (reaction.name || 'S').slice(0, 1)
                )}
              </span>
              <span
                className={`grid shrink-0 place-items-center rounded-full bg-[#2a2a2e] leading-none ${
                  reaction.kind === 'gift' ? 'h-10 w-10 text-[26px]' : 'h-9 w-9 text-[20px]'
                }`}
              >
                {reaction.emoji}
              </span>
              {reaction.kind === 'gift' && reaction.amount ? (
                <span className="mr-1 rounded-full bg-amber-400 px-1.5 py-0.5 text-[10px] font-black leading-none text-black">
                  +{reaction.amount}
                </span>
              ) : null}
            </div>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

function CustomControlBar({
  allowReactions = true,
  allowHands = true,
  onLeave,
  hostId,
  eventId,
  onGiftSent,
}: {
  allowReactions?: boolean;
  allowHands?: boolean;
  onLeave: () => void;
  hostId?: string;
  eventId?: string;
  onGiftSent?: (gift: LiveGiftAnnouncement) => void;
}) {
  const room = useRoomContext();
  const { localParticipant } = useLocalParticipant();
  const { toggle: toggleScreenShare, enabled: isScreenShareEnabled } = useTrackToggle({
    source: Track.Source.ScreenShare,
  });
  
  const handleScreenShare = async () => {
    try {
      // Check if room is connected before toggling
      if (room.state === 'connected') {
        await toggleScreenShare();
      } else {
        console.warn('Cannot share screen: Room not connected. Current state:', room.state);
      }
    } catch (error: any) {
      console.error('Screen share error:', error);
      // Handle the timeout error gracefully
      if (error.message?.includes('timeout')) {
        toast.error('Connection timeout while trying to share screen. Please check your connection and try again.');
      } else if (error.message?.includes('Permission denied') || error.name === 'NotAllowedError') {
        // User cancelled the screen share picker
        console.log('User cancelled screen share');
      } else {
        toast.error(`Screen share failed: ${error.message}`);
      }
    }
  };

  const [isHandRaised, setIsHandRaised] = useState(false);
  const [showReactions, setShowReactions] = useState(false);
  const [showGifts, setShowGifts] = useState(false);
  const [activeReactions, setActiveReactions] = useState<FloatingReaction[]>([]);
  const [activeMoments, setActiveMoments] = useState<GiftMoment[]>([]);
  const [reactionLayer, setReactionLayer] = useState<HTMLElement | null>(null);
  const reactionSeq = useRef(0);
  const [me, setMe] = useState(() => ({
    name: auth.currentUser?.displayName || 'Someone',
    photo: auth.currentUser?.photoURL || '',
  }));
  const meRef = useRef(me);

  useEffect(() => {
    meRef.current = me;
  }, [me]);

  // The bubbles live in a layer over the video (rendered by the page) while the
  // picker stays in the control bar, so reactions are portalled into that layer.
  useEffect(() => {
    setReactionLayer(document.getElementById('live-reaction-layer'));
  }, []);

  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    let cancelled = false;
    getDoc(doc(db, 'users', uid))
      .then(snapshot => {
        if (cancelled || !snapshot.exists()) return;
        const data = snapshot.data();
        setMe({
          name: data.displayName || data.username || auth.currentUser?.displayName || 'Someone',
          photo: data.profileImage || data.photoURL || auth.currentUser?.photoURL || '',
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  /** One click, one bubble. Rapid taps stack up instead of being throttled. */
  const spawnReaction = useCallback(
    (emoji: string, sender?: { name?: string; photo?: string }) => {
      const id = (reactionSeq.current += 1);
      const person = sender ?? meRef.current;
      const reaction: FloatingReaction = {
        id,
        emoji,
        name: person.name || 'Someone',
        photo: person.photo || '',
        startX: 4 + Math.random() * 72,
        drift: 12 + Math.random() * 26,
        duration: 3.6 + Math.random() * 1.8,
        delay: 0,
      };
      // Keep a hard cap so a mashing crowd cannot flood the DOM.
      setActiveReactions(prev => [...prev.slice(-29), reaction]);
      window.setTimeout(() => {
        setActiveReactions(prev => prev.filter(item => item.id !== id));
      }, (reaction.duration + 0.5) * 1000);
    },
    [],
  );

  const dismissMoment = useCallback((id: number) => {
    setActiveMoments(prev => prev.filter(item => item.id !== id));
  }, []);

  const spawnGift = useCallback((gift: LiveGiftAnnouncement) => {
    const collectible = gift.giftSlug ? collectibleBySlug(gift.giftSlug) : null;

    if (collectible) {
      const id = (reactionSeq.current += 1);
      const moment: GiftMoment = {
        id,
        gift: collectible,
        amount: gift.amount,
        senderName: gift.senderName,
        senderPhoto: gift.senderPhoto,
        recipientName: gift.recipientName,
      };
      setActiveMoments(prev => [...prev.slice(-2), moment]);
      // Legends hold the full-stage moment a little longer; both can be
      // dismissed early when they are Legends.
      const ttlMs = collectible.collection === 'legends' ? 6500 : 3600;
      window.setTimeout(() => {
        setActiveMoments(prev => prev.filter(item => item.id !== id));
      }, ttlMs);
      return;
    }

    const id = (reactionSeq.current += 1);
    const reaction: FloatingReaction = {
      id,
      emoji: gift.emoji || '🎁',
      name: gift.senderName,
      photo: gift.senderPhoto,
      kind: 'gift',
      amount: gift.amount,
      startX: 6 + Math.random() * 68,
      drift: 10 + Math.random() * 22,
      duration: 4.2 + Math.random() * 1.4,
      delay: 0,
    };
    setActiveReactions(prev => [...prev.slice(-29), reaction]);
    window.setTimeout(() => {
      setActiveReactions(prev => prev.filter(item => item.id !== id));
    }, (reaction.duration + 0.5) * 1000);
  }, []);

  const announceGift = async (gift: LiveGiftAnnouncement) => {
    // The server has already moved the XP, so animate locally first and let the
    // network side fail quietly rather than making the sender think it failed.
    spawnGift(gift);
    onGiftSent?.(gift);

    try {
      const data = new TextEncoder().encode(JSON.stringify({ type: 'gift', ...gift }));
      await localParticipant.publishData(data, { reliable: true });
    } catch (e) {
      console.error('Failed to broadcast gift', e);
    }
  };

  const sendReaction = async (emoji: string, sound?: ReactionSound) => {
    if (sound) playReactionSound(sound);
    spawnReaction(emoji, meRef.current);

    // Broadcast to the rest of the room with the sender's identity so their
    // avatar travels with the emoji on every screen.
    try {
      const encoder = new TextEncoder();
      const data = encoder.encode(
        JSON.stringify({
          type: 'reaction',
          emoji,
          // Sound reactions should reach every screen in the room; the sender
          // already plays the clip locally, so remote clients play it on receipt.
          ...(sound ? { sound } : {}),
          name: meRef.current.name,
          photo: meRef.current.photo,
        }),
      );
      await localParticipant.publishData(data, { reliable: false });
    } catch (e) {
      console.error('Failed to broadcast reaction', e);
    }
  };

  useEffect(() => {
    const handleData = (payload: Uint8Array) => {
      try {
        const data = JSON.parse(new TextDecoder().decode(payload));
        if (data.type === 'reaction' && typeof data.emoji === 'string') {
          spawnReaction(data.emoji, { name: data.name, photo: data.photo });
        }
        if (
          data.type === 'gift' &&
          (typeof data.emoji === 'string' || typeof data.giftSlug === 'string') &&
          typeof data.senderName === 'string'
        ) {
          spawnGift(data as LiveGiftAnnouncement);
        }
      } catch {
        // Ignore parsing errors
      }
    };

    room.on('dataReceived', handleData);
    return () => {
      room.off('dataReceived', handleData);
    };
  }, [room, spawnReaction, spawnGift]);

  const toggleHand = async () => {
    if (!allowHands) {
      toast('The host has turned off hand raises');
      return;
    }
    const newState = !isHandRaised;
    setIsHandRaised(newState);
    
    if (newState) {
      // Trigger local notification and sound immediately
      // We use a custom event or direct call to addNotification if we had access to it, 
      // but since CustomControlBar is nested, we'll just handle it via metadata for others
      // and locally here for the user.
      const audio = new Audio('https://assets.mixkit.co/active_storage/sfx/2358/2358-preview.mp3');
      audio.volume = 0.4;
      audio.play().catch(e => console.warn('Audio play deferred', e));
    }

    try {
      const currentMeta = localParticipant.metadata ? JSON.parse(localParticipant.metadata) : {};
      await localParticipant.setMetadata(JSON.stringify({
        ...currentMeta,
        handRaised: newState
      }));
    } catch (e) {
      console.error('Failed to set metadata', e);
    }
  };

  return (
    <div className="flex flex-col items-center gap-4 pb-4">
      {reactionLayer &&
        createPortal(
          <>
            <LiveReactionLayer reactions={activeReactions} />
            <GiftMomentLayer moments={activeMoments} onDismiss={dismissMoment} />
          </>,
          reactionLayer,
        )}

      <div className="flex max-w-full items-center gap-2 rounded-3xl border border-white/10 bg-black/60 px-2 py-2.5 shadow-[0_0_50px_rgba(0,0,0,0.5)] backdrop-blur-3xl sm:gap-3 sm:px-6 sm:py-3">
        {/* Track and reaction controls scroll on narrow phones; Leave stays
            pinned so the exit is never scrolled out of reach. */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto no-scrollbar sm:gap-2">
          <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
            <TrackToggle
              source={Track.Source.Microphone}
              showIcon={false}
              className="!rounded-2xl !border-none !bg-white/5 !p-2.5 !transition-all hover:!bg-white/10 sm:!p-3"
            >
              {localParticipant.isMicrophoneEnabled ? <Mic size={20} /> : <MicOff size={20} className="text-red-500" />}
            </TrackToggle>
            <TrackToggle
              source={Track.Source.Camera}
              showIcon={false}
              className="!rounded-2xl !border-none !bg-white/5 !p-2.5 !transition-all hover:!bg-white/10 sm:!p-3"
            >
              {localParticipant.isCameraEnabled ? <Video size={20} /> : <VideoOff size={20} className="text-red-500" />}
            </TrackToggle>
            <button
              onClick={handleScreenShare}
              className={`!rounded-2xl !border-none !bg-white/5 !p-2.5 !transition-all hover:!bg-white/10 sm:!p-3 ${isScreenShareEnabled ? 'text-primary' : ''}`}
              title="Share screen"
            >
              <MonitorUp size={20} />
            </button>
          </div>

          <div className="mx-1 h-8 w-px shrink-0 bg-white/10 sm:mx-2" />

          <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
            <button
              onClick={toggleHand}
              disabled={!allowHands}
              className={`rounded-2xl p-2.5 transition-all disabled:cursor-not-allowed disabled:opacity-35 sm:p-3 ${
                isHandRaised ? 'bg-yellow-500 text-black shadow-[0_0_20px_rgba(234,179,8,0.3)]' : 'bg-white/5 hover:bg-white/10 text-white/70'
              }`}
              title={allowHands ? 'Raise hand' : 'Hand raises are off'}
            >
              <Hand size={20} fill={isHandRaised ? 'currentColor' : 'none'} />
            </button>

            <button
              onClick={() => { if (allowReactions) setShowReactions(!showReactions); else toast('The host has turned off reactions'); }}
              disabled={!allowReactions}
              className={`shrink-0 rounded-2xl p-2.5 transition-all disabled:cursor-not-allowed disabled:opacity-35 sm:p-3 ${
                showReactions ? 'bg-primary text-white shadow-[0_0_20px_rgba(255,107,74,0.3)]' : 'bg-white/5 hover:bg-white/10 text-white/70'
              }`}
              title={allowReactions ? 'Reactions' : 'Reactions are off'}
            >
              <Smile size={20} />
            </button>

            {auth.currentUser && (
              <button
                onClick={() => setShowGifts(true)}
                className={`shrink-0 rounded-2xl p-2.5 transition-all sm:p-3 ${
                  showGifts
                    ? 'bg-gradient-to-r from-amber-400 to-orange-500 text-black shadow-[0_0_20px_rgba(251,191,36,0.35)]'
                    : 'bg-amber-400/10 text-amber-300 hover:bg-amber-400/20'
                }`}
                title="Send an XP gift"
              >
                <Gift size={20} />
              </button>
            )}
          </div>
        </div>

        <div className="h-8 w-px shrink-0 bg-white/10" />

        <button
          onClick={onLeave}
          className="flex shrink-0 items-center gap-1.5 rounded-2xl border border-red-500/30 bg-red-500/20 px-3 py-2.5 font-bold text-red-500 transition-all hover:bg-red-500 hover:text-white sm:px-6 sm:py-3"
        >
          <LogOut size={18} />
          <span className="hidden sm:inline">Leave</span>
        </button>
      </div>

      {/* Reaction picker lives outside the scrolling control bar: the bar is
          overflow-x-auto with a backdrop blur, which would otherwise clip and
          re-anchor a fixed panel. */}
      <AnimatePresence>
        {showReactions && allowReactions && (
          <motion.div
            initial={{ opacity: 0, y: 12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.97 }}
            className="fixed bottom-[calc(88px+env(safe-area-inset-bottom))] left-1/2 z-[70] w-max max-w-[calc(100vw-16px)] -translate-x-1/2 rounded-2xl border border-white/10 bg-black/85 px-2 py-2 shadow-2xl backdrop-blur-2xl sm:bottom-[100px] sm:px-3"
          >
            <div className="flex flex-col items-center gap-1.5 sm:flex-row sm:justify-center sm:gap-2">
              <div className="flex items-center justify-center gap-1 sm:gap-2">
                {SOUND_REACTIONS.map(item => (
                  <button
                    key={item.sound}
                    type="button"
                    onClick={() => sendReaction(item.emoji, item.sound)}
                    title={`${item.label} (with sound)`}
                    className="flex w-[52px] shrink-0 flex-col items-center gap-1 rounded-xl bg-white/[0.05] px-1 py-1.5 transition-colors hover:bg-white/10 active:scale-95 sm:w-[58px]"
                  >
                    <span className="text-base leading-none sm:text-lg">{item.emoji}</span>
                    <span className="flex h-2 items-end gap-[2px] text-white/35" aria-hidden>
                      {[4, 7, 5, 6, 3].map((bar, index) => (
                        <span
                          key={index}
                          className="w-[2px] rounded-full bg-current"
                          style={{ height: `${bar}px` }}
                        />
                      ))}
                    </span>
                  </button>
                ))}
              </div>

              <span className="hidden h-8 w-px shrink-0 bg-white/10 sm:block" aria-hidden />

              <div className="flex w-full items-center justify-center gap-0.5 sm:w-auto sm:gap-1">
                {QUIET_REACTIONS.map(emoji => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => sendReaction(emoji)}
                    title={`React with ${emoji}`}
                    className="grid h-7 min-w-0 flex-1 place-items-center rounded-lg text-[15px] transition-transform hover:scale-110 hover:bg-white/10 active:scale-95 sm:h-10 sm:w-10 sm:flex-none sm:text-lg"
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <LiveGiftSheet
        isOpen={showGifts}
        onClose={() => setShowGifts(false)}
        hostId={hostId}
        eventId={eventId}
        onSent={announceGift}
      />
    </div>
  );
}

function ShareModal({ isOpen, onClose, eventId, eventTitle }: { isOpen: boolean, onClose: () => void, eventId: string, eventTitle: string }) {
  const [activeTab, setActiveTab] = useState<'copy' | 'dm' | 'community'>('copy');
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [items, setItems] = useState<any[]>([]);
  const [sending, setSending] = useState<string | null>(null);

  const shareUrl = `${window.location.origin}/live/${eventId}`;

  const handleCopy = () => {
    navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    toast.success('Link copied!');
    setTimeout(() => setCopied(false), 2000);
  };

  useEffect(() => {
    if (activeTab === 'dm') fetchFollowers();
    else if (activeTab === 'community') fetchCommunities();
    else setItems([]);
  }, [activeTab]);

  const fetchFollowers = async () => {
    if (!auth.currentUser) return;
    setLoading(true);
    try {
      const followersSnap = await getDocs(collection(db, 'users', auth.currentUser.uid, 'following'));
      const ids = followersSnap.docs.map(d => d.id);
      if (ids.length === 0) { setItems([]); return; }
      
      const userProfiles = await Promise.all(
        ids.map(async (id) => {
          const p = await getUserProfile(id);
          return p ? { id, ...p } : null;
        }),
      );
      setItems(userProfiles.filter(Boolean));
    } catch (e) { 
      console.error(e);
      setItems([]);
    } finally { setLoading(false); }
  };

  const fetchCommunities = async () => {
    if (!auth.currentUser) return;
    setLoading(true);
    try {
      const q = query(collection(db, 'communities'), where('members', 'array-contains', auth.currentUser.uid));
      const snap = await getDocs(q);
      setItems(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    } catch (e) { 
      console.error(e);
      setItems([]);
    } finally { setLoading(false); }
  };

  const shareToDM = async (friendId: string) => {
    if (!auth.currentUser) return;
    setSending(friendId);
    try {
      const inviteMessage = `Hey! Join my live session: "${eventTitle}". Link: ${shareUrl}`;
      await sendDirectMessage(
        { uid: auth.currentUser.uid, name: auth.currentUser.displayName || 'Someone', photo: auth.currentUser.photoURL || '' },
        friendId,
        inviteMessage,
        false,
      );
      
      await createNotification({
        recipientId: friendId,
        senderId: auth.currentUser.uid,
        senderName: auth.currentUser.displayName || 'Someone',
        senderPhoto: auth.currentUser.photoURL || '',
        type: 'message',
        content: 'invited you to a live session',
        relatedId: eventId,
        liveInvite: true,
      });

      toast.success('Invitation sent!');
    } catch (e) { 
        console.error(e);
        toast.error('Failed to send invitation'); 
    } finally { setSending(null); }
  };

  const shareToCommunity = async (community: any) => {
    if (!auth.currentUser) return;
    setSending(community.id);
    try {
      await addDoc(collection(db, 'communities', community.id, 'messages'), {
        senderId: auth.currentUser.uid,
        senderName: auth.currentUser.displayName || 'Anonymous',
        content: `🔴 LIVE NOW: ${eventTitle}\nJoin here: ${shareUrl}`,
        createdAt: serverTimestamp(),
        type: 'text'
      });
      toast.success(`Shared to ${community.name}`);
    } catch (e) { 
        console.error(e);
        toast.error('Failed to share to community'); 
    } finally { setSending(null); }
  };

  const filteredItems = items.filter(item => 
    (item.username || item.name || item.displayName || '').toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      <motion.div 
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
      />
      <motion.div
        initial={{ opacity: 0, scale: 0.9, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.9, y: 20 }}
        className="relative w-full max-w-lg bg-[#0a0a0a] border border-white/10 rounded-[32px] overflow-hidden shadow-2xl"
      >
        <div className="p-8">
          <div className="flex items-center justify-between mb-8">
            <h2 className="text-2xl font-bold">Share Session</h2>
            <button onClick={onClose} className="p-2 hover:bg-white/5 rounded-full transition-colors text-white/40">
              <X size={24} />
            </button>
          </div>

          <div className="flex bg-white/5 p-1 rounded-2xl mb-6">
            <button 
              onClick={() => setActiveTab('copy')}
              className={`flex-1 py-3 text-xs font-bold uppercase tracking-widest rounded-xl transition-all ${activeTab === 'copy' ? 'bg-primary text-white shadow-lg' : 'text-white/40 hover:text-white/60'}`}
            >
              Copy Link
            </button>
            <button 
              onClick={() => setActiveTab('dm')}
              className={`flex-1 py-3 text-xs font-bold uppercase tracking-widest rounded-xl transition-all ${activeTab === 'dm' ? 'bg-primary text-white shadow-lg' : 'text-white/40 hover:text-white/60'}`}
            >
              Followers
            </button>
            <button 
              onClick={() => setActiveTab('community')}
              className={`flex-1 py-3 text-xs font-bold uppercase tracking-widest rounded-xl transition-all ${activeTab === 'community' ? 'bg-primary text-white shadow-lg' : 'text-white/40 hover:text-white/60'}`}
            >
              Communities
            </button>
          </div>

          <div className="min-h-[300px]">
            {activeTab === 'copy' && (
              <div className="flex flex-col items-center justify-center h-full py-10 space-y-6">
                <div className="w-20 h-20 rounded-3xl bg-primary/10 flex items-center justify-center text-primary">
                  <Share2 size={40} />
                </div>
                <div className="w-full space-y-4">
                  <div className="p-4 bg-white/5 border border-white/10 rounded-2xl text-center select-all cursor-pointer hover:bg-white/10 transition-all font-mono text-sm break-all">
                    {shareUrl}
                  </div>
                  <button 
                    onClick={handleCopy}
                    className="w-full bg-primary text-white py-4 rounded-2xl font-bold flex items-center justify-center gap-2 hover:bg-primary/90 transition-all active:scale-95"
                  >
                    {copied ? <Check size={20} /> : <Copy size={20} />}
                    {copied ? 'Copied!' : 'Copy Invitation Link'}
                  </button>
                </div>
              </div>
            )}

            {(activeTab === 'dm' || activeTab === 'community') && (
              <div className="space-y-4">
                <div className="relative">
                  <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-white/30" size={18} />
                  <input 
                    type="text"
                    placeholder={`Search ${activeTab === 'dm' ? 'followers' : 'communities'}...`}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full bg-white/5 border border-white/10 rounded-2xl pl-12 pr-4 py-3 outline-none focus:border-primary transition-all text-sm"
                  />
                </div>

                <div className="max-h-60 overflow-y-auto pr-2 space-y-2 custom-scrollbar">
                  {loading ? (
                    <div className="py-20 flex justify-center">
                      <LoadingBot segment="live" size={32} theme="dark" />
                    </div>
                  ) : filteredItems.length > 0 ? (
                    filteredItems.map(item => (
                      <div key={item.id} className="flex items-center justify-between p-3 rounded-2xl bg-white/5 border border-white/5 hover:bg-white/10 transition-all">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-xl bg-white/10 overflow-hidden border border-white/10">
                            <img 
                              src={(activeTab === 'dm' ? (item.profileImage || item.photoURL) : (item.image || item.logo)) || `https://api.dicebear.com/7.x/identicon/svg?seed=${item.id}`} 
                              alt="" 
                              className="w-full h-full object-cover"
                            />
                          </div>
                          <div>
                            <p className="text-sm font-bold">{activeTab === 'dm' ? (item.displayName || item.username) : item.name}</p>
                            <p className="text-[10px] text-white/30 uppercase tracking-widest">
                              {activeTab === 'dm' ? `@${item.username}` : `${item.members?.length || 0} Members`}
                            </p>
                          </div>
                        </div>
                        <button
                          onClick={() => activeTab === 'dm' ? shareToDM(item.id) : shareToCommunity(item)}
                          disabled={sending === item.id}
                          className="px-4 py-2 rounded-xl bg-primary/20 text-primary text-xs font-bold hover:bg-primary hover:text-white transition-all disabled:opacity-50"
                        >
                          {sending === item.id ? <Loader2 size={14} className="animate-spin" /> : 'Share'}
                        </button>
                      </div>
                    ))
                  ) : (
                    <div className="py-20 text-center">
                      <p className="text-white/20 italic text-sm">No {activeTab === 'dm' ? 'followers' : 'communities'} found</p>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="mt-8 flex items-center gap-3 p-4 rounded-2xl bg-yellow-500/5 border border-yellow-500/10">
            <Globe size={18} className="text-yellow-500 shrink-0" />
            <p className="text-[10px] text-yellow-500/60 uppercase tracking-widest font-bold leading-relaxed">
              Anyone with the link can join this session, even without an account.
            </p>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
