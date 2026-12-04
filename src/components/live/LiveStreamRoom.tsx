import { useCallback, useEffect, useState, useRef } from 'react';
import { 
  LiveKitRoom, 
  VideoConference, 
  RoomAudioRenderer, 
  ControlBar,
  useTracks,
  GridLayout,
  ParticipantTile,
  LayoutContextProvider,
  Chat,
  useRoomContext,
  useLocalParticipant,
  TrackLoop,
  TrackRefContext,
  VideoTrack,
  ParticipantLoop
} from '@livekit/components-react';
import { Track } from 'livekit-client';
import { 
  Users, 
  MessageSquare, 
  MessageCircle, 
  Heart, 
  Sparkles, 
  LogOut, 
  Settings, 
  Maximize2,
  Minimize2,
  Mic,
  MicOff,
  Video,
  VideoOff,
  Monitor,
  X,
  Plus,
  Send,
  HelpCircle,
  BarChart3,
  ThumbsUp,
  Award
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { auth, db } from '../../firebase';
import { 
  collection, 
  addDoc, 
  onSnapshot, 
  query, 
  orderBy, 
  limit, 
  serverTimestamp,
  doc,
  updateDoc,
  setDoc,
  deleteDoc,
  increment
} from 'firebase/firestore';
import StreamChat from './StreamChat';
import HostControls from './HostControls';
import StreamStage from './StreamStage';
import LiveQA from './LiveQA';
import LivePolls from './LivePolls';
import { LiveReactionLayer, ReactionPicker, type FloatingReaction } from './LiveReactions';
import { isReactionSound, playReactionSound, type ReactionSound } from '../../lib/reactionSounds';

interface LiveStreamRoomProps {
  communityId: string;
  channelId: string;
  streamId: string;
  token: string;
  serverUrl: string;
  isHost: boolean;
  hostId: string;
  onLeave: () => void;
  streamTitle: string;
  streamType: string;
}

export default function LiveStreamRoom(props: LiveStreamRoomProps) {
  // On phones the stage comes first; chat opens as a full-screen sheet.
  const [showChat, setShowChat] = useState(() =>
    typeof window === 'undefined' ? true : window.matchMedia('(min-width: 640px)').matches,
  );
  const [showReactions, setShowReactions] = useState(false);
  const [activeReactions, setActiveReactions] = useState<FloatingReaction[]>([]);
  const reactionSeq = useRef(0);
  const [viewerCount, setViewerCount] = useState(0);

  const room = useRoomContext();
  const { localParticipant } = useLocalParticipant();
  const [activeTab, setActiveTab] = useState<'chat' | 'people' | 'qa' | 'polls'>('chat');
  const streamPath = `communities/${props.communityId}/channels/${props.channelId}/liveStreams/${props.streamId}`;

  // The token carries the member's display name and avatar, so reactions show
  // the same identity on every screen without another profile read.
  const meRef = useRef({ name: 'Someone', photo: '' });
  useEffect(() => {
    if (!localParticipant) return;
    let avatar = '';
    try {
      avatar = JSON.parse(localParticipant.metadata || '{}').avatar || '';
    } catch {
      // Ignore malformed metadata from older clients.
    }
    meRef.current = {
      name: localParticipant.name || auth.currentUser?.displayName || 'Someone',
      photo: avatar || auth.currentUser?.photoURL || '',
    };
  }, [localParticipant?.name, localParticipant?.metadata]);

  useEffect(() => {
    if (!room || !localParticipant) return;
    const handleData = (payload: Uint8Array, participant: any) => {
      // Only the host can mute or remove people; ignore these commands from anyone else.
      if (participant?.identity !== props.hostId) return;
      try {
        const data = JSON.parse(new TextDecoder().decode(payload));
        if (data.type === 'mute_request') {
          localParticipant.setMicrophoneEnabled(false);
        } else if (data.type === 'kick_request') {
          props.onLeave();
        }
      } catch (e) {
        console.error('Error handling data message:', e);
      }
    };

    room.on('dataReceived', handleData);
    return () => {
      room.off('dataReceived', handleData);
    };
  }, [room, localParticipant, props.onLeave]);

  // Sync viewer count
  useEffect(() => {
    // Viewer increment logic
    if (!props.isHost) {
      const docRef = doc(db, 'communities', props.communityId, 'channels', props.channelId, 'liveStreams', props.streamId);
      updateDoc(docRef, { viewerCount: increment(1) }).catch(console.error);
    }

    const unsub = onSnapshot(doc(db, 'communities', props.communityId, 'channels', props.channelId, 'liveStreams', props.streamId), (snap) => {
      if (snap.exists()) {
        setViewerCount(snap.data().viewerCount || 0);
      }
    });

    return () => {
      unsub();
      if (!props.isHost) {
        const docRef = doc(db, 'communities', props.communityId, 'channels', props.channelId, 'liveStreams', props.streamId);
        updateDoc(docRef, { viewerCount: increment(-1) }).catch(console.error);
      }
    };
  }, [props.communityId, props.channelId, props.streamId, props.isHost]);

  // Host-only moderation; receivers ignore these unless they come from the host.
  const command = (identity: string, type: 'mute_request' | 'kick_request') => {
    room.localParticipant
      .publishData(new TextEncoder().encode(JSON.stringify({ type })), { reliable: true, destinationIdentities: [identity] })
      .catch(() => undefined);
  };

  /** One click, one bubble. Rapid taps stack up instead of being throttled. */
  const spawnReaction = useCallback((emoji: string, sender?: { name?: string; photo?: string }) => {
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
  }, []);

  const sendReaction = async (emoji: string, sound?: ReactionSound) => {
    if (sound) playReactionSound(sound);
    spawnReaction(emoji, meRef.current);

    try {
      const data = new TextEncoder().encode(
        JSON.stringify({
          type: 'reaction',
          emoji,
          // Sound reactions should reach every screen; the sender already
          // played the clip locally, so remote clients play it on receipt.
          ...(sound ? { sound } : {}),
          name: meRef.current.name,
          photo: meRef.current.photo,
        }),
      );
      await localParticipant.publishData(data, { reliable: false });
    } catch (error) {
      console.error('Failed to broadcast reaction', error);
    }
  };

  useEffect(() => {
    const handleReaction = (payload: Uint8Array) => {
      try {
        const data = JSON.parse(new TextDecoder().decode(payload));
        if (data?.type === 'reaction' && typeof data.emoji === 'string') {
          spawnReaction(data.emoji, { name: data.name, photo: data.photo });
          if (isReactionSound(data.sound)) playReactionSound(data.sound);
        }
      } catch {
        // Ignore malformed packets from older clients.
      }
    };

    room.on('dataReceived', handleReaction);
    return () => {
      room.off('dataReceived', handleReaction);
    };
  }, [room, spawnReaction]);

  const allParticipants = [room.localParticipant, ...Array.from(room.remoteParticipants.values())];

  return (
    <div className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Main Stage */}
      <div className="relative flex min-w-0 flex-1 flex-col">
        {/* Header info bar */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-30 flex items-start justify-between gap-2 bg-gradient-to-b from-background/90 via-background/45 to-transparent px-3 pb-7 pt-[calc(0.75rem+env(safe-area-inset-top))] sm:items-center sm:px-8 sm:pb-8 sm:pt-4">
          <div className="pointer-events-auto flex min-w-0 items-center gap-2 sm:gap-4">
            <div className="flex shrink-0 items-center gap-1.5 rounded-full bg-rose-500 px-2.5 py-1 text-[9px] font-black uppercase tracking-widest text-white shadow-[0_0_20px_rgba(244,63,94,0.4)] sm:px-3 sm:text-[10px]">
              <div className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
              Live
            </div>
            <div className="flex min-w-0 flex-col">
              <h1 className="truncate text-sm font-black leading-tight text-foreground drop-shadow-lg sm:text-lg dark:text-white">
                {props.streamTitle}
              </h1>
              <div className="flex items-center gap-2 text-[9px] font-bold uppercase tracking-wider text-foreground/60 sm:gap-3 sm:text-[10px] dark:text-white/60">
                <span className="flex shrink-0 items-center gap-1">
                  <Users size={11} className="text-foreground/40 dark:text-white/40" />
                  {viewerCount} viewers
                </span>
                <span className="hidden h-1 w-1 shrink-0 rounded-full bg-foreground/20 sm:block dark:bg-white/20" />
                <span className="hidden truncate sm:inline">
                  {({ broadcast: 'Solo', guest: 'With guests', webinar: 'Lesson', paid: 'Premium' } as Record<string, string>)[props.streamType] || 'Live'}
                </span>
              </div>
            </div>
          </div>

          <div className="pointer-events-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            <button 
                onClick={() => {
                    setShowChat(true);
                    setActiveTab('people');
                }}
                aria-label="People"
                title="People"
                className="rounded-xl border border-foreground/5 bg-foreground/5 p-2.5 text-foreground/60 transition-all hover:bg-foreground/10 hover:text-foreground sm:rounded-2xl sm:p-3 dark:border-white/5 dark:bg-white/5 dark:text-white/60 dark:hover:bg-white/10 dark:hover:text-white"
            >
                <Users size={17} />
            </button>
            <button 
              onClick={props.onLeave}
              aria-label={props.isHost ? 'End stream' : 'Leave'}
              title={props.isHost ? 'End stream' : 'Leave'}
              className="group flex items-center gap-2 rounded-xl border border-rose-500/20 bg-rose-500/10 px-3 py-2.5 text-xs font-black text-rose-500 transition-all hover:bg-rose-500/20 sm:rounded-2xl sm:px-6 dark:border-rose-500/20"
            >
              <LogOut size={16} className="transition-transform group-hover:-translate-x-1" />
              <span className="hidden sm:inline">{props.isHost ? 'End stream' : 'Leave'}</span>
            </button>
          </div>
        </div>

        {/* Video Content */}
        <div className="flex min-h-0 flex-1 items-stretch justify-center px-2 pb-1 pt-[calc(4rem+env(safe-area-inset-top))] sm:px-4 sm:pb-2 sm:pt-20">
          <div className="relative flex h-full min-h-0 w-full items-center justify-center">
            <StreamStage isHost={props.isHost} streamType={props.streamType} hostId={props.hostId} />
            {/* Reactions rise over the stage, behind the header and controls. */}
            <LiveReactionLayer reactions={activeReactions} />
          </div>
        </div>

        {/* Bottom Host/Participant Controls */}
        <div className="z-30 mt-auto bg-gradient-to-t from-background/90 to-transparent px-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] pt-2 sm:px-8 sm:pb-8 sm:pt-4">
          <div className="mx-auto w-full max-w-3xl">
            <HostControls 
              isHost={props.isHost} 
              showChat={showChat} 
              setShowChat={setShowChat} 
              showReactions={showReactions}
              onToggleReactions={() => setShowReactions(value => !value)}
              communityId={props.communityId}
              channelId={props.channelId}
              streamId={props.streamId}
            />
          </div>
        </div>

        <ReactionPicker
          open={showReactions}
          onSend={sendReaction}
          bottomClassName="bottom-[calc(92px+env(safe-area-inset-bottom))] sm:bottom-[124px]"
        />
      </div>

      {/* Sidebars (Chat / Q&A / Polls / People) */}
      <AnimatePresence>
        {showChat && (
          <motion.div
            initial={{ opacity: 0, x: 40 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 40 }}
            className="fixed inset-0 sm:static sm:w-[360px] shrink-0 border-l border-foreground/10 bg-background flex flex-col z-40 overflow-hidden"
          >
            <div className="flex-1 flex flex-col min-h-0">
                {/* Tabs */}
                <div className="flex items-center gap-1 p-3 border-b border-foreground/5 dark:border-white/5 bg-foreground/2 dark:bg-white/2">
                    {[
                        { id: 'chat', label: 'Chat', icon: <MessageSquare size={14} /> },
                        { id: 'people', label: 'People', icon: <Users size={14} /> },
                        { id: 'qa', label: 'Q&A', icon: <HelpCircle size={14} /> },
                        { id: 'polls', label: 'Polls', icon: <BarChart3 size={14} /> }
                    ].map(tab => (
                        <button
                            key={tab.id}
                            onClick={() => setActiveTab(tab.id as any)}
                            className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-full text-xs font-semibold transition-colors ${activeTab === tab.id ? 'bg-primary text-white' : 'text-foreground/55 hover:text-foreground hover:bg-foreground/5'}`}
                        >
                            {tab.icon}
                            {tab.label}
                        </button>
                    ))}
                    <button onClick={() => setShowChat(false)} className="p-2 text-foreground/20 dark:text-white/20 hover:text-foreground dark:hover:text-white transition-colors ml-1">
                        <X size={16} />
                    </button>
                </div>

                <div className="flex-1 overflow-hidden">
                    {activeTab === 'chat' && (
                        <StreamChat 
                            communityId={props.communityId} 
                            channelId={props.channelId} 
                            streamId={props.streamId}
                            isHost={props.isHost}
                        />
                    )}

                    {activeTab === 'people' && (
                        <div className="p-6 space-y-6 overflow-y-auto h-full custom-scrollbar">
                           <div className="flex items-center justify-between">
                               <h3 className="text-xs font-black uppercase tracking-[0.2em] text-foreground/30 dark:text-white/30">Participants ({allParticipants.length})</h3>
                               {props.isHost && <button className="text-[10px] font-black text-primary hover:underline">Manage All</button>}
                           </div>
                           
                           <div className="space-y-4">
                               {allParticipants.map((p, i) => (
                                   <div key={p.sid || i} className="flex items-center justify-between group">
                                       <div className="flex items-center gap-3">
                                           <div className="w-10 h-10 rounded-xl bg-foreground/5 dark:bg-white/5 border border-foreground/10 dark:border-white/10 overflow-hidden relative">
                                               <img 
                                                src={(() => { try { return JSON.parse(p.metadata || '{}').avatar || `https://api.dicebear.com/7.x/avataaars/svg?seed=${p.identity}`; } catch { return `https://api.dicebear.com/7.x/avataaars/svg?seed=${p.identity}`; } })()} 
                                                className="w-full h-full object-cover" 
                                               />
                                               {p.isSpeaking && <div className="absolute inset-0 border-2 border-primary animate-pulse" />}
                                           </div>
                                           <div>
                                               <p className="text-sm font-bold text-foreground dark:text-white flex items-center gap-2">
                                                   {p.name || p.identity}
                                                   {p.identity === props.hostId ? <span className="px-1.5 py-0.5 bg-primary/20 text-primary text-[8px] font-black uppercase rounded">Host</span> : null}
                                               </p>
                                               <p className="text-[11px] text-foreground/45">{p.identity === props.hostId ? 'Host' : p.isLocal ? 'You' : 'Watching'}</p>
                                           </div>
                                       </div>
                                       
                                       <div className="flex items-center gap-2 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                                           {props.isHost && p.identity !== props.hostId && (
                                               <>
                                                   <button onClick={() => command(p.identity, 'mute_request')} title="Mute" aria-label="Mute" className="p-2 rounded-full text-foreground/50 hover:text-red-500 hover:bg-red-500/10">
                                                       <MicOff size={14} />
                                                   </button>
                                                   <button onClick={() => command(p.identity, 'kick_request')} title="Remove from stream" aria-label="Remove from stream" className="p-2 rounded-full text-foreground/50 hover:text-red-500 hover:bg-red-500/10">
                                                       <X size={14} />
                                                   </button>
                                               </>
                                           )}
                                       </div>
                                   </div>
                               ))}
                           </div>
                        </div>
                    )}

                    {activeTab === 'qa' && <LiveQA path={streamPath} isHost={props.isHost} />}
                    {activeTab === 'polls' && <LivePolls path={streamPath} isHost={props.isHost} />}
                </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  </div>
);
}

