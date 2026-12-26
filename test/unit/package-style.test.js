const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");

describe("graviss-sofistik package conventions", () => {
  it("keeps metadata and documentation aligned", () => {
    assert.equal(firstProseLine(readme), manifest.description);
    assert.ok(manifest.keywords.length >= 3);
    assert.ok(manifest.keywords.length <= 8);
    assert.equal(
      manifest.keywords.some((keyword) => manifest.name.includes(keyword)),
      false,
    );
    assert.equal(
      manifest.providedServices["background-tips.provider"].versions["1.0.0"],
      "provideBackgroundTips",
    );
    assert.equal(require("../../lib/main").provideBackgroundTips().packageName, "graviss-sofistik");
    assert.ok(featureBullets(readme).length >= 3);
    assert.ok(featureBullets(readme).length <= 9);
    assert.ok(readme.includes("## Installation"));
    assert.ok(readme.includes("## Services"));
    assert.doesNotMatch(readme, /keymaps|keybindings/i);
  });

  it("is a data package with no commands, menus, or user interface", () => {
    const source = fs.readFileSync(path.join(root, "lib", "main.js"), "utf8");
    assert.ok(!source.includes("lumine.commands.add"));
    assert.ok(!source.includes("addOpener"));
    assert.ok(!readme.includes("## Commands"));
    for (const directory of ["menus", "keymaps", "styles"]) {
      assert.equal(fs.existsSync(path.join(root, directory)), false);
    }
    assert.equal(fs.existsSync(path.join(root, "lib", "details-pane.js")), false);
    assert.equal(fs.existsSync(path.join(root, "lib", "sofistik-details.jsx")), false);
    assert.equal(manifest.deserializers, undefined);
    assert.deepEqual(Object.keys(manifest.providedServices), [
      "graviss.source",
      "background-tips.provider",
    ]);
    assert.equal(manifest.consumedServices, undefined);
    assert.match(
      manifest.dependencies["@lumine-code/sofistik-context"],
      /^github:lumine-code\/sofistik-context#[0-9a-f]{40}$/,
    );
    assert.equal(manifest.dependencies["@lumine-code/sofistik-schema"], undefined);
  });

  it("ships a cross-platform CI definition", () => {
    const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "ci.yml"), "utf8");
    assert.ok(workflow.includes("ubuntu-latest"));
    assert.ok(workflow.includes("macos-latest"));
    assert.ok(workflow.includes("windows-latest"));
    assert.ok(workflow.includes("npm pack --dry-run"));
    // npm fetches the pinned library itself, so a sibling checkout is dead
    // weight. What the pin does need is the rewrite: the lockfile resolves it
    // over ssh, which a runner has no key for.
    assert.ok(!workflow.includes("repository: lumine-code/sofistik-reader"));
    assert.ok(workflow.includes('insteadOf "ssh://git@github.com/"'));
  });

  it("keeps native bindings in the standalone CDB library", () => {
    // A published pin must be an immutable SHA; "file:" is only the local development form.
    assert.match(
      manifest.dependencies["@lumine-code/sofistik-reader"],
      /^(?:file:\.\.\/sofistik-reader|github:lumine-code\/sofistik-reader#[0-9a-f]{40})$/,
    );
    assert.equal(fs.existsSync(path.join(root, "binding.gyp")), false);
    assert.equal(fs.existsSync(path.join(root, "src", "cdb-reader.cc")), false);
    assert.equal(fs.existsSync(path.join(root, "lib", "native-addon.js")), false);
    assert.equal(fs.existsSync(path.join(root, "lib", "cdb-worker.js")), false);
  });

  it("ships only what a data package delivers", () => {
    assert.deepEqual(manifest.files, ["lib", "docs", "test"]);
    assert.equal(fs.existsSync(path.join(root, "examples")), false);
  });
});

function firstProseLine(markdown) {
  return markdown
    .split(/\r?\n/)
    .slice(1)
    .find((line) => line.trim());
}

function featureBullets(markdown) {
  const section = markdown.match(/## Features\r?\n([\s\S]*?)(?=\r?\n## )/)?.[1] || "";
  return section.match(/^- \*\*/gm) || [];
}
