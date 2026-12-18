import type { PrismaClient } from "@prisma/client";
import type { AuthUser } from "@/types/auth";
import { getSessionToken } from "./session";

export const SESSION_AUTH_TTL_MS = 5_000;
const MAX_SESSION_ENTRIES = 1000;
const MAX_PERMISSION_ENTRIES = 2000;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface Identity {
  permissions: string[];
  roles: string[];
}

interface AuthCacheGlobals {
  sessions: Map<number, CacheEntry<AuthUser | null>>;
  permissions: Map<number, CacheEntry<Identity>>;
  sessionInflight: Map<number, Promise<AuthUser | null>>;
  permissionInflight: Map<number, Promise<Identity>>;
}

const G = globalThis as unknown as { __authCache?: AuthCacheGlobals };

function authCache(): AuthCacheGlobals {
  if (!G.__authCache) {
    G.__authCache = {
      sessions: new Map(),
      permissions: new Map(),
      sessionInflight: new Map(),
      permissionInflight: new Map(),
    };
  }
  return G.__authCache;
}

function pruneCache<K, T>(entries: Map<K, CacheEntry<T>>, maxEntries: number): void {
  const now = Date.now();
  for (const [key, entry] of entries) {
    if (entry.expiresAt <= now) entries.delete(key);
  }
  while (entries.size > maxEntries) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

function cloneUser(user: AuthUser | null): AuthUser | null {
  if (!user) return null;
  return { ...user, permissions: [...user.permissions], roles: [...user.roles] };
}

/** Clear all cached identities after role/user administration changes. */
export function invalidateAuthCache(): void {
  const cache = authCache();
  cache.sessions.clear();
  cache.permissions.clear();
  cache.sessionInflight.clear();
  cache.permissionInflight.clear();
}

/** Invalidate by user, independent of which session(s) they used. */
export function invalidateAuthUser(userId: number): void {
  const cache = authCache();
  cache.permissions.delete(userId);
  cache.permissionInflight.delete(userId);
  for (const [sessionId, entry] of cache.sessions) {
    if (entry.value?.id === userId) cache.sessions.delete(sessionId);
  }
}

/** Delete a session cookie's cache entry. The DB row is already removed. */
export function invalidateAuthSession(_token: string): void {
  // No raw tokens are retained in the auth cache. getCachedCurrentUser checks
  // the session row before using its cached value, so deletion is authoritative.
}

/**
 * Resolve a session with a short-lived cache. Session ids (not cookie tokens)
 * are the cache keys, so invalidation by user is deterministic. Permission
 * arrays are cloned on every read and callers cannot mutate cached values.
 */
export async function getCachedCurrentUser(prisma: PrismaClient): Promise<AuthUser | null> {
  const token = await getSessionToken();
  if (!token) return null;
  const session = await prisma.session.findUnique({
    where: { token },
    select: { id: true, userId: true },
  });
  if (!session) return null;
  return getCachedUserBySessionId(prisma, session.id, session.userId);
}

/** Testable auth core: session id is already known, no cookie lookup needed. */
export async function getCachedUserBySessionId(
  prisma: PrismaClient,
  sessionId: number,
  expectedUserId?: number,
): Promise<AuthUser | null> {
  const cache = authCache();
  const cached = cache.sessions.get(sessionId);
  if (cached && cached.expiresAt > Date.now()) {
    const user = cloneUser(cached.value);
    if (user && expectedUserId !== undefined && user.id !== expectedUserId) return null;
    return user;
  }
  const pending = cache.sessionInflight.get(sessionId);
  if (pending) return cloneUser(await pending);

  const promise = (async (): Promise<AuthUser | null> => {
    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      include: { user: true },
    });
    if (!session || session.expiresAt <= new Date() || session.user.isActive === false) return null;
    if (expectedUserId !== undefined && session.userId !== expectedUserId) return null;
    const identity = await getCachedUserPermissions(prisma, session.userId);
    return {
      id: session.user.id,
      username: session.user.username,
      displayName: session.user.displayName,
      email: session.user.email,
      createdAt: session.user.createdAt.toISOString(),
      permissions: identity.permissions,
      roles: identity.roles,
    };
  })()
    .then((user) => {
      cache.sessions.set(sessionId, { value: user, expiresAt: Date.now() + SESSION_AUTH_TTL_MS });
      pruneCache(cache.sessions, MAX_SESSION_ENTRIES);
      return user;
    })
    .finally(() => {
      cache.sessionInflight.delete(sessionId);
    });
  cache.sessionInflight.set(sessionId, promise);
  return cloneUser(await promise);
}

async function getCachedUserPermissions(prisma: PrismaClient, userId: number): Promise<Identity> {
  const cache = authCache();
  const cached = cache.permissions.get(userId);
  if (cached && cached.expiresAt > Date.now()) {
    return { permissions: [...cached.value.permissions], roles: [...cached.value.roles] };
  }
  const pending = cache.permissionInflight.get(userId);
  if (pending) return pending;

  const promise = (async (): Promise<Identity> => {
    const userRoles = await prisma.userRole.findMany({
      where: { userId },
      include: {
        role: { include: { permissions: { include: { permission: true } } } },
      },
    });
    const permissions = new Set<string>();
    const roles = new Set<string>();
    for (const userRole of userRoles) {
      roles.add(userRole.role.code);
      for (const rolePermission of userRole.role.permissions) {
        permissions.add(rolePermission.permission.code);
      }
    }
    return { permissions: Array.from(permissions), roles: Array.from(roles) };
  })()
    .then((identity) => {
      cache.permissions.set(userId, { value: identity, expiresAt: Date.now() + SESSION_AUTH_TTL_MS });
      pruneCache(cache.permissions, MAX_PERMISSION_ENTRIES);
      return identity;
    })
    .finally(() => {
      cache.permissionInflight.delete(userId);
    });
  cache.permissionInflight.set(userId, promise);
  return promise;
}
