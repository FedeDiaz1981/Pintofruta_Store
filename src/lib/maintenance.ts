import { createHmac, timingSafeEqual } from "node:crypto";

export function maintenanceAdminPath() {
  const path = (process.env.MAINTENANCE_ADMIN_PATH || "/gestion-pf-8d72c19a").trim();
  return /^\/[a-zA-Z0-9_-]+$/.test(path) && !["/admin", "/api", "/auth", "/maintenance-admin"].includes(path)
    ? path
    : "/gestion-pf-8d72c19a";
}

export function enabled(value: string | undefined) {
  return ["1", "true", "on", "yes"].includes((value || "").trim().toLowerCase());
}

// Only a signed, unexpired administrator session can reach supporting resources.
// Each admin page/action/API also validates the current user against the database.
export function hasMaintenanceAdminSession(cookie: string | undefined) {
  try {
    const secret = process.env.AUTH_SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!secret || !cookie) return false;
    const parts = cookie.split(".");
    if (parts.length !== 2) return false;
    const [payload, signature] = parts;
    const expected = createHmac("sha256", secret).update(payload).digest("base64url");
    if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return false;
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return ["admin", "administrador"].includes(String(session.role).toLowerCase()) &&
      typeof session.expiresAt === "number" && session.expiresAt > Date.now();
  } catch {
    return false;
  }
}
