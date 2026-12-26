const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const path = require("node:path");
const { coordinateSystemMetadata, problemTypeOf } = require("../../lib/coordinate-system");
const { SofistikSession } = require("../../lib/sofistik-session");
const { SofistikSourceProvider } = require("../../lib/source-provider");

const MEMBER_COMPONENT_IDS = [
  "N",
  "Vy",
  "Vz",
  "Mt",
  "My",
  "Mz",
  "Mb",
  "Mt1",
  "Mt2",
  "Mt3",
  "ux",
  "uy",
  "uz",
  "phix",
  "phiy",
  "phiz",
  "phiw",
  "pa",
  "pt",
  "pty",
  "ptz",
  "thrust:y",
  "thrust:z",
  "thrust:total",
];

describe("SofistikSession", () => {
  it("maps every CDB gravity direction to the opposite model up axis", () => {
    assert.deepEqual(
      [-1, 1, -2, 2, -3, 3].map((axis) => coordinateSystemMetadata(axis)),
      [
        { upAxis: "x", handedness: "right", gravityAxis: "-x" },
        { upAxis: "-x", handedness: "right", gravityAxis: "+x" },
        { upAxis: "y", handedness: "right", gravityAxis: "-y" },
        { upAxis: "-y", handedness: "right", gravityAxis: "+y" },
        { upAxis: "z", handedness: "right", gravityAxis: "-z" },
        { upAxis: "-z", handedness: "right", gravityAxis: "+z" },
      ],
    );
  });

  it("falls back to the convention the system type names when gravity is undefined", () => {
    // Zero is a legal IACHS and means the database says nothing. SOFiSTiK's own
    // convention is z downwards, so that is the answer for every system but the
    // ones written in the international x-y coordinate system.
    assert.deepEqual(coordinateSystemMetadata(0, 0), {
      upAxis: "-z",
      handedness: "right",
      gravityAxis: "undefined",
    });
    assert.equal(coordinateSystemMetadata(0, 10).upAxis, "-z");
    assert.equal(coordinateSystemMetadata(0, 30).upAxis, "-z");
    // A WCS plane frame puts y up; its slab twin keeps z, because a slab lies
    // in the x-y plane and is drawn seen from above.
    assert.equal(coordinateSystemMetadata(0, 14).upAxis, "y");
    assert.equal(coordinateSystemMetadata(0, 17).upAxis, "y");
    assert.equal(coordinateSystemMetadata(0, 34).upAxis, "z");
    // A database SOFiSTiK found something wrong with negates its problem type
    // with a reason multiplied in, and it is still the system it says it is.
    assert.equal(coordinateSystemMetadata(0, -(14 + 1000 * 3)).upAxis, "y");
    assert.equal(problemTypeOf(-(30 + 1000 * 7)), 30);
    assert.equal(problemTypeOf(undefined), null);
    // A stated gravity axis settles it and the system type is never consulted.
    assert.equal(coordinateSystemMetadata(3, 14).upAxis, "-z");
    assert.equal(coordinateSystemMetadata(-3, 10).upAxis, "z");
  });

  it("requires describe first and delegates only advertised queries", async (testContext) => {
    const calls = [];
    // The reader answers in columns, one typed array per field.
    const reads = {
      system: { count: 1, columns: { iprob: Int32Array.of(0), iachs: Int32Array.of(3) } },
      nodes: {
        count: 0,
        columns: { nr: new Int32Array(0), xyz: new Float32Array(0), kfix: new Int32Array(0) },
      },
      beams: {
        count: 0,
        columns: { nr: new Int32Array(0), node: new Int32Array(0), t: new Float32Array(0) },
      },
      quads: {
        count: 0,
        columns: {
          nr: new Int32Array(0),
          node: new Int32Array(0),
          mat: new Int32Array(0),
          thick: new Float32Array(0),
          t: new Float32Array(0),
        },
      },
      // A section record carries its own properties and its dimensions in a
      // sub-record per shape family. Dimensions are exact in float32 so the
      // decoded section can be compared as written.
      section: {
        count: 1,
        columns: { a: Float32Array.of(0.125), mno: Int32Array.of(1) },
        rectangle: {
          count: 1,
          columns: { h: Float32Array.of(0.5), b: Float32Array.of(0.25), iq: Int32Array.of(0) },
        },
      },
    };
    // Only sections are keyed in this database. Answering every name with the
    // same key would make each caller look like it read something it did not.
    const keys = { section: Int32Array.of(101) };
    const database = {
      async read(name, secondary) {
        calls.push(secondary == null ? name : [name, secondary]);
        return reads[name] || { count: 0, columns: {} };
      },
      async keys(name) {
        calls.push(["keys", name]);
        return keys[name] || new Int32Array(0);
      },
      async dispose() {
        calls.push("dispose");
      },
    };
    const resolved = {
      databasePath: path.resolve("main.cdb"),
      version: "2026",
      edition: "educational",
      environmentRoot: "installed",
    };
    const environment = { resolve: testContext.mock.fn(() => resolved) };
    const session = new SofistikSession("main.cdb", { environment, database });

    await assert.rejects(
      session.getGeometry(),
      (error) => error instanceof Error && /describe.*first/i.test(error.message),
    );
    const description = await session.describe();
    assert.partialDeepStrictEqual(description.capabilities.geometry, {
      sections: true,
      localAxes: true,
    });
    // A CDB holds what was solved for it and the dimensions a model is divided
    // along, so the session answers for both beside the geometry.
    assert.deepEqual(Object.keys(description.capabilities), ["geometry", "results", "filterTypes"]);
    assert.deepEqual(description.capabilities.results, {
      displacement: true,
      loadCases: true,
      beamStations: true,
      memberDiagram: true,
    });
    assert.equal(description.capabilities.filterTypes, true);
    assert.equal(typeof session.getLoadCases, "function");
    assert.equal(typeof session.getResult, "function");
    await assert.rejects(
      session.getResult({ loadCaseId: 1, kind: "force" }),
      (error) => error instanceof Error && /reads displacements/.test(error.message),
    );
    assert.deepEqual(description.model.coordinateSystem, {
      upAxis: "-z",
      handedness: "right",
      gravityAxis: "+z",
    });
    assert.deepEqual(calls, ["system"]);

    // A section the model stores is described whether or not a beam references
    // it, and its stored dimensions pass through unchanged.
    assert.deepEqual(await session.getGeometry(), {
      nodes: [],
      elements: [],
      supports: [],
      sections: [
        {
          id: 101,
          name: "Section 101",
          shape: { kind: "rectangle", width: 0.25, height: 0.5 },
          area: 0.125,
          materialId: 1,
        },
      ],
    });
    // Geometry is eight reads, the section keys, and one read per section.
    // Nothing else is asked of the database.
    assert.deepEqual(calls, [
      "system",
      "nodes",
      "beams",
      "trusses",
      "cables",
      "quads",
      "springs",
      "couplings",
      ["keys", "section"],
      ["section", 101],
      // Groups are read for their names; which elements are in one is
      // arithmetic on the element number and costs no read.
      "groups",
      // Secondary groups are asked for by key first, so a model without any -
      // the ordinary case - costs one key listing and no reads.
      ["keys", "secondaryGroups"],
    ]);

    await session.dispose();
    assert.equal(calls.at(-1), "dispose");
  });

  it("creates one library database from the resolved SOFiSTiK environment", async (testContext) => {
    const database = {
      read: async (name) =>
        name === "system"
          ? { count: 1, columns: { iprob: Int32Array.of(0), iachs: Int32Array.of(-3) } }
          : {
              count: 0,
              columns: {
                nr: new Int32Array(0),
                xyz: new Float32Array(0),
                kfix: new Int32Array(0),
                node: new Int32Array(0),
                t: new Float32Array(0),
                mat: new Int32Array(0),
                thick: new Float32Array(0),
              },
            },
      keys: async () => new Int32Array(0),
      dispose: testContext.mock.fn(),
    };
    const databaseFactory = testContext.mock.fn(() => database);
    const resolved = {
      version: "2026",
      edition: "educational",
      environmentRoot: path.resolve("installed"),
    };
    const environment = { resolve: () => resolved };
    const session = new SofistikSession("main.cdb", { environment, databaseFactory });

    await session.describe();
    await session.getGeometry();
    assert.equal(databaseFactory.mock.callCount(), 1);
    assert.ok(
      databaseFactory.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [
          path.resolve("main.cdb"),
          {
            version: resolved.version,
            edition: resolved.edition,
            environmentRoot: resolved.environmentRoot,
          },
        ]),
      ),
    );
    await session.dispose();
    assert.ok(database.dispose.mock.callCount() > 0);
  });

  describe("result requests", () => {
    let session, database, nodeReads, beamReads;

    function deferredRead() {
      let resolve, reject, started;
      const promise = new Promise((accept, fail) => {
        resolve = accept;
        reject = fail;
      });
      const startedPromise = new Promise((accept) => {
        started = accept;
      });
      return { promise, resolve, reject, started, startedPromise };
    }

    function nodes(loadCaseId) {
      return {
        count: 1,
        columns: { nr: Int32Array.of(1), ux: Float32Array.of(loadCaseId) },
      };
    }

    function countReads(name, loadCaseId) {
      return database.read.mock.calls
        .map((call) => call.arguments)
        .filter(([record, number]) => record === name && number === loadCaseId).length;
    }

    beforeEach(async (testContext) => {
      nodeReads = new Map();
      beamReads = new Map();
      database = {
        read: testContext.mock.fn((name, loadCaseId) => {
          if (name === "system") {
            return { count: 1, columns: { iprob: Int32Array.of(0), iachs: Int32Array.of(-3) } };
          }
          if (name === "loadCaseGroups") return { count: 0, columns: {} };
          if (!["nodeResults", "beamForces"].includes(name)) return { count: 0, columns: {} };
          const controlled = (name === "nodeResults" ? nodeReads : beamReads).get(loadCaseId);
          if (controlled) {
            controlled.started();
            return controlled.promise;
          }
          return name === "nodeResults" ? nodes(loadCaseId) : { count: 0, columns: {} };
        }),
        dispose: testContext.mock.fn(),
      };
      session = new SofistikSession("main.cdb", {
        environment: { resolve: () => ({ version: "2026", edition: "educational" }) },
        database,
      });
      await session.describe();
    });

    afterEach(async () => {
      await session.dispose();
    });

    it("shares one Promise through both stages of a case and caches the completed result", async () => {
      const nodeRead = deferredRead();
      const beamRead = deferredRead();
      nodeReads.set(1, nodeRead);
      beamReads.set(1, beamRead);
      const first = session.getResult({ loadCaseId: 1 });
      assert.equal(session.getResult({ loadCaseId: 1 }), first);
      await nodeRead.startedPromise;
      assert.equal(countReads("nodeResults", 1), 1);
      nodeRead.resolve(nodes(1));
      await beamRead.startedPromise;
      assert.equal(session.getResult({ loadCaseId: 1 }), first);
      beamRead.resolve({
        count: 1,
        columns: {
          nr: Int32Array.of(12),
          x: Float32Array.of(0.5),
          ux: Float32Array.of(0),
          uy: Float32Array.of(0),
          uz: Float32Array.of(0),
          phix: Float32Array.of(0),
          phiy: Float32Array.of(0),
          phiz: Float32Array.of(0),
          phiw: Float32Array.of(0),
        },
      });
      const result = await first;
      assert.equal(result.elements[0].id, "beam-12");
      assert.equal(await session.getResult({ loadCaseId: 1 }), result);
      assert.equal(countReads("nodeResults", 1), 1);
      assert.equal(countReads("beamForces", 1), 1);
      assert.ok(session.pendingResults.size === 0);
    });

    it("shares the geometry snapshot across case masks and restores active groups in another case", async (testContext) => {
      const geometry = {
        elements: [
          { id: "beam-110001", filterValues: { group: 11 } },
          { id: "quad-510001", filterValues: { group: 51 } },
          { id: "coupling-12-13", filterValues: { group: 60 } },
        ],
      };
      const geometryStub = geometry;
      const geometryRead = testContext.mock.method(
        session,
        "readGeometry",
        async () => geometryStub,
      );
      database.read.mock.mockImplementation(async (name, loadCaseId) => {
        if (name === "nodeResults") return nodes(loadCaseId);
        if (name === "loadCaseGroups")
          return {
            count: 3,
            columns: {
              ng: Int32Array.of(11, 51, 60),
              typ: Int32Array.of(0, 0, 0),
              inf: Int32Array.of(7, loadCaseId === 302 ? 7 : 1, loadCaseId === 302 ? 7 : 1),
            },
          };
        return { count: 0, columns: {} };
      });
      // Requesting a result before geometry still produces a complete mask.
      const partial = await session.getResult({ loadCaseId: 4011 });
      assert.deepEqual(partial.activeElementIds, ["beam-110001"]);
      const complete = await session.getResult({ loadCaseId: 302 });
      assert.deepEqual(
        complete.activeElementIds,
        geometry.elements.map(({ id }) => id),
      );
      assert.equal(geometryRead.mock.callCount(), 1);
      assert.deepEqual(
        (await session.getResult({ loadCaseId: 4011 })).activeElementIds,
        partial.activeElementIds,
      );
      const forceResult = await session.getResult({ loadCaseId: 4011, kind: "memberDiagram" });
      assert.deepEqual(forceResult.activeElementIds, partial.activeElementIds);
      assert.equal(forceResult.nodes, undefined);
      assert.equal(geometryRead.mock.callCount(), 1);
    });

    it("reads beam forces without nodal results and separates kinds in the completed cache", async () => {
      const forces = await session.getResult({ loadCaseId: 1, kind: "memberDiagram" });
      assert.deepEqual(
        { ...forces, components: forces.components.map(({ id }) => id) },
        {
          kind: "memberDiagram",
          loadCaseId: 1,
          components: MEMBER_COMPONENT_IDS,
          elements: [],
        },
      );
      assert.deepEqual(forces.components[0], {
        id: "N",
        title: "N · Axial force",
        group: "Internal forces",
        unit: "N",
        displayUnit: "kN",
        displayFactor: 0.001,
        plane: "z",
        directionSign: 1,
      });
      assert.ok(countReads("nodeResults", 1) === 0);
      assert.equal(await session.getResult({ loadCaseId: 1, kind: "memberDiagram" }), forces);
      const displacement = await session.getResult({ loadCaseId: 1, kind: "displacement" });
      assert.equal(displacement.kind, "displacement");
      assert.deepEqual(displacement.nodes.ids, [1]);
      assert.equal(countReads("nodeResults", 1), 1);
      assert.equal(countReads("beamForces", 1), 2);
      assert.equal(
        (await session.getResult({ loadCaseId: 1, kind: "memberDiagram" })).kind,
        "memberDiagram",
      );
      assert.equal(countReads("beamForces", 1), 3);
    });

    it("reports a case without nodal or member deformations as unavailable", async () => {
      const read = deferredRead();
      nodeReads.set(7, read);
      read.resolve({ count: 0, columns: {} });
      await assert.rejects(
        session.getResult({ loadCaseId: 7, kind: "displacement" }),
        (error) => error instanceof Error && /no displacement results/.test(error.message),
      );
      assert.equal(
        (await session.getResult({ loadCaseId: 7, kind: "memberDiagram" })).kind,
        "memberDiagram",
      );
    });

    it("returns a self-contained force-only field through the advertised session API", async () => {
      const read = deferredRead();
      beamReads.set(302, read);
      read.resolve({
        count: 2,
        fields: [
          { name: "x", unit: 1001 },
          { name: "n", unit: 1101 },
          { name: "vy", unit: 1102 },
          { name: "vz", unit: 1102 },
          { name: "mt", unit: 1103 },
          { name: "my", unit: 1104 },
          { name: "mz", unit: 1104 },
        ],
        columns: {
          element: Int32Array.of(12, 12),
          x: Float32Array.of(0, 2),
          n: Float32Array.of(-5, -5),
          vy: Float32Array.of(0, 0),
          vz: Float32Array.of(1, 1),
          mt: Float32Array.of(0, 0),
          my: Float32Array.of(-2, 0),
          mz: Float32Array.of(0, 0),
        },
      });
      const result = await session.getResult({ loadCaseId: 302, kind: "memberDiagram" });
      assert.deepEqual(
        { ...result, components: result.components.map(({ id }) => id) },
        {
          kind: "memberDiagram",
          loadCaseId: 302,
          components: MEMBER_COMPONENT_IDS,
          elements: [
            {
              id: "beam-12",
              stations: [
                {
                  x: 0,
                  values: [-5000, 0, 1000, 0, -2000, 0, ...Array(15).fill(null), 0, 0.4, 0.4],
                },
                {
                  x: 2,
                  values: [-5000, 0, 1000, 0, 0, 0, ...Array(15).fill(null), 0, -0, 0],
                },
              ],
            },
          ],
        },
      );
      assert.ok(countReads("nodeResults", 302) === 0);
    });

    it("refuses influence coefficients for both displacement and member views", async () => {
      database.read.mock.mockImplementation(async (name) =>
        name === "loadCase"
          ? { count: 1, columns: { kind: Int32Array.of(3) } }
          : { count: 0, columns: {} },
      );
      for (const kind of ["displacement", "memberDiagram"]) {
        await assert.rejects(
          session.getResult({ loadCaseId: 8, kind }),
          (error) => error instanceof Error && /influence coefficients/.test(error.message),
        );
      }
      assert.ok(countReads("nodeResults", 8) === 0);
      assert.ok(countReads("beamForces", 8) === 0);
    });

    it("keeps overlapping kinds independent and caches the most recently requested kind", async () => {
      const beamRead = deferredRead();
      const nodeRead = deferredRead();
      beamReads.set(1, beamRead);
      nodeReads.set(1, nodeRead);
      const displacement = session.getResult({ loadCaseId: 1 });
      const forces = session.getResult({ loadCaseId: 1, kind: "memberDiagram" });
      assert.notEqual(forces, displacement);
      assert.equal(session.getResult({ loadCaseId: 1, kind: "memberDiagram" }), forces);
      await Promise.all([beamRead.startedPromise, nodeRead.startedPromise]);
      beamRead.resolve({ count: 0, columns: {} });
      const latest = await forces;
      nodeRead.resolve(nodes(1));
      await displacement;
      assert.equal(session.lastResult, latest);
      assert.ok(session.pendingResults.size === 0);
      assert.equal(countReads("nodeResults", 1), 1);
      assert.equal(await session.getResult({ loadCaseId: 1, kind: "memberDiagram" }), latest);
    });

    it("distinguishes numeric and string case identifiers while pending and completed", async () => {
      const numericRead = deferredRead();
      const stringRead = deferredRead();
      beamReads.set(1, numericRead);
      beamReads.set("1", stringRead);
      const numeric = session.getResult({ loadCaseId: 1, kind: "memberDiagram" });
      const string = session.getResult({ loadCaseId: "1", kind: "memberDiagram" });
      assert.notEqual(numeric, string);
      await Promise.all([numericRead.startedPromise, stringRead.startedPromise]);
      numericRead.resolve({ count: 0, columns: {} });
      stringRead.resolve({ count: 0, columns: {} });
      assert.equal((await numeric).loadCaseId, 1);
      const latest = await string;
      assert.equal(latest.loadCaseId, "1");
      assert.equal(await session.getResult({ loadCaseId: "1", kind: "memberDiagram" }), latest);
      assert.equal(
        (await session.getResult({ loadCaseId: 1, kind: "memberDiagram" })).loadCaseId,
        1,
      );
      assert.equal(countReads("beamForces", 1), 2);
      assert.equal(countReads("beamForces", "1"), 1);
    });

    it("retries a failed force read and does not cache a force read after disposal", async () => {
      const failed = deferredRead();
      beamReads.set(1, failed);
      const first = session.getResult({ loadCaseId: 1, kind: "memberDiagram" });
      const rejection = assert.rejects(
        first,
        (err) => err instanceof Error && err.message === "CDB read failed",
      );
      await failed.startedPromise;
      failed.reject(new Error("CDB read failed"));
      await rejection;
      assert.ok(session.pendingResults.size === 0);
      beamReads.delete(1);
      assert.equal(
        (await session.getResult({ loadCaseId: 1, kind: "memberDiagram" })).kind,
        "memberDiagram",
      );
      assert.equal(countReads("beamForces", 1), 2);
      const pending = deferredRead();
      beamReads.set(2, pending);
      const second = session.getResult({ loadCaseId: 2, kind: "memberDiagram" });
      const closed = assert.rejects(
        second,
        (err) => err instanceof Error && /session is closed/.test(err.message),
      );
      await pending.startedPromise;
      await session.dispose();
      pending.resolve({ count: 0, columns: {} });
      await closed;
      assert.equal(session.lastResult, null);
      assert.ok(session.pendingResults.size === 0);
      assert.ok(countReads("nodeResults", 2) === 0);
    });

    it("keeps the latest requested case when an earlier read finishes last", async () => {
      const earlier = deferredRead();
      const later = deferredRead();
      nodeReads.set(1, earlier);
      nodeReads.set(2, later);
      const first = session.getResult({ loadCaseId: 1 });
      const second = session.getResult({ loadCaseId: 2 });
      await Promise.all([earlier.startedPromise, later.startedPromise]);
      later.resolve(nodes(2));
      const latest = await second;
      earlier.resolve(nodes(1));
      assert.equal((await first).loadCaseId, 1);
      assert.equal(session.lastResult, latest);
      assert.equal(await session.getResult({ loadCaseId: 2 }), latest);
      assert.equal(countReads("nodeResults", 2), 1);
    });

    it("makes a repeated pending case the latest request without duplicating its read", async () => {
      const earlier = deferredRead();
      const later = deferredRead();
      nodeReads.set(1, earlier);
      nodeReads.set(2, later);
      const first = session.getResult({ loadCaseId: 1 });
      const second = session.getResult({ loadCaseId: 2 });
      assert.equal(session.getResult({ loadCaseId: 1 }), first);
      earlier.resolve(nodes(1));
      const latest = await first;
      later.resolve(nodes(2));
      await second;
      assert.equal(session.lastResult, latest);
      assert.equal(countReads("nodeResults", 1), 1);
    });

    it("respects a cached case selected again while another case is reading", async () => {
      const cached = await session.getResult({ loadCaseId: 1 });
      const later = deferredRead();
      nodeReads.set(2, later);
      const second = session.getResult({ loadCaseId: 2 });
      assert.equal(await session.getResult({ loadCaseId: 1 }), cached);
      later.resolve(nodes(2));
      await second;
      assert.equal(session.lastResult, cached);
    });

    for (const [name, reads] of [
      ["nodeResults", () => nodeReads],
      ["beamForces", () => beamReads],
    ]) {
      it(`retries a rejected ${name} read and keeps only the last successful result`, async () => {
        const cached = await session.getResult({ loadCaseId: 1 });
        const failed = deferredRead();
        reads().set(2, failed);
        const first = session.getResult({ loadCaseId: 2 });
        const duplicate = session.getResult({ loadCaseId: 2 });
        assert.equal(duplicate, first);
        const rejection = assert.rejects(
          first,
          (err) => err instanceof Error && err.message === "CDB read failed",
        );
        await failed.startedPromise;
        failed.reject(new Error("CDB read failed"));
        await rejection;
        assert.equal(session.lastResult, cached);
        assert.ok(session.pendingResults.size === 0);
        reads().delete(2);
        const retried = await session.getResult({ loadCaseId: 2 });
        assert.equal(session.lastResult, retried);
        assert.equal(countReads(name, 2), 2);
        await session.getResult({ loadCaseId: 1 });
        assert.equal(countReads("nodeResults", 1), 2);
      });

      it(`does not retain a ${name} read completed after disposal`, async () => {
        await session.getResult({ loadCaseId: 1 });
        const pending = deferredRead();
        reads().set(2, pending);
        const result = session.getResult({ loadCaseId: 2 });
        const rejection = assert.rejects(
          result,
          (err) => err instanceof Error && /session is closed/.test(err.message),
        );
        await pending.startedPromise;
        await session.dispose();
        pending.resolve(name === "nodeResults" ? nodes(2) : { count: 0, columns: {} });
        await rejection;
        assert.equal(session.lastResult, null);
        assert.ok(session.pendingResults.size === 0);
        if (name === "nodeResults") assert.ok(countReads("beamForces", 2) === 0);
        await assert.rejects(
          session.getResult({ loadCaseId: 2 }),
          (error) => error instanceof Error && /session is closed/.test(error.message),
        );
        assert.equal(database.dispose.mock.callCount(), 1);
      });
    }
  });

  it("shares a pending load-case index, retries a rejected read and caches only the successful index", async (testContext) => {
    let rejectIndex, started;
    const pending = new Promise((resolve, reject) => {
      rejectIndex = reject;
    });
    const entered = new Promise((resolve) => {
      started = resolve;
    });
    let indexReads = 0;
    const database = {
      read: testContext.mock.fn((name) =>
        name === "system"
          ? { count: 1, columns: { iprob: Int32Array.of(0), iachs: Int32Array.of(-3) } }
          : { count: 1, columns: { kind: Int32Array.of(0), rtex: ["Case 101"] } },
      ),
      keys: testContext.mock.fn((name) => {
        if (name === "loadCase" && ++indexReads === 1) {
          started();
          return pending;
        }
        return Int32Array.of(101);
      }),
      dispose: testContext.mock.fn(),
    };
    const session = new SofistikSession("main.cdb", {
      database,
      environment: { resolve: () => ({ version: "2026", edition: "educational" }) },
    });
    try {
      await session.describe();
      const first = session.getLoadCases();
      const same = session.getLoadCases();
      const rejected = assert.rejects(
        Promise.all([first, same]),
        (err) => err instanceof Error && err.message === "temporary index failure",
      );
      await entered;
      assert.equal(indexReads, 1);
      rejectIndex(new Error("temporary index failure"));
      await rejected;
      assert.equal(session.loadCasesPromise, null);
      const retried = await session.getLoadCases();
      assert.deepEqual(retried, [{ id: 101, title: "Case 101", kind: "linear", hasResults: true }]);
      assert.equal(await session.getLoadCases(), retried);
      assert.equal(indexReads, 2);
      assert.deepEqual(
        database.keys.mock.calls.map((call) => call.arguments),
        [
          ["loadCase"],
          ["loadCase"],
          ["nodeResults"],
          ["beamForces"],
          ["beamForcesWithoutPlate"],
          ["beamStresses"],
          ["beamHingeReactions"],
          ["beamStiffness"],
        ],
      );
    } finally {
      await session.dispose();
    }
  });
});

