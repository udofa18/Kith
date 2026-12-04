import { useState } from 'react';
import { useTracks } from '@livekit/components-react';
import type { TrackReferenceOrPlaceholder } from '@livekit/components-react';
import { Track, type Participant } from 'livekit-client';
import { MicOff, User } from 'lucide-react';
import StageTile, { getParticipantPhoto } from './StageTile';
import { useMediaQuery, useViewportOrientation } from '../../hooks/useViewportOrientation';
import { cn } from '../../lib/cn';

interface StreamStageProps {
  isHost: boolean;
  streamType: string;
  hostId?: string;
}

const trackKey = (track: TrackReferenceOrPlaceholder) =>
  `${track.participant.identity}:${track.source}`;

/**
 * The community stage. Phones get one focused speaker with a compact people
 * strip, while tablets and desktops get a bounded grid. Screen shares always
 * keep the stage and move cameras into a rail.
 */
export default function StreamStage({ isHost, streamType, hostId }: StreamStageProps) {
  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { onlySubscribed: false },
  );

  const portrait = useViewportOrientation();
  const isTabletUp = useMediaQuery('(min-width: 768px)');
  const isShort = useMediaQuery('(max-height: 520px)');
  // Landscape phones are wide but short; treat them as compact, not tablets.
  const compact = !isTabletUp || isShort;

  const [pinnedKey, setPinnedKey] = useState<string | null>(null);

  const screenShareTrack = tracks.find(track => track.source === Track.Source.ScreenShare);
  const cameraTracks = tracks.filter(track => track.source === Track.Source.Camera);

  // Viewers join with camera and mic off. Keep them out of the stage so a
  // broadcast with 200 watchers does not render 200 empty tiles.
  const isOnStage = (participant: Participant) =>
    participant.identity === hostId ||
    (participant.isLocal &&
      (isHost || participant.isCameraEnabled || participant.isMicrophoneEnabled)) ||
    (streamType !== 'broadcast' &&
      (participant.isCameraEnabled || participant.isMicrophoneEnabled || participant.isSpeaking));

  const stageTracks = cameraTracks
    .filter(track => isOnStage(track.participant))
    .sort((a, b) => {
      const hostDifference =
        Number(b.participant.identity === hostId) - Number(a.participant.identity === hostId);
      if (hostDifference) return hostDifference;
      const cameraDifference =
        Number(b.participant.isCameraEnabled) - Number(a.participant.isCameraEnabled);
      if (cameraDifference) return cameraDifference;
      return (a.participant.name || a.participant.identity).localeCompare(
        b.participant.name || b.participant.identity,
      );
    });

  const pinnedTrack = pinnedKey
    ? stageTracks.find(track => trackKey(track) === pinnedKey)
    : undefined;
  const hostTrack = stageTracks.find(track => track.participant.identity === hostId);
  const focusedTrack = screenShareTrack || pinnedTrack || hostTrack || stageTracks[0];
  const focusedKey = focusedTrack ? trackKey(focusedTrack) : '';

  if (!screenShareTrack && stageTracks.length === 0) {
    return (
      <div className="relative flex h-full w-full flex-col items-center justify-center gap-4 overflow-hidden rounded-2xl border border-foreground/5 bg-foreground/5 p-6 text-center shadow-3xl sm:gap-6 sm:rounded-[3rem] dark:border-white/5 dark:bg-zinc-900/50">
        <div className="absolute inset-0 bg-gradient-to-br from-primary/10 via-transparent to-purple-500/10" />
        <div className="relative z-10 grid h-16 w-16 place-items-center rounded-full bg-foreground/5 text-foreground/20 sm:h-24 sm:w-24 dark:bg-white/5 dark:text-white/20">
          <User size={36} className="sm:hidden" />
          <User size={48} className="hidden sm:block" />
        </div>
        <div className="relative z-10 space-y-1.5">
          <h3 className="text-base font-bold text-foreground/50 sm:text-xl dark:text-white/50">
            Waiting for live feed...
          </h3>
          <p className="text-xs text-foreground/25 sm:text-sm dark:text-white/20">
            The broadcast will start as soon as the host is ready
          </p>
        </div>
      </div>
    );
  }

  // Screen share: the share owns the stage; cameras become a rail (or a
  // horizontal strip when a portrait phone has no room beside it).
  if (screenShareTrack) {
    const showBottomStrip = compact && portrait;

    return (
      <div className={cn('flex h-full w-full min-h-0 gap-2', showBottomStrip ? 'flex-col' : 'flex-row')}>
        <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl">
          <StageTile track={screenShareTrack} hostId={hostId} variant="focus" tileOrientation="landscape" />
        </div>

        {stageTracks.length > 0 && (
          <div
            className={cn(
              'flex shrink-0 gap-2 overflow-auto',
              showBottomStrip
                ? 'h-20 flex-row pb-0.5'
                : 'w-24 flex-col sm:w-32 lg:w-52',
            )}
          >
            {stageTracks.map(track => (
              <div
                key={trackKey(track)}
                className={cn(
                  'relative shrink-0 overflow-hidden rounded-xl border border-white/10 bg-zinc-900',
                  showBottomStrip ? 'aspect-video h-full' : 'aspect-video w-full',
                )}
              >
                <StageTile track={track} hostId={hostId} variant="rail" tileOrientation="landscape" />
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (!focusedTrack) return null;

  // Portrait phone: focused speaker + tappable people strip.
  if (compact && portrait) {
    const otherTracks = stageTracks.filter(track => trackKey(track) !== focusedKey);

    return (
      <div className="flex h-full w-full min-h-0 flex-col gap-2">
        <div className="relative min-h-0 flex-1 overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl">
          <StageTile track={focusedTrack} hostId={hostId} variant="focus" tileOrientation="portrait" />
        </div>

        {otherTracks.length > 0 && (
          <div className="flex shrink-0 items-start gap-2 overflow-x-auto pb-1">
            {otherTracks.map(track => {
              const participant = track.participant;
              const photo = getParticipantPhoto(participant);
              const isTrackHost = participant.identity === hostId;
              return (
                <button
                  key={trackKey(track)}
                  type="button"
                  onClick={() => setPinnedKey(trackKey(track))}
                  className="flex w-14 shrink-0 flex-col items-center gap-1"
                >
                  <span
                    className={cn(
                      'relative grid h-11 w-11 place-items-center overflow-hidden rounded-full bg-white/10 text-sm font-bold uppercase text-white/75 ring-2 transition-all',
                      participant.isSpeaking ? 'ring-emerald-400' : 'ring-white/10',
                    )}
                  >
                    {photo ? (
                      <img
                        src={photo}
                        alt=""
                        className="h-full w-full object-cover"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      (participant.name || participant.identity || '?').slice(0, 1).toUpperCase()
                    )}
                    {!participant.isMicrophoneEnabled && (
                      <span className="absolute -bottom-0.5 -right-0.5 grid h-4 w-4 place-items-center rounded-full bg-rose-500 text-white">
                        <MicOff size={9} />
                      </span>
                    )}
                  </span>
                  <span
                    className={cn(
                      'w-full truncate text-center text-[9px] font-semibold',
                      isTrackHost ? 'text-amber-400' : 'text-foreground/60 dark:text-white/60',
                    )}
                  >
                    {isTrackHost ? 'Host' : participant.name || 'Guest'}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // Landscape phone: focused speaker + fixed-width camera filmstrip.
  if (compact) {
    const otherTracks = stageTracks.filter(track => trackKey(track) !== focusedKey);

    return (
      <div className="flex h-full w-full min-h-0 gap-2">
        <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl">
          <StageTile track={focusedTrack} hostId={hostId} variant="focus" tileOrientation="landscape" />
        </div>

        {otherTracks.length > 0 && (
          <div className="flex w-24 shrink-0 flex-col gap-2 overflow-y-auto pb-0.5">
            {otherTracks.map(track => (
              <div
                key={trackKey(track)}
                className="relative aspect-video w-full shrink-0 overflow-hidden rounded-xl border border-white/10 bg-zinc-900"
              >
                <StageTile
                  track={track}
                  hostId={hostId}
                  variant="rail"
                  tileOrientation="landscape"
                  selected={trackKey(track) === pinnedKey}
                  onSelect={() => setPinnedKey(trackKey(track))}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // Tablet / desktop: a bounded grid that fills the stage without overlapping.
  if (stageTracks.length === 1) {
    return (
      <div className="flex h-full w-full min-h-0 items-center justify-center">
        <div className="relative aspect-video max-h-full w-full max-w-5xl overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl">
          <StageTile track={stageTracks[0]} hostId={hostId} variant="focus" tileOrientation="landscape" />
        </div>
      </div>
    );
  }

  if (stageTracks.length === 2) {
    return (
      <div className="flex h-full w-full min-h-0 flex-col gap-2 sm:flex-row sm:gap-3 lg:gap-4">
        {stageTracks.map(track => (
          <div
            key={trackKey(track)}
            className="relative min-h-0 flex-1 overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl"
          >
            <StageTile
              track={track}
              hostId={hostId}
              variant="grid"
              tileOrientation={portrait ? 'portrait' : 'landscape'}
            />
          </div>
        ))}
      </div>
    );
  }

  const columns =
    stageTracks.length <= 4
      ? 'grid-cols-2'
      : stageTracks.length <= 6
        ? 'grid-cols-2 lg:grid-cols-3'
        : 'grid-cols-2 lg:grid-cols-3 xl:grid-cols-4';

  return (
    <div className={cn('grid h-full w-full min-h-0 auto-rows-fr gap-2 sm:gap-3 lg:gap-4', columns)}>
      {stageTracks.map(track => (
        <div
          key={trackKey(track)}
          className="relative min-h-0 overflow-hidden rounded-xl border border-white/10 bg-black shadow-xl sm:rounded-2xl"
        >
          <StageTile
            track={track}
            hostId={hostId}
            variant="grid"
            tileOrientation={portrait ? 'portrait' : 'landscape'}
          />
        </div>
      ))}
    </div>
  );
}
