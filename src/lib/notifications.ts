import { db } from '../firebase';
import { collection, addDoc, doc, getDoc, serverTimestamp } from 'firebase/firestore';
import { appCategoryForType, settingsCategoryForType } from './notificationTaxonomy';
import { isPauseActive } from './notificationPreferences';
import { notifyEmailActivity } from './emailClient';

export type NotificationType = 
  | 'like' | 'comment' | 'mention' | 'message' | 'message_request' | 'xp_gift' | 'challenge' | 'channel_mention' 
  | 'purchase' | 'payout' | 'event_invite' | 'event_reminder' | 'system' | 'wallet'
  | 'repost' | 'quote' | 'new_post' | 'community' | 'community_post';

export type NotificationCategory = 'social' | 'community' | 'marketplace' | 'events' | 'earnings' | 'system';

interface CreateNotificationParams {
  recipientId: string;
  senderId?: string;
  senderName?: string;
  senderUsername?: string;
  senderPhoto?: string;
  type: NotificationType;
  category?: NotificationCategory;
  priority?: 'low' | 'normal' | 'high';
  content: string;
  relatedId?: string;
  communityId?: string;
  channelId?: string;
  /** Marks a live-session invite so it opens the in-app room modal. */
  liveInvite?: boolean;
}

export async function createNotification({
  recipientId,
  senderId,
  senderName,
  senderUsername,
  senderPhoto,
  type,
  category,
  priority = 'normal',
  content,
  relatedId,
  communityId,
  channelId,
  liveInvite
}: CreateNotificationParams) {
  if (!recipientId) return;

  // Never notify someone about their own action. This also stops accidental
  // self-targeted XP, like and follow events from inflating the bell.
  if (senderId && senderId === recipientId) return;

  const finalCategory: NotificationCategory = category || appCategoryForType(type);
  const settingsCategory = settingsCategoryForType(type);

  // Respect the recipient's notification matrix before writing anything. This is
  // best-effort in the client; the rules remain the security boundary.
  // System notices are account-critical and always land in-app.
  let allowInApp = true;
  try {
    if (type !== 'system') {
      const recipient = await getDoc(doc(db, 'users', recipientId)).catch(() => null);
      const preferences = recipient?.data()?.settings?.notifications;
      allowInApp = preferences?.matrix?.[settingsCategory]?.inApp !== false;
      // "Pause everything" is a temporary break from all non-security activity.
      if (isPauseActive(preferences?.pauseUntil)) return;
    }
  } catch {
    /* never block the action that produced the notification */
  }

  let notificationRefId: string | null = null;
  if (allowInApp) {
    try {
      const notificationRef = await addDoc(collection(db, 'notifications'), {
        recipientId,
        senderId: senderId || 'system',
        senderName: senderName || 'System',
        senderUsername: senderUsername || '',
        senderPhoto: senderPhoto || '',
        type,
        category: finalCategory,
        priority,
        content,
        relatedId: relatedId || '',
        communityId: communityId || '',
        channelId: channelId || '',
        ...(liveInvite ? { liveInvite: true } : {}),
        read: false,
        createdAt: serverTimestamp()
      });
      notificationRefId = notificationRef.id;
    } catch (error) {
      console.error("Error creating notification:", error);
      return;
    }
  }

  // Email is best-effort and preference-checked on the server (its own `email` column), so a
  // member with in-app off but email on still gets the email. The notification id makes the
  // send idempotent across retries. System notices are in-app only.
  if (type !== 'system') {
    notifyEmailActivity({
      eventId: notificationRefId || undefined,
      recipientId,
      type,
      content,
      senderName: senderName || 'System',
      relatedId,
      communityId,
    });
  }
}
