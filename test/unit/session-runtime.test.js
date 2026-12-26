const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const runtimeLoader = require("../../lib/session-runtime-loader");
const { SofistikSession } = require("../../lib/sofistik-session");

function environment() {
  return { resolve: () => ({ version: "2026", edition: "educational" }) };
}

describe("Native SOFiSTiK session runtime", () => {
  it("publishes the source provider and creates a session without loading the reader or projections", () => {
    const source = `
      const path = require("node:path");
      const main = require("./lib/main");
      main.activate();
      const session = main.provideGravissSource().createSession({
        viewDocument: { getData: () => ({ source: "model.cdb" }) },
        filePath: path.resolve("model.grv")
      });
      if (!session || typeof session.describe !== "function") throw new Error("Missing session");
      console.log(JSON.stringify(Object.keys(require.cache).filter((filename) => {
        const normalized = filename.replaceAll("\\\\", "/");
        return normalized.endsWith("/lib/session-runtime.js") || normalized.includes("/sofistik-reader/");
      })));
    `;
    const output = execFileSync(process.execPath, ["-e", source], {
      cwd: path.resolve(__dirname, "../.."),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      windowsHide: true,
      encoding: "utf8",
    });
    assert.deepEqual(JSON.parse(output.trim()), []);
  });

  it("shares one native import and the existing CommonJS reader identities", async () => {
    const first = runtimeLoader.load();
    assert.equal(runtimeLoader.load(), first);
    const runtime = await first;
    assert.equal(runtime, require("../../lib/session-runtime"));
    assert.equal(runtime.CdbDatabase, require("@lumine-code/sofistik-reader").CdbDatabase);
    assert.equal(typeof runtime.buildGeometry, "function");
  });

  it("imports only on the first database request and constructs one database for concurrent callers", async (t) => {
    const database = { dispose: t.mock.fn() };
    const CdbDatabase = t.mock.fn(function () {
      return database;
    });
    const load = t.mock.method(runtimeLoader, "load", async () => ({ CdbDatabase }));
    const session = new SofistikSession("model.cdb", { environment: environment() });
    assert.equal(load.mock.callCount(), 0);
    const results = await Promise.all([session.getDatabase(), session.getDatabase()]);
    assert.deepEqual(results, [database, database]);
    assert.equal(load.mock.callCount(), 1);
    assert.equal(CdbDatabase.mock.callCount(), 1);
    await session.dispose();
    assert.equal(database.dispose.mock.callCount(), 1);
  });

  it("does not construct a database after the session closes while its runtime imports", async (t) => {
    const runtime = Promise.withResolvers();
    const started = Promise.withResolvers();
    const CdbDatabase = t.mock.fn(function () {});
    t.mock.method(runtimeLoader, "load", () => {
      started.resolve();
      return runtime.promise;
    });
    const session = new SofistikSession("model.cdb", { environment: environment() });
    const failure = assert.rejects(
      session.getDatabase(),
      (err) => err instanceof Error && /closed/.test(err.message),
    );
    await started.promise;
    const disposed = session.dispose();
    runtime.resolve({ CdbDatabase });
    await Promise.all([failure, disposed]);
    assert.equal(CdbDatabase.mock.callCount(), 0);
    assert.equal(session.databasePromise, null);
  });

  it("allows describe to retry after a runtime import fails", async (t) => {
    const systemRecord = {
      count: 1,
      columns: { iprob: Int32Array.of(0), iachs: Int32Array.of(-3) },
    };
    const database = {
      read: t.mock.fn(async () => systemRecord),
      dispose: t.mock.fn(),
    };
    const CdbDatabase = t.mock.fn(function () {
      return database;
    });
    const load = t.mock.method(runtimeLoader, "load", async () => {
      throw new Error("Import unavailable");
    });
    const session = new SofistikSession("model.cdb", { environment: environment() });
    await assert.rejects(
      session.describe(),
      (error) => error instanceof Error && error.message === "Import unavailable",
    );
    load.mock.mockImplementation(async () => ({ CdbDatabase }));
    assert.equal((await session.describe()).model.coordinateSystem.upAxis, "z");
    assert.equal(load.mock.callCount(), 2);
    assert.equal(CdbDatabase.mock.callCount(), 1);
    await session.dispose();
  });

  for (const method of ["getLoadCases", "getGeometry", "getResult"]) {
    it(`does not start ${method} projections after closing during the import`, async (t) => {
      const runtime = Promise.withResolvers();
      const started = Promise.withResolvers();
      t.mock.method(runtimeLoader, "load", () => {
        started.resolve();
        return runtime.promise;
      });
      const read = t.mock.fn();
      const session = new SofistikSession("model.cdb", {
        database: { read, dispose() {} },
        environment: environment(),
      });
      session.described = true;
      session.systemInfoPromise = Promise.resolve({ gravityAxis: -3 });
      const failure = assert.rejects(
        session[method]({ loadCaseId: 1 }),
        (err) => err instanceof Error && /closed/.test(err.message),
      );
      await started.promise;
      await session.dispose();
      runtime.resolve({});
      await failure;
      assert.equal(read.mock.callCount(), 0);
    });
  }

  for (const method of ["getDatabase", "getLoadCases", "readResultField"]) {
    it(`guards ${method} when closing between runtime resolution and its caller resuming`, async (t) => {
      const database = { dispose() {} };
      const work = t.mock.fn(function () {
        return database;
      });
      const runtime = { CdbDatabase: work, readLoadCases: work, readMemberDiagram: work };
      const session = new SofistikSession("model.cdb", {
        environment: environment(),
        ...(method === "getDatabase" ? {} : { database }),
      });
      session.described = true;
      t.mock.method(runtimeLoader, "load", () => {
        // getRuntime's own check runs before disposal; its caller resumes in
        // the next microtask and must guard the operation itself as well.
        Promise.resolve().then(() => queueMicrotask(() => session.dispose()));
        return Promise.resolve(runtime);
      });
      const request =
        method === "readResultField"
          ? session.readResultField(database, 1, "memberDiagram")
          : session[method]();
      await assert.rejects(
        request,
        (error) => error instanceof Error && /closed/.test(error.message),
      );
      await session.dispose();
      assert.equal(work.mock.callCount(), 0);
    });
  }
});
