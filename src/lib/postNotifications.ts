/**
 * Helpers for post notifications.
 *
 * Followers get new-post notifications by default. Someone who follows the
 * author can mute them with the bell toggle; the mute is recorded as a
 * `subscribers/{uid}` document with `muted: true`, which also clears the
 * default-on follower notification. People who do not follow an author can
 * still subscribe explicitly with a normal (non-muted) subscriber document.
 */

export type PostNotificationPref = { enabled?: unknown } | null | undefined;

/** Whether the viewer currently has post notifications on for an author. */
export function isPostNotificationsOn(pref: PostNotificationPref, follows: boolean): boolean {
  const enabled = pref?.enabled;
  if (enabled === false) return false;
  if (enabled === true) return true;
  return follows;
}

export interface PostNotificationAudience {
  authorId: string;
  followerIds: string[];
  subscribers: Array<{ id: string; muted?: boolean }>;
}

/**
 * Everyone who should receive a new-post notification: all followers, plus
 * explicit subscribers, minus anyone who muted the author and the author.
 */
export function resolvePostNotificationRecipients({
  authorId,
  followerIds,
  subscribers,
}: PostNotificationAudience): string[] {
  const muted = new Set(subscribers.filter(s => s.muted === true).map(s => s.id));
  const recipients = new Set<string>();
  for (const id of followerIds) {
    if (id && id !== authorId) recipients.add(id);
  }
  for (const subscriber of subscribers) {
    if (subscriber.muted !== true && subscriber.id && subscriber.id !== authorId) {
      recipients.add(subscriber.id);
    }
  }
  for (const id of muted) recipients.delete(id);
  return [...recipients];
}
