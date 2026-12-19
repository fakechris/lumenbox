#!/usr/bin/env node
/**
 * CLI for LumenBox's reusable E2E BDD video acceptance tool.
 *
 * Usage:
 *   node tools/e2e-acceptance/cli.mjs doctor
 *   node tools/e2e-acceptance/cli.mjs smoke [--out <dir>]
 *   node tools/e2e-acceptance/cli.mjs run <scenario.mjs> [--out <dir>]
 *   node tools/e2e-acceptance/cli.mjs render <report.json> [--video <file>] [--out <report.html>]
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createBddRecorder, findFfmpeg, launchBrowser, renderReportHtml } from "./bdd-recorder.mjs";

const args = process.argv.slice(2);
const cmd = args[0] || "help";
const flag = (name) => {
  const i = args.indexOf(name);
  return i > 0 ? args[i + 1] : undefined;
};

if (cmd === "doctor") {
  let pwOk = false;
  let browserOk = false;
  let browserErr = "";
  try {
    await import("playwright-core");
    pwOk = true;
    const b = await launchBrowser();
    await b.close();
    browserOk = true;
  } catch (e) {
    browserErr = e?.message || String(e);
  }
  const ffmpeg = findFfmpeg();
  const status = {
    node: process.version,
    playwrightCore: pwOk,
    chromiumLaunch: browserOk,
    ...(browserErr ? { browserError: browserErr } : {}),
    ffmpeg: ffmpeg || "not found (optional; falls back to .webm)",
    ready: pwOk && browserOk,
  };
  console.log(JSON.stringify(status, null, 2));
  process.exit(status.ready ? 0 : 1);
}

if (cmd === "render") {
  const jsonPath = args[1];
  if (!jsonPath) {
    console.error("Usage: cli.mjs render <report.json> [--video <file>] [--out <report.html>]");
    process.exit(2);
  }
  const absJson = resolve(jsonPath);
  const report = JSON.parse(readFileSync(absJson, "utf8"));
  const videoFile = flag("--video") || report.videoFile || "recording.webm";
  const outHtml = resolve(flag("--out") || join(dirname(absJson), "report.html"));
  writeFileSync(outHtml, renderReportHtml(report, videoFile));
  console.log(`Rendered ${outHtml} (video=${videoFile})`);
  process.exit(0);
}

if (cmd === "run" || cmd === "smoke") {
  const scriptArg = cmd === "smoke" ? join(dirname(new URL(import.meta.url).pathname), "smoke.mjs") : args[1];
  if (!scriptArg) {
    console.error("Usage: cli.mjs run <scenario.mjs> [--out <dir>]");
    process.exit(2);
  }
  const outDir = resolve(flag("--out") || mkdtempSync(join(tmpdir(), "lumen-e2e-accept-")));
  const mod = await import(pathToFileURL(resolve(scriptArg)).href);
  if (typeof mod.default !== "function") {
    console.error(`Scenario module ${scriptArg} must export a default async function.`);
    process.exit(2);
  }
  const result = await mod.default({ launchBrowser, createBddRecorder, outDir });
  const r = result?.report;
  console.log(JSON.stringify({
    title: r?.title,
    passed: r?.passed,
    failed: r?.failed,
    durationMs: r?.durationMs,
    htmlPath: result?.htmlPath,
    videoPath: result?.videoPath,
    reportJsonPath: result?.reportJsonPath,
  }, null, 2));
  process.exit(0);
}

console.log(`LumenBox E2E Acceptance CLI

Commands:
  doctor                               Check Node, playwright-core, Chromium, and ffmpeg
  smoke [--out <dir>]                  Run built-in self-test and generate sample report.html
  run <scenario.mjs> [--out <dir>]     Execute a BDD scenario script and produce video + report.html
  render <report.json> [--video <f>]   Re-render report.html (e.g. after open-capture editing)
`);
