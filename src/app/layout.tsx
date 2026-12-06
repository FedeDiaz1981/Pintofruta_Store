import type { Metadata } from "next";
import { connection } from "next/server";
import { getActiveSiteBanners, getDynamicHeaderMenus } from "@/application/catalog";
import { ViewerProvider } from "@/components/auth/viewer-provider";
import { AuthModal } from "@/components/auth/auth-modal";
import { CartProvider } from "@/components/cart/cart-context";
import { FloatingCartButton } from "@/components/cart/floating-cart-button";
import { CartPanel } from "@/components/cart/cart-panel";
import { MobileSiteChrome } from "@/components/site/mobile-site-chrome";
import { SiteBannerStrip } from "@/components/site/site-banner-strip";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";
import { getCurrentViewer } from "@/infrastructure/auth/pintofruta-auth";
import { enabled } from "@/lib/maintenance";
import "./globals.css";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

export const metadata: Metadata = {
  title: "Pintofruta",
  description: "Conectamos marcas, productos y personas.",
  icons: {
    icon: [{ url: "/icon.png", type: "image/png" }],
    shortcut: "/icon.png",
    apple: "/icon.png",
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  await connection();
  if (enabled(process.env.MAINTENANCE_MODE)) {
    const viewer = await getCurrentViewer();
    return (
      <html lang="es" data-theme="caramellatte">
        <body className="min-h-screen bg-[#f5ecdc] text-base-content">
          <ViewerProvider initialViewer={viewer}>
            <CartProvider><main className="p-4 lg:p-8">{children}</main></CartProvider>
          </ViewerProvider>
        </body>
      </html>
    );
  }
  const banners = await getActiveSiteBanners();
  const menus = await getDynamicHeaderMenus();
  const viewer = await getCurrentViewer();

  return (
    <html lang="es" data-theme="caramellatte" className="h-full antialiased">
      <body className="min-h-screen overflow-x-hidden text-base-content">
        <ViewerProvider initialViewer={viewer}>
          <CartProvider>
            <div className="relative flex h-dvh flex-col overflow-hidden lg:h-auto lg:min-h-screen lg:overflow-visible">
              <div className="hidden lg:block">
                <SiteBannerStrip banners={banners} />
              </div>
              <SiteHeader menus={menus} />
              <MobileSiteChrome menus={menus} />
              <AuthModal toggleId="site-login-toggle" />
              <div id="pf-header-sentinel" aria-hidden="true" className="h-px w-full" />
              <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain pt-[88px] pb-[72px] lg:overflow-visible lg:pt-0 lg:pb-0">
                {children}
              </main>
              <SiteFooter />
              <FloatingCartButton />
              <CartPanel />
            </div>
          </CartProvider>
        </ViewerProvider>
      </body>
    </html>
  );
}
