/**
 * Cursor-based pagination helpers for Firestore.
 *
 * Replaces unbounded `getDocs(collection(...))` calls that read entire
 * collections. Each helper returns `{ items, cursor }` where `cursor` is the
 * last document snapshot (or `null` when exhausted) suitable for
 * `startAfter(cursor)` on the next page.
 *
 * Usage:
 *   import { paginateQuery, paginateWithFilters } from './firestorePagination';
 *
 *   const { items, cursor } = await paginateQuery(
 *     'communities:list',
 *     collection(db, 'communities'),
 *     [orderBy('memberCount', 'desc')],
 *     20,
 *     cursor,   // { snap: QueryDocumentSnapshot } | undefined | null
 *   );
 */

import {
  collection,
  getDocs,
  limit as fbLimit,
  orderBy,
  query,
  startAfter,
  type QueryConstraint,
  type QueryDocumentSnapshot,
  where,
} from 'firebase/firestore';
import { db } from '../firebase';
import { firestoreRead } from './firestoreMonitor';

export type Cursor = { snap: QueryDocumentSnapshot } | undefined | null;

/** Execute a single paginated Firestore query with an optional orderBy. */
export async function paginateQuery(
  feature: string,
  collectionPath: string,
  constraints: QueryConstraint[],
  pageSize: number,
  cursor: Cursor,
): Promise<{ items: any[]; cursor: Cursor }> {
  const qConstraints: QueryConstraint[] = [...constraints, fbLimit(pageSize)];
  if (cursor?.snap) qConstraints.push(startAfter(cursor.snap));

  const snap = await firestoreRead(feature, () => getDocs(query(collection(db, collectionPath), ...qConstraints)));

  const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const nextCursor: Cursor = snap.docs.length === pageSize ? { snap: snap.docs[snap.docs.length - 1] } : null;
  return { items, cursor: nextCursor };
}

/** Execute a paginated query with `where` equality filters plus ordering. */
export async function paginateWithFilters(
  feature: string,
  collectionPath: string,
  filters: Array<{ field: string; op: '==' | 'array-contains' | 'in'; value: unknown }>,
  pageSize: number,
  cursor: Cursor,
  orderField = 'createdAt',
  orderDirection: 'desc' | 'asc' = 'desc',
): Promise<{ items: any[]; cursor: Cursor }> {
  const whereConstraints: QueryConstraint[] = filters.map((f) => where(f.field, f.op, f.value));
  const allConstraints = [
    ...whereConstraints,
    orderBy(orderField, orderDirection),
    fbLimit(pageSize),
  ];
  if (cursor?.snap) allConstraints.push(startAfter(cursor.snap));

  const snap = await firestoreRead(feature, () => getDocs(query(collection(db, collectionPath), ...allConstraints)));

  const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const nextCursor: Cursor = snap.docs.length === pageSize ? { snap: snap.docs[snap.docs.length - 1] } : null;
  return { items, cursor: nextCursor };
}

/** Execute a paginated query over a subcollection (e.g. users/{uid}/following). */
export async function paginateSubcollection(
  feature: string,
  parentPath: string,
  parentId: string,
  subcollection: string,
  pageSize: number,
  cursor: Cursor,
): Promise<{ items: any[]; cursor: Cursor }> {
  return paginateQuery(
    feature,
    `${parentPath}/${parentId}/${subcollection}`,
    [],
    pageSize,
    cursor,
  );
}
