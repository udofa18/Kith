import { useEffect, useRef, useState } from 'react';
import { collection, onSnapshot, orderBy, query } from 'firebase/firestore';
import { auth, db } from '../firebase';

/**
 * Counts new live-chat messages from other people while the chat is off screen.
 *
 * The first snapshot only establishes a baseline, so opening a room with
 * existing history never turns old messages into an unread backlog.
 */
export function useLiveChatUnread(eventId: string | undefined, seen: boolean) {
  const [unread, setUnread] = useState(0);
  const seenRef = useRef(seen);
  seenRef.current = seen;
  const knownIdsRef = useRef(new Set<string>());
  const baselineRef = useRef(false);

  useEffect(() => {
    setUnread(0);
    knownIdsRef.current = new Set();
    baselineRef.current = false;
  }, [eventId]);

  // Opening (or returning to) the chat marks everything currently known as read.
  useEffect(() => {
    if (seen) setUnread(0);
  }, [seen, eventId]);

  useEffect(() => {
    if (!eventId) return;

    const chatQuery = query(
      collection(db, 'eventSessions', eventId, 'messages'),
      orderBy('createdAt', 'asc'),
    );

    return onSnapshot(
      chatQuery,
      (snapshot) => {
        const docs = snapshot.docs;
        const firstSnapshot = !baselineRef.current;
        baselineRef.current = true;

        if (!firstSnapshot && !seenRef.current) {
          const myUid = auth.currentUser?.uid;
          let fresh = 0;
          for (const docSnap of docs) {
            if (knownIdsRef.current.has(docSnap.id)) continue;
            const data = docSnap.data() as { userId?: string };
            if (!myUid || data.userId !== myUid) fresh += 1;
          }
          if (fresh > 0) setUnread(previous => previous + fresh);
        } else if (!firstSnapshot && seenRef.current) {
          setUnread(0);
        }

        for (const docSnap of docs) knownIdsRef.current.add(docSnap.id);
      },
      () => undefined,
    );
  }, [eventId]);

  return unread;
}
