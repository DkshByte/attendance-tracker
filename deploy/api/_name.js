import names from "./_name.cjs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
export const { cleanName } = names;
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  execFileSync(process.execPath, [fileURLToPath(new URL("./_name.cjs", import.meta.url))], { stdio: "inherit" });
}
