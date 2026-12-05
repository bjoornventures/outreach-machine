// CLI wrapper around lib/backup.ts, which the hourly cron also calls through maybeBackup().
//
//   npx tsx scripts/backup-db.mts              back up now, upload to Drive
//   npx tsx scripts/backup-db.mts --local      write the file, skip the upload
//   npx tsx scripts/backup-db.mts --keep 60    retention in days (default 30)

const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { runBackup } = await import("../lib/backup");

const i = process.argv.indexOf("--keep");
const r = await runBackup({
  localOnly: process.argv.includes("--local"),
  keepDays: i >= 0 ? Number(process.argv[i + 1]) : undefined,
});

console.log(`${r.tables} tables, ${r.rows.toLocaleString()} rows → ${r.name} (${(r.bytes / 1e6).toFixed(2)} MB gzipped)`);
if (r.localPath) console.log(`Left at ${r.localPath} (not uploaded).`);
else console.log(`Uploaded → https://drive.google.com/file/d/${r.driveFileId}/view   ${r.pruned} old backup(s) pruned.`);
