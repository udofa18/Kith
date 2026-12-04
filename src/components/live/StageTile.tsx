import { useCallback, useEffect, useRef, useState } from 'react';
import { VideoTrack } from '@livekit/components-react';
import type { TrackReference, TrackReferenceOrPlaceholder } from '@livekit/components-react';
import { Track, type Participant } from 'livekit-client';
import { MicOff, MonitorUp } from 'lucide-react';
import { cn } from '../../lib/cn';

export type StageTileVariant = 'focus' | 'grid' | 'rail' | 'strip';

export function getParticipantPhoto(participant: Participant): string {
  try {
    const metadata = JSON.parse(participant.metadata || '{}');
    return metadata.avatar || metadata.photoURL || '';
  } catch {
    return '';
  }
}

function participantInitial(participant: Participant) {
  return (participant.name || participant.identity || '?').slice(0, 1).toUpperCase();
}

interface StageTileProps {
  track: TrackReferenceOrPlaceholder;
  hostId?: string;
  variant?: StageTileVariant;
  /** Shape of the tile itself, so we can letterbox a camera that points the other way. */
  tileOrientation?: 'portrait' | 'landscape';
  selected?: boolean;
  onSelect?: () => void;
  className?: string;
}

/**
 * One participant on the community stage. Camera-off participants keep a
 * placeholder tile, and a camera whose orientation differs from its tile is
 * letterboxed over a blurred copy instead of being cropped.
 */
export default function StageTile({
  track,
  hostId,
  variant = 'grid',
  tileOrientation = 'landscape',
  selected = false,
  onSelect,
  className,
}: StageTileProps) {
  const { participant, source } = track;
  const isScreenShare = source === Track.Source.ScreenShare;
  const isCamera = source === Track.Source.Camera;
  const publication = 'publication' in track ? track.publication : undefined;
  const isCameraOn = isCamera && participant.isCameraEnabled;
  const canRenderVideo = !!publication && (isScreenShare || isCameraOn);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoDimensions, setVideoDimensions] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    setVideoDimensions(null);
  }, [participant.identity, source]);

  const reportDimensions = useCallback(() => {
    const element = videoRef.current;
    if (!element || element.videoWidth <= 0 || element.videoHeight <= 0) return;
    const next = { width: element.videoWidth, height: element.videoHeight };
    setVideoDimensions(previous =>
      previous && previous.width === next.width && previous.height === next.height ? previous : next,
    );
  }, []);

  const publicationDimensions = publication?.dimensions;
  const dimensions =
    videoDimensions ||
    (publicationDimensions && publicationDimensions.width > 0 ? publicationDimensions : null);
  const cameraIsPortrait = dimensions ? dimensions.height > dimensions.width : false;
  const tileIsPortrait = tileOrientation === 'portrait';
  const contain = isScreenShare || (!!dimensions && cameraIsPortrait !== tileIsPortrait);
  const showBackdrop = contain && !isScreenShare && isCameraOn;
  const mirrored = isCamera && participant.isLocal;
  const isHost = !!hostId && participant.identity === hostId;
  const name = participant.name || participant.identity || 'Guest';
  const photo = getParticipantPhoto(participant);

  const avatarSize = variant === 'focus' ? 'h-20 w-20 text-2xl' : variant === 'grid' ? 'h-14 w-14 text-lg' : 'h-9 w-9 text-xs';

  return (
    <div
      role={onSelect ? 'button' : undefined}
      tabIndex={onSelect ? 0 : undefined}
      onClick={onSelect}
      onKeyDown={event => {
        if (!onSelect) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect();
        }
      }}
      className={cn(
        'group relative h-full w-full overflow-hidden bg-zinc-950',
        onSelect && 'cursor-pointer',
        selected && 'ring-2 ring-inset ring-primary',
        participant.isSpeaking && !isScreenShare && 'ring-2 ring-inset ring-emerald-400/80',
        className,
      )}
    >
      {canRenderVideo && publication && (
        <>
          {/* A blurred copy fills the letterbox so a portrait phone on a
              landscape stage does not sit in a slab of black. */}
          {showBackdrop && (
            <VideoTrack
              trackRef={track as TrackReference}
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
            trackRef={track as TrackReference}
            className={cn('relative h-full w-full', contain ? 'object-contain' : 'object-cover')}
            style={mirrored ? { transform: 'scaleX(-1)' } : undefined}
            onLoadedMetadata={reportDimensions}
            onLoadedData={reportDimensions}
            disablePictureInPicture
            playsInline
          />
        </>
      )}

      {/* Camera off, or a screen share that has not started yet. */}
      {!canRenderVideo && (
        <div className="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-zinc-800 to-zinc-950">
          <div className="flex max-w-full flex-col items-center gap-2 px-3 text-center">
            <span
              className={cn(
                'grid shrink-0 place-items-center overflow-hidden rounded-full border border-white/10 bg-white/5 font-bold uppercase text-white/70 shadow-2xl',
                avatarSize,
              )}
            >
              {photo ? (
                <img src={photo} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
              ) : (
                participantInitial(participant)
              )}
            </span>
            {variant === 'focus' && (
              <span className="text-[11px] font-semibold text-white/45">
                {isScreenShare ? 'Starting screen share…' : 'Camera off'}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Name / mic / host */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-end justify-between gap-2 bg-gradient-to-t from-black/75 via-black/20 to-transparent p-2 sm:p-3">
        <span className="flex min-w-0 items-center gap-1.5 rounded-lg border border-white/10 bg-black/55 px-2 py-1 text-[10px] font-bold text-white backdrop-blur-md sm:text-xs">
          <span className="max-w-[8rem] truncate sm:max-w-[14rem]">{name}</span>
          {isHost && (
            <span className="shrink-0 rounded bg-amber-400 px-1 py-0.5 text-[8px] font-black uppercase leading-none text-black">
              Host
            </span>
          )}
          {!participant.isMicrophoneEnabled && <MicOff size={11} className="shrink-0 text-rose-400" />}
        </span>
        {isScreenShare && (
          <span className="flex shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-primary/80 px-2 py-1 text-[9px] font-black uppercase tracking-wider text-white backdrop-blur-md">
            <MonitorUp size={10} /> Screen
          </span>
        )}
      </div>

      {/* Speaking indicator */}
      {!isScreenShare && participant.isSpeaking && (
        <span className="absolute right-2 top-2 z-10 grid h-5 w-5 place-items-center rounded-full bg-emerald-400/20 ring-1 ring-emerald-300/60">
          <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
        </span>
      )}
    </div>
  );
}
