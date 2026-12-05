#!/usr/bin/env python3
"""
offload_clips.py — finished Dream 100 clips leave the Mac for the ADAM BJOORN drive (Adam, 4 Nov 2026).

Usage:
  python3 offload_clips.py [--dry-run] [--settle MINUTES]

launchd (com.outreach.clipoffload, on every mount + every 10 minutes) runs a COPY at
~/Library/Application Support/outreach-cron/offload_clips.py, because macOS blocks background jobs from
reading ~/Documents. Re-copy it there after editing this file. The job starts it through node, like the hub
worker: python started by launchd on its own gets "Operation not permitted" on the drive.

Rules it follows:
  - Clips are always cut on the internal disk. USB reads crash things and the drive's cable drops out.
  - A file leaves the Mac only after its copy on the drive was read back uncached and matched. A drop stops
    the round; the next round picks up where it left off, so the drive can come and go.
  - The final mp4 of a job moves last: an mp4 still on the Mac means that job isn't done moving.
  - Moves <job>/*.mp4 *.mov *.wav and everything in <job>/src except source.json, to FOOTAGE/PROJECTS/Retention/<job>/.
    Plan, spec, state, check/ and sfx/ stay. A recut of a moved job downloads its moment again and transcribes
    it again: src/ holds nothing stale, because seg.words.json and track.json belong to the old download's timeline.
  - The clip the hub shows and sends lives in Supabase, so the mp4 on the Mac isn't needed once it's uploaded.
  - 3 Dec 2026: with the drive unplugged since 25 Nov, 88 finished jobs (27 GB) filled the Mac to 3.5 GB free and the
    worker (person-jobs.ts, under 6 GB) stopped making gifts for new people. When the drive is not mounted, the same
    files go to Google Drive instead (rclone remote gdrive:, the folder the drive backup mirrors the drive into, so
    both land in one place): a file leaves the Mac only after Drive's md5 matches the local md5.
  - 5 Dec 2026: the machine browser's HTTP cache had grown to 1.2 GB and the Mac sat at 3.9 GB free, so no gift
    could start. Every round, when the Mac is under 7 GB free, that cache (and its compiled-script cache) is
    deleted: it is only a cache, the logins live elsewhere in the profile, and the browser rebuilds it.
"""
import argparse
import fcntl
import hashlib
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

HOME = Path.home()
DRIVE = Path("/Volumes/ADAM BJOORN")
DEST = DRIVE / "FOOTAGE/PROJECTS/Retention"
GDEST = "gdrive:98 - BACKUP/ADAM BJOORN drive/FOOTAGE/PROJECTS/Retention"
RCLONE = next((p for p in ("/opt/homebrew/bin/rclone", "/usr/local/bin/rclone") if os.path.exists(p)), "rclone")
JOBS = HOME / "Movies/Retention"
LOCK = HOME / "Library/Caches/outreach-clip-offload.lock"
MB_PART = HOME / "Library/Application Support/outreach/machine-browser/data/Partitions/machine"
TRIM_UNDER_GB = 7
FAT32_MAX = 4 * 1024 ** 3 - 1
CHUNK = 1 << 20


def uncached(fd):
    fcntl.fcntl(fd, fcntl.F_NOCACHE, 1)   # no page cache on 8 GB of RAM, and a read-back must come from the disk
    return fd


def digest(p: Path):
    h = hashlib.blake2b()
    fd = uncached(os.open(p, os.O_RDONLY))
    try:
        while b := os.read(fd, CHUNK):
            h.update(b)
    finally:
        os.close(fd)
    return h.hexdigest()


def on_drive():
    return os.path.ismount(DRIVE) and DEST.is_dir()


def md5(p: Path):
    h = hashlib.md5()
    fd = uncached(os.open(p, os.O_RDONLY))
    try:
        while b := os.read(fd, CHUNK):
            h.update(b)
    finally:
        os.close(fd)
    return h.hexdigest()


def gdrive_md5(remote: str):
    r = subprocess.run([RCLONE, "lsjson", "--hash", "--hash-type", "md5", remote], capture_output=True, text=True, timeout=300)
    if r.returncode:
        return None
    import json
    items = json.loads(r.stdout or "[]")
    return (items[0].get("Hashes") or {}).get("md5") if len(items) == 1 else None


def move_gdrive(f: Path, rel: str):
    """Copy to Google Drive, check Drive's md5 against the Mac's, and only then remove the Mac's copy."""
    want = md5(f)
    remote = f"{GDEST}/{rel}"
    if gdrive_md5(remote) != want:
        r = subprocess.run([RCLONE, "copyto", str(f), remote, "--retries", "2", "--drive-chunk-size", "64M"], capture_output=True, text=True, timeout=3600)
        if r.returncode:
            raise OSError(f"rclone copyto failed: {r.stderr.strip()[-300:]}")
        if gdrive_md5(remote) != want:
            raise OSError(f"Drive md5 differs: {rel}")
    f.unlink()


