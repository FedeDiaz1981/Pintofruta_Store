import { constants } from "node:fs";
import { copyFile, mkdir, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";

function backupRoot() {
  const configured = process.env.HOSTINGER_UPLOAD_BACKUP_DIR?.trim();
  if (!configured) return null;
  if (!isAbsolute(configured)) throw new Error("HOSTINGER_UPLOAD_BACKUP_DIR debe ser una ruta absoluta.");
  const root = resolve(configured);
  if (root.split(/[\\/]+/).some(part => part.toLowerCase() === "public_html")) {
    throw new Error("El respaldo de uploads debe estar fuera de public_html.");
  }
  const fromProject = relative(process.cwd(), root);
  if (!fromProject || (!fromProject.startsWith(`..${sep}`) && fromProject !== ".." && !isAbsolute(fromProject))) {
    throw new Error("El respaldo debe estar fuera de la carpeta del proyecto desplegado.");
  }
  return root;
}

export async function backupUpload(storagePath: string, buffer: Buffer) {
  const root = backupRoot();
  if (!root) return;
  const target = resolve(root, storagePath);
  const child = relative(root, target);
  if (!child || child === ".." || child.startsWith(`..${sep}`) || isAbsolute(child)) throw new Error("Ruta de respaldo inválida.");
  await mkdir(dirname(target), { recursive: true });
  const temporary = `${target}.${randomUUID()}.partial`;
  try {
    await writeFile(temporary, buffer, { flag: "wx" });
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

// Copy only missing files: neither restoration nor initial seeding overwrites files.
async function copyMissing(source: string, destination: string): Promise<number> {
  let entries;
  try { entries = await readdir(source, { withFileTypes: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  await mkdir(destination, { recursive: true });
  let copied = 0;
  for (const entry of entries) {
    if (entry.isSymbolicLink() || entry.name.endsWith(".partial")) continue;
    const from = join(source, entry.name), to = join(destination, entry.name);
    if (entry.isDirectory()) copied += await copyMissing(from, to);
    else if (entry.isFile()) {
      try { await copyFile(from, to, constants.COPYFILE_EXCL); copied++; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }
  }
  return copied;
}

export async function restoreUploadBackup() {
  const backup = backupRoot();
  if (!backup || process.env.STORAGE_PROVIDER?.trim().toLowerCase() !== "hostinger") return;
  const configured = process.env.HOSTINGER_UPLOAD_DIR?.trim();
  if (!configured || !isAbsolute(configured)) throw new Error("El respaldo automático requiere HOSTINGER_UPLOAD_DIR absoluto.");
  if (process.env.HOSTINGER_FTP_HOST) throw new Error("La restauración automática requiere acceso directo al disco de Hostinger; desactivá FTP en el servidor.");
  const uploads = resolve(configured);
  // Do not allow either directory to contain the other.
  for (const [parent, child] of [[backup, uploads], [uploads, backup]]) {
    const path = relative(parent, child);
    if (!path || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path))) throw new Error("Uploads y respaldo deben ser carpetas independientes.");
  }
  const saved = await copyMissing(uploads, backup);
  const restored = await copyMissing(backup, uploads);
  console.info("[uploads-backup] Respaldo y restauración completados", { saved, restored });
}
