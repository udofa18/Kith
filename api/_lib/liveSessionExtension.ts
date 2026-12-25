/**
 * Server-authoritative live-room extensions.
 *
 * Free rooms last one hour. A host or co-host buys +15 minutes at a time for
 * 200 XP; the XP debit, the ledger entry and the new room deadline are written
 * in one Firestore transaction so a double-click or a retry can never grant
 * time without payment or charge twice. Premium hosts extend for free, and
 * their unlimited instant rooms have nothing to extend.
 */
import { firestoreAdmin, uidFromAuthHeader } from './firebaseApp.js';
import {
  ROOM_EXTENSION_MINUTES,
  ROOM_EXTENSION_XP_COST,
  XP_EXTENSION_KIND,
  XP_EXTENSION_LABEL,
  resolveRoomPolicy,
  type RoomPolicy,
} from './liveRoomPolicy.js';

export interface ExtendSessionResult {
  status: number;
  body: Record<string, unknown>;
}

const ID_PATTERN = /^[\w-]{1,128}$/;
const endedBody = { error: 'This session has ended' };

/** A deliberate HTTP failure from inside the transaction. */
class ExtendFailure extends Error {
  readonly status: number;
  readonly body: Record<string, unknown>;

  constructor(status: number, body: Record<string, unknown>) {
    super(typeof body.error === 'string' ? body.error : 'Could not extend this session');
    this.name = 'ExtendFailure';
    this.status = status;
    this.body = body;
  }
}

export async function extendLiveSession(body: any, authorization?: string): Promise<ExtendSessionResult> {
  const uid = await uidFromAuthHeader(authorization);
  if (!uid) return { status: 401, body: { error: 'Sign in required' } };

  const eventId = typeof body?.eventId === 'string' ? body.eventId : '';
  if (!ID_PATTERN.test(eventId)) {
    return { status: 400, body: { error: 'A valid eventId is required' } };
  }

  const db = firestoreAdmin();
  const eventRef = db.collection('events').doc(eventId);
  const sessionRef = db.collection('eventSessions').doc(eventId);
  const callerRef = db.collection('users').doc(uid);

  try {
    return await db.runTransaction(async (transaction): Promise<ExtendSessionResult> => {
      // Every read happens before any write, as Firestore transactions require.
      const eventSnap = await transaction.get(eventRef);
      if (!eventSnap.exists) throw new ExtendFailure(404, { error: 'This room does not exist' });
      const event = eventSnap.data() ?? {};

      const coHosts: string[] = Array.isArray(event.coHostIds) ? event.coHostIds : [];
      if (event.hostId !== uid && !coHosts.includes(uid)) {
        throw new ExtendFailure(403, { error: 'Only the host or a co-host can extend this session' });
      }

      const sessionSnap = await transaction.get(sessionRef);
      const callerSnap = await transaction.get(callerRef);
      const session = sessionSnap.exists ? sessionSnap.data() ?? {} : {};
      const caller = callerSnap.exists ? callerSnap.data() ?? {} : {};

      const hostIsCaller = event.hostId === uid;
      const hostId = typeof event.hostId === 'string' ? event.hostId : '';
      const hostUser = hostIsCaller
        ? caller
        : hostId
          ? (await transaction.get(db.collection('users').doc(hostId))).data() ?? null
          : null;

      const now = Date.now();
      const policy = resolveRoomPolicy(event, session, hostUser, now);
      const balance = typeof caller.xp === 'number' && Number.isFinite(caller.xp) ? caller.xp : 0;

      if (event.status === 'ended' || session.status === 'ended') throw new ExtendFailure(409, endedBody);
      if (policy.deadlineMs !== null && now > policy.deadlineMs) throw new ExtendFailure(409, endedBody);

      // Unlimited rooms (Premium instant sessions) have no deadline to push.
      if (policy.deadlineMs === null) {
        return {
          status: 200,
          body: {
            ok: true,
            eventId,
            unlimited: true,
            chargedXp: 0,
            xpRemaining: balance,
            extensionMinutes: ROOM_EXTENSION_MINUTES,
            extensionCount: policy.extensionCount,
            expiresAt: null,
            roomPolicy: policy,
          },
        };
      }

      const cost = policy.hostPlan === 'free' ? ROOM_EXTENSION_XP_COST : 0;
      if (cost > 0 && balance < cost) {
        return {
          status: 402,
          body: {
            error: `You need ${cost} XP to extend this room`,
            code: 'INSUFFICIENT_XP',
            xpCost: cost,
            xp: balance,
          },
        };
      }

      const nextDeadlineMs = policy.deadlineMs + ROOM_EXTENSION_MINUTES * 60_000;
      const nextIso = new Date(nextDeadlineMs).toISOString();
      const nowIso = new Date(now).toISOString();
      const nextCount = policy.extensionCount + 1;
      const nextXp = balance - cost;

      if (cost > 0) {
        transaction.update(callerRef, { xp: nextXp });
        transaction.set(callerRef.collection('xpEvents').doc(), {
          amount: -cost,
          kind: XP_EXTENSION_KIND,
          label: XP_EXTENSION_LABEL,
          detail: `Extended "${typeof event.title === 'string' && event.title ? event.title : 'live room'}" by ${ROOM_EXTENSION_MINUTES} minutes`,
          relatedId: eventId,
          createdAt: new Date(now),
        });
      }

      transaction.update(eventRef, { expiresAt: nextIso, endDate: nextIso });
      transaction.set(
        sessionRef,
        {
          expiresAt: nextIso,
          extendedAt: nowIso,
          updatedAt: nowIso,
          extensionCount: nextCount,
        },
        { merge: true },
      );

      const roomPolicy: RoomPolicy = resolveRoomPolicy(
        { ...event, expiresAt: nextIso, endDate: nextIso },
        { ...session, extensionCount: nextCount },
        hostUser,
        now,
      );

      return {
        status: 200,
        body: {
          ok: true,
          eventId,
          unlimited: false,
          chargedXp: cost,
          xpRemaining: cost > 0 ? nextXp : balance,
          extensionMinutes: ROOM_EXTENSION_MINUTES,
          extensionCount: nextCount,
          expiresAt: nextIso,
          roomPolicy,
        },
      };
    });
  } catch (error) {
    if (error instanceof ExtendFailure) return { status: error.status, body: error.body };
    console.error('Error extending live session:', error);
    return { status: 500, body: { error: 'Failed to extend the live session' } };
  }
}
