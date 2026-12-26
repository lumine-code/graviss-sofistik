const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const path = require("node:path");
const { SofistikEnvironment } = require("../../lib/environment");

describe("SofistikEnvironment", () => {
  function resolved(version = "2026", edition = "professional", installed = true) {
    return { version, edition, installed, root: "root", installPath: `root/${version}` };
  }

  it("takes the year, installation and edition from the shared library resolver", (t) => {
    const databasePath = path.resolve("model.cdb");
    const installation = resolved("2026", "educational");
    const resolve = t.mock.fn(() => installation);
    const environment = new SofistikEnvironment({
      resolver: { resolve },
    });
    assert.deepEqual(environment.resolve(databasePath), {
      databasePath,
      version: "2026",
      edition: "educational",
      environmentRoot: "root",
    });
    assert.ok(
      resolve.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [
          {
            filePath: databasePath,
            version: undefined,
            edition: undefined,
          },
        ]),
      ),
    );
  });

  it("uses the requested database path without consulting workspace roots", (t) => {
    const root = path.resolve("project");
    const inner = path.join(root, "inner");
    const containing = t.mock.method(lumine.project, "relativizePath", () => {});
    const installation = resolved();
    const resolve = t.mock.fn(() => installation);
    const environment = new SofistikEnvironment({ resolver: { resolve } });
    environment.resolve(path.join(inner, "model.cdb"));
    assert.equal(resolve.mock.calls.at(-1).arguments[0].filePath, path.join(inner, "model.cdb"));
    assert.equal(resolve.mock.calls.at(-1).arguments[0].projectPath, undefined);
    const outside = path.resolve("elsewhere", "model.cdb");
    environment.resolve(outside);
    assert.equal(resolve.mock.calls.at(-1).arguments[0].filePath, outside);
    assert.equal(containing.mock.callCount(), 0);
  });

  it("resolves a view's adjacent environment while keeping its external database path", (t) => {
    const databasePath = path.resolve("external", "model.cdb");
    const filePath = path.resolve("project", "views", "model.grv");
    const installation = resolved();
    const resolve = t.mock.fn(() => installation);
    const environment = new SofistikEnvironment({ resolver: { resolve } });
    assert.equal(environment.resolve(databasePath, { filePath }).databasePath, databasePath);
    assert.deepEqual(resolve.mock.calls.at(-1).arguments[0], {
      filePath,
      version: undefined,
      edition: undefined,
    });
  });

  it("names the selected year when its installation is missing instead of substituting another", () => {
    const environment = new SofistikEnvironment({
      resolver: { resolve: () => resolved("2024", "professional", false) },
    });
    assert.throws(
      () => environment.resolve("model.cdb"),
      (error) =>
        error instanceof Error &&
        /SOFiSTiK 2024 is not installed at root\/2024/.test(error.message),
    );
  });

  it("reports an unresolved native environment without inventing a release year", () => {
    const environment = new SofistikEnvironment({
      resolver: { resolve: () => ({ version: null, root: "installation-root", installed: false }) },
    });
    assert.throws(
      () => environment.resolve("model.cdb"),
      (error) =>
        error instanceof Error &&
        error.message === "No SOFiSTiK release is installed at installation-root.",
    );
  });

  it("passes the edition through for the reader to accept or refuse", () => {
    const environment = new SofistikEnvironment({
      resolver: { resolve: () => resolved("2026", "student") },
    });
    assert.equal(environment.resolve("model.cdb").edition, "student");
  });

  it("passes explicit source-year overrides to the same resolver", (t) => {
    const resolve = t.mock.fn(({ version }) => resolved(version));
    const environment = new SofistikEnvironment({ resolver: { resolve } });
    assert.equal(
      environment.resolve("model.cdb", { version: "2022", edition: "educational" }).version,
      "2022",
    );
    assert.deepEqual(resolve.mock.calls.at(-1).arguments[0], {
      version: "2022",
      edition: "educational",
      filePath: path.resolve("model.cdb"),
    });
  });
});
