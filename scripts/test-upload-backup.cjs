const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const ts = require('typescript');

(async () => {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'pf-upload-backup-test-'));
  const backup = path.join(scratch, 'uploads-backup');
  const uploads = path.join(scratch, 'public_html', 'uploads');
  const saved = { ...process.env };
  try {
    process.env.STORAGE_PROVIDER = 'hostinger';
    process.env.HOSTINGER_UPLOAD_DIR = uploads;
    process.env.HOSTINGER_UPLOAD_BACKUP_DIR = backup;
    delete process.env.HOSTINGER_FTP_HOST;
    const module = { exports: {} };
    const code = ts.transpileModule(readFileSync('src/infrastructure/storage/upload-backup.ts', 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    vm.runInNewContext(code, { module, exports: module.exports, require, process, console, Buffer });
    const { backupUpload, restoreUploadBackup } = module.exports;
    await backupUpload('products/123.png', Buffer.from('original'));
    await restoreUploadBackup();
    assert.equal(await fs.readFile(path.join(uploads, 'products/123.png'), 'utf8'), 'original');
    await fs.writeFile(path.join(uploads, 'products/123.png'), 'existing-live');
    await restoreUploadBackup();
    assert.equal(await fs.readFile(path.join(uploads, 'products/123.png'), 'utf8'), 'existing-live');
    await fs.mkdir(path.join(uploads, 'brands'), { recursive: true });
    await fs.writeFile(path.join(uploads, 'brands/logo.png'), 'brand');
    await restoreUploadBackup();
    assert.equal(await fs.readFile(path.join(backup, 'brands/logo.png'), 'utf8'), 'brand');
    await fs.unlink(path.join(uploads, 'products/123.png'));
    await restoreUploadBackup();
    assert.equal(await fs.readFile(path.join(uploads, 'products/123.png'), 'utf8'), 'original');
    await assert.rejects(backupUpload('../escaped.png', Buffer.from('bad')));
    process.env.HOSTINGER_UPLOAD_BACKUP_DIR = path.join(uploads, 'backup');
    await assert.rejects(backupUpload('test.png', Buffer.from('bad')));
    console.log('OK: respaldo, restauración, conservación de existentes y validación de rutas.');
  } finally {
    for (const key of ['STORAGE_PROVIDER', 'HOSTINGER_UPLOAD_DIR', 'HOSTINGER_UPLOAD_BACKUP_DIR', 'HOSTINGER_FTP_HOST']) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
    if (path.dirname(scratch) === path.resolve(os.tmpdir()) && path.basename(scratch).startsWith('pf-upload-backup-test-')) await fs.rm(scratch, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
