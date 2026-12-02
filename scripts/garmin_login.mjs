import { mkdirSync } from "node:fs";
import { Writable } from "node:stream";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { FileTokenStore, GarminClient } from "garminconnect-js";
import { resolveFitnessConfig } from "../src/config.js";

const config = resolveFitnessConfig();
const interactive = Boolean(stdin.isTTY && stdout.isTTY);
let hideInput = false;
const terminalOutput = new Writable({
  write(chunk, encoding, done) {
    if (hideInput) done();
    else stdout.write(chunk, encoding, done);
  }
});
const prompts = createInterface({ input: stdin, output: terminalOutput, terminal: interactive });

async function passwordPrompt() {
  if (!interactive) throw new Error("Provide GARMIN_PASSWORD through the process environment");
  stdout.write("Garmin Connect password: ");
  hideInput = true;
  try {
    return await prompts.question("");
  } finally {
    hideInput = false;
    stdout.write("\n");
  }
}

try {
  const email = process.env.GARMIN_EMAIL || (interactive ? await prompts.question("Garmin Connect email: ") : "");
  if (!email.trim()) throw new Error("Provide a Garmin Connect email");
  const password = process.env.GARMIN_PASSWORD || await passwordPrompt();
  if (!password) throw new Error("Provide a Garmin Connect password");

  mkdirSync(config.garminTokenDir, { recursive: true, mode: 0o700 });
  const tokenStore = new FileTokenStore(config.garminTokenDir);
  const client = new GarminClient({
    tokenStore, isCn: process.argv.includes("--cn") || config.garminRegion === "cn", timeoutMs: 20000
  });
  const result = await client.login(email.trim(), password);
  if (result.state === "mfa_required") {
    if (!interactive) throw new Error("Run the login command in a terminal to finish MFA");
    stdout.write("Garmin Connect MFA code: ");
    hideInput = true;
    try {
      await client.resumeLogin(result.mfaState, (await prompts.question("")).trim());
    } finally {
      hideInput = false;
      stdout.write("\n");
    }
  }
  if (!await tokenStore.load()) throw new Error("Garmin OAuth tokens were not saved");
  console.log("Garmin authorization saved locally.");
} catch (error) {
  console.error("Garmin authorization failed (" + error.name + "). Check the account region, credentials and MFA.");
  process.exitCode = 1;
} finally {
  prompts.close();
}
