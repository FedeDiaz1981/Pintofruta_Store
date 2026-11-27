import { randomUUID } from "node:crypto";
import { dirname, extname, resolve } from "node:path";
import { posix as posixPath } from "node:path";
import { existsSync } from "node:fs";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { Client as FtpClient } from "basic-ftp";
import { createClient } from "@supabase/supabase-js";
import { backupUpload } from "./upload-backup";

let supabaseClient: ReturnType<typeof createClient> | null = null;

function slugify(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function getSupabaseClient() {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl) {
    throw new Error("SUPABASE_URL no está configurada.");
  }

  if (!supabaseServiceRoleKey) {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY no está configurada.");
  }

  if (!supabaseClient) {
    supabaseClient = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }

  return supabaseClient;
}

async function ensurePublicBucket(bucket: string) {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.storage.getBucket(bucket);

  if (!error && data) {
    if (data.public) {
      return supabase;
    }

    const { error: updateError } = await supabase.storage.updateBucket(bucket, { public: true });
    if (updateError) {
      throw updateError;
    }

    return supabase;
  }

  const { error: createError } = await supabase.storage.createBucket(bucket, {
    public: true,
  });

  if (createError) {
    throw createError;
  }

  return supabase;
}

export type StoredFileResult = {
  bucket: string;
  storagePath: string;
  fileName: string;
  publicUrl: string;
  mimeType: string;
  size: number;
};

function shouldUseHostingerStorage() {
  return (process.env.STORAGE_PROVIDER || "supabase").trim().toLowerCase() === "hostinger";
}

function getHostingerUploadDir() {
  const directory = process.env.HOSTINGER_UPLOAD_DIR?.trim();
  if (directory) return resolve(directory);

  const candidates = [
    resolve(process.cwd(), "../../public_html/uploads"),
    resolve(process.cwd(), "../../../public_html/uploads"),
    resolve(process.cwd(), "public_html/uploads"),
  ];
  const detected = candidates.find((candidate) => existsSync(candidate));
  if (detected) return detected;

  throw new Error("No se encontró public_html/uploads. Configure HOSTINGER_UPLOAD_DIR.");
}

function getHostingerPublicUrl(storagePath: string) {
  const baseUrl = (process.env.HOSTINGER_UPLOAD_PUBLIC_URL || process.env.NEXT_PUBLIC_MEDIA_BASE_URL || "/uploads")
    .trim()
    .replace(/\/$/, "");
  return `${baseUrl}/${storagePath.split("/").map(encodeURIComponent).join("/")}`;
}

async function storeFileOnHostinger(
  storagePath: string,
  mimeType: string,
  buffer: Buffer,
  adminLog?: (stage: string, details?: Record<string, unknown>) => void,
) {
  const ftpHost = process.env.HOSTINGER_FTP_HOST?.trim();
  const ftpUser = process.env.HOSTINGER_FTP_USER?.trim();
  const ftpPassword = process.env.HOSTINGER_FTP_PASSWORD;

  if (ftpHost && ftpUser && ftpPassword) {
    await backupUpload(storagePath, buffer);
    const client = new FtpClient();
    client.ftp.verbose = false;
    try {
      const port = Number(process.env.HOSTINGER_FTP_PORT || 21);
      const secure = (process.env.HOSTINGER_FTP_SECURE || "false").toLowerCase() === "true";
      const remoteRoot = (process.env.HOSTINGER_FTP_REMOTE_DIR || "/public_html/uploads").trim().replace(/\\/g, "/").replace(/\/$/, "");
      const remoteDirectory = posixPath.dirname(storagePath);
      const remoteFileName = posixPath.basename(storagePath);

      await client.access({ host: ftpHost, port, user: ftpUser, password: ftpPassword, secure });
      await client.ensureDir(remoteRoot);
      if (remoteDirectory !== ".") await client.ensureDir(remoteDirectory);
      await client.uploadFrom(Readable.from(buffer), remoteFileName);

      const publicUrl = getHostingerPublicUrl(storagePath);
      adminLog?.("upload:stored-on-hostinger-ftp", { storagePath, publicUrl, mimeType, size: buffer.length });
      return publicUrl;
    } finally {
      client.close();
    }
  }

  const root = getHostingerUploadDir();
  const target = resolve(root, storagePath);
  if (target !== root && !target.startsWith(`${root}/`) && !target.startsWith(`${root}\\`)) {
    throw new Error("La ruta de almacenamiento no es válida.");
  }

  await mkdir(dirname(target), { recursive: true });
  await backupUpload(storagePath, buffer);
  await writeFile(target, buffer, { flag: "w" });
  const publicUrl = getHostingerPublicUrl(storagePath);
  adminLog?.("upload:stored-on-hostinger", { storagePath, publicUrl, mimeType, size: buffer.length });
  return publicUrl;
}

