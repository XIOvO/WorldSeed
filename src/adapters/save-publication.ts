import { execFile } from "node:child_process";
import { linkSync, lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const journals = ["-journal", "-wal", "-shm"];
const exists = (file: string) => !!lstatSync(file, { throwIfNoEntry: false });

export function requireFreePath(file: string, conflict: string) {
  if (exists(file) || journals.some(suffix => exists(file + suffix))) throw Error(conflict);
}

// Windows File.Move(source, destination) refuses to replace an existing file.
// Both callers stage directly below the destination directory, on the same volume.
// The command is constant. Paths are literal data, including quotes and shell characters.
async function moveOnWindows(source: string, destination: string) {
  const root = process.env.SystemRoot;
  if (!root || dirname(dirname(source)) !== dirname(destination)) throw Error("save_upgrade_staging_invalid");
  const exe = join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await run(exe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
    "$ErrorActionPreference='Stop'; $dest=$env:WORLDSEED_NEW_DB; " +
    "foreach ($suffix in '-journal','-wal','-shm') { if (Test-Path -LiteralPath ($dest+$suffix)) { exit 2 } }; " +
    "[System.IO.File]::Move($env:WORLDSEED_STAGED_DB, $dest)"], {
    windowsHide: true, env: { ...process.env, WORLDSEED_STAGED_DB: source, WORLDSEED_NEW_DB: destination },
  });
}

/** Only publish a closed, verified, self-contained SQLite file. Never use a replacing rename. */
export async function publishSave(source: string, destination: string, conflict: string) {
  if (journals.some(suffix => exists(source + suffix))) throw Error("save_upgrade_staging_journal");
  requireFreePath(destination, conflict);
  try {
    linkSync(source, destination);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") throw Error(conflict);
    if (process.platform !== "win32" || !["EPERM", "EACCES", "ENOTSUP", "ENOSYS"].includes(code ?? "")) throw error;
    requireFreePath(destination, conflict);
    try { await moveOnWindows(source, destination); }
    catch (cause) {
      requireFreePath(destination, conflict);
      throw Error("save_upgrade_publish_failed", { cause });
    }
  }
}
