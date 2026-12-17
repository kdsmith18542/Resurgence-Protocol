const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { manifestCovers, findManifestCovering } = require("../scripts/lib/ozManifest");

const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";

const manifest = () => ({
  proxies: [{ address: A, kind: "uups" }],
  impls: {
    hash1: { address: "0x3333333333333333333333333333333333333333", layout: { storage: [{ contract: "ExitDesk" }] } },
  },
});

describe("OpenZeppelin manifest coverage", function () {
  it("passes when proxies and layouts are recorded (case-insensitive address)", function () {
    const result = manifestCovers(manifest(), [{ name: "ExitDesk", address: A.toUpperCase().replace("0X", "0x") }]);
    expect(result).to.deep.equal({ ok: true, missing: [] });
  });

  it("names the missing proxy and missing layout separately", function () {
    const result = manifestCovers(manifest(), [
      { name: "ExitDesk", address: B }, // proxy missing; layout present
      { name: "DeskVault", address: A }, // proxy present; layout missing
    ]);
    expect(result.ok).to.equal(false);
    expect(result.missing).to.have.length(2);
    expect(result.missing.join("\n")).to.match(/ExitDesk proxy .* not in manifest.proxies/);
    expect(result.missing.join("\n")).to.match(/DeskVault storage layout is not in manifest.impls/);
  });

  it("finds the manifest that covers every proxy among several files", function () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oz-manifest-"));
    fs.writeFileSync(path.join(dir, "unknown-1.json"), JSON.stringify({ proxies: [], impls: {} }));
    fs.writeFileSync(path.join(dir, "unknown-2.json"), JSON.stringify(manifest()));
    const result = findManifestCovering(dir, [{ name: "ExitDesk", address: A }]);
    expect(result).to.deep.equal({ ok: true, file: "unknown-2.json", missing: [] });
  });

  it("reports the closest manifest when none covers the contracts", function () {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oz-manifest-"));
    fs.writeFileSync(path.join(dir, "unknown-1.json"), JSON.stringify({ proxies: [], impls: {} }));
    const result = findManifestCovering(dir, [{ name: "ExitDesk", address: A }]);
    expect(result.ok).to.equal(false);
    expect(result.file).to.equal("unknown-1.json");
    expect(result.missing).to.have.length(2);
  });
});
