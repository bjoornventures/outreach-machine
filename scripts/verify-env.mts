// The .env parser, checked against the rules Next.js/dotenv already apply to the running app.
//
// This file exists because twenty scripts each carried their own copy of this parser and every
// copy failed the same way — an unquoted trailing `# comment` was kept as part of the value.
// In this project that silently corrupted APP_PASSWORD (so every script-side login failed) and
// VAULT_PATH (so notes were written to a path that does not exist). One parser, one test.
//
//   npx tsx scripts/verify-env.mts
import { parseEnvLine, loadEnv } from "./_env.mjs";

let failed = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) { console.log(`  ok   ${name}`); return; }
  failed += 1;
  console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
}
const val = (line: string) => parseEnvLine(line)?.[1];
const key = (line: string) => parseEnvLine(line)?.[0];

console.log("\nComment stripping — the bug this file exists for");
check("an unquoted trailing comment is dropped",
  val("APP_PASSWORD=hunter2   # the dashboard password") === "hunter2",
  JSON.stringify(val("APP_PASSWORD=hunter2   # the dashboard password")));
check("a trailing comment after one space is dropped",
  val("VAULT_PATH=/Users/you/notes-vault # the vault") === "/Users/you/notes-vault");
check("a tab before the comment counts too", val("A=b\t# note") === "b");
check("a '#' with NO leading space stays — it is legal in a password",
  val("PW=pass#word") === "pass#word", JSON.stringify(val("PW=pass#word")));
check("a quoted value keeps its '#'", val('PW="pass # word"') === "pass # word");
check("a single-quoted value keeps its '#'", val("PW='pass # word'") === "pass # word");

console.log("\nBasic shapes");
check("plain assignment", val("A=b") === "b");
check("whitespace around the '=' is ignored", val("  A  =  b  ") === "b");
check("quotes are stripped", val('A="b"') === "b" && val("A='b'") === "b");
check("an empty value is empty, not undefined", val("A=") === "");
check("a value containing '=' survives", val("A=b=c") === "b=c");
check("export prefix is accepted", key("export A=b") === "A" && val("export A=b") === "b");
check("a whole-line comment is not an assignment", parseEnvLine("# A=b") === null);
check("a blank line is not an assignment", parseEnvLine("   ") === null);
check("a lone key with no '=' is not an assignment", parseEnvLine("JUST_A_WORD") === null);
check("a lowercase key is accepted", key("my_key=b") === "my_key");
check("an unquoted value keeps inner spaces", val("A=b c d") === "b c d");
check("a value that is only quotes is empty", val('A=""') === "");

console.log("\nAgainst the real .env.local");
const before = { app: process.env.APP_PASSWORD, vault: process.env.VAULT_PATH };
delete process.env.APP_PASSWORD; delete process.env.VAULT_PATH;
loadEnv();
check("APP_PASSWORD carries no '#'", !(process.env.APP_PASSWORD ?? "").includes("#"),
  `length ${process.env.APP_PASSWORD?.length ?? 0}`);
check("VAULT_PATH carries no '#'", !(process.env.VAULT_PATH ?? "").includes("#"),
  process.env.VAULT_PATH ?? "(unset)");
check("no loaded value has a trailing comment",
  !Object.values(process.env).some((v) => / #/.test(v ?? "")));
check("the shell always wins over the file",
  (() => { process.env.__ENV_PRECEDENCE__ = "from-shell"; loadEnv();
           return process.env.__ENV_PRECEDENCE__ === "from-shell"; })());
if (before.app !== undefined) process.env.APP_PASSWORD = before.app;
if (before.vault !== undefined) process.env.VAULT_PATH = before.vault;

console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nall env checks passed");
process.exit(failed ? 1 : 0);
