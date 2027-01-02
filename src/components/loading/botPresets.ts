import type {
  BotAvatarFace,
  BotAvatarHat,
  BotAvatarState,
  BotAvatarType,
} from 'bot-avatars';

/**
 * The loading character for each part of Kith. One bot per surface, chosen so
 * the shape reads as that surface before the content arrives. Keep visual
 * choices here so the whole app can be re-tuned from one file.
 */
export type LoadingSegment =
  | 'boot'
  | 'feed'
  | 'messages'
  | 'community'
  | 'leaderboard'
  | 'live'
  | 'library'
  | 'marketplace'
  | 'studio'
  | 'events'
  | 'journal'
  | 'search'
  | 'onboarding'
  | 'love'
  | 'settings'
  | 'default';

export interface LoadingBotPreset {
  type: BotAvatarType;
  face: BotAvatarFace;
  state: BotAvatarState;
  /** Base size in px. Callers may override for compact or hero placements. */
  size: number;
  hat?: BotAvatarHat;
  headphones?: boolean;
  /** A ring of motion round a spin; the live loader uses it as a signal. */
  whirl?: number;
}

export const LOADING_BOTS: Record<LoadingSegment, LoadingBotPreset> = {
  // Entry point: the default Kith bot.
  boot: { type: 'clover', face: 'mouth', state: 'working', size: 88 },
  // Discovery: a star, bright and a little playful.
  feed: { type: 'star', face: 'eyes', state: 'working', size: 56 },
  // Direct messages: ghost reads as a chat bubble.
  messages: { type: 'ghost', face: 'mouth', state: 'working', size: 48 },
  // Groups: a flower of people.
  community: { type: 'flower', face: 'mouth', state: 'working', size: 64 },
  leaderboard: { type: 'flower', face: 'mouth', state: 'working', size: 48, hat: 'crown' },
  // Live rooms: the headset bot, with a trail when it spins.
  live: { type: 'mech', face: 'eyes', state: 'working', size: 72, headphones: true, whirl: 1 },
  // Library: a stacked, sage pebble.
  library: { type: 'pebble', face: 'eyes', state: 'working', size: 40 },
  // Marketplace: the coral hexagon.
  marketplace: { type: 'hexagon', face: 'eyes', state: 'working', size: 48 },
  // Creator studio: the lilac capsule.
  studio: { type: 'pill', face: 'eyes', state: 'working', size: 48 },
  // Events and challenges: a triangle with some energy.
  events: { type: 'triangle', face: 'mouth', state: 'working', size: 56 },
  // Journal and long reads: a soft cloud.
  journal: { type: 'cloud', face: 'eyes', state: 'working', size: 48 },
  // Search and creators: the curious one.
  search: { type: 'alien', face: 'eyes', state: 'working', size: 36 },
  // Onboarding: a friendly cat.
  onboarding: { type: 'cat', face: 'mouth', state: 'working', size: 48 },
  // Love pages: a soft pink puddle.
  love: { type: 'puddle', face: 'mouth', state: 'working', size: 48 },
  // Account settings: the lavender circle.
  settings: { type: 'circle', face: 'eyes', state: 'working', size: 48 },
  // Anything without a more specific home.
  default: { type: 'blob', face: 'eyes', state: 'working', size: 48 },
};

/**
 * Kith's drafting helper in the post composer. It is the same clover mascot
 * shown on boot; only its state changes as the draft is written.
 */
export const AI_DRAFT_BOT: LoadingBotPreset = { ...LOADING_BOTS.boot, state: 'default', size: 48 };

export interface LoadingBotCopy {
  /** Announced to assistive tech and optionally shown as a caption. */
  label: string;
}

export const LOADING_BOT_LABELS: Record<LoadingSegment, LoadingBotCopy> = {
  boot: { label: 'Waking up Kith' },
  feed: { label: 'Loading your feed' },
  messages: { label: 'Loading your messages' },
  community: { label: 'Loading this community' },
  leaderboard: { label: 'Loading the leaderboard' },
  live: { label: 'Connecting to the live room' },
  library: { label: 'Loading your library' },
  marketplace: { label: 'Loading the marketplace' },
  studio: { label: 'Loading your studio' },
  events: { label: 'Loading events and challenges' },
  journal: { label: 'Loading the journal' },
  search: { label: 'Searching' },
  onboarding: { label: 'Getting things ready' },
  love: { label: 'Loading this page' },
  settings: { label: 'Loading your settings' },
  default: { label: 'Loading' },
};
