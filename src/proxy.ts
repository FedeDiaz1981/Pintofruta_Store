import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { enabled, hasMaintenanceAdminSession, maintenanceAdminPath } from "@/lib/maintenance";

const maintenanceEnabled = ["1", "true", "on", "yes"].includes(
  (process.env.MAINTENANCE_MODE ?? "").trim().toLowerCase(),
);

const maintenanceHtml = `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Pintofruta | Sitio en mantenimiento</title>
    <style>
      :root { color-scheme: light; font-family: Arial, Helvetica, sans-serif; }
      * { box-sizing: border-box; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f5ecdc; color: #70472d; }
      main { width: min(92vw, 680px); padding: 56px 32px; text-align: center; border: 1px solid #e2c9a9; border-radius: 28px; background: #fffaf2; box-shadow: 0 24px 70px rgba(83, 54, 33, .16); }
      .brand { margin: 0 0 26px; color: #b57648; font-size: clamp(2.4rem, 8vw, 4.8rem); font-weight: 800; letter-spacing: -0.08em; }
      h1 { margin: 0; font-size: clamp(1.8rem, 5vw, 3rem); }
      p { margin: 18px auto 0; max-width: 480px; color: #97765c; font-size: 1.05rem; line-height: 1.65; }
      .dot { width: 12px; height: 12px; margin: 30px auto 0; border-radius: 999px; background: #b57648; box-shadow: 22px 0 #dfc39d, -22px 0 #dfc39d; }
    </style>
  </head>
  <body>
    <main>
      <div class="brand">pintofruta</div>
      <h1>Sitio en mantenimiento</h1>
      <p>Estamos realizando tareas de actualización. Volvé a visitarnos en unos minutos.</p>
      <div class="dot" aria-hidden="true"></div>
    </main>
  </body>
</html>`;

export function proxy(request: NextRequest) {
  if (!maintenanceEnabled) {
    if (request.nextUrl.pathname === "/maintenance-admin") return new Response(null, { status: 404 });
    return;
  }

  if (enabled(process.env.MAINTENANCE_ADMIN_ENABLED)) {
    const path = request.nextUrl.pathname;
    const privatePath = maintenanceAdminPath();
    if (path === privatePath || path === `${privatePath}/`) {
      const destination = request.nextUrl.clone();
      destination.pathname = "/maintenance-admin";
      const response = NextResponse.rewrite(destination);
      response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    // Login needs its JS/CSS before a session exists.
    if (path.startsWith("/_next/static/") || path === "/_next/webpack-hmr") return NextResponse.next();
    const isAdmin = hasMaintenanceAdminSession(request.cookies.get("pintofruta_session")?.value);
    if (isAdmin && (path.startsWith("/api/admin/") || path === "/auth" ||
      path.startsWith("/uploads/") || path.startsWith("/assets/") || path === "/_next/image" || path === "/icon.png")) {
      return NextResponse.next();
    }
    // Existing admin components submit server actions to /admin.
    if (isAdmin && path === "/admin" && request.method === "POST" && request.headers.has("next-action")) return NextResponse.next();
  }

  return new Response(maintenanceHtml, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "Retry-After": "3600",
    },
  });
}

export const config = {
  matcher: ["/:path*"],
};
