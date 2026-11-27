export function publicAsset(path: string | undefined | null, fallback = "/assets/images/no-image.svg") {
  if (!path) {
    return fallback;
  }

  const configuredMediaBase = (process.env.NEXT_PUBLIC_MEDIA_BASE_URL || "").trim().replace(/\/$/, "");
  // Next Image cannot optimize a relative `/uploads` URL when the files live
  // outside the application directory (for example in Hostinger's
  // `public_html/uploads`). Use the public site origin for that configuration.
  const mediaBaseUrl = configuredMediaBase && configuredMediaBase.startsWith("/")
    ? `${(process.env.NEXT_PUBLIC_SITE_URL || "https://pintofruta.com").replace(/\/$/, "")}${configuredMediaBase}`
    : configuredMediaBase;
  const supabaseStorageMatch = path.match(/\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/);
  if (mediaBaseUrl && supabaseStorageMatch?.[1] === "uploads") {
    return `${mediaBaseUrl}/${supabaseStorageMatch[2]}`;
  }

  // Hostinger stores uploads outside Next's application directory. A relative
  // `/uploads/...` source makes next/image treat it as a local asset and the
  // optimizer answers 400 because it cannot read that external directory.
  // Convert it to the configured public URL so Next can fetch the real file.
  if (mediaBaseUrl && /^\/uploads(?:\/|$)/.test(path)) {
    const relativePath = path.replace(/^\/uploads\/?/, "");
    return relativePath ? `${mediaBaseUrl}/${relativePath}` : mediaBaseUrl;
  }

  if (path.startsWith("data:") || path.startsWith("http://") || path.startsWith("https://")) {
    return path;
  }

  return path.startsWith("/") ? path : `/${path}`;
}

export function formatCurrency(value: number | null | undefined) {
  if (value == null || Number.isNaN(value)) {
    return "Sin calcular";
  }

  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: "ARS",
    maximumFractionDigits: 0,
  }).format(value);
}

export function normalizeText(value: string | null | undefined) {
  return (value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

export function isNewArrival({
  createdAt,
  updatedAt,
  days = 7,
}: {
  createdAt?: string | null;
  updatedAt?: string | null;
  days?: number;
}) {
  if (!createdAt) {
    return false;
  }

  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) {
    return false;
  }

  if (updatedAt) {
    const updated = new Date(updatedAt);
    if (!Number.isNaN(updated.getTime()) && updated.getTime() - created.getTime() > 60_000) {
      return false;
    }
  }

  const ageMs = Date.now() - created.getTime();
  return ageMs <= days * 24 * 60 * 60 * 1000;
}