def copy(f: Path, to: Path):
    part = to.with_name(to.name + ".part")
    r, w = uncached(os.open(f, os.O_RDONLY)), uncached(os.open(part, os.O_WRONLY | os.O_CREAT | os.O_TRUNC))
    try:
        while b := os.read(r, CHUNK):
            os.write(w, b)
        os.fsync(w)
    finally:
        os.close(r)
        os.close(w)
    os.replace(part, to)


def cutting():
    """The jobs a clip engine is working on right now."""
    ps = subprocess.run(["ps", "-axo", "command="], capture_output=True, text=True).stdout
    return set(re.findall(r"--job (\S+)", ps))


def heavy(job: Path):
    files = [f for f in job.iterdir() if f.is_file() and f.suffix in (".mp4", ".mov", ".wav")]
    src = job / "src"
    if src.is_dir():
        files += [f for f in src.iterdir() if f.is_file() and f.name != "source.json"]
    final = job / f"{job.name}.mp4"
    return sorted(files, key=lambda f: f == final)


def ready(job: Path, settle_s):
    if not (job / f"{job.name}.mp4").exists() or str(job) in cutting():
        return False
    newest = max(os.lstat(os.path.join(d, f)).st_mtime for d, _, fs in os.walk(job) for f in fs)
    return time.time() - newest >= settle_s


def move(f: Path, to: Path):
    want = digest(f)
    size = f.stat().st_size
    if not (to.exists() and to.stat().st_size == size and digest(to) == want):
        if shutil.disk_usage(DRIVE).free < size + 1e9:
            raise OSError("the drive is full")
        to.parent.mkdir(parents=True, exist_ok=True)
        copy(f, to)
        if digest(to) != want:
            raise OSError(f"read-back differs: {to}")
    if not on_drive():
        raise OSError("the drive went away")
    f.unlink()


def trim_browser_cache(stamp):
    free = shutil.disk_usage("/System/Volumes/Data").free / 1e9
    if free >= TRIM_UNDER_GB:
        return
    for d in (MB_PART / "Cache/Cache_Data", MB_PART / "Code Cache/js"):
        if d.is_dir():
            size = sum(f.stat().st_size for f in d.rglob("*") if f.is_file())
            if size > 200e6:
                shutil.rmtree(d, ignore_errors=True)
                print(f"{stamp()} Mac at {free:.1f} GB free: cleared the machine browser's {d.name} ({size / 1e9:.2f} GB)", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--settle", type=int, default=60, help="minutes a job must sit untouched before it moves")
    ap.add_argument("--gdrive", action="store_true", help="send to Google Drive even if the drive is mounted")
    a = ap.parse_args()
    to_gdrive = a.gdrive or not on_drive()
    lock = open(LOCK, "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return   # a round is still running
    os.nice(10)
    stamp = lambda: time.strftime("%d %b %H:%M")
    jobs = files = moved = 0
    trim_browser_cache(stamp)
    try:
        for job in sorted(JOBS.glob("D100_*")):
            if not job.is_dir() or not ready(job, a.settle * 60):
                continue
            todo = heavy(job)
            too_big = [] if to_gdrive else [f for f in todo if f.stat().st_size > FAT32_MAX]
            if too_big:
                print(f"{stamp()} {job.name}: over the 4 GB FAT32 cap, left on the Mac: {[f.name for f in too_big]}", flush=True)
                continue
            if a.dry_run:
                jobs, files, moved = jobs + 1, files + len(todo), moved + sum(f.stat().st_size for f in todo)
                continue
            for f in todo:
                if str(job) in cutting():
                    print(f"{stamp()} {job.name}: a recut started, stopped moving it", flush=True)
                    break
                size = f.stat().st_size
                if to_gdrive:
                    move_gdrive(f, f"{job.name}/{f.relative_to(job)}")
                else:
                    move(f, DEST / job.name / f.relative_to(job))
                files, moved = files + 1, moved + size
            else:
                jobs += 1
    except (OSError, subprocess.TimeoutExpired) as e:
        print(f"{stamp()} stopped, the next round picks up: {e}", flush=True)
    if files:
        free = shutil.disk_usage("/System/Volumes/Data").free / 1e9
        print(f"{stamp()} {'would move' if a.dry_run else 'moved'} {files} files{' to Google Drive' if to_gdrive else ''}, {moved / 1e9:.2f} GB, {jobs} clips done; {free:.1f} GB free on the Mac", flush=True)


if __name__ == "__main__":
    sys.exit(main())
