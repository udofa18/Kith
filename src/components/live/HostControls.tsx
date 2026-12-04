import { useLocalParticipant, useRoomContext } from '@livekit/components-react';
import { 
  Mic, MicOff, Video, VideoOff, Monitor, X, MessageSquare, 
  Settings, MoreVertical, ScreenShare, Layout, Share2, 
  HelpCircle, BarChart3, Radio, Smile
} from 'lucide-react';
import { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Track } from 'livekit-client';
import { toast } from 'react-hot-toast';

interface HostControlsProps {
  isHost: boolean;
  showChat: boolean;
  setShowChat: (show: boolean) => void;
  showReactions: boolean;
  onToggleReactions: () => void;
  communityId: string;
  channelId: string;
  streamId: string;
}

export default function HostControls({
  isHost,
  showChat,
  setShowChat,
  showReactions,
  onToggleReactions,
  communityId,
  channelId,
  streamId,
}: HostControlsProps) {
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled, isScreenShareEnabled } = useLocalParticipant();
  const [showSettings, setShowSettings] = useState(false);
  
  const toggleMic = async () => {
    await localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled);
  };

  const toggleCam = async () => {
    await localParticipant.setCameraEnabled(!isCameraEnabled);
  };

  const toggleScreenShare = async () => {
    try {
      await localParticipant.setScreenShareEnabled(!isScreenShareEnabled);
    } catch (e) {
      console.error('Screen share error:', e);
    }
  };

  return (
    <div className="relative">
      {/* Settings Modal */}
      <AnimatePresence>
        {showSettings && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowSettings(false)}
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              className="relative w-full max-w-md bg-background border border-foreground/10 dark:bg-[#161618] dark:border-white/10 rounded-[3rem] p-8 shadow-2xl overflow-hidden"
            >
               <div className="absolute top-0 right-0 p-4">
                  <button onClick={() => setShowSettings(false)} className="text-foreground/20 dark:text-white/20 hover:text-foreground dark:hover:text-white transition-colors p-2 bg-foreground/5 dark:bg-white/5 rounded-full"><X size={20} /></button>
               </div>

               <div className="space-y-8">
                  <div>
                    <h3 className="text-xl font-black flex items-center gap-3"><Settings className="text-primary" /> Stream Intelligence</h3>
                    <p className="text-xs text-foreground/40 dark:text-white/40 mt-1 font-medium">Configure real-time stage dynamics</p>
                  </div>

                  <div className="space-y-4">
                    {[
                      { id: 'chat', label: 'Allow Member Chat', desc: 'Enable real-time interaction', enabled: true },
                      { id: 'requests', label: 'Stage Requests', desc: 'Allow members to ask for speaking slots', enabled: true },
                      { id: 'slow', label: 'Slow Mode (10s)', desc: 'Prevent chat spamming', enabled: false },
                      { id: 'recording', label: 'Auto-Record Session', desc: 'Save for later viewing', enabled: true }
                    ].map((config) => (
                      <div key={config.id} className="flex items-center justify-between p-4 bg-foreground/5 dark:bg-white/5 border border-foreground/5 dark:border-white/5 rounded-2xl group hover:border-primary/20 transition-all">
                        <div className="pr-4">
                           <p className="text-sm font-bold text-foreground dark:text-white">{config.label}</p>
                           <p className="text-[10px] text-foreground/30 dark:text-white/30 font-medium">{config.desc}</p>
                        </div>
                        <div className={`w-10 h-5 rounded-full p-1 relative cursor-pointer ${config.enabled ? 'bg-primary' : 'bg-foreground/10 dark:bg-white/10'}`}>
                           <div className={`w-3 h-3 bg-white rounded-full ${config.enabled ? 'ml-auto' : ''}`} />
                        </div>
                      </div>
                    ))}
                  </div>

                  <button 
                    onClick={() => {
                        toast.success('Stage policies updated');
                        setShowSettings(false);
                    }}
                    className="w-full py-4 bg-primary text-white rounded-2xl font-black text-xs uppercase tracking-widest shadow-xl hover:scale-105 active:scale-95 transition-all"
                  >
                    Deploy New Policies
                  </button>
               </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <div className="flex items-center justify-between gap-1 overflow-hidden rounded-[1.75rem] border border-foreground/10 bg-background/40 p-1 shadow-2xl backdrop-blur-3xl sm:gap-2 sm:rounded-[2.5rem] sm:p-2 dark:border-white/5 dark:bg-zinc-900/40">
        {/* Left: General info/tools */}
        <div className="flex shrink-0 items-center gap-0.5 sm:gap-1.5 sm:p-1">
          <button 
             aria-label={showChat ? 'Hide chat' : 'Show chat'}
             title={showChat ? 'Hide chat' : 'Show chat'}
             className={`grid h-10 w-10 place-items-center rounded-2xl transition-all sm:h-auto sm:w-auto sm:rounded-3xl sm:p-4 ${showChat ? 'bg-primary text-white shadow-neon' : 'text-foreground/40 hover:bg-foreground/5 hover:text-foreground dark:text-white/40 dark:hover:bg-white/5 dark:hover:text-white'}`}
             onClick={() => setShowChat(!showChat)}
          >
            <MessageSquare size={19} />
          </button>
          {isHost && (
            <>
              <button
                aria-label="Q&A"
                title="Q&A"
                className="hidden h-auto w-auto place-items-center rounded-3xl p-4 text-foreground/40 transition-all hover:bg-foreground/5 hover:text-foreground sm:grid dark:text-white/40 dark:hover:bg-white/5 dark:hover:text-white"
              >
                <HelpCircle size={20} />
              </button>
              <button
                aria-label="Polls"
                title="Polls"
                className="hidden h-auto w-auto place-items-center rounded-3xl p-4 text-foreground/40 transition-all hover:bg-foreground/5 hover:text-foreground sm:grid dark:text-white/40 dark:hover:bg-white/5 dark:hover:text-white"
              >
                <BarChart3 size={20} />
              </button>
            </>
          )}
        </div>

        {/* Center: Main Media Controls */}
        <div className="flex shrink-0 items-center gap-1 px-0.5 sm:gap-4 sm:px-2">
          <button 
            onClick={toggleMic}
            aria-label={isMicrophoneEnabled ? 'Mute microphone' : 'Unmute microphone'}
            title={isMicrophoneEnabled ? 'Mute microphone' : 'Unmute microphone'}
            className={`grid h-11 w-11 place-items-center rounded-full transition-all sm:h-14 sm:w-14 ${isMicrophoneEnabled ? 'bg-foreground/10 text-foreground hover:bg-foreground/20 dark:bg-white/10 dark:text-white dark:hover:bg-white/20' : 'bg-rose-500 text-white shadow-xl'}`}
          >
            {isMicrophoneEnabled ? <Mic size={21} /> : <MicOff size={21} />}
          </button>
          
          <button 
             onClick={toggleCam}
             aria-label={isCameraEnabled ? 'Turn camera off' : 'Turn camera on'}
             title={isCameraEnabled ? 'Turn camera off' : 'Turn camera on'}
             className={`grid h-11 w-11 place-items-center rounded-full transition-all sm:h-14 sm:w-14 ${isCameraEnabled ? 'bg-foreground/10 text-foreground hover:bg-foreground/20 dark:bg-white/10 dark:text-white dark:hover:bg-white/20' : 'bg-rose-500 text-white shadow-xl'}`}
          >
            {isCameraEnabled ? <Video size={21} /> : <VideoOff size={21} />}
          </button>

          {isHost && (
            <button 
               onClick={toggleScreenShare}
               aria-label={isScreenShareEnabled ? 'Stop screen share' : 'Share screen'}
               title={isScreenShareEnabled ? 'Stop screen share' : 'Share screen'}
               className={`grid h-11 w-11 place-items-center rounded-full transition-all sm:h-14 sm:w-14 ${isScreenShareEnabled ? 'bg-primary text-white shadow-neon' : 'bg-foreground/10 text-foreground hover:bg-foreground/20 dark:bg-white/10 dark:text-white dark:hover:bg-white/20'}`}
            >
              <Monitor size={21} />
            </button>
          )}

          <button
            onClick={onToggleReactions}
            aria-label="Reactions"
            title="Reactions"
            className={`grid h-11 w-11 place-items-center rounded-full transition-all sm:h-14 sm:w-14 ${showReactions ? 'bg-primary text-white shadow-neon' : 'bg-foreground/10 text-foreground hover:bg-foreground/20 dark:bg-white/10 dark:text-white dark:hover:bg-white/20'}`}
          >
            <Smile size={21} />
          </button>
        </div>

        {/* Right: Management */}
        <div className="flex shrink-0 items-center gap-0.5 sm:gap-1.5 sm:p-1">
          {isHost && (
            <button
              aria-label="Layout"
              title="Layout"
              className="hidden h-auto w-auto place-items-center rounded-3xl p-4 text-foreground/40 transition-all hover:bg-foreground/5 hover:text-foreground sm:grid dark:text-white/40 dark:hover:bg-white/5 dark:hover:text-white"
            >
              <Layout size={20} />
            </button>
          )}
          <button
            aria-label="Share stream"
            title="Share stream"
            className="hidden h-auto w-auto place-items-center rounded-3xl p-4 text-foreground/40 transition-all hover:bg-foreground/5 hover:text-foreground sm:grid dark:text-white/40 dark:hover:bg-white/5 dark:hover:text-white"
          >
            <Share2 size={20} />
          </button>
          <button 
            onClick={() => setShowSettings(true)}
            aria-label="Stream settings"
            title="Stream settings"
            className="grid h-10 w-10 place-items-center rounded-2xl text-foreground/40 transition-all hover:bg-foreground/5 hover:text-foreground sm:h-auto sm:w-auto sm:rounded-3xl sm:p-4 dark:text-white/40 dark:hover:bg-white/5 dark:hover:text-white"
          >
            <Settings size={19} />
          </button>
        </div>
      </div>

      {/* Floating Record indicator for Host */}
      {isHost && (
        <div className="absolute -top-12 left-1/2 -translate-x-1/2">
           <div className="w-1.5 h-1.5 rounded-full bg-rose-500 shadow-[0_0_10px_rgba(244,63,94,0.8)] animate-pulse" />
        </div>
      )}
    </div>
  );
}
