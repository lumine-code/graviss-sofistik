const { it, describe, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");

const isCloseTo = require("../support/is-close-to");
const fs = require("node:fs");
const path = require("node:path");
const { INSTALLATION_ROOT, cdbInterfacePath } = require("@lumine-code/sofistik-context");

// The development databases are read through the installed interface. They are
// local integration fixtures rather than package assets, so register each test
// only when its own database and the matching interface are present.
const VERSION = process.env.SOFISTIK_TEST_VERSION || "2026";
const EDITION = "educational";
const DLL_PATH = cdbInterfacePath(INSTALLATION_ROOT, VERSION, EDITION);

function developmentSession(databasePath) {
  const { SofistikSession } = require("../../lib/sofistik-session");
  const { SofistikEnvironment } = require("../../lib/environment");
  const environment = new SofistikEnvironment();
  return new SofistikSession(databasePath, {
    environment: {
      resolve: (filePath) => environment.resolve(filePath, { version: VERSION, edition: EDITION }),
    },
  });
}

function developmentIt(description, databaseName, body) {
  const fixtureDirectory = process.env.SOFISTIK_TEST_CDB_DIR;
  if (process.platform !== "win32" || !fixtureDirectory) return;
  if (!process.env.SOFISTIK_TEST_VERSION && !fs.existsSync(DLL_PATH)) return;
  const databasePath = path.resolve(fixtureDirectory, databaseName);
  if (fs.existsSync(databasePath)) it(description, { timeout: 30000 }, () => body(databasePath));
}

describe("graviss-sofistik package", () => {
  let main;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    const pack = await lumine.packages.activatePackage("graviss-sofistik");
    main = pack.mainModule;
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("graviss-sofistik");
  });

  it("registers no commands of its own", () => {
    const commands = lumine.commands
      .findCommands({ target: lumine.workspace.getElement() })
      .map(({ name }) => name);
    assert.deepEqual(
      commands.filter((name) => name.startsWith("graviss-sofistik:")),
      [],
    );
  });

  it("owns its resolver independently of an environment service", () => {
    assert.equal(typeof main.environment.resolver.resolve, "function");
    assert.equal(main.consumeSofistikEnvironment, undefined);
  });

  it("provides a graviss.source provider that resolves CDB databases", () => {
    const provider = main.provideGravissSource();
    assert.equal(provider, main.sourceProvider);
    assert.equal(provider.id, "graviss-sofistik");
    // Graviss opens .grv documents only; a provider registers no extension.
    assert.equal(provider.openableExtensions, undefined);

    const viewPath = path.resolve("model.grv");
    const session = provider.createSession({
      filePath: viewPath,
      viewDocument: { getData: () => ({ title: "Model", source: "model.cdb" }) },
    });
    assert.equal(session.databasePath, path.resolve("model.cdb"));
    assert.equal(
      provider.createSession({
        filePath: viewPath,
        viewDocument: { getData: () => ({ title: "Model", source: "model.inp" }) },
      }),
      null,
    );
  });

  it("replaces its service edge when the source package reactivates", async () => {
    const hubPackage = await lumine.packages.activatePackage("graviss");
    const hub = hubPackage.mainModule;
    try {
      const previous = main.provideGravissSource();
      await conditionPromise(() => hub.sourceProviders.includes(previous));
      await lumine.packages.deactivatePackage("graviss-sofistik");
      assert.equal(hub.sourceProviders.includes(previous), false);
      const current = await lumine.packages.activatePackage("graviss-sofistik");
      main = current.mainModule;
      const replacement = main.provideGravissSource();
      assert.notEqual(replacement, previous);
      await conditionPromise(() => hub.sourceProviders.includes(replacement));
      assert.deepEqual(
        hub.sourceProviders.filter(({ id }) => id === "graviss-sofistik"),
        [replacement],
      );
    } finally {
      await lumine.packages.deactivatePackage("graviss");
    }
  });

  developmentIt(
    `reads the development CDB through the installed ${VERSION} interface`,
    "main-1.cdb",
    async (databasePath) => {
      const session = developmentSession(databasePath);
      try {
        const description = await session.describe();
        assert.equal(description.model.source, `SOFiSTiK ${VERSION} ${EDITION} - ${databasePath}`);
        assert.partialDeepStrictEqual(description.capabilities.geometry, {
          sections: true,
          localAxes: true,
        });
        assert.deepEqual(Object.keys(description.capabilities), [
          "geometry",
          "results",
          "filterTypes",
        ]);
        assert.deepEqual(description.model.coordinateSystem, {
          upAxis: "-z",
          handedness: "right",
          gravityAxis: "+z",
        });
        const geometry = await session.getGeometry();
        assert.equal(geometry.nodes.length, 6583);
        assert.equal(geometry.elements.filter(({ kind }) => kind === "beam").length, 1744);
        assert.equal(geometry.elements.filter(({ kind }) => kind === "shell").length, 6420);
        assert.ok(geometry.supports.length === 0);
        assert.equal(geometry.sections.length, 6);
        assert.equal(
          geometry.sections.every(({ shape }) => shape?.kind === "polygon"),
          true,
        );
        assert.equal(
          geometry.sections.every(({ shape }) => shape.points.length >= 4),
          true,
        );
        const beams = geometry.elements.filter(({ kind }) => kind === "beam");
        assert.equal(
          beams.every(({ sectionId }) => sectionId != null),
          true,
        );
        assert.equal(new Set(beams.map(({ sectionId }) => sectionId)).size, 6);
        assert.equal(
          geometry.elements.some(({ localAxes }) => localAxes),
          true,
        );
        assert.partialDeepStrictEqual(
          geometry.nodes.find(({ id }) => id === 1),
          {
            x: 0.17000000178813934,
            y: -1.649999976158142,
            z: 0.029999999329447746,
          },
        );
      } finally {
        await session.dispose();
      }
    },
  );

  developmentIt(
    "reads PP from the native calculated shell list without selecting overlapping beams",
    "main-1.cdb",
    async (databasePath) => {
      const session = developmentSession(databasePath);
      try {
        await session.describe();
        const database = await session.getDatabase();
        const raw = await database.read("secondaryGroups", 0x20205050, {
          decodePolicy: "variable-tail",
        });
        assert.deepEqual(Array.from(raw.list.columns.id), [200]);
        assert.deepEqual(Array.from(raw.list.columns.nr), [210001, -213486]);
        const geometry = await session.getGeometry();
        // SDK SGRP_LIS_ID_QUAD=200 scopes the calculated range to QUADs. The
        // native model deliberately has BEAMs with the same element numbers.
        const from = raw.list.columns.nr[0];
        const to = -raw.list.columns.nr[1];
        const inRange = (element) => element.number >= from && element.number <= to;
        const expected = geometry.elements.filter(
          (element) => element.kind === "shell" && inRange(element),
        );
        const actual = geometry.elements.filter((element) =>
          element.filterValues?.secondaryGroup?.includes("PP"),
        );
        assert.equal(expected.length, 3486);
        assert.equal(geometry.elements.filter(inRange).length, 4006);
        assert.equal(
          geometry.elements.filter((element) => element.kind === "beam" && inRange(element)).length,
          520,
        );
        assert.deepEqual(
          actual.map(({ id }) => id),
          expected.map(({ id }) => id),
        );
        {
          const actualFields = geometry.filterTypes.find(({ id }) => id === "secondaryGroup");
          assert.deepEqual(
            {
              quickFilterCode: actualFields.quickFilterCode,
              multiple: actualFields.multiple,
              kinds: actualFields.kinds,
              values: actualFields.values,
            },
            {
              quickFilterCode: "SG",
              multiple: true,
              kinds: ["shell"],
              values: [{ id: "PP" }],
            },
          );
        }
      } finally {
        await session.dispose();
      }
    },
  );

  developmentIt("reads the solved CDB in SI", "main-1.cdb", async (databasePath) => {
    const session = developmentSession(databasePath);
    try {
      await session.describe();
      const geometry = await session.getGeometry();

      // Every element but a coupling carries the number it was written with,
      // and the group it belongs to is that number divided by the divisor the
      // system record states — 10000 in this model, so a beam numbered 110001
      // is in group 11.
      const group = geometry.filterTypes.find(({ id }) => id === "group");
      assert.equal(group.title, "Group");
      // The groups in this model are unnamed, so a numeric dimension declares
      // no value list at all - a range says what it means without one.
      assert.equal(group.numeric, true);
      assert.ok(group.kinds.length > 1);
      const beam = geometry.elements.find(({ id }) => id === "beam-110001");
      assert.equal(beam.number, 110001);
      assert.equal(beam.filterValues.group, 11);
      // A coupling has no element number; its constraint record stores its group.
      const coupling = geometry.elements.find(({ kind }) => kind === "coupling");
      assert.equal(coupling?.number, undefined);
      assert.equal(coupling?.filterValues?.group, 80);

      const loadCases = await session.getLoadCases();
      assert.ok(loadCases.length > 3);
      assert.equal(
        loadCases.every(({ hasResults }) => hasResults === true),
        true,
      );
      const selfWeight = loadCases.find(({ id }) => id === 101);
      assert.partialDeepStrictEqual(selfWeight, {
        title: "self-weight",
        kind: "linear",
        actionType: "G_1",
      });
      // A named load definition that was never solved is not a result choice.
      assert.equal(
        loadCases.find(({ id }) => id === 321),
        undefined,
      );
      // Natural frequencies are stored as the eigenmode variant of LC_CTRL,
      // not as an ordinary load-case record. They carry nodal results and keep
      // the frequency title SOFiSTiK wrote.
      const eigenmode = loadCases.find(({ id }) => id === 10101);
      assert.partialDeepStrictEqual(eigenmode, { kind: "eigenmode", hasResults: true });
      assert.match(eigenmode.title, /13\.13 Hz/);
      // A buckling mode has no sign, which is the one classification a viewer
      // acts on: it animates such a shape about zero rather than up from it.
      assert.equal(loadCases.find(({ id }) => id === 10201).kind, "buckling");

      const result = await session.getResult({ loadCaseId: 101 });
      assert.equal(result.kind, "displacement");
      assert.equal(result.components, 7);
      assert.equal(result.nodes.ids.length, geometry.nodes.length);
      assert.equal(result.nodes.values.length, geometry.nodes.length * 7);

      // The unit check, and it is physical rather than arithmetic. This is a
      // bridge under its own weight: it deflects in millimetres. A factor wrong
      // by a thousand passes every checksum and fails here.
      assert.ok(result.extent > 0.00001);
      assert.ok(result.extent < 0.5);
      assert.ok(isCloseTo(result.extent * 1000, 0.33, 1));

      // A member bends between its ends, and the stations say how.
      const stations = result.elements.find(({ id }) => id === "beam-110001").stations;
      assert.equal(stations.length, 2);
      assert.ok(stations[0].x === 0);
      assert.ok(isCloseTo(stations[1].x, 0.085, 5));
      assert.equal(
        stations.every(
          ({ u, phi, warping }) => u.length === 3 && phi.length === 3 && Number.isFinite(warping),
        ),
        true,
      );

      // Asked for again, the same field comes back rather than being re-read.
      assert.equal(await session.getResult({ loadCaseId: 101 }), result);

      const modalResult = await session.getResult({ loadCaseId: eigenmode.id });
      assert.equal(modalResult.nodes.ids.length, geometry.nodes.length);
      assert.ok(modalResult.extent > 0);
    } finally {
      await session.dispose();
    }
  });

  developmentIt(
    "reads a trussed model whose every section is welded from plates",
    "main-3.cdb",
    async (databasePath) => {
      const session = developmentSession(databasePath);
      try {
        await session.describe();
        const geometry = await session.getGeometry();
        assert.equal(geometry.nodes.length, 3001);
        assert.equal(geometry.elements.filter(({ kind }) => kind === "beam").length, 2922);
        assert.equal(geometry.elements.filter(({ kind }) => kind === "truss").length, 170);

        // Every truss names the section it carries, and every one is given the
        // frame a beam of the same axis would have stored, because the record
        // holds none. 126 of the 170 run level and 44 slope.
        const trusses = geometry.elements.filter(({ kind }) => kind === "truss");
        assert.equal(
          trusses.every(({ sectionId }) => sectionId > 0),
          true,
        );
        assert.equal(
          trusses.every(({ localAxes }) => localAxes),
          true,
        );
        // Gravity is the +z axis here, and every local z leans the way it does
        // rather than against it - which is what keeps a double angle from being
        // drawn on its back beside the beams it braces. A level one matches the
        // gravity axis exactly, which is what those beams store.
        assert.equal(
          trusses.every(({ localAxes }) => localAxes.z[2] > 0),
          true,
        );
        assert.equal(trusses.filter(({ localAxes }) => localAxes.z[2] > 0.999).length, 126);
        const beam = geometry.elements.find(({ kind }) => kind === "beam");
        assert.ok(isCloseTo(beam.localAxes.z[2], 1, 6));
        assert.deepEqual(
          new Set(trusses.map(({ sectionId }) => sectionId)),
          new Set([52, 54, 55, 73, 76, 77]),
        );

        // Not one section here is a rectangle, a tube or a polygon: all 21 are
        // thin-walled, and until the plates were read every one of them fell
        // through to the rectangle of equivalent stiffness.
        assert.equal(geometry.sections.length, 21);
        assert.equal(
          geometry.sections.every(({ shape }) => shape.kind === "plates"),
          true,
        );

        // A welded plate girder: a 10 mm web trimmed to the inner face of each
        // 260 x 17 flange, both flanges split at the web, and the web split
        // again where the non-effective boundary crosses it. The plates tile the
        // section, so their areas add up to the area the database stores.
        const girder = geometry.sections.find(({ id }) => id === 71);
        assert.equal(girder.shape.plates.length, 6);
        const spans = (plates) =>
          plates.reduce(
            (total, { from, to, thickness }) =>
              total + Math.hypot(to[0] - from[0], to[1] - from[1]) * thickness,
            0,
          );
        assert.ok(isCloseTo(spans(girder.shape.plates), girder.area, 5));

        // Half this girder does not carry: the lower flange and the web below
        // z = -0.2602, marked non-effective for bending about the section's own
        // y. The shape is still the whole of it and the areas name the part that
        // is drawn but not counted.
        assert.equal(girder.ineffective.length, 3);
        const ineffective = girder.ineffective.reduce(
          (total, { points }) =>
            total +
            Math.abs(
              points.reduce((twice, point, index) => {
                const next = points[(index + 1) % points.length];
                return twice + point[0] * next[1] - next[0] * point[1];
              }, 0),
            ) /
              2,
          0,
        );
        assert.ok(isCloseTo(ineffective, 0.012, 5));
        // Every one of them lies below the boundary, in the half of the section
        // the rule names.
        assert.equal(
          girder.ineffective.every(({ points }) => points.every(([, z]) => z >= -0.2602)),
          true,
        );
        // And a section nothing was taken out of says nothing at all.
        assert.equal(geometry.sections.filter(({ ineffective: areas }) => areas).length, 1);
      } finally {
        await session.dispose();
      }
    },
  );

  developmentIt(
    "keeps the seventh beam degree of freedom and its unit-warping section data",
    "main-4.cdb",
    async (databasePath) => {
      const session = developmentSession(databasePath);
      try {
        await session.describe();
        const geometry = await session.getGeometry();
        const plateSections = geometry.sections.filter(({ shape }) => shape?.kind === "plates");
        assert.ok(plateSections.length > 0);
        const warpedPlates = plateSections.flatMap(({ shape }) =>
          shape.plates.filter(({ unitWarping }) => unitWarping?.some((value) => value !== 0)),
        );
        assert.ok(warpedPlates.length > 0);
        assert.equal(
          warpedPlates.every(({ unitWarping }) => unitWarping.every(Number.isFinite)),
          true,
        );

        const result = await session.getResult({ loadCaseId: 10201 });
        assert.equal(result.components, 7);
        let largestNodeWarping = 0;
        for (let at = 6; at < result.nodes.values.length; at += result.components) {
          largestNodeWarping = Math.max(largestNodeWarping, Math.abs(result.nodes.values[at]));
        }
        assert.ok(largestNodeWarping > 0);
        const largestStationWarping = Math.max(
          ...result.elements.flatMap(({ stations }) =>
            stations.map(({ warping }) => Math.abs(warping)),
          ),
        );
        assert.ok(largestStationWarping > 0);
      } finally {
        await session.dispose();
      }
    },
  );

  developmentIt(
    "reads solid PROF contours, their generated openings and force-only load cases",
    "main-5.cdb",
    async (databasePath) => {
      const session = developmentSession(databasePath);
      const polygonArea = (points) =>
        Math.abs(
          points.reduce((sum, [y, z], index) => {
            const [nextY, nextZ] = points[(index + 1) % points.length];
            return sum + y * nextZ - nextY * z;
          }, 0),
        ) / 2;
      try {
        await session.describe();
        const geometry = await session.getGeometry();
        for (const [id, width, height] of [
          [11, 0.16, 0.16],
          [21, 0.16, 0.16],
          [31, 0.14, 0.14],
          [41, 0.16, 0.152],
        ]) {
          const section = geometry.sections.find((entry) => entry.id === id);
          const shape = section.shape;
          assert.equal(shape.kind, "polygon");
          assert.equal(shape.inferred, undefined);
          assert.equal(shape.parts, undefined);
          assert.equal(shape.holes?.length || 0, id === 41 ? 0 : 1);
          const ys = shape.points.map(([y]) => y);
          const zs = shape.points.map(([, z]) => z);
          assert.ok(isCloseTo(Math.max(...ys) - Math.min(...ys), width, 6));
          assert.ok(isCloseTo(Math.max(...zs) - Math.min(...zs), height, 6));
          const area =
            polygonArea(shape.points) -
            (shape.holes || []).reduce((sum, hole) => sum + polygonArea(hole), 0);
          assert.ok(isCloseTo(area, section.area, 8));
        }
        const result = await session.getResult({ loadCaseId: 302 });
        assert.ok(result.nodes.ids.length > 0);
        assert.ok(result.extent > 0);
        assert.deepEqual(result.elements || [], []);
      } finally {
        await session.dispose();
      }
    },
  );

  developmentIt(
    "excludes inactive groups and their couplings in each analysed system",
    "main-5.cdb",
    async (databasePath) => {
      const session = developmentSession(databasePath);
      try {
        await session.describe();
        const geometry = await session.getGeometry();
        const inactiveGroups = new Set([51, 55, 56, 60, 61, 62, 71, 72, 90, 91, 92, 93]);
        assert.equal(geometry.elements.length, 2244);
        assert.equal(
          geometry.elements.filter((element) => element.filterValues?.group === 60).length,
          99,
        );
        for (const loadCaseId of [4011, 4012, 5011, 5012]) {
          const result = await session.getResult({ loadCaseId });
          const active = new Set(result.activeElementIds);
          assert.equal(active.size, 855);
          const counts = {};
          for (const element of geometry.elements) {
            assert.equal(active.has(element.id), !inactiveGroups.has(element.filterValues?.group));
            if (active.has(element.id)) counts[element.kind] = (counts[element.kind] || 0) + 1;
          }
          assert.deepEqual(counts, { beam: 798, spring: 31, coupling: 26 });
        }
        const complete = await session.getResult({ loadCaseId: 302 });
        assert.equal(new Set(complete.activeElementIds).size, geometry.elements.length);
        const partialAgain = await session.getResult({ loadCaseId: 4011 });
        assert.equal(partialAgain.activeElementIds.length, 855);
      } finally {
        await session.dispose();
      }
    },
  );
});
