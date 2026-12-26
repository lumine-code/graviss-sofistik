const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { SofistikSourceProvider } = require("../../lib/source-provider");

describe("SOFiSTiK sources for new Graviss views", () => {
  let provider, exists;

  beforeEach((t) => {
    exists = t.mock.fn(() => true);
    provider = new SofistikSourceProvider({
      exists,
      Session: class {
        constructor(databasePath, options) {
          this.databasePath = databasePath;
          this.filePath = options.filePath;
        }
      },
    });
  });

  it("opens an absolute source without a view path or an inferred basename", () => {
    const databasePath = path.resolve("external", "model.cdb");
    const session = provider.createSession({
      filePath: null,
      viewDocument: { getData: () => ({ source: databasePath }) },
    });
    assert.equal(session.databasePath, databasePath);
    assert.equal(session.filePath, null);
    assert.equal(exists.mock.callCount(), 0);
  });

  it("declines an unsaved view without a source or with a relative reference", () => {
    for (const document of [{}, { source: "model.cdb" }, { source: path.resolve("model.inp") }]) {
      assert.equal(
        provider.createSession({
          filePath: null,
          viewDocument: { getData: () => document },
        }),
        null,
      );
    }
    assert.equal(exists.mock.callCount(), 0);
  });
});
