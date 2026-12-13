#!/usr/bin/env node
/**
 * Verifies that every `Contract.sol:LINE` reference in docs/audit-scope.md still points at real
 * code. The audit package is sent to an external firm, so a reference that lands on a blank line or
 * a stray brace sends the reviewer hunting for something that moved - which is exactly what
 * happened after the mint-guard work shifted LegacyClaimRegistry and RewardDistributor by dozens
 * of lines.
 *
 * A reference is a failure when the file does not exist, the line is out of range, or the line is
 * empty / a lone brace / a lone `)`. References that land on a NatSpec comment pass: several
 * entries intentionally cite the `///` block that explains the invariant rather than the function.
 *
 * Usage: node scripts/checkAuditRefs.js [path-to-doc]
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const CONTRACTS_DIR = path.join(ROOT, "contracts");
const DOC = process.argv[2] ? path.resolve(process.argv[2]) : path.join(ROOT, "docs", "audit-scope.md");

/** Recursively collect every .sol file, keyed by basename. */
function collectContracts(dir, into = new Map()) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectContracts(full, into);
    else if (entry.name.endsWith(".sol") && !into.has(entry.name)) into.set(entry.name, full);
  }
  return into;
}

/** Lines that carry no information for a reader following a reference. */
function isUninformative(text) {
  const t = text.trim();
  return t === "" || t === ")" || t === "}" || t === "{" || t === ");" || t === "},";
}

function main() {
  if (!fs.existsSync(DOC)) {
    console.error(`check-audit-refs: doc not found: ${DOC}`);
    process.exit(1);
  }

  const files = collectContracts(CONTRACTS_DIR);
  const doc = fs.readFileSync(DOC, "utf8");
  const re = /`([A-Za-z0-9_]+\.sol):(\d+)`/g;

  const failures = [];
  const commentRefs = [];
  let checked = 0;
  let m;

  while ((m = re.exec(doc)) !== null) {
    const [raw, base, lineText] = m;
    const line = Number(lineText);
    checked += 1;

    const file = files.get(base);
    if (!file) {
      failures.push(`${base}:${line} -> no such contract file (from ${raw})`);
      continue;
    }

    const lines = fs.readFileSync(file, "utf8").split("\n");
    if (line < 1 || line > lines.length) {
      failures.push(`${base}:${line} -> out of range (file has ${lines.length} lines)`);
      continue;
    }

    const text = lines[line - 1];
    if (isUninformative(text)) {
      failures.push(`${base}:${line} -> points at ${JSON.stringify(text.trim())}`);
    } else if (text.trim().startsWith("//")) {
      commentRefs.push(`${base}:${line}`);
    }
  }

  for (const c of commentRefs) {
    console.log(`note: ${c} points at a comment (allowed, but confirm it is the intended target)`);
  }

  if (failures.length > 0) {
    console.error(`\ncheck-audit-refs: ${failures.length} stale reference(s) in ${path.basename(DOC)}`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }

  console.log(`check-audit-refs: ${checked} reference(s) in ${path.basename(DOC)} all resolve to code`);
}

main();
