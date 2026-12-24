import { useEffect, useMemo, useState } from 'react';
import {
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType, isAuthError, isFirestoreQuotaError } from '../firebase';
import { isDirectMessageType } from '../lib/notificationTaxonomy';
import { getUserProfile } from '../lib/firestoreCache';
import { firestoreRead } from '../lib/firestoreMonitor';

/**
 * Live counters and circles shown in both the desktop sidebar and mobile nav.
 * Kept in one place so the two navigations never disagree.
 *
 * Optimizations:
 * - useEffect depends on `user.uid` (string) instead of the `user` object
 *   reference, preventing re-subscription on every parent render.
 * - Community profiles are fetched through the shared profile cache
 *   (getUserProfile) instead of N separate getDoc calls.
 * - Conversations and channel-stats listeners remain real-time because
 *   unread counts genuinely need live updates, but each is cleaned up on
 *   unmount and quota exhaustion degrades gracefully (empty state rather
 *   than crashing the shell).
 */
export function useKithNavData(user: any) {
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [totalUnreadDMs, setTotalUnreadDMs] = useState(0);
  const [joinedCommunities, setJoinedCommunities] = useState<any[]>([]);
  const [communityUnreads, setCommunityUnreads] = useState<Record<string, number>>({});
  const [communityMentions, setCommunityMentions] = useState<Record<string, number>>({});
  const [channelUnreads, setChannelUnreads] = useState<Record<string, number>>({});
  const [degraded, setDegraded] = useState(false);

  const uid = user?.uid ?? null;

  useEffect(() => {
    if (!uid) {
      setUnreadNotifications(0);
      setTotalUnreadDMs(0);
      setJoinedCommunities([]);
      setCommunityUnreads({});
      setCommunityMentions({});
      setChannelUnreads({});
      setDegraded(false);
      return;
    }

    setDegraded(false);

    // Circles the user belongs to. collectionGroup scan is cheap when the
    // members subcollection is small; results are cached via getUserProfile
    // so communities are not re-fetched per card elsewhere.
    const qMembers = query(collectionGroup(db, 'members'), where('userId', '==', uid));
    const unsubscribeMembers = onSnapshot(
      qMembers,
      async (snapshot) => {
        try {
          const communityIds = snapshot.docs.map((d) => d.ref.parent.parent!.id);

          // Fetch community docs through the deduplicated profile cache so a
          // community shown in the sidebar and in a card shares one read.
          const communitiesData = await Promise.all(
            communityIds.map(async (id) => {
              const data = await firestoreRead(`nav:community:${id}`, () => getUserProfile(id));
              return data ? { id, ...data } : null;
            }),
          );

          setJoinedCommunities(communitiesData.filter((c) => c !== null));
        } catch (error) {
          if (isFirestoreQuotaError(error)) {
            setDegraded(true);
            setJoinedCommunities([]);
          } else {
            handleFirestoreError(error, OperationType.LIST, 'members');
          }
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, 'members');
      },
    );

    // Unread notifications and message activity per circle.
    const qNotifs = query(
      collection(db, 'notifications'),
      where('recipientId', '==', uid),
      where('read', '==', false),
    );
    const unsubscribeNotifs = onSnapshot(
      qNotifs,
      (notifSnap) => {
        let bellCount = 0;
        const unreads: Record<string, number> = {};
        const mentions: Record<string, number> = {};
        notifSnap.docs.forEach((d) => {
          const data = d.data();
          if (!isDirectMessageType(data.type, data.content, data.channelId)) bellCount += 1;

          const communityId = data.communityId
            || (data.relatedId && (
              data.channelId
              || ['channel_mention', 'community', 'community_post'].includes(data.type)
            ) ? data.relatedId : null);
          if (communityId) {
            unreads[communityId] = (unreads[communityId] || 0) + 1;
            if (data.type === 'channel_mention') {
              mentions[communityId] = (mentions[communityId] || 0) + 1;
            }
          }
        });
        setUnreadNotifications(bellCount);
        setCommunityUnreads(unreads);
        setCommunityMentions(mentions);
      },
      (error) => {
        if (isFirestoreQuotaError(error)) {
          setDegraded(true);
          setUnreadNotifications(0);
          setCommunityUnreads({});
          setCommunityMentions({});
        } else {
          handleFirestoreError(error, OperationType.LIST, 'notifications');
        }
      },
    );

    // Direct messages, including pending requests.
    const qConvs = query(
      collection(db, 'conversations'),
      where('participants', 'array-contains', uid),
    );
    const unsubscribeConvs = onSnapshot(
      qConvs,
      (snapshot) => {
        let dmCount = 0;
        let requestCount = 0;
        snapshot.docs.forEach((d) => {
          const data = d.data();
          const incomingRequest = data.status === 'pending' && data.requestedBy !== uid;
          const hidden = data.status === 'declined' && data.requestedBy !== uid;
          if (incomingRequest) requestCount += 1;
          else if (!hidden && !data.mutedBy?.includes(uid))
            dmCount += data.unreadCount?.[uid] || 0;
        });
        setTotalUnreadDMs(dmCount + requestCount);
      },
      (error) => {
        if (isFirestoreQuotaError(error)) {
          setDegraded(true);
          setTotalUnreadDMs(0);
        } else {
          handleFirestoreError(error, OperationType.LIST, 'conversations');
        }
      },
    );

    return () => {
      unsubscribeMembers();
      unsubscribeNotifs();
      unsubscribeConvs();
    };
  }, [uid]);

  // Unread chat per circle. Derived from per-channel counters. Kept as real-time
  // listeners because unread badges must stay accurate, but cleaned up on unmount.
  const communityIdsKey = useMemo(
    () => joinedCommunities.map((community) => String(community.id)).sort().join(','),
    [joinedCommunities],
  );

  useEffect(() => {
    if (!uid || joinedCommunities.length === 0 || degraded) {
      setChannelUnreads({});
      return;
    }

    type CommunityUnreadState = { channels: Record<string, number>; stats: Record<string, number> };
    const state = new Map<string, CommunityUnreadState>();
    const unsubscribes: Array<() => void> = [];

    const publish = () => {
      const next: Record<string, number> = {};
      state.forEach((entry, communityId) => {
        let total = 0;
        for (const [channelId, count] of Object.entries(entry.channels)) {
          total += Math.max(0, count - (entry.stats[channelId] || 0));
        }
        next[communityId] = total;
      });
      setChannelUnreads(next);
    };

    joinedCommunities.forEach((community) => {
      const communityId = String(community.id);
      state.set(communityId, { channels: {}, stats: {} });

      unsubscribes.push(
        onSnapshot(
          collection(db, 'communities', communityId, 'channels'),
          (snapshot) => {
            const channels: Record<string, number> = {};
            snapshot.docs.forEach((d) => {
              channels[d.id] = Number(d.data().messageCount || 0);
            });
            state.get(communityId)!.channels = channels;
            publish();
          },
          (error) => {
            console.warn(`Unread channels unavailable for ${communityId}:`, error);
          },
        ),
      );

      unsubscribes.push(
        onSnapshot(
          collection(db, 'communities', communityId, 'members', uid, 'channelStats'),
          (snapshot) => {
            const stats: Record<string, number> = {};
            snapshot.docs.forEach((d) => {
              stats[d.id] = Number(d.data().lastReadCount || 0);
            });
            state.get(communityId)!.stats = stats;
            publish();
          },
          (error) => {
            console.warn(`Channel stats unavailable for ${communityId}:`, error);
          },
        ),
      );
    });

    return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
  }, [uid, communityIdsKey, degraded]);

  // Mentions already arrive as notifications and as unread channel messages.
  const combinedCommunityUnreads = useMemo(() => {
    const merged: Record<string, number> = { ...communityUnreads };
    for (const [communityId, count] of Object.entries(channelUnreads)) {
      merged[communityId] = Math.max(merged[communityId] || 0, count);
    }
    return merged;
  }, [communityUnreads, channelUnreads]);

  return {
    unreadNotifications,
    totalUnreadDMs,
    joinedCommunities,
    communityUnreads: combinedCommunityUnreads,
    communityMentions,
    degraded,
  };
}
