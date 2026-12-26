const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { SofistikContextResolver } = require("@lumine-code/sofistik-context");

describe("Graviss SOFiSTiK adjacent file context", () => {
  let temporaryRoot, previousProjectPaths, session, mainModule;

  beforeEach(async () => {
    previousProjectPaths = lumine.project.getPaths();
    temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-project-context-"));
    const pack = await lumine.packages.activatePackage("graviss-sofistik");
    mainModule = pack.mainModule;
  });

  afterEach(async () => {
    await session?.dispose();
    session = null;
    lumine.project.setPaths(previousProjectPaths);
    await lumine.packages.deactivatePackage("graviss-sofistik");
    fs.rmSync(temporaryRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  it("selects the owning view's adjacent definition for an external CDB and snapshots its native options", async (t) => {
    const projectPath = path.join(temporaryRoot, "project");
    const viewDirectory = path.join(projectPath, "views");
    const externalPath = path.join(temporaryRoot, "external");
    const installationRoot = path.join(temporaryRoot, "installed");
    const installPath = path.join(installationRoot, "2026", "SOFiSTiK 2026");
    fs.mkdirSync(viewDirectory, { recursive: true });
    fs.mkdirSync(externalPath);
    fs.mkdirSync(path.join(installPath, "interfaces", "64bit"), { recursive: true });
    fs.writeFileSync(path.join(installPath, "wps.exe"), "");
    fs.writeFileSync(path.join(installPath, "interfaces", "64bit", "sof_cdb_w_edu-2026.dll"), "");
    const olderInstallPath = path.join(installationRoot, "2024", "SOFiSTiK 2024");
    fs.mkdirSync(olderInstallPath, { recursive: true });
    fs.writeFileSync(path.join(olderInstallPath, "wps.exe"), "");
    fs.writeFileSync(path.join(projectPath, "sofistik.def"), "SOF_VERSION=2024\nSOF_LANGUAGE=EN\n");
    const definition = path.join(viewDirectory, "sofistik.def");
    fs.writeFileSync(
      definition,
      "SOF_VERSION = 2026\nSOF_LANGUAGE = DE\nSOF_EDITION = educational\n",
    );
    fs.writeFileSync(
      path.join(externalPath, "sofistik.def"),
      "SOF_VERSION = 2024\nSOF_LANGUAGE = EN\nSOF_EDITION = professional\n",
    );
    const databasePath = path.join(externalPath, "model.cdb");
    fs.writeFileSync(databasePath, "");
    const viewPath = path.join(viewDirectory, "model.grv");
    const document = {
      title: "External Model",
      source: path.relative(viewDirectory, databasePath),
    };
    fs.writeFileSync(viewPath, JSON.stringify(document));
    lumine.project.setPaths([projectPath, externalPath]);

    const resolver = new SofistikContextResolver({ root: installationRoot });
    const resolve = t.mock.method(resolver, "resolve");
    mainModule.environment.resolver = resolver;
    session = mainModule.provideGravissSource().createSession({
      filePath: viewPath,
      viewDocument: { getData: () => document },
    });
    assert.equal(session.filePath, viewPath);
    assert.equal(session.databasePath, databasePath);
    const selected = await session.resolveEnvironment();
    assert.equal(selected.version, "2026");
    assert.equal(selected.edition, "educational");
    assert.equal(resolve.mock.calls.at(-1).arguments[0].filePath, viewPath);
    assert.equal(resolve.mock.calls.at(-1).arguments[0].projectPath, undefined);
    assert.equal(resolve.mock.calls.at(-1).result.language, "de");

    const database = { dispose: t.mock.fn() };
    session.databaseFactory = t.mock.fn(() => database);
    assert.equal(await session.getDatabase(), database);
    assert.ok(
      session.databaseFactory.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [
          databasePath,
          {
            version: "2026",
            edition: "educational",
            environmentRoot: installationRoot,
          },
        ]),
      ),
    );
    fs.writeFileSync(definition, "SOF_VERSION = 2024\nSOF_EDITION = professional\n");
    assert.equal(await session.resolveEnvironment(), selected);
    assert.equal(await session.getDatabase(), database);
    assert.equal(resolve.mock.callCount(), 1);
    assert.equal(session.databaseFactory.mock.callCount(), 1);
    const reopened = mainModule.provideGravissSource().createSession({
      filePath: viewPath,
      viewDocument: { getData: () => document },
    });
    try {
      assert.equal((await reopened.resolveEnvironment()).version, "2024");
      assert.equal((await reopened.resolveEnvironment()).edition, "professional");
    } finally {
      await reopened.dispose();
    }
    assert.equal(mainModule.environment.resolve(databasePath).version, "2024");
  });

  it("selects the newest installation when a nested view has only a parent definition", async () => {
    const projectPath = path.join(temporaryRoot, "project");
    const viewDirectory = path.join(projectPath, "views");
    const installationRoot = path.join(temporaryRoot, "installed");
    fs.mkdirSync(viewDirectory, { recursive: true });
    for (const version of ["2026", "2027"]) {
      const installPath = path.join(installationRoot, version, `SOFiSTiK ${version}`);
      fs.mkdirSync(installPath, { recursive: true });
      fs.writeFileSync(path.join(installPath, "wps.exe"), "");
    }
    fs.writeFileSync(
      path.join(projectPath, "sofistik.def"),
      "SOF_VERSION=2024\nSOF_EDITION=educational\n",
    );
    const viewPath = path.join(viewDirectory, "model.grv");
    fs.writeFileSync(path.join(viewDirectory, "model.cdb"), "");
    lumine.project.setPaths([projectPath]);
    mainModule.environment.resolver = new SofistikContextResolver({ root: installationRoot });
    session = mainModule.provideGravissSource().createSession({
      filePath: viewPath,
      viewDocument: { getData: () => ({ title: "Nested Model" }) },
    });
    const selected = await session.resolveEnvironment();
    assert.equal(selected.version, "2027");
    assert.equal(selected.edition, "professional");
  });
});