export async function storeFileOnSupabase(
  file: File,
  scope: string,
  fallbackName: string,
  adminLog?: (stage: string, details?: Record<string, unknown>) => void,
  options?: { allowDataUrlFallback?: boolean },
): Promise<StoredFileResult> {
  const bucket = process.env.SUPABASE_STORAGE_BUCKET || "uploads";
  const extension = extname(file.name || "").toLowerCase() || ".png";
  const safeName = slugify(fallbackName || file.name || "imagen");
  const fileName = `${safeName}-${Date.now()}-${randomUUID().slice(0, 8)}${extension}`;
  const storagePath = `${scope}/${fileName}`;
  const buffer = Buffer.from(await file.arrayBuffer());
  const mimeType = file.type || "image/png";

  adminLog?.("upload:start", {
    scope,
    bucket,
    fileName: file.name,
    mimeType,
    size: file.size,
    storagePath,
  });

  if (shouldUseHostingerStorage()) {
    const publicUrl = await storeFileOnHostinger(storagePath, mimeType, buffer, adminLog);
    return { bucket: "uploads", storagePath, fileName, publicUrl, mimeType, size: buffer.length };
  }

  try {
    const supabase = await ensurePublicBucket(bucket);
    const { error: uploadError } = await supabase.storage.from(bucket).upload(storagePath, buffer, {
      contentType: mimeType,
      upsert: true,
    });

    if (uploadError) {
      throw uploadError;
    }

    const { data } = supabase.storage.from(bucket).getPublicUrl(storagePath);
    const publicUrl = data.publicUrl;

    adminLog?.("upload:stored-in-supabase", {
      scope,
      bucket,
      storagePath,
      publicUrl,
      size: buffer.length,
    });

    return {
      bucket,
      storagePath,
      fileName,
      publicUrl,
      mimeType,
      size: buffer.length,
    };
  } catch (error) {
    if (options?.allowDataUrlFallback === false) {
      throw error;
    }

    const dataUrl = `data:${mimeType};base64,${buffer.toString("base64")}`;
    adminLog?.("upload:supabase-failed-data-url-fallback", {
      scope,
      bucket,
      storagePath,
      error: error instanceof Error ? error.message : String(error),
      fallbackLength: dataUrl.length,
    });
    return {
      bucket,
      storagePath,
      fileName,
      publicUrl: dataUrl,
      mimeType,
      size: buffer.length,
    };
  }
}

export async function storeImageOnSupabase(
  file: File,
  scope: string,
  fallbackName: string,
  adminLog?: (stage: string, details?: Record<string, unknown>) => void,
) {
  const result = await storeFileOnSupabase(file, scope, fallbackName, adminLog);
  return result.publicUrl;
}

function getUploadStoragePath(image: string) {
  const value = image.trim();
  const supabaseMatch = value.match(/\/storage\/v1\/object\/public\/uploads\/(.+)$/);
  if (supabaseMatch?.[1]) return decodeURIComponent(supabaseMatch[1].split("?")[0]);

  try {
    const pathname = new URL(value, "http://localhost").pathname;
    const marker = "/uploads/";
    const index = pathname.indexOf(marker);
    if (index >= 0) return decodeURIComponent(pathname.slice(index + marker.length));
  } catch {
    // Se ignora una URL inválida; no se debe borrar una ruta desconocida.
  }

  return null;
}

export async function deleteStoredImage(image: string | null | undefined, adminLog?: (stage: string, details?: Record<string, unknown>) => void) {
  if (!image?.trim()) return;
  const storagePath = getUploadStoragePath(image);
  if (!storagePath || !storagePath.startsWith("products/")) return;

  if (shouldUseHostingerStorage()) {
    const ftpHost = process.env.HOSTINGER_FTP_HOST?.trim();
    const ftpUser = process.env.HOSTINGER_FTP_USER?.trim();
    const ftpPassword = process.env.HOSTINGER_FTP_PASSWORD;

    if (ftpHost && ftpUser && ftpPassword) {
      const client = new FtpClient();
      client.ftp.verbose = false;
      try {
        const port = Number(process.env.HOSTINGER_FTP_PORT || 21);
        const secure = (process.env.HOSTINGER_FTP_SECURE || "false").toLowerCase() === "true";
        const remoteRoot = (process.env.HOSTINGER_FTP_REMOTE_DIR || "/public_html/uploads").trim().replace(/\\/g, "/").replace(/\/$/, "");
        await client.access({ host: ftpHost, port, user: ftpUser, password: ftpPassword, secure });
        await client.ensureDir(remoteRoot);
        await client.remove(storagePath);
        adminLog?.("image:deleted-from-hostinger-ftp", { storagePath });
      } finally {
        client.close();
      }
      return;
    }

    const root = getHostingerUploadDir();
    const target = resolve(root, storagePath);
    if (target !== root && !target.startsWith(`${root}/`) && !target.startsWith(`${root}\\`)) return;
    try {
      await unlink(target);
      adminLog?.("image:deleted-from-hostinger", { storagePath });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
    }
    return;
  }

  const bucket = process.env.SUPABASE_STORAGE_BUCKET || "uploads";
  const { error } = await getSupabaseClient().storage.from(bucket).remove([storagePath]);
  if (error) throw error;
  adminLog?.("image:deleted-from-supabase", { storagePath });
}

export async function downloadStoredFile(bucket: string, storagePath: string) {
  if (shouldUseHostingerStorage() && (bucket || "uploads") === "uploads") {
    const root = getHostingerUploadDir();
    const target = resolve(root, storagePath);
    if (target !== root && !target.startsWith(`${root}/`) && !target.startsWith(`${root}\\`)) {
      throw new Error("La ruta de descarga no es válida.");
    }

    try {
      return await readFile(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
      // Las plantillas antiguas todavía pueden permanecer en Supabase mientras se copian.
    }
  }

  const supabase = getSupabaseClient();
  const { data, error } = await supabase.storage.from(bucket || "uploads").download(storagePath);
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer());
}
