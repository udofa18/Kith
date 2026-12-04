import { useEffect } from 'react';
import { RoomAudioRenderer, useRoomContext } from '@livekit/components-react';

/**
 * Plays remote voice-room audio and unlocks browser playback.
 *
 * This lives on the root voice room in App rather than inside VoiceRoom so the
 * room keeps making sound while the user browses elsewhere with the floating
 * voice overlay. Joining is a user gesture, but some browsers still require an
 * explicit startAudio() call before remote tracks can play.
 */
export default function VoiceAudio() {
  const room = useRoomContext();

  useEffect(() => {
    const unlock = () => {
      room.startAudio().catch(() => undefined);
    };

    unlock();
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);

    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, [room]);

  return <RoomAudioRenderer />;
}
