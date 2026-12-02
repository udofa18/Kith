import React from 'react';
import { useLiveSession } from './contexts/LiveSessionContext';
import { LiveKitRoom, RoomAudioRenderer } from '@livekit/components-react';
import type { RoomOptions } from 'livekit-client';
import FloatingLiveSession from './components/live/FloatingLiveSession';
import RoomParticipantPresence from './components/live/RoomParticipantPresence';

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
    </LiveKitRoom>
  );
}
