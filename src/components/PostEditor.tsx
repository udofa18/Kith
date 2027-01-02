import { useState, useEffect, useMemo, useRef } from 'react';
import { auth, db } from '../firebase';
import { collection, doc, getDoc, onSnapshot, orderBy, query } from 'firebase/firestore';
import { motion, AnimatePresence } from 'motion/react';
import { Code, Globe, Image as ImageIcon, Link as LinkIcon, Lock, Send, Sparkles, X, BarChart2, Film, Plus, Smile, Hash, Repeat, TrendingUp, MessageCircleQuestion, PenLine, AtSign, Loader2, Check, ChevronDown } from 'lucide-react';
import { toast } from 'react-hot-toast';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { atomDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { suggestHashtags, detectLanguage } from '../services/geminiService';
import EmojiPicker, { Theme } from 'emoji-picker-react';

import { useCurrentUser } from '../contexts/CurrentUserContext';
import { requireVerifiedEmail } from '../features/auth/verification';
import { searchPeople, type PersonResult } from '../features/search/api';
import { postCharLimit } from '../lib/postLimits';
import Avatar from './ui/Avatar';
import VerifiedBadge from './VerifiedBadge';
import RichComposer, { type RichComposerHandle } from './ui/RichComposer';
import QuotedPost from './post/QuotedPost';
import { readImageDimensions } from '../lib/media/client';
import { validateFeedImageBatch, validateFeedImageDimensions } from '../lib/media/validate';
import { usePostQueue } from '../features/compose/PostQueueContext';
import PostQueueStrip from '../features/compose/PostQueueStrip';
import type { DraftMedia, PostDraft, PostKind } from '../features/compose/types';
import AiDraftBar from '../features/ai-draft/AiDraftBar';
import type { ComposerTextSnapshot } from '../features/ai-draft/useAiDraft';
import { isPremiumUserActive } from '../lib/liveRoomLimits';

export type { PostKind } from '../features/compose/types';

type LocalMedia = {
  file: File;
  preview: string;
  type: 'image' | 'video';
};

const KINDS: { id: PostKind; label: string; icon: typeof PenLine; placeholder: string }[] = [
  { id: 'post', label: 'Post', icon: PenLine, placeholder: "What's on your mind?" },
  // Stored as 'shiplog' for compatibility; shown as a daily progress update.
  { id: 'shiplog', label: 'Progress update', icon: TrendingUp, placeholder: 'What did you move forward today? Big or small, it counts.' },
  { id: 'feedback', label: 'Ask for feedback', icon: MessageCircleQuestion, placeholder: 'What would you like feedback on? Add a photo or link.' },
];

const AUDIENCES = [
  { value: 'public' as const, label: 'Public', hint: 'Anyone can see this post', icon: Globe },
  { value: 'followers' as const, label: 'Followers', hint: 'Only people who follow you', icon: Lock },
];

export default function PostEditor({ onPostCreated, communityId, channelId, quotedPostId, onCancelQuote, initialKind, initialDraft, variant = 'inline', autoFocus = false, onDirtyChange }: {
  onPostCreated?: () => void,
  communityId?: string,
  channelId?: string,
  quotedPostId?: string | null,
  onCancelQuote?: () => void,
  initialKind?: PostKind,
  /** A failed draft reopened for editing; its post id and finished uploads are reused. */
  initialDraft?: PostDraft | null,
  /** 'dialog' drops the feed row chrome (border, hover) for use inside ComposeDialog. */
  variant?: 'inline' | 'dialog',
  autoFocus?: boolean,
  /** Reports whether there's unsaved content, so a dialog can confirm before discarding it. */
  onDirtyChange?: (dirty: boolean) => void,
}) {
  const currentUserProfile = useCurrentUser();
  const { enqueue } = usePostQueue();
  // Premium members will get a larger allowance once that flag ships on profiles.
  const charLimit = postCharLimit(!!currentUserProfile?.isPremium);
  // Progress updates and feedback requests are feed features; community channels only post plain messages.
  const canChooseKind = !communityId && !quotedPostId;
  const preferredVisibility = currentUserProfile?.settings?.audience?.posts === 'followers' ? 'followers' : 'public';
  const [visibility, setVisibility] = useState<'public' | 'followers'>(preferredVisibility);
  useEffect(() => {
    if (!communityId) setVisibility(preferredVisibility);
  }, [preferredVisibility, communityId]);
  const [kind, setKind] = useState<PostKind>(initialKind ?? 'post');
  const [project, setProject] = useState('');
  useEffect(() => { if (initialKind) setKind(initialKind); }, [initialKind]);
  const activeKind = KINDS.find(k => k.id === (canChooseKind ? kind : 'post'))!;
  const activeAudience = AUDIENCES.find(option => option.value === visibility) ?? AUDIENCES[0];
  const [content, setContent] = useState('');
  /** The same text without formatting markers, used for counts, tags and search. */
  const [plainContent, setPlainContent] = useState('');
  const [charCount, setCharCount] = useState(0);
  const composerRef = useRef<RichComposerHandle>(null);
  const [code, setCode] = useState('');
  const [language, setLanguage] = useState('javascript');
  const [showCode, setShowCode] = useState(false);
  const [hashtags, setHashtags] = useState<string[]>([]);
  const [suggesting, setSuggesting] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const emojiPickerRef = useRef<HTMLDivElement>(null);
  const [isFocused, setIsFocused] = useState(false);
  const editorRootRef = useRef<HTMLDivElement>(null);
  const [quotedPost, setQuotedPost] = useState<any>(null);
  const [loadingQuoted, setLoadingQuoted] = useState(false);
  /** Bumped after publishing so the AI drafting helper returns to its starting state. */
  const [aiDraftResetToken, setAiDraftResetToken] = useState(0);
  const aiDraftEnabled = !communityId && !channelId && !quotedPostId;
  const aiDraftUnlimited = isPremiumUserActive(currentUserProfile);

  const applyAiDraftText = (text: string) => {
    setContent(text);
    setPlainContent(text);
    setCharCount(text.length);
  };
  const getAiDraftSnapshot = (): ComposerTextSnapshot => ({ content, plainContent, charCount });
  const restoreAiDraftSnapshot = (snapshot: ComposerTextSnapshot) => {
    setContent(snapshot.content);
    setPlainContent(snapshot.plainContent);
    setCharCount(snapshot.charCount);
  };

  useEffect(() => {
    if (quotedPostId) {
      setLoadingQuoted(true);
      getDoc(doc(db, 'posts', quotedPostId)).then(docSnap => {
        if (docSnap.exists()) {
          setQuotedPost({ id: docSnap.id, ...docSnap.data() });
        }
        setLoadingQuoted(false);
      }).catch(err => {
        console.error("Error fetching quoted post:", err);
        setLoadingQuoted(false);
      });
    } else {
      setQuotedPost(null);
    }
  }, [quotedPostId]);

  
  // Media states
  const [mediaFiles, setMediaFiles] = useState<LocalMedia[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaPreviewsRef = useRef<string[]>([]);
  /** The failed job this composer was opened from, if any. */
  const restoredDraftRef = useRef<PostDraft | null>(null);

  useEffect(() => {
    mediaPreviewsRef.current = mediaFiles.map((media) => media.preview);
  }, [mediaFiles]);

  // Object URLs are only needed while the composer is mounted.
  useEffect(() => () => {
    mediaPreviewsRef.current.forEach((preview) => URL.revokeObjectURL(preview));
  }, []);
  
  // Poll states
  const [showPoll, setShowPoll] = useState(false);
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOptions, setPollOptions] = useState(['', '']);

  // Post type / audience live in compact menus so they take one row instead of two.
  const [openPostMenu, setOpenPostMenu] = useState<'kind' | 'audience' | null>(null);
  const optionsMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent | TouchEvent) => {
      if (emojiPickerRef.current && !emojiPickerRef.current.contains(event.target as Node)) {
        setShowEmojiPicker(false);
      }
      if (optionsMenuRef.current && !optionsMenuRef.current.contains(event.target as Node)) {
        setOpenPostMenu(null);
      }
      // Focus can't be trusted on touch (relatedTarget is often null), so treat a
      // press outside the composer as the only way to make it inactive.
      if (editorRootRef.current && !editorRootRef.current.contains(event.target as Node)) {
        setIsFocused(false);
        setMention(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside, { passive: true });
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, []);

  const onEmojiClick = (emojiData: any) => {
    composerRef.current?.insertText(emojiData.emoji);
  };

  const handleSuggestHashtags = async () => {
    if (!plainContent && !code) return;
    setSuggesting(true);
    const suggested = await suggestHashtags(plainContent, code);
    setHashtags(suggested);
    
    if (code) {
      const detected = await detectLanguage(code);
      setLanguage(detected);
    }
    setSuggesting(false);
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    // Allow selecting the same file again after removing it.
    e.target.value = '';
    if (files.length === 0) return;

    const videos = files.filter((file) => file.type.startsWith('video/'));
    const images = files.filter((file) => file.type.startsWith('image/'));
    const unsupported = files.filter(
      (file) => !file.type.startsWith('video/') && !file.type.startsWith('image/'),
    );
    if (unsupported.length > 0) {
      toast.error('Only images and videos can be attached.');
    }

    const existingImages = mediaFiles.filter((media) => media.type === 'image');
    const batch = validateFeedImageBatch(
      images,
      existingImages.length,
      existingImages.reduce((total, media) => total + media.file.size, 0),
    );
    if (batch.errors.length > 0) {
      batch.errors.forEach((message) => toast.error(message));
    }

    const acceptedImages = new Set(batch.accepted);
    const acceptedFiles = files.filter(
      (file) => videos.includes(file) || acceptedImages.has(file),
    );
    const newMedia: LocalMedia[] = acceptedFiles.map((file) => ({
      file,
      preview: URL.createObjectURL(file),
      type: file.type.startsWith('video/') ? 'video' as const : 'image' as const,
    }));
    setMediaFiles((prev) => [...prev, ...newMedia]);

    // Dimensions are checked after the preview appears; the server validates the bytes too.
    for (const media of newMedia.filter((item) => item.type === 'image')) {
      try {
        const { width, height } = await readImageDimensions(media.file);
        const dimensionError = validateFeedImageDimensions(width, height);
        if (dimensionError) {
          toast.error(dimensionError);
          setMediaFiles((prev) => prev.filter((item) => item.preview !== media.preview));
          URL.revokeObjectURL(media.preview);
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'That image could not be read.');
        setMediaFiles((prev) => prev.filter((item) => item.preview !== media.preview));
        URL.revokeObjectURL(media.preview);
      }
    }
  };

  const removeMedia = (index: number) => {
    setMediaFiles((prev) => {
      const removed = prev[index];
      if (removed) URL.revokeObjectURL(removed.preview);
      return prev.filter((_, i) => i !== index);
    });
  };

  const addPollOption = () => {
    if (pollOptions.length < 5) {
      setPollOptions([...pollOptions, '']);
    }
  };

  const updatePollOption = (index: number, value: string) => {
    const newOptions = [...pollOptions];
    newOptions[index] = value;
    setPollOptions(newOptions);
  };

  const removePollOption = (index: number) => {
    if (pollOptions.length > 2) {
      setPollOptions(pollOptions.filter((_, i) => i !== index));
    }
  };

  const handleSubmit = () => {
    if (!auth.currentUser || (!content.trim() && mediaFiles.length === 0 && !pollQuestion)) return;
    if (!requireVerifiedEmail('publish a post')) return;
    if (charCount > charLimit) {
      toast.error(`Posts can be up to ${charLimit} characters.`);
      return;
    }

    const source = restoredDraftRef.current;
    // A draft reopened from another surface keeps its original target.
    const targetCommunityId = source?.communityId ?? communityId;
    const targetChannelId = source?.channelId ?? channelId;
    const targetQuotedPostId = quotedPostId ?? source?.quotedPostId ?? null;
    const poll = showPoll && pollQuestion.trim() && pollOptions.every((option) => option.trim())
      ? { question: pollQuestion.trim(), options: [...pollOptions] }
      : null;

    // The queue gets its own preview URLs; the composer's copies are released below.
    const queueMedia: DraftMedia[] = mediaFiles.map((media) => ({
      id: crypto.randomUUID(),
      file: media.file,
      preview: URL.createObjectURL(media.file),
      type: media.type,
    }));

    const draft: PostDraft = {
      // Reusing the id on an edited draft makes retries idempotent.
      postId: source?.postId ?? crypto.randomUUID(),
      content,
      plainContent,
      code,
      language,
      hashtags: [...hashtags],
      project,
      kind: targetCommunityId ? 'post' : (canChooseKind ? kind : 'post'),
      visibility,
      poll,
      media: queueMedia,
      quotedPostId: targetQuotedPostId,
      quotedPost: quotedPost ?? source?.quotedPost ?? null,
      taggedUsers: [...taggedUsers],
      communityId: targetCommunityId,
      channelId: targetChannelId,
      uploads: source?.uploads,
    };

    enqueue(draft);

    // Reset immediately: uploading and publishing continue in the background.
    mediaFiles.forEach((media) => URL.revokeObjectURL(media.preview));
    setContent('');
    setPlainContent('');
    setCharCount(0);
    setCode('');
    setHashtags([]);
    setShowCode(false);
    setMediaFiles([]);
    setShowPoll(false);
    setPollQuestion('');
    setPollOptions(['', '']);
    setKind('post');
    setProject('');
    setOpenPostMenu(null);
    setTaggedUsers([]);
    setMention(null);
    setAiDraftResetToken((token) => token + 1);
    restoredDraftRef.current = null;
    if (onPostCreated) onPostCreated();
  };

  const dirty = !!content.trim() || !!code.trim() || mediaFiles.length > 0 || !!pollQuestion.trim() || !!project.trim();
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty]);

  const [channels, setChannels] = useState<any[]>([]);
  /** The @user or #channel mention currently being typed, if any. */
  const [mention, setMention] = useState<{ type: 'user' | 'channel'; query: string } | null>(null);
  const [people, setPeople] = useState<PersonResult[]>([]);
  const [searchingPeople, setSearchingPeople] = useState(false);
  /** People picked from the tag menu, used to notify them after posting. */
  const [taggedUsers, setTaggedUsers] = useState<PersonResult[]>([]);

  // A draft reopened after a failed post. Its post id and upload cache live on the draft,
  // so submitting again updates the same document instead of creating a duplicate.
  useEffect(() => {
    if (!initialDraft) return;
    restoredDraftRef.current = initialDraft;

    setContent(initialDraft.content);
    setPlainContent(initialDraft.plainContent);
    setCharCount(initialDraft.plainContent.length);
    setCode(initialDraft.code);
    setLanguage(initialDraft.language);
    setShowCode(!!initialDraft.code);
    setHashtags(initialDraft.hashtags);
    setProject(initialDraft.project);
    setKind(initialDraft.kind);
    setVisibility(initialDraft.visibility);
    setShowPoll(!!initialDraft.poll);
    setPollQuestion(initialDraft.poll?.question ?? '');
    setPollOptions(initialDraft.poll?.options?.length ? initialDraft.poll.options : ['', '']);
    setTaggedUsers(initialDraft.taggedUsers ?? []);
    setOpenPostMenu(null);
    setMention(null);

    setMediaFiles((previous) => {
      previous.forEach((media) => URL.revokeObjectURL(media.preview));
      return initialDraft.media.map((media) => ({
        file: media.file,
        preview: URL.createObjectURL(media.file),
        type: media.type,
      }));
    });
  }, [initialDraft]);

  useEffect(() => {
    if (!communityId) return;
    const q = query(collection(db, 'communities', communityId, 'channels'), orderBy('order', 'asc'));
    const unsub = onSnapshot(q, (snap) => {
      setChannels(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return () => unsub();
  }, [communityId]);

  const filteredChannels = useMemo(() => {
    const filter = (mention?.type === 'channel' ? mention.query : '').toLowerCase();
    return channels
      .filter(c => c.name.toLowerCase().includes(filter))
      .slice(0, 5);
  }, [channels, mention]);

  // Look people up only while an @mention is being typed, and only once there is
  // enough of a name to search on.
  useEffect(() => {
    if (mention?.type !== 'user' || mention.query.length < 1) {
      setPeople([]);
      setSearchingPeople(false);
      return;
    }
    let active = true;
    setSearchingPeople(true);
    const timer = setTimeout(async () => {
      try {
        const results = await searchPeople(mention.query, 5, 1);
        if (active) setPeople(results.filter(p => p.id !== auth.currentUser?.uid));
      } catch {
        if (active) setPeople([]);
      } finally {
        if (active) setSearchingPeople(false);
      }
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [mention?.type, mention?.query]);

  const detectMention = (beforeCursor: string) => {
    const match = beforeCursor.match(/(^|[\s(])([@#])([\w.-]*)$/);
    if (!match) {
      setMention(null);
      return;
    }
    const type = match[2] === '@' ? 'user' : 'channel';
    // Channels only exist inside communities; the main feed only tags people.
    if (type === 'channel' && !communityId) {
      setMention(null);
      return;
    }
    setMention({ type, query: match[3] });
  };

  const insertMention = (insertedText: string, person?: PersonResult) => {
    composerRef.current?.insertMention(insertedText);
    if (person) {
      setTaggedUsers(prev => (prev.some(p => p.id === person.id) ? prev : [...prev, person]));
    }
    setMention(null);
  };

  /** Enter picks the top suggestion; Escape closes the list. */
  const onComposerKeyDown = (event: KeyboardEvent) => {
    if (!mention) return false;
    if (event.key === 'Escape') {
      setMention(null);
      return true;
    }
    if (event.key === 'Enter') {
      if (mention.type === 'channel' && filteredChannels.length > 0) {
        insertMention(`#${filteredChannels[0].name}`);
        return true;
      }
      if (mention.type === 'user' && people.length > 0) {
        insertMention(`@${people[0].username}`, people[0]);
        return true;
      }
    }
    return false;
  };

  return (
    <div 
      ref={editorRootRef}
      className={`relative transition-colors ${variant === 'dialog' ? 'px-4 pt-2 pb-3' : `px-5 py-4 border-b border-black/10 dark:border-white/10 ${isFocused ? 'bg-black/[0.02] dark:bg-white/[0.02]' : ''}`} ${showEmojiPicker ? 'z-50' : 'z-10'}`}
      onFocus={() => setIsFocused(true)}
    >
      <PostQueueStrip />
      <div className="flex gap-3">
        <div className="w-10 h-10 rounded-full overflow-hidden flex-shrink-0 bg-black/5 dark:bg-white/10">
          <img 
            src={(currentUserProfile?.profileImage && currentUserProfile.profileImage.trim() !== '') ? currentUserProfile.profileImage : (auth.currentUser?.photoURL && auth.currentUser.photoURL.trim() !== '') ? auth.currentUser.photoURL : `https://api.dicebear.com/7.x/avataaars/svg?seed=${auth.currentUser?.uid}`} 
            alt="Avatar" 
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
        </div>
        <div className="flex-1 min-w-0 space-y-3">
          <div className="relative">
            <AnimatePresence>
              {mention && (mention.type === 'channel' ? filteredChannels.length > 0 : people.length > 0 || searchingPeople) && (
                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 10 }}
                  className="absolute bottom-full left-0 mb-2 w-72 max-w-[calc(100vw-2rem)] bg-background border border-black/10 dark:border-white/10 rounded-lg shadow-none z-50 overflow-hidden backdrop-blur-xl"
                >
                  <div className="flex items-center gap-1.5 p-2 border-b border-black/5 dark:border-white/5 bg-black/5 dark:bg-white/5">
                    {mention.type === 'channel'
                      ? <Hash size={12} className="text-primary" />
                      : <AtSign size={12} className="text-primary" />}
                    <p className="text-xs font-medium text-black/50 dark:text-white/50 px-1">
                      {mention.type === 'channel' ? 'Mention a channel' : 'Tag a person'}
                    </p>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setMention(null)}
                      aria-label="Close suggestions"
                      title="Close suggestions"
                      className="ml-auto p-1 rounded-full text-black/40 dark:text-white/40 hover:bg-black/10 dark:hover:bg-white/10 hover:text-black dark:hover:text-white transition-colors"
                    >
                      <X size={12} />
                    </button>
                  </div>
                  <div className="max-h-56 overflow-y-auto p-1">
                    {mention.type === 'channel' ? (
                      filteredChannels.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => insertMention(`#${c.name}`)}
                          className="w-full flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-primary/10 text-left transition-all group"
                        >
                          <Hash size={14} className="text-primary shrink-0" />
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-black dark:text-white group-hover:text-primary transition-colors truncate">
                              #{c.name}
                            </p>
                            {c.description && <p className="text-[10px] text-black/40 dark:text-white/40 truncate">{c.description}</p>}
                          </div>
                        </button>
                      ))
                    ) : searchingPeople && people.length === 0 ? (
                      <div className="flex items-center justify-center gap-2 px-3 py-4 text-xs text-black/40 dark:text-white/40">
                        <Loader2 size={14} className="animate-spin" /> Searching people…
                      </div>
                    ) : (
                      people.map((person) => (
                        <button
                          key={person.id}
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => insertMention(`@${person.username}`, person)}
                          disabled={!person.username}
                          className="w-full flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-primary/10 text-left transition-all disabled:opacity-40"
                        >
                          <Avatar src={person.photo} seed={person.id} size={28} />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center text-sm font-medium text-black dark:text-white truncate">
                              {person.displayName}
                              <VerifiedBadge verified={person.verified} />
                            </span>
                            {person.username && (
                              <span className="block text-[11px] text-black/40 dark:text-white/40 truncate">@{person.username}</span>
                            )}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
            <RichComposer
              ref={composerRef}
              value={content}
              onChange={(markdown, text) => {
                setContent(markdown);
                setPlainContent(text);
              }}
              onCountChange={setCharCount}
              onCaretText={detectMention}
              onKeyDown={onComposerKeyDown}
              placeholder={activeKind.placeholder}
              limit={charLimit}
              autoFocus={autoFocus}
              className="pt-1"
              editorClassName="min-h-[72px] text-[17px] leading-relaxed text-black dark:text-white"
            />

            {/* Quoted Post Preview */}
            {quotedPostId && (
              <div className="mt-4 mb-4 relative">
                {loadingQuoted ? (
                  <div className="h-32 bg-black/5 dark:bg-white/5 rounded-2xl animate-pulse border border-black/10 dark:border-white/10" />
                ) : quotedPost ? (
                  <div className="group relative">
                    <button
                      onClick={onCancelQuote}
                      aria-label="Remove quoted post"
                      className="absolute -top-2 -right-2 w-6 h-6 bg-red-500 text-white rounded-full flex items-center justify-center hover:scale-110 active:scale-95 transition-transform shadow-lg z-10"
                    >
                      <X size={14} />
                    </button>
                    <QuotedPost post={quotedPost} />
                  </div>
                ) : (
                  <p className="text-xs italic text-black/30">Original post not found or deleted.</p>
                )}
              </div>
            )}
          </div>

          {aiDraftEnabled && (
            <AiDraftBar
              uid={auth.currentUser?.uid ?? null}
              isPremium={aiDraftUnlimited}
              kind={activeKind.id}
              currentText={content}
              applyText={applyAiDraftText}
              getSnapshot={getAiDraftSnapshot}
              restoreSnapshot={restoreAiDraftSnapshot}
              onKindChange={(nextKind) => {
                if (canChooseKind) setKind(nextKind);
              }}
              resetToken={aiDraftResetToken}
            />
          )}

          {/* Media Previews */}
          {mediaFiles.length > 0 && (
            <div className="grid grid-cols-2 gap-2">
              {mediaFiles.map((media, i) => (
                <div key={i} className="relative rounded-lg overflow-hidden aspect-video bg-black/40 border border-black/10 dark:border-white/10">
                  {media.type === 'image' ? (
                    <img src={media.preview} alt="Preview" className="w-full h-full object-cover" />
                  ) : (
                    <video src={media.preview} className="w-full h-full object-cover" />
                  )}
                  <button 
                    onClick={() => removeMedia(i)}
                    aria-label="Remove attachment"
                    className="absolute top-2 right-2 p-1 bg-black/60 rounded-lg border border-white/20 text-white hover:bg-black"
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Poll Editor */}
          <AnimatePresence>
            {showPoll && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 10 }}
                className="bg-black/5 dark:bg-black/20 border border-black/10 dark:border-white/10 rounded-lg p-4 space-y-4"
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold">Poll</span>
                  <button onClick={() => setShowPoll(false)} className="text-black/30 dark:text-white/30 hover:text-black dark:hover:text-white">
                    <X size={16} />
                  </button>
                </div>
                <input 
                  type="text"
                  value={pollQuestion}
                  onChange={(e) => setPollQuestion(e.target.value)}
                  placeholder="Ask a question..."
                  className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-lg px-3 py-2 text-sm outline-none focus:border-primary text-black dark:text-white"
                />
                <div className="space-y-2">
                  {pollOptions.map((opt, i) => (
                    <div key={i} className="flex gap-2">
                      <input 
                        type="text"
                        value={opt}
                        onChange={(e) => updatePollOption(i, e.target.value)}
                        placeholder={`Option ${i + 1}`}
                        className="flex-1 bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-lg px-3 py-2 text-sm outline-none focus:border-primary text-black dark:text-white"
                      />
                      {pollOptions.length > 2 && (
                        <button onClick={() => removePollOption(i)} className="text-black/20 dark:text-white/20 hover:text-red-400">
                          <X size={16} />
                        </button>
                      )}
                    </div>
                  ))}
                  {pollOptions.length < 5 && (
                    <button 
                      onClick={addPollOption}
                      className="text-sm text-primary font-medium flex items-center gap-1 hover:underline"
                    >
                      <Plus size={14} /> Add Option
                    </button>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <AnimatePresence>
            {showCode && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                className="space-y-2"
              >
                <div className="flex items-center justify-between bg-black/40 px-4 py-2 rounded-lg border-x border-t border-white/10">
                  <select 
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="bg-transparent text-xs text-white/50 outline-none"
                  >
                    <option value="javascript">JavaScript</option>
                    <option value="typescript">TypeScript</option>
                    <option value="python">Python</option>
                    <option value="html">HTML</option>
                    <option value="css">CSS</option>
                    <option value="json">JSON</option>
                  </select>
                  <button onClick={() => setShowCode(false)} className="text-white/30 hover:text-white">
                    <X size={14} />
                  </button>
                </div>
                <textarea
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="Paste your code here..."
                  className="w-full bg-black/40 border border-white/10 rounded-lg p-4 font-mono text-sm text-primary outline-none min-h-[200px]"
                />
              </motion.div>
            )}
          </AnimatePresence>

          {hashtags.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {hashtags.map((tag, i) => (
                <span key={i} className="text-[13px] text-primary font-medium bg-primary/10 px-2.5 py-0.5 rounded-full">
                  {tag}
                </span>
              ))}
            </div>
          )}

          {(isFocused || dirty) && (canChooseKind || !communityId) && (
            <div ref={optionsMenuRef} className="relative flex flex-wrap items-center gap-2">
              {canChooseKind && (
                <div className="relative">
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setOpenPostMenu(openPostMenu === 'kind' ? null : 'kind')}
                    aria-haspopup="menu"
                    aria-expanded={openPostMenu === 'kind'}
                    className="flex items-center gap-1.5 rounded-full border border-black/10 px-2.5 py-1.5 text-[12px] font-semibold text-black/65 transition-colors hover:border-primary/40 hover:text-primary dark:border-white/10 dark:text-white/65 dark:hover:text-primary"
                  >
                    <activeKind.icon size={13} />
                    {activeKind.label}
                    <ChevronDown size={12} className={`transition-transform ${openPostMenu === 'kind' ? 'rotate-180' : ''}`} />
                  </button>
                  <AnimatePresence>
                    {openPostMenu === 'kind' && (
                      <motion.div
                        initial={{ opacity: 0, y: 4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: 4 }}
                        role="menu"
                        aria-label="Post type"
                        className="absolute bottom-full left-0 z-50 mb-1 w-60 overflow-hidden rounded-xl border border-black/10 bg-background shadow-xl dark:border-white/10"
                      >
                        {KINDS.map(option => {
                          const Icon = option.icon;
                          return (
                            <button
                              key={option.id}
                              type="button"
                              role="menuitemradio"
                              aria-checked={kind === option.id}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => { setKind(option.id); setOpenPostMenu(null); }}
                              className={`flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm transition-colors ${
                                kind === option.id ? 'bg-primary/10 text-primary' : 'hover:bg-black/5 dark:hover:bg-white/5'
                              }`}
                            >
                              <Icon size={15} className="shrink-0" />
                              <span className="min-w-0 flex-1 truncate font-medium">{option.label}</span>
                              {kind === option.id && <Check size={14} className="shrink-0" />}
                            </button>
                          );
                        })}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              )}
              {!communityId && (
                <div className="relative">
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setOpenPostMenu(openPostMenu === 'audience' ? null : 'audience')}
                    aria-haspopup="menu"
                    aria-expanded={openPostMenu === 'audience'}
                    title={activeAudience.hint}
                    className="flex items-center gap-1.5 rounded-full border border-black/10 px-2.5 py-1.5 text-[12px] font-semibold text-black/65 transition-colors hover:border-primary/40 hover:text-primary dark:border-white/10 dark:text-white/65 dark:hover:text-primary"
                  >
                    <activeAudience.icon size={13} />
                    {activeAudience.label}
                    <ChevronDown size={12} className={`transition-transform ${openPostMenu === 'audience' ? 'rotate-180' : ''}`} />
                  </button>
                  <AnimatePresence>
                    {openPostMenu === 'audience' && (
                      <motion.div
                        initial={{ opacity: 0, y: 4 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: 4 }}
                        role="menu"
                        aria-label="Post audience"
                        className="absolute bottom-full left-0 z-50 mb-1 w-60 overflow-hidden rounded-xl border border-black/10 bg-background shadow-xl dark:border-white/10"
                      >
                        {AUDIENCES.map(option => {
                          const Icon = option.icon;
                          return (
                            <button
                              key={option.value}
                              type="button"
                              role="menuitemradio"
                              aria-checked={visibility === option.value}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => { setVisibility(option.value); setOpenPostMenu(null); }}
                              className={`flex w-full items-start gap-2 px-3 py-2.5 text-left text-sm transition-colors ${
                                visibility === option.value ? 'bg-primary/10 text-primary' : 'hover:bg-black/5 dark:hover:bg-white/5'
                              }`}
                            >
                              <Icon size={15} className="mt-0.5 shrink-0" />
                              <span className="min-w-0 flex-1">
                                <span className="block font-medium">{option.label}</span>
                                <span className="block text-[11px] text-black/45 dark:text-white/45">{option.hint}</span>
                              </span>
                              {visibility === option.value && <Check size={14} className="mt-0.5 shrink-0" />}
                            </button>
                          );
                        })}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              )}
              {canChooseKind && kind === 'shiplog' && (
                <input
                  value={project}
                  onChange={e => setProject(e.target.value)}
                  maxLength={80}
                  placeholder="What are you working on? (optional)"
                  className="w-full rounded-lg border border-black/10 bg-black/5 px-3 py-2 text-sm outline-none focus:border-primary dark:border-white/10 dark:bg-white/5"
                />
              )}
            </div>
          )}

          <div className="flex items-center justify-between pt-3 border-t border-black/5 dark:border-white/5">
            <div className="flex items-center gap-1">
              <button
                onClick={() => setShowCode(!showCode)}
                className={`p-2 rounded-full transition-colors ${showCode ? 'bg-primary/10 text-primary' : 'hover:bg-primary/10 text-black/50 dark:text-white/50 hover:text-primary'}`}
                title="Add Code Snippet"
              >
                <Code size={18} />
              </button>
              <button
                onClick={() => fileInputRef.current?.click()}
                className="p-2 rounded-full hover:bg-primary/10 text-black/50 dark:text-white/50 hover:text-primary transition-colors"
                title="Add Media"
              >
                <ImageIcon size={18} />
              </button>
              <button
                onClick={() => setShowPoll(!showPoll)}
                className={`p-2 rounded-full transition-colors ${showPoll ? 'bg-primary/10 text-primary' : 'hover:bg-primary/10 text-black/50 dark:text-white/50 hover:text-primary'}`}
                title="Add Poll"
              >
                <BarChart2 size={18} />
              </button>
              <button
                onClick={() => setShowEmojiPicker(!showEmojiPicker)}
                className={`p-2 rounded-full transition-colors ${showEmojiPicker ? 'bg-primary/10 text-primary' : 'hover:bg-primary/10 text-black/50 dark:text-white/50 hover:text-primary'}`}
                title="Add Emoji"
              >
                <Smile size={18} />
              </button>
              {showEmojiPicker && (
                <div ref={emojiPickerRef} className="absolute top-full left-0 mt-2 z-[100] origin-top-left scale-75 shadow-none border border-black/10 dark:border-white/10">
                  <EmojiPicker
                    theme={document.documentElement.classList.contains('light') ? Theme.LIGHT : Theme.DARK}
                    onEmojiClick={onEmojiClick}
                    width={320}
                    height={400}
                    skinTonesDisabled
                    previewConfig={{ showPreview: false }}
                  />
                </div>
              )}
              <button
                onClick={handleSuggestHashtags}
                disabled={suggesting || (!content && !code)}
                className="p-2 rounded-full hover:bg-primary/10 text-black/50 dark:text-white/50 hover:text-primary transition-colors disabled:opacity-30"
                title="Suggest Hashtags"
              >
                <Sparkles size={18} className={suggesting ? 'animate-pulse text-primary' : ''} />
              </button>
              <input
                type="file"
                ref={fileInputRef}
                onChange={handleFileSelect}
                multiple
                accept="image/jpeg,image/png,image/gif,image/webp,video/*"
                className="hidden"
              />
            </div>
            <div className="flex items-center gap-3">
              {(isFocused || charCount > 0) && (
                <span
                  title={`${Math.max(0, charLimit - charCount)} characters left`}
                  className={`text-[11px] font-medium tabular-nums ${
                    charCount >= charLimit
                      ? 'text-red-500'
                      : charCount >= charLimit * 0.9
                        ? 'text-amber-500'
                        : 'text-black/40 dark:text-white/40'
                  }`}
                >
                  {charCount}/{charLimit}
                </span>
              )}
              <button
                onClick={handleSubmit}
                disabled={!content.trim() && mediaFiles.length === 0 && !pollQuestion}
                className="px-5 py-2 bg-primary hover:bg-primary/90 text-white rounded-full font-semibold text-sm flex items-center gap-2 disabled:opacity-40 transition-colors"
              >
                {kind === 'shiplog' && canChooseKind ? 'Share' : kind === 'feedback' && canChooseKind ? 'Ask' : 'Post'} <Send size={14} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
