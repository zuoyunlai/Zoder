#!/usr/bin/env node
// Gate for the backend contract layers (ADR 0009 / backend-contract):
// 1. ui/src/backendContract.json is the single manifest (version + unique ids).
// 2. patches/goose/0078-deep-contract-handshake.patch declares the same
//    contract version and deep capability list to ACP clients.
// 3. patches/goose/capability-map.json maps every patch to a manifest
//    capability ID or a maintenance category with a valid upstream status.
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = path.join(root, "ui", "src", "backendContract.json");
const mapPath = path.join(root, "patches", "goose", "capability-map.json");
const patchDir = path.join(root, "patches", "goose");
const handshakePatch = path.join(patchDir, "0078-deep-contract-handshake.patch");
const MAINTENANCE = new Set(["test-format", "upstream-candidate", "bridge-candidate"]);
const UPSTREAM = new Set(["not-submitted", "submitted", "accepted", "merged"]);
// Upstream threads we can be cited by: `owner/repo#number`, e.g. `aaif-goose/goose#11399`.
const UPSTREAM_ISSUE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+#\d+$/;

export function checkBackendContract() {
  const errors = [];
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const contractVersion = String(manifest.contractVersion ?? "");
  if (!/^\d+\.\d+\.\d+$/.test(contractVersion)) {
    errors.push(`manifest: invalid contractVersion '${contractVersion}'`);
  }
  const bridge = Array.isArray(manifest.bridgeCapabilities) ? manifest.bridgeCapabilities : [];
  const deep = Array.isArray(manifest.deepCapabilities) ? manifest.deepCapabilities : [];
  const ids = new Set();
  for (const entry of [...bridge, ...deep]) {
    if (!entry || typeof entry.id !== "string" || !entry.id) {
      errors.push("manifest: capability entry without id");
      continue;
    }
    if (ids.has(entry.id)) errors.push(`manifest: duplicate capability id '${entry.id}'`);
    ids.add(entry.id);
    if (!entry.label) errors.push(`manifest: capability '${entry.id}' lacks label`);
    if (entry.layer !== "bridge" && entry.layer !== "deep") {
      errors.push(`manifest: capability '${entry.id}' has invalid layer '${entry.layer}'`);
    }
    if (!entry.guarantees || typeof entry.guarantees.full !== "string" || !entry.guarantees.full) {
      errors.push(`manifest: capability '${entry.id}' lacks guarantees.full`);
    }
  }
  for (const entry of deep) {
    if (!entry.guarantees?.unavailable) {
      errors.push(`manifest: deep capability '${entry.id}' lacks guarantees.unavailable`);
    }
  }
  const deepIds = deep.map((entry) => entry.id);

  // The goose patch must declare the exact same version and capability list.
  let patchText = "";
  try {
    patchText = fs.readFileSync(handshakePatch, "utf8");
  } catch {
    errors.push(`handshake patch missing: ${path.relative(root, handshakePatch)}`);
  }
  if (patchText) {
    const version = patchText.match(/"version":\s*"([^"]+)"/)?.[1];
    const block = patchText.match(/"capabilities":\s*\[([\s\S]*?)\]/)?.[1] ?? "";
    const declared = [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    if (version !== contractVersion) {
      errors.push(`handshake patch version '${version}' != manifest '${contractVersion}'`);
    }
    if (declared.join(",") !== deepIds.join(",")) {
      errors.push(
        `handshake patch capabilities [${declared.join(", ")}] != manifest [${deepIds.join(", ")}]`,
      );
    }
  }

  // Capability ledger: every patch is attributed, no phantom entries.
  const map = JSON.parse(fs.readFileSync(mapPath, "utf8"));
  if (map.contractVersion !== contractVersion) {
    errors.push(`capability map contractVersion '${map.contractVersion}' != manifest '${contractVersion}'`);
  }
  const patchFiles = fs
    .readdirSync(patchDir)
    .filter((name) => name.endsWith(".patch"))
    .sort();
  const mapped = map.patches ?? {};
  const known = new Set(deepIds);
  let privatePatches = 0;
  for (const file of patchFiles) {
    const entry = mapped[file];
    if (!entry) {
      errors.push(`capability map: unmapped patch '${file}'`);
      continue;
    }
    const capabilityId = entry.capabilityId ?? null;
    const maintenance = entry.maintenance ?? null;
    if (Boolean(capabilityId) === Boolean(maintenance)) {
      errors.push(`capability map: '${file}' must set exactly one of capabilityId/maintenance`);
    }
    if (capabilityId) {
      privatePatches += 1;
      if (!known.has(capabilityId)) {
        errors.push(`capability map: '${file}' references unknown capabilityId '${capabilityId}'`);
      }
    }
    if (maintenance && !MAINTENANCE.has(maintenance)) {
      errors.push(`capability map: '${file}' has unknown maintenance category '${maintenance}'`);
    }
    if (!UPSTREAM.has(entry.upstreamStatus)) {
      errors.push(`capability map: '${file}' has invalid upstreamStatus '${entry.upstreamStatus}'`);
    }
    if (entry.upstreamIssue !== undefined && !UPSTREAM_ISSUE.test(entry.upstreamIssue)) {
      errors.push(
        `capability map: '${file}' has invalid upstreamIssue '${entry.upstreamIssue}' (expected owner/repo#number)`,
      );
    }
    if (entry.upstreamStatus === "accepted" || entry.upstreamStatus === "merged") {
      if (!entry.upstreamIssue) {
        errors.push(
          `capability map: '${file}' is '${entry.upstreamStatus}' upstream but records no upstreamIssue`,
        );
      }
    }
  }
  for (const file of Object.keys(mapped)) {
    if (!patchFiles.includes(file)) {
      errors.push(`capability map: '${file}' has no matching patch file`);
    }
  }
  return { errors, patchCount: patchFiles.length, privatePatches, deepCapabilities: deepIds.length };
}

const result = checkBackendContract();
if (result.errors.length > 0) {
  for (const error of result.errors) console.error(`backend-contract: ${error}`);
  process.exit(1);
}
console.log(
  `backend-contract ok: ${result.deepCapabilities} deep capabilities, ${result.patchCount} patches attributed (${result.privatePatches} private in-process)`,
);