describe("SofistikSourceProvider", () => {
  it("resolves explicit and same-basename CDB sources", () => {
    const sessions = [];
    class Session {
      constructor(filePath, options) {
        sessions.push({ filePath, options });
      }
    }
    const environment = {};
    const provider = new SofistikSourceProvider({
      exists: (filePath) => path.basename(filePath) === "main.cdb",
      Session,
      environment,
    });
    const viewPath = path.resolve("views", "main.grv");
    const implicit = provider.createSession({
      filePath: viewPath,
      viewDocument: { getData: () => ({ title: "Main" }) },
    });
    assert.equal(implicit instanceof Session, true);
    assert.deepEqual(sessions[0], {
      filePath: path.resolve("views", "main.cdb"),
      options: { title: "Main", environment, filePath: viewPath },
    });

    const explicit = provider.resolveSource({ source: "../data/model.cdb" }, viewPath);
    assert.equal(explicit, path.resolve("data", "model.cdb"));
    assert.equal(provider.resolveSource({ source: "model.inp" }, viewPath), null);
  });
});

describe("session disposal during description", () => {
  it("does not complete description after its native session is disposed", async (testContext) => {
    let resolveSystem, started;
    const entered = new Promise((resolve) => {
      started = resolve;
    });
    const database = {
      read: () => {
        started();
        return new Promise((resolve) => {
          resolveSystem = resolve;
        });
      },
      dispose: testContext.mock.fn(),
    };
    const session = new SofistikSession("model.cdb", {
      database,
      environment: { resolve: () => ({ version: "2026", edition: "professional" }) },
    });
    const description = session.describe();
    await entered;
    await session.dispose();
    resolveSystem({ count: 1, columns: { iprob: Int32Array.of(0), iachs: Int32Array.of(3) } });
    await assert.rejects(
      description,
      (error) => error instanceof Error && /session is closed/.test(error.message),
    );
    assert.equal(session.described, false);
  });
});
