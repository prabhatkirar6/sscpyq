import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

export const BOOTSTRAPPED_ADMIN_EMAILS = new Set([
  'prabhatkirar1@gmail.com',
  'prabhatkirar6@gmail.com',
  'prabhatkirar12@gmail.com',
]);

export interface AuthenticatedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  isAdmin: boolean;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
}

function loadFirebaseProjectId(): string {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) {
    throw new Error('firebase-applet-config.json not found');
  }
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { projectId?: string };
  if (!raw.projectId || raw.projectId === 'remixed-project-id') {
    throw new Error('Firebase projectId is not configured');
  }
  return raw.projectId;
}

const projectId = loadFirebaseProjectId();
const adminApp = getApps().length ? getApp() : initializeApp({ projectId });
const adminAuth = getAuth(adminApp);

export async function optionalAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    next();
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    next();
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (decoded.email && decoded.email_verified === true) {
      req.user = {
        uid: decoded.uid,
        email: decoded.email,
        emailVerified: true,
        isAdmin: BOOTSTRAPPED_ADMIN_EMAILS.has(decoded.email.toLowerCase()),
      };
    }
  } catch {
    // Allow guest access cleanly when token is expired/invalid
    req.user = undefined;
  }
  next();
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Missing Bearer token.' });
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Empty Bearer token.' });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.email || decoded.email_verified !== true) {
      res.status(403).json({ error: 'Verified Google account email is required.' });
      return;
    }

    req.user = {
      uid: decoded.uid,
      email: decoded.email,
      emailVerified: Boolean(decoded.email_verified),
      isAdmin: BOOTSTRAPPED_ADMIN_EMAILS.has(decoded.email.toLowerCase()),
    };
    next();
  } catch (err) {
    res.status(401).json({
      error: 'Invalid or expired authentication token.',
      details: err instanceof Error ? err.message : String(err),
    });
  }
}

export function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): void {
  if (!req.user?.isAdmin) {
    res.status(403).json({ error: 'Administrator privileges are required for this action.' });
    return;
  }
  next();
}
