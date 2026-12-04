import React, { useEffect } from 'react';
import { useLiveSession } from './contexts/LiveSessionContext';
import { LiveKitRoom, RoomAudioRenderer, useRoomContext } from '@livekit/components-react';
import type { Participant, RoomOptions } from 'livekit-client';
import FloatingLiveSession from './components/live/FloatingLiveSession';
import RoomParticipantPresence from './components/live/RoomParticipantPresence';
import { isReactionSound, playReactionSound } from './lib/reactionSounds';

/**
 * Only decode video that is actually on screen and stop publishing layers
 * nobody is watching. This keeps phone batteries and mobile data in check when
 * a room has several cameras.
 */
const LIVE_ROOM_OPTIONS: RoomOptions = {
  adaptiveStream: true,
  dynacast: true,
};

/**
 * Plays sound reactions for the whole room.
 *
 * It lives on the root room rather than the room page so a reaction is heard
 * whether the viewer is on the live page, in the mini player or in Picture-in-
 * Picture. The sender plays their own clip locally, so only remote packets are
 * handled here.
 */
function ReactionSoundBridge() {
  const room = useRoomContext();

  useEffect(() => {
    const onData = (payload: Uint8Array, participant?: Participant) => {
      if (!participant) return;
      try {
        const data = JSON.parse(new TextDecoder().decode(payload));
        if (data?.type === 'reaction' && isReactionSound(data.sound)) {
          playReactionSound(data.sound);
        }
      } catch {
        // Ignore malformed packets from older clients.
      }
    };

    room.on('dataReceived', onData);
    return () => {
      room.off('dataReceived', onData);
    };
  }, [room]);

  return null;
}

/**
 * One root LiveKit room for live sessions.
 *
 * The room lives here (not inside the page) so minimizing can keep the call
 * connected while the user browses the rest of the app. Voice rooms are mounted
 * separately in AppContent and are intentionally skipped on live routes, so a
 * live page never ends up nested inside a second room.
 */
export default function LiveSessionWrapper({ children }: { children: React.ReactNode }) {
  const { session, endSession } = useLiveSession();

  if (!session.token) return <>{children}</>;

  return (
    <LiveKitRoom
      token={session.token}
      serverUrl={(import.meta as any).env.VITE_LIVEKIT_URL}
      connect={true}
      audio={false}
      video={false}
      options={LIVE_ROOM_OPTIONS}
      onDisconnected={endSession}
      className="flex flex-col h-full"
    >
      {children}
      <RoomParticipantPresence />
      <FloatingLiveSession />
      <RoomAudioRenderer />
      <ReactionSoundBridge />
    </LiveKitRoom>
  );
}
