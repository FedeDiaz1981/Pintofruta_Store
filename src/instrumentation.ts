export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { restoreUploadBackup } = await import("@/infrastructure/storage/upload-backup");
    await restoreUploadBackup();
  }
}
