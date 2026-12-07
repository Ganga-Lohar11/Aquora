import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { Request, Response, NextFunction } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { getDb, type UserRow } from '../db/database.ts';

const EPHEMERAL_RUNTIME_SECRET = crypto.randomBytes(32).toString('hex');

function getJwtSecret(): string {
  const envSecret = process.env.JWT_SECRET_KEY?.trim();
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  return EPHEMERAL_RUNTIME_SECRET;
}

export interface AuthPayload {
  userId: number;
  email: string;
}

export interface AuthenticatedRequest extends Request {
  user?: UserRow;
}

export function hashPassword(password: string): string {
  return bcrypt.hashSync(password, 10);
}

export function verifyPassword(password: string, hash: string): boolean {
  return bcrypt.compareSync(password, hash);
}

export function signToken(payload: AuthPayload): string {
  return jwt.sign(payload, getJwtSecret(), { expiresIn: '24h' });
}

export function verifyToken(token: string): AuthPayload {
  const decoded = jwt.verify(token, getJwtSecret());
  if (typeof decoded !== 'object' || decoded === null || typeof decoded.userId !== 'number') {
    throw new Error('Invalid token payload');
  }
  return { userId: decoded.userId, email: String(decoded.email ?? '') };
}

export function sanitizeUser(user: UserRow) {
  return {
    id: user.id,
    email: user.email,
    full_name: user.full_name,
    organization: user.organization,
    role: user.role,
    moderate_threshold_pct: user.moderate_threshold_pct,
    high_threshold_pct: user.high_threshold_pct,
    critical_threshold_pct: user.critical_threshold_pct,
    default_horizon: user.default_horizon,
    min_essential_pct: user.min_essential_pct,
    drift_alert_pct: user.drift_alert_pct,
    created_at: user.created_at,
  };
}

export function requireAuth(dbOverride?: DatabaseSync) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const token = authHeader.slice(7).trim();
    try {
      const payload = verifyToken(token);
      const db = dbOverride ?? getDb();
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.userId) as UserRow | undefined;
      if (!user) {
        res.status(401).json({ error: 'User account not found' });
        return;
      }
      req.user = user;
      next();
    } catch {
      res.status(401).json({ error: 'Invalid or expired session token' });
    }
  };
}
