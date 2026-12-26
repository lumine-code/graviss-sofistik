const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const isCloseTo = require("../support/is-close-to");
const { buildGeometry } = require("../../lib/model-geometry");
const { groupOf } = require("@lumine-code/sofistik-reader");
const { buildFilterTypes, readGroups, readSecondaryGroups } = require("../../lib/geometry/filters");
const { defaultLocalAxes, gravityVector } = require("../../lib/geometry/frames");
const {
  ineffectiveAreas,
  platesShape,
  polygonShape,
  readSection,
  roundShape,
} = require("../../lib/geometry/sections");
const {
  readAxialElements,
  readBeams,
  readCouplings,
  readQuads,
  readSprings,
} = require("../../lib/geometry/elements");
const { readNodes, restraintsOf } = require("../../lib/geometry/nodes");

// The reader answers in columns, so the fixtures here are columns too.
function read(count, columns) {
  return { count, columns };
}

describe("readNodes", () => {
  it("keeps the model's coordinates and turns fixed degrees of freedom into supports", () => {
    const { nodes, supports, numbers } = readNodes(
      read(3, {
        nr: Int32Array.from([101, 102, -1]),
        xyz: Float32Array.from([0, 0, 0, 1.5, -2, 3, 9, 9, 9]),
        // KFIX names the degrees of freedom a node has, so a missing bit is a
        // restraint. 63 is free, 56 leaves the three displacements fixed.
        kfix: Int32Array.from([63, 56, 63]),
      }),
    );

    assert.deepEqual(nodes, [
      { id: 101, x: 0, y: 0, z: 0 },
      { id: 102, x: 1.5, y: -2, z: 3 },
    ]);
    assert.deepEqual(supports, [
      { id: "node-102", nodeId: 102, restraints: [true, true, true, false, false, false] },
    ]);
    assert.deepEqual(numbers, new Set([101, 102]));
  });

  it("reads a free node as no support at all", () => {
    assert.equal(restraintsOf(63), null);
    assert.deepEqual(restraintsOf(0), [true, true, true, true, true, true]);
  });
});

describe("readBeams", () => {
  it("declares the straight displaced segment used by SOFiSTiK Graphics", () => {
    const elements = readBeams(
      read(1, {
        nr: Int32Array.of(10),
        node: Int32Array.of(1, 2),
        nref: Int32Array.of(0),
        t: Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1),
      }),
      new Set([1, 2]),
    );
    assert.equal(elements[0].lineInterpolation, "linear");
  });
});

describe("readQuads", () => {
  it("reads a triangle as three corners and drops what it cannot resolve", () => {
    const numbers = new Set([1, 2, 3, 4]);
    const elements = readQuads(
      read(3, {
        nr: Int32Array.from([10, 11, 12]),
        // A triangle repeats its last corner; the third element names a node the
        // model does not have.
        node: Int32Array.from([1, 2, 3, 4, 1, 2, 3, 3, 1, 2, 99, 99]),
        mat: Int32Array.from([1, 1, 1]),
        nra: Int32Array.from([1, 1, 1]),
        thick: Float32Array.from([0.2, 0, 0, 0, 0, -0.3, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
        t: Float32Array.from(Array.from({ length: 27 }, (unused, index) => index % 9)),
      }),
      numbers,
    );

    assert.deepEqual(
      elements.map(({ id, nodeIds }) => ({ id, nodeIds })),
      [
        { id: "quad-10", nodeIds: [1, 2, 3, 4] },
        { id: "quad-11", nodeIds: [1, 2, 3] },
      ],
    );
    assert.deepEqual(
      elements.map(({ surfaceInterpolation }) => surfaceInterpolation),
      ["linear", "linear"],
    );
    // Stored as float32, so compared as float32.
    assert.ok(isCloseTo(elements[0].thickness, 0.2, 6));
    // A negative thickness is a sign convention, not a missing value.
    assert.ok(isCloseTo(elements[1].thickness, 0.3, 6));
    assert.deepEqual(elements[0].localAxes.x, [0, 1, 2]);
  });
});

describe("section shapes", () => {
  it("reads a circle, a ring and a tube out of the one record that carries them", () => {
    // The second int says which of the three the record describes.
    assert.deepEqual(
      roundShape(
        read(1, { ir: Int32Array.of(0), d: Float32Array.of(0.25), t: Float32Array.of(0) }),
      ),
      {
        kind: "circle",
        diameter: 0.5,
      },
    );
    const ring = roundShape(
      read(1, { ir: Int32Array.of(1), d: Float32Array.of(0.25), t: Float32Array.of(0.2) }),
    );
    assert.equal(ring.kind, "tube");
    assert.ok(isCloseTo(ring.diameter, 0.5, 6));
    assert.ok(isCloseTo(ring.thickness, 0.05, 6));
    const tube = roundShape(
      read(1, { ir: Int32Array.of(2), d: Float32Array.of(0.4), t: Float32Array.of(0.05) }),
    );
    assert.equal(tube.kind, "tube");
    assert.ok(isCloseTo(tube.diameter, 0.4, 6));
    assert.ok(isCloseTo(tube.thickness, 0.05, 6));
    assert.equal(
      roundShape(
        read(1, { ir: Int32Array.of(2), d: Float32Array.of(0.1), t: Float32Array.of(0.9) }),
      ),
      null,
    );
    assert.equal(roundShape(read(0, {})), null);
  });

  it("keeps every polygon of a composed section, and every point of each", () => {
    // IDP carries the polygon number above a flag byte. The flags are
    // bookkeeping — effectiveness, generation, the closing vertex —
    // and none of them moves a point. Section 11 of the field model is the
    // shape of the bug this pins: a plate whose points carry effectiveness
    // bits, a deck of another material, and the web between them. Dropping
    // flagged points lost the plate; keeping one polygon lost the rest.
    const point = (polygon, flag) => (polygon << 8) | flag;
    const shape = polygonShape(
      read(17, {
        idp: Int32Array.from([
          point(1, 28),
          point(1, 28),
          point(1, 28),
          point(1, 92),
          point(1, 92),
          point(1, 28),
          point(1, 156),
          point(3, 0),
          point(3, 0),
          point(3, 0),
          point(3, 0),
          point(3, 128),
          point(4, 0),
          point(4, 0),
          point(4, 0),
          point(4, 0),
          point(4, 128),
        ]),
        y: Float32Array.from([
          -1, 1, 1, 0.13, -0.13, -1, -1, -1, 1, 1, -1, -1, -0.13, 0.13, 0.16, -0.16, -0.13,
        ]),
        z: Float32Array.from([
          -0.12, -0.12, 0, 0, 0, 0, -0.12, -0.293, -0.293, -0.12, -0.12, -0.293, 0, 0, 0.72, 0.72,
          0,
        ]),
      }),
    );
    assert.equal(shape.kind, "polygon");
    assert.equal(shape.parts.length, 3);
    assert.deepEqual(
      shape.parts.map((part) => part.points.length),
      [6, 4, 4],
    );
    // The closing vertex repeats the first and is dropped; the flagged points
    // in the middle of the plate are kept, corners like any other. Stored as
    // float32, so compared as float32.
    assert.ok(isCloseTo(shape.parts[0].points[3][0], 0.13, 6));
    assert.ok(shape.parts[0].points[3][1] === 0);
  });

  it("reads an inner boundary as a hole of the area it lies inside", () => {
    const point = (polygon, flag) => (polygon << 8) | flag;
    const shape = polygonShape(
      read(8, {
        idp: Int32Array.from([
          point(1, 0),
          point(1, 0),
          point(1, 0),
          point(1, 0),
          point(2, 1),
          point(2, 1),
          point(2, 1),
          point(2, 129),
        ]),
        y: Float32Array.from([0, 4, 4, 0, 1, 2, 1, 1]),
        z: Float32Array.from([0, 0, 4, 4, 1, 1, 2, 1]),
      }),
    );
    assert.equal(shape.points.length, 4);
    assert.equal(shape.holes.length, 1);
    assert.equal(shape.holes[0].length, 3);
    assert.equal("parts" in shape, false);
  });

  it("lets a generated polygon stand in only when nothing was drawn", () => {
    const point = (polygon, flag) => (polygon << 8) | flag;
    const columns = (polygons) =>
      read(polygons.length * 3, {
        idp: Int32Array.from(
          polygons.flatMap((number) => [point(number, 0), point(number, 0), point(number, 0)]),
        ),
        y: Float32Array.from(polygons.flatMap((number) => [number, number + 1, number])),
        z: Float32Array.from(polygons.flatMap(() => [0, 0, 1])),
      });
    // Polygons numbered from 100 repeat the drawn ones and are left out.
    assert.equal(polygonShape(columns([1, 100])).points.length, 3);
    assert.equal("parts" in polygonShape(columns([1, 100])), false);
    // With nothing drawn they are all there is, and better than nothing.
    assert.equal(polygonShape(columns([100])).points.length, 3);
  });

  it("keeps a profile's generated opening and excludes its zero-material input polygon", () => {
    // main-5.cdb stores the RHS outline as polygon 2, its input void as
    // zero-material polygon 3, and the resulting inner boundary as polygon 100.
    const shape = polygonShape(
      read(12, {
        idp: Int32Array.from([512, 512, 512, 640, 768, 768, 768, 896, 25601, 25601, 25601, 25729]),
        mno: Int32Array.from([1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1]),
        y: Float32Array.from([0, 4, 0, 0, 1, 2, 1, 1, 1, 2, 1, 1]),
        z: Float32Array.from([0, 0, 4, 0, 1, 1, 2, 1, 1, 1, 2, 1]),
      }),
    );
    assert.deepEqual(shape, {
      kind: "polygon",
      points: [
        [0, 0],
        [4, 0],
        [0, 4],
      ],
      holes: [
        [
          [1, 1],
          [2, 1],
          [1, 2],
        ],
      ],
    });
  });

  it("draws the tessellated fillet without either tangent intersection point", () => {
    // AQUA writes the theoretical sharp corner before and after the fillet.
    // The second copy is generated, but both still carry TP (32) and neither
    // lies on the section's boundary.
    const shape = polygonShape(
      read(10, {
        idp: Int32Array.from([512, 544, 576, 576, 576, 608, 512, 512, 512, 640]),
        y: Float32Array.from([0, -1, -0.75, -0.9, -1, -1, -1, -1, 1, 0]),
        z: Float32Array.from([1, 1, 1, 0.9, 0.75, 1, 0.75, -1, -1, 1]),
      }),
    );
    assert.deepEqual(shape.points, [
      [0, 1],
      [-0.75, 1],
      [Math.fround(-0.9), Math.fround(0.9)],
      [-1, 0.75],
      [-1, -1],
      [1, -1],
    ]);
  });

  it("uses a generated outer contour when only an inner boundary was drawn", () => {
    const shape = polygonShape(
      read(6, {
        idp: Int32Array.from([257, 257, 257, 25600, 25600, 25600]),
        y: Float32Array.from([1, 2, 1, 0, 4, 0]),
        z: Float32Array.from([1, 1, 2, 0, 0, 4]),
      }),
    );
    assert.deepEqual(shape.points, [
      [0, 0],
      [4, 0],
      [0, 4],
    ]);
    assert.deepEqual(shape.holes, [
      [
        [1, 1],
        [2, 1],
        [1, 2],
      ],
    ]);
  });

  it("does not cut a drawn opening twice when generated points repeat its boundary", () => {
    const shape = polygonShape(
      read(11, {
        idp: Int32Array.from([256, 256, 256, 513, 513, 513, 25601, 25601, 25601, 25601, 25601]),
        y: Float32Array.from([0, 4, 0, 1, 2, 1, 1, 1, 1.5, 2, 1.5]),
        z: Float32Array.from([0, 0, 4, 1, 1, 2, 1, 2, 1.5, 1, 1]),
      }),
    );
    assert.deepEqual(shape.holes, [
      [
        [1, 1],
        [2, 1],
        [1, 2],
      ],
    ]);
  });

  it("keeps a generated opening when a different material has a drawn opening there", () => {
    const shape = polygonShape(
      read(16, {
        idp: Int32Array.from([
          256, 256, 256, 256, 512, 512, 512, 512, 769, 769, 769, 769, 25601, 25601, 25601, 25601,
        ]),
        mno: Int32Array.from([1, 1, 1, 1, 2, 2, 2, 2, 1, 1, 1, 1, 2, 2, 2, 2]),
        y: Float32Array.from([0, 8, 8, 0, 1, 7, 7, 1, 2, 6, 6, 2, 3, 5, 5, 3]),
        z: Float32Array.from([0, 0, 8, 8, 1, 1, 7, 7, 2, 2, 6, 6, 3, 3, 5, 5]),
      }),
    );
    assert.equal(shape.parts.length, 2);
    assert.equal(shape.parts[0].holes.length, 1);
    assert.deepEqual(shape.parts[1].holes, [
      [
        [3, 3],
        [5, 3],
        [5, 5],
        [3, 5],
      ],
    ]);
  });

  describe("solid circular boundaries", () => {
    function circles(rows) {
      return read(rows.length, {
        id: Int32Array.from(rows, () => 102),
        mno: Int32Array.from(rows, (row) => row[0]),
        itp: Int32Array.from(rows, (row) => row[1]),
        y: Float32Array.from(rows, (row) => row[2]),
        z: Float32Array.from(rows, (row) => row[3]),
        r: Float32Array.from(rows, (row) => row[4]),
        ri: Float32Array.from(rows, (row) => row[5] || 0),
        uc: Float32Array.from(rows, () => 0),
      });
    }

    function span(points, axis) {
      const values = points.map((point) => point[axis]);
      return Math.max(...values) - Math.min(...values);
    }

    function center(points, axis) {
      return points.reduce((sum, point) => sum + point[axis], 0) / points.length;
    }

    function area(points) {
      return (
        Math.abs(
          points.reduce((sum, [y, z], index) => {
            const [nextY, nextZ] = points[(index + 1) % points.length];
            return sum + y * nextZ - nextY * z;
          }, 0),
        ) / 2
      );
    }

    it("reads section 51's circular PROF boundaries instead of inferring a rectangle", () => {
      // AQUA stores the CHSC 193.7 x 8 profile as an outer circle, a signed
      // inner boundary and a zero-material copy of the input void.
      const section = readSection(51, {
        ...read(1, {
          a: Float32Array.of(0.004667150788009167),
          iy: Float32Array.of(2.0155375750618987e-5),
          iz: Float32Array.of(2.0155375750618987e-5),
          mno: Int32Array.of(1),
        }),
        circle: circles([
          [1, 1, 0, 0, 0.09685000032],
          [1, -1, 0, 0, -0.088849999],
          [0, 1, 0, 0, 0.088849999],
        ]),
      });
      const shape = section.shape;
      assert.equal(shape.kind, "polygon");
      assert.equal(shape.inferred, undefined);
      assert.equal(shape.parts, undefined);
      assert.equal(shape.points.length, 128);
      assert.equal(shape.holes.length, 1);
      assert.equal(shape.holes[0].length, 128);
      assert.ok(isCloseTo(span(shape.points, 0), 0.1937, 7));
      assert.ok(isCloseTo(span(shape.points, 1), 0.1937, 7));
      assert.ok(isCloseTo((span(shape.points, 0) - span(shape.holes[0], 0)) / 2, 0.008, 7));
      const materialArea = area(shape.points) - area(shape.holes[0]);
      assert.ok(Math.abs(materialArea / section.area - 1) < 0.0005);
    });

    it("preserves an offset ring and its directly stored inner radius", () => {
      const shape = polygonShape(null, circles([[1, 1, 1.5, -0.75, 0.4, 0.3]]));
      assert.equal(shape.kind, "polygon");
      assert.equal(shape.holes.length, 1);
      for (const points of [shape.points, shape.holes[0]]) {
        assert.ok(isCloseTo(center(points, 0), 1.5, 7));
        assert.ok(isCloseTo(center(points, 1), -0.75, 7));
      }
      assert.ok(isCloseTo(span(shape.points, 0), 0.8, 6));
      assert.ok(isCloseTo(span(shape.holes[0], 0), 0.6, 6));
      const materialArea = area(shape.points) - area(shape.holes[0]);
      assert.ok(Math.abs(materialArea / (Math.PI * (0.4 ** 2 - 0.3 ** 2)) - 1) < 0.0005);
    });

    it("keeps polygon and circular components in the same solid section", () => {
      const shape = polygonShape(
        read(4, {
          idp: Int32Array.from([256, 256, 256, 256]),
          mno: Int32Array.from([1, 1, 1, 1]),
          y: Float32Array.from([-1, 1, 1, -1]),
          z: Float32Array.from([-1, -1, 1, 1]),
        }),
        circles([[1, 1, 3, 0, 0.5, 0.25]]),
      );
      assert.equal(shape.parts.length, 2);
      const polygon = shape.parts.find((part) => part.points.length === 4);
      assert.deepEqual(polygon.points, [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ]);
      const ring = shape.parts.find((part) => part !== polygon);
      assert.ok(isCloseTo(center(ring.points, 0), 3, 7));
      assert.ok(isCloseTo(span(ring.points, 0), 1, 7));
      assert.equal(ring.holes.length, 1);
      assert.ok(isCloseTo(span(ring.holes[0], 0), 0.5, 7));
    });

    it("assigns each circular opening to its material rather than an overlapping component", () => {
      const shape = polygonShape(
        read(4, {
          idp: Int32Array.from([256, 256, 256, 256]),
          mno: Int32Array.from([2, 2, 2, 2]),
          y: Float32Array.from([-2, 2, 2, -2]),
          z: Float32Array.from([-1, -1, 1, 1]),
        }),
        circles([
          [1, 1, -0.75, 0, 0.5],
          [3, 1, -0.75, 0, 0.3],
          [1, -1, -0.75, 0, -0.2],
          [1, 1, 0.75, 0, 0.5],
          [1, -1, 0.75, 0, -0.2],
        ]),
      );
      assert.equal(shape.parts.length, 4);
      const tubes = shape.parts.filter((part) => Math.abs(span(part.points, 0) - 1) < 1e-6);
      assert.equal(tubes.length, 2);
      for (const tube of tubes) {
        assert.equal(tube.holes.length, 1);
        assert.ok(isCloseTo(center(tube.holes[0], 0), center(tube.points, 0), 7));
        assert.ok(isCloseTo(span(tube.holes[0], 0), 0.4, 6));
      }
      // The smaller disk covers an opening geometrically but is another
      // material. Neither it nor the surrounding slab owns the tube's void.
      for (const part of shape.parts.filter((part) => !tubes.includes(part))) {
        assert.deepEqual(part.holes || [], []);
      }
    });

    it("skips circular records without finite centers or nonzero finite radii", () => {
      const shape = polygonShape(
        null,
        circles([
          [1, 1, Number.NaN, 0, 0.5],
          [1, 1, 0, Infinity, 0.5],
          [1, 1, 0, 0, Number.NaN],
          [1, 1, 0, 0, Infinity],
          [1, 1, 0, 0, 0],
          [1, 1, 2, 3, 0.5],
        ]),
      );
      assert.equal(shape.parts, undefined);
      assert.equal(shape.points.length, 128);
      assert.equal(
        shape.points.every((point) => point.every(Number.isFinite)),
        true,
      );
      assert.ok(isCloseTo(center(shape.points, 0), 2, 7));
      assert.ok(isCloseTo(center(shape.points, 1), 3, 7));
    });
  });

  it("reads a thin-walled section as the plates it is welded from", () => {
    // Section 71 of the field model: a welded plate girder. The web stops at
    // the inner face of each flange and both flanges are split at the web, so
    // the bands abut and the plates tile the section exactly.
    const shape = platesShape(
      read(5, {
        idp: Int32Array.from([7, 7, 7, 7, 7]),
        ya: Float32Array.from([0, -0.13, 0, -0.13, 0]),
        za: Float32Array.from([-0.498, -0.5065, -0.5065, 0.5065, 0.5065]),
        ye: Float32Array.from([0, 0, 0.13, 0, 0.13]),
        ze: Float32Array.from([0.498, -0.5065, -0.5065, 0.5065, 0.5065]),
        t: Float32Array.from([0.01, 0.017, 0.017, 0.017, 0.017]),
        wa: Float32Array.from([-0.02, -0.01, 0, 0.01, 0]),
        we: Float32Array.from([0.02, 0, -0.01, 0, 0.01]),
      }),
    );
    assert.equal(shape.kind, "plates");
    assert.equal(shape.plates.length, 5);
    assert.ok(isCloseTo(shape.plates[0].thickness, 0.01, 6));
    assert.ok(isCloseTo(shape.plates[0].from[1], -0.498, 6));
    assert.ok(isCloseTo(shape.plates[0].to[1], 0.498, 6));
    assert.ok(isCloseTo(shape.plates[0].unitWarping[0], -0.02, 6));
    assert.ok(isCloseTo(shape.plates[0].unitWarping[1], 0.02, 6));
    // The area the plates cover is the area the section has.
    const material = shape.plates.reduce(
      (total, { from, to, thickness }) =>
        total + Math.hypot(to[0] - from[0], to[1] - from[1]) * thickness,
      0,
    );
    assert.ok(isCloseTo(material, 0.0188, 5));
  });

  it("drops a plate with no thickness or no length, and has nothing to draw without one", () => {
    const plates = (t, ye) =>
      platesShape(
        read(1, {
          idp: Int32Array.of(0),
          ya: Float32Array.of(0),
          za: Float32Array.of(0),
          ye: Float32Array.of(ye),
          ze: Float32Array.of(0),
          t: Float32Array.of(t),
        }),
      );
    assert.equal(plates(0.01, 0.5).plates.length, 1);
    assert.equal(plates(0, 0.5), null);
    assert.equal(plates(0.01, 0), null);
    assert.equal(platesShape(read(0, {})), null);
    assert.equal(platesShape(undefined), null);
  });

  it("keeps one copy when the CDB repeats an identical plate", () => {
    const panels = read(4, {
      idp: Int32Array.from([0, 0, 0, 1024]),
      ya: Float32Array.from([0, 0, 0.5, 1]),
      za: Float32Array.from([0, 0, 0, 0]),
      ye: Float32Array.from([1, 1, 1, 0.5]),
      ze: Float32Array.from([0, 0, 0, 0]),
      t: Float32Array.from([0.01, 0.01, 0.02, 0.02]),
    });
    // Coincident records can intentionally represent separate layers. When
    // the section area counts all four, all four stay.
    assert.equal(platesShape(panels, 0.04).plates.length, 4);
    const shape = platesShape(panels, 0.02);

    // The first duplicate is identical; the second names the same run in the
    // opposite direction. Neither adds a second layer of material.
    assert.equal(shape.plates.length, 2);
    assert.deepEqual(shape.plates[0].from, [0, 0]);
    assert.deepEqual(shape.plates[0].to, [1, 0]);
    assert.ok(isCloseTo(shape.plates[0].thickness, 0.01, 8));
    assert.deepEqual(shape.plates[1].from, [0.5, 0]);
    assert.deepEqual(shape.plates[1].to, [1, 0]);
    assert.ok(isCloseTo(shape.plates[1].thickness, 0.02, 8));
    const area = shape.plates.reduce(
      (total, { from, to, thickness }) =>
        total + Math.hypot(to[0] - from[0], to[1] - from[1]) * thickness,
      0,
    );
    assert.ok(isCloseTo(area, 0.02, 8));

    // Flags on a repeated record still describe the one physical plate.
    const areas = ineffectiveAreas(shape, { panels, columns: { a: Float32Array.of(0.02) } });
    assert.equal(areas.length, 1);
    assert.ok(isCloseTo(areas[0].points[0][0], 0.5, 8));
    assert.ok(isCloseTo(areas[0].points[0][1], 0.01, 8));
    assert.ok(isCloseTo(areas[0].points[2][0], 1, 8));
    assert.ok(isCloseTo(areas[0].points[2][1], -0.01, 8));
  });

  it("lets a generated plate stand in only when nothing was drawn", () => {
    const columns = (flags) =>
      read(flags.length, {
        idp: Int32Array.from(flags),
        ya: Float32Array.from(flags.map((unused, index) => index)),
        za: Float32Array.from(flags.map(() => 0)),
        ye: Float32Array.from(flags.map((unused, index) => index + 1)),
        ze: Float32Array.from(flags.map(() => 0)),
        t: Float32Array.from(flags.map(() => 0.01)),
      });
    // A plate SOFiSTiK generated repeats what was drawn, the same way a
    // generated polygon does.
    assert.equal(platesShape(columns([7, 64])).plates.length, 1);
    assert.equal(platesShape(columns([64, 64])).plates.length, 2);
  });

  it("reads the part of a section that does not carry as the area it stands in", () => {
    // AQUA splits a plate the non-effective boundary crosses and marks the
    // piece, so the mark is already cut to the section: the second plate here
    // is the lower half of a web, and the third is a flange.
    const panels = read(3, {
      idp: Int32Array.from([512, 1280, 1024]),
      ya: Float32Array.from([0, 0, -0.13]),
      za: Float32Array.from([-0.498, -0.2602, 0.5065]),
      ye: Float32Array.from([0, 0, 0.13]),
      ze: Float32Array.from([-0.2602, 0.498, 0.5065]),
      t: Float32Array.from([0.01, 0.01, 0.017]),
    });
    const shape = platesShape(panels);
    // The shape is still the whole section; the marks take nothing out of it.
    assert.equal(shape.plates.length, 3);
    assert.equal("nonEffective" in shape.plates[1], false);

    const areas = ineffectiveAreas(shape, { panels });
    assert.equal(areas.length, 2);
    // A plate's area is the band it occupies, which is what the shape has the
    // viewer draw from its line and its thickness.
    assert.deepEqual(
      areas[0].points.map((point) => point.map((value) => Number(value.toFixed(4)))),
      [
        [-0.005, -0.2602],
        [-0.005, 0.498],
        [0.005, 0.498],
        [0.005, -0.2602],
      ],
    );
    assert.equal(areas[1].points.length, 4);

    // A section nothing was taken out of says nothing.
    assert.equal(
      ineffectiveAreas(shape, {
        panels: read(1, {
          idp: Int32Array.of(1),
          ya: Float32Array.of(0),
          za: Float32Array.of(-0.5),
          ye: Float32Array.of(0),
          ze: Float32Array.of(0.5),
          t: Float32Array.of(0.01),
        }),
      }),
      null,
    );
    // Nor does a shape whose records carry no marks at all.
    assert.equal(ineffectiveAreas({ kind: "rectangle" }, { panels }), null);
    assert.equal(ineffectiveAreas(null, {}), null);
  });

  it("reads a polygon marked non-effective as the area it encloses", () => {
    // A composite deck whose slab is left out: every point of that polygon
    // carries the bits, and the polygons of the girder below it carry none.
    const point = (polygon, flag) => (polygon << 8) | flag;
    const polygon = read(9, {
      idp: Int32Array.from([
        point(1, 28),
        point(1, 28),
        point(1, 28),
        point(1, 156),
        point(3, 0),
        point(3, 0),
        point(3, 0),
        point(3, 0),
        point(3, 128),
      ]),
      y: Float32Array.from([-1, 1, 1, -1, -1, 1, 1, -1, -1]),
      z: Float32Array.from([-0.12, -0.12, 0, -0.12, -0.293, -0.293, -0.12, -0.12, -0.293]),
    });
    const shape = polygonShape(polygon);
    assert.equal(shape.parts.length, 2);

    const areas = ineffectiveAreas(shape, { polygon });
    assert.equal(areas.length, 1);
    assert.equal(areas[0].points.length, 3);
    assert.ok(isCloseTo(areas[0].points[0][1], -0.12, 6));
  });

  it("falls back to the rectangle the section's own stiffness implies", () => {
    const section = readSection(
      12,
      read(1, {
        a: Float32Array.of(0.06),
        iy: Float32Array.of(0.00045),
        iz: Float32Array.of(0.0002),
        mno: Int32Array.of(3),
      }),
    );
    assert.equal(section.id, 12);
    assert.equal(section.materialId, 3);
    assert.equal(section.shape.kind, "rectangle");
    assert.equal(section.shape.inferred, true);
    // Only with nothing stored: a section that names its plates is read from
    // them rather than from the stiffness they add up to.
    const walled = readSection(12, {
      ...read(1, {
        a: Float32Array.of(0.06),
        iy: Float32Array.of(0.00045),
        iz: Float32Array.of(0.0002),
        mno: Int32Array.of(3),
      }),
      panels: read(1, {
        idp: Int32Array.of(7),
        ya: Float32Array.of(0),
        za: Float32Array.of(-0.15),
        ye: Float32Array.of(0),
        ze: Float32Array.of(0.15),
        t: Float32Array.of(0.01),
      }),
    });
    assert.equal(walled.shape.kind, "plates");
    assert.ok(isCloseTo(section.shape.height, 0.3, 5));
    assert.ok(isCloseTo(section.shape.width, 0.2, 5));
  });
});

describe("readQuads eccentricity", () => {
  // Four corners of a square in the XY plane, wound so the right-handed normal
  // of the node order is +Z.
  const nodesById = new Map([
    [1, { id: 1, x: 0, y: 0, z: 0 }],
    [2, { id: 2, x: 1, y: 0, z: 0 }],
    [3, { id: 3, x: 1, y: 1, z: 0 }],
    [4, { id: 4, x: 0, y: 1, z: 0 }],
  ]);
  const numbers = new Set([1, 2, 3, 4]);
  // Local z is +Z, so it agrees with the node order.
  const alignedAxes = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  // Local z is -Z, so it does not.
  const opposedAxes = [1, 0, 0, 0, -1, 0, 0, 0, -1];

  function quad(nra, axes = alignedAxes) {
    return readQuads(
      read(1, {
        nr: Int32Array.from([10]),
        node: Int32Array.from([1, 2, 3, 4]),
        mat: Int32Array.from([1]),
        nra: Int32Array.from([nra]),
        thick: Float32Array.from([0.4, 0, 0, 0, 0]),
        t: Float32Array.from(axes),
      }),
      numbers,
      nodesById,
    )[0];
  }

  it("reads an eccentricity flag as half a thickness off the node plane", () => {
    // A plain quad is meshed through its own middle and is not offset at all.
    assert.equal(quad(1).offset, undefined);

    // Eccentric one way or the other puts the element's surface half a
    // thickness away from the nodes — "upside" being the physical above, which
    // in a gravity-down frame is against local z.
    assert.ok(isCloseTo(quad(1 | 64).offset, -0.2, 6));
    assert.ok(isCloseTo(quad(1 | 128).offset, 0.2, 6));

    // Claiming both is claiming neither: there is no side to pick.
    assert.equal(quad(1 | 64 | 128).offset, undefined);
  });

  it("measures the eccentricity the way the viewer will", () => {
    // SOFiSTiK measures it along the element's stored local z and Graviss along
    // the right-handed normal of the node order. Where those oppose, passing
    // the distance through unchanged would offset the element the wrong way.
    assert.ok(isCloseTo(quad(1 | 64, opposedAxes).offset, 0.2, 6));
    assert.ok(isCloseTo(quad(1 | 128, opposedAxes).offset, -0.2, 6));
  });

  it("has nothing to offset without a thickness", () => {
    const thin = readQuads(
      read(1, {
        nr: Int32Array.from([10]),
        node: Int32Array.from([1, 2, 3, 4]),
        mat: Int32Array.from([1]),
        nra: Int32Array.from([1 | 64]),
        thick: Float32Array.from([0, 0, 0, 0, 0]),
        t: Float32Array.from(alignedAxes),
      }),
      numbers,
      nodesById,
    )[0];
    assert.equal(thin.offset, undefined);
  });
});

describe("readQuads thickness", () => {
  const nodesById = new Map([
    [1, { id: 1, x: 0, y: 0, z: 0 }],
    [2, { id: 2, x: 1, y: 0, z: 0 }],
    [3, { id: 3, x: 1, y: 1, z: 0 }],
    [4, { id: 4, x: 0, y: 1, z: 0 }],
  ]);
  const numbers = new Set([1, 2, 3, 4]);

  function quad(thick, nra = 1) {
    return readQuads(
      read(1, {
        nr: Int32Array.from([10]),
        node: Int32Array.from([1, 2, 3, 4]),
        mat: Int32Array.from([1]),
        nra: Int32Array.from([nra]),
        thick: Float32Array.from(thick),
        t: Float32Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1]),
      }),
      numbers,
      nodesById,
    )[0];
  }

  it("reads the middle thickness and the four node thicknesses behind it", () => {
    // THICK stores the middle value first and the node values after it. A
    // plate of one thickness stores it once, in the middle.
    assert.ok(isCloseTo(quad([0.3, 0, 0, 0, 0]).thickness, 0.3, 6));
    // Node values all saying the same thing are that one thickness.
    assert.ok(isCloseTo(quad([0.3, 0.3, 0.3, 0.3, 0.3]).thickness, 0.3, 6));

    // Unequal node values are an element that tapers, and every corner is
    // carried — reading the middle as a corner shifted the whole run by one
    // and turned a continuous taper into steps.
    const tapered = quad([0.4, 0.2, 0.2, 0.6, 0.6]).thickness;
    assert.equal(tapered.length, 4);
    assert.ok(isCloseTo(tapered[0], 0.2, 6));
    assert.ok(isCloseTo(tapered[2], 0.6, 6));

    // With the orthotropic bit set the four are stiffnesses, not thicknesses.
    assert.ok(isCloseTo(quad([0.3, 9, 9, 9, 9], 1 | 256).thickness, 0.3, 6));

    // A negative node slot names a plate-stiffness section rather than
    // measuring anything, so only the middle is a thickness.
    assert.ok(isCloseTo(quad([0.3, -12, 0.2, 0.2, 0.2]).thickness, 0.3, 6));

    // No thickness at all is an element with none, not one of nothing.
    assert.equal(quad([0, 0, 0, 0, 0]).thickness, undefined);
  });

  it("makes a tapering element eccentric by half of each of its corners", () => {
    // The nodes sit on one face of the plate, so the surface is half a
    // thickness away from them — and on a plate that tapers, half of a
    // different thickness at every corner.
    const offset = quad([0.4, 0.2, 0.2, 0.6, 0.6], 1 | 64).offset;
    assert.equal(offset.length, 4);
    assert.ok(isCloseTo(offset[0], -0.1, 6));
    assert.ok(isCloseTo(offset[2], -0.3, 6));

    // A plate of one thickness is eccentric by one distance, as it always was.
    assert.ok(isCloseTo(quad([0.4, 0, 0, 0, 0], 1 | 64).offset, -0.2, 6));
    assert.ok(isCloseTo(quad([0.4, 0, 0, 0, 0], 1 | 128).offset, 0.2, 6));
  });
});

describe("readAxialElements", () => {
  const nodesById = new Map([
    [1, { id: 1, x: 0, y: 0, z: 0 }],
    [2, { id: 2, x: 4, y: 0, z: 0 }],
    [3, { id: 3, x: 4, y: 3, z: 0 }],
  ]);

  it("reads a truss or a cable as the span between its nodes, and the section it carries", () => {
    const columns = {
      // The third names a node the model does not have, the fourth spans one
      // node twice, and the fifth is not an element at all.
      nr: Int32Array.from([11, 12, 13, 14, 0]),
      node: Int32Array.from([1, 2, 2, 3, 1, 99, 2, 2, 0, 0]),
      nrq: Int32Array.from([52, 0, 52, 52, 52]),
    };
    const options = { kind: "truss", gravity: null };

    assert.deepEqual(readAxialElements(read(5, columns), new Set([1, 2, 3]), nodesById, options), [
      { id: "truss-11", number: 11, kind: "truss", nodeIds: [1, 2], sectionId: 52 },
      // A member naming no section is drawn on its centreline rather than
      // dropped: it is still a member, and the picture says what is known.
      { id: "truss-12", number: 12, kind: "truss", nodeIds: [2, 3] },
    ]);

    // The two records are stored alike, so one reader serves both and only the
    // kind it is read as differs.
    assert.deepEqual(
      readAxialElements(read(1, columns), new Set([1, 2]), nodesById, {
        kind: "cable",
        gravity: null,
      }),
      [{ id: "cable-11", number: 11, kind: "cable", nodeIds: [1, 2], sectionId: 52 }],
    );
  });

  it("gives an axial member the frame a beam of the same axis would have stored", () => {
    const [element] = readAxialElements(
      read(1, {
        nr: Int32Array.of(11),
        node: Int32Array.of(1, 2),
        nrq: Int32Array.of(52),
        // T is the axis alone, which the viewer already has from the two
        // nodes. There is no frame in the record to read.
        t: Float32Array.of(1, 0, 0),
      }),
      new Set([1, 2]),
      nodesById,
      { kind: "truss", gravity: [0, 0, 1] },
    );
    // The member runs along global x and gravity along global z, so the frame
    // is the identity - which is what the database stores for the beams
    // running the same way.
    assert.deepEqual(element.localAxes, { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] });
  });
});

describe("defaultLocalAxes", () => {
  it("turns a signed gravity axis into the direction gravity acts in", () => {
    assert.deepEqual(gravityVector(3), [0, 0, 1]);
    assert.deepEqual(gravityVector(-2), [0, -1, 0]);
    assert.deepEqual(gravityVector(1), [1, 0, 0]);
    // A model whose system record says nothing usable has no down to measure
    // against, and a frame invented without one would be worse than none.
    assert.equal(gravityVector(0), null);
    assert.equal(gravityVector(4), null);
    assert.equal(gravityVector(undefined), null);
  });

  it("points the local z the way down looks in the member's own cross-section", () => {
    const gravity = [0, 0, 1];
    // Horizontal: z is gravity itself, exactly as the beams of the field
    // models store it.
    assert.deepEqual(defaultLocalAxes([1, 0, 0], gravity), {
      x: [1, 0, 0],
      y: [0, 1, 0],
      z: [0, 0, 1],
    });
    assert.deepEqual(defaultLocalAxes([0, 1, 0], gravity), {
      x: [0, 1, 0],
      y: [-1, 0, 0],
      z: [0, 0, 1],
    });

    // Sloping: gravity with the run along the member taken out of it. A real
    // beam of this axis stores y [0, 1, 0] and z [-0.8939, 0, 0.4483].
    const sloping = defaultLocalAxes([0.4483, 0, 0.8939], gravity);
    assert.ok(isCloseTo(sloping.y[0], 0, 6));
    assert.ok(isCloseTo(sloping.y[1], 1, 6));
    assert.ok(isCloseTo(sloping.z[0], -0.8939, 4));
    assert.ok(isCloseTo(sloping.z[2], 0.4483, 4));

    // Reversing the member turns y round with it and leaves z alone, so a
    // section stands the same way up whichever end its nodes were given from.
    assert.deepEqual(defaultLocalAxes([-1, 0, 0], gravity), {
      x: [-1, 0, 0],
      y: [0, -1, 0],
      z: [0, 0, 1],
    });
  });

  it("takes the limit for a member running along gravity", () => {
    // Straight down there is no y square to both, so the limit is taken in the
    // plane of gravity and the first global axis that is not gravity. The
    // columns of a real database store this frame.
    assert.deepEqual(defaultLocalAxes([0, 0, 1], [0, 0, 1]), {
      x: [0, 0, 1],
      y: [0, 1, 0],
      z: [-1, 0, 0],
    });
  });
});

describe("readSprings", () => {
  const numbers = new Set([1, 2]);

  it("reads a spring between two nodes and one held against the ground", () => {
    const elements = readSprings(
      read(4, {
        nr: Int32Array.from([1, 2, 3, 0]),
        // The second node is zero for a grounded spring, and the fourth record
        // is not a spring at all.
        node: Int32Array.from([1, 2, 1, 0, 1, 0, 0, 0]),
        t: Float32Array.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]),
        cp: Float32Array.from([1000, 0, 0, 0]),
        cq: Float32Array.from([250, 0, 0, 0]),
        cm: Float32Array.from([0, 0, 500, 0]),
      }),
      numbers,
    );

    assert.deepEqual(
      elements.map(({ id, kind, nodeIds }) => ({ id, kind, nodeIds })),
      [
        { id: "spring-1", kind: "spring", nodeIds: [1, 2] },
        { id: "spring-2", kind: "spring", nodeIds: [1] },
      ],
    );
    // A spring that spans two nodes needs no direction; one that does not is
    // drawn along the one it works in.
    assert.equal(elements[0].direction, undefined);
    assert.deepEqual(elements[1].direction, [0, 0, 1]);
    // A spring holding a translation is drawn as the coil it is; the kind is
    // only read the other way for one that holds nothing but a rotation.
    assert.equal(elements[0].rotational, undefined);
    assert.equal(elements[1].rotational, undefined);
    assert.equal(elements[0].stiffness, 1000);
    assert.equal(elements[0].transverseStiffness, 250);
    assert.equal(elements[1].stiffness, undefined);
  });

  it("reads a spring that resists only rotation as one that turns", () => {
    const elements = readSprings(
      read(2, {
        nr: Int32Array.from([1, 2]),
        node: Int32Array.from([1, 2, 1, 2]),
        t: Float32Array.from([0, 0, 1, 0, 0, 1]),
        // The first holds a rotation and nothing else; the second holds both,
        // and a coil is the truer picture of that.
        cp: Float32Array.from([0, 1000]),
        cq: Float32Array.from([0, 0]),
        cm: Float32Array.from([500, 500]),
      }),
      numbers,
    );
    assert.equal(elements[0].rotational, true);
    assert.equal(elements[1].rotational, undefined);
    assert.equal(elements[0].stiffness, undefined);
    assert.equal(elements[0].rotationalStiffness, 500);
    assert.equal(elements[1].stiffness, 1000);
    assert.equal(elements[1].rotationalStiffness, 500);
  });

  it("drops a grounded spring with no direction to draw it along", () => {
    const elements = readSprings(
      read(1, {
        nr: Int32Array.from([1]),
        node: Int32Array.from([1, 0]),
        t: Float32Array.from([0, 0, 0]),
        cp: Float32Array.from([1000]),
        cq: Float32Array.from([0]),
        cm: Float32Array.from([0]),
      }),
      numbers,
    );
    assert.deepEqual(elements, []);
  });
});

describe("buildGeometry", () => {
  it("builds the model without an unavailable optional record", async () => {
    // Only a declared unavailable record is optional; transport and decoding
    // failures must remain visible to the caller.
    const empty = { count: 0, columns: {} };
    const database = {
      async read(name) {
        if (name === "couplings") {
          const error = new Error("Unavailable coupling record");
          error.code = "ERR_CDB_RECORD_UNAVAILABLE";
          throw error;
        }
        if (name === "nodes") {
          return {
            count: 1,
            columns: {
              nr: Int32Array.of(1),
              xyz: Float32Array.of(0, 0, 0),
              kfix: Int32Array.of(0),
            },
          };
        }
        return empty;
      },
      async keys() {
        return [];
      },
    };
    const geometry = await buildGeometry(database);
    assert.equal(geometry.nodes.length, 1);
    assert.deepEqual(geometry.elements, []);
  });
});

describe("readCouplings", () => {
  const numbers = new Set([1, 2, 3]);

  it("preserves the packed constraint group independently of node and element numbering", () => {
    const elements = readCouplings(
      read(2, {
        ktl: Int32Array.of(600021, 600022),
        nr: Int32Array.of(1, 1),
        kr: Int32Array.of(2, 0, 2, 0),
      }),
      numbers,
    );
    const types = buildFilterTypes(elements, [], 1000);
    assert.equal(elements.length, 1);
    assert.equal(elements[0].filterValues.group, 60);
    assert.deepEqual(types.find(({ id }) => id === "group").kinds, ["coupling"]);
  });

  it("reads a constrained node and the node it is held to", () => {
    const elements = readCouplings(
      read(5, {
        // KTL packs the kind with the depth and the group; every kind that
        // names a partner is a coupling to draw.
        ktl: Int32Array.from([1, 2, 3, 31, 8]),
        nr: Int32Array.from([1, 1, 2, 3, 1]),
        // A constraint tying a node to a symmetry plane names no partner, and
        // one naming a node the model does not have names nothing either.
        kr: Int32Array.from([2, 0, 2, 3, 0, 0, 0, 0, 99, 0]),
      }),
      numbers,
    );

    assert.deepEqual(
      elements.map(({ id, kind, nodeIds }) => ({ id, kind, nodeIds })),
      [{ id: "coupling-1-2", kind: "coupling", nodeIds: [1, 2] }],
    );
  });

  it("draws one link between a pair however many degrees of freedom tie it", () => {
    // Six constrained degrees of freedom is six records and one coupling.
    const elements = readCouplings(
      read(6, {
        ktl: Int32Array.from([1, 2, 3, 4, 5, 6]),
        nr: Int32Array.from([1, 1, 1, 1, 1, 1]),
        kr: Int32Array.from([2, 0, 2, 0, 2, 0, 2, 0, 2, 0, 2, 0]),
      }),
      numbers,
    );
    assert.equal(elements.length, 1);
    // And the pair reads the same whichever end was constrained.
    const mirrored = readCouplings(
      read(2, {
        ktl: Int32Array.from([1, 1]),
        nr: Int32Array.from([1, 2]),
        kr: Int32Array.from([2, 0, 1, 0]),
      }),
      numbers,
    );
    assert.deepEqual(
      mirrored.map(({ id }) => id),
      ["coupling-1-2"],
    );
  });
});

describe("groups and filter types", () => {
  it("derives an element's group from its number and the divisor", () => {
    // SOFiSTiK stores no membership: the help states it as arithmetic, which is
    // why a group record is read for its name and never for its contents.
    assert.equal(groupOf(110001, 10000, []), 11);
    assert.equal(groupOf(130001, 10000, []), 13);
    assert.equal(groupOf(9999, 10000, []), null);
    // An element with no number of its own - a coupling - is in no group.
    assert.equal(groupOf(undefined, 10000, []), null);
    assert.equal(groupOf(0, 10000, []), null);
  });

  it("falls back to the interval each group begins at when there is no divisor", () => {
    // "BASE(NGRP) <= NR < BASE(NGRP+1)", and the base is the group's own
    // smallest element number.
    const bases = [
      { ng: 1, min: 1 },
      { ng: 5, min: 500 },
      { ng: 9, min: 900 },
    ];
    assert.equal(groupOf(1, 0, bases), 1);
    assert.equal(groupOf(499, 0, bases), 1);
    assert.equal(groupOf(500, 0, bases), 5);
    assert.equal(groupOf(1200, 0, bases), 9);
  });

  it("reads a group's name from the whole record and not the short one", () => {
    // A group is written once entire and again for each element type it holds;
    // the short form carries no name and would otherwise arrive as a nameless
    // duplicate of the group it belongs to.
    const read = {
      count: 3,
      columns: {
        ng: Int32Array.from([11, 11, 12]),
        typ: Int32Array.from([0, 100, 0]),
        min: Int32Array.from([110000, 110000, 120000]),
        text: ["Deck", "", "Piers"],
      },
    };
    assert.deepEqual(readGroups(read), [
      { ng: 11, min: 110000, title: "Deck" },
      { ng: 12, min: 120000, title: "Piers" },
    ]);
  });

  it("names the dimensions a model is divided along and what each element holds", () => {
    const elements = [
      { id: "beam-110001", kind: "beam", number: 110001, referenceAxis: 7 },
      { id: "truss-110002", kind: "truss", number: 110002, referenceAxis: 7 },
      { id: "quad-130001", kind: "shell", number: 130001 },
      { id: "coupling-1-2", kind: "coupling" },
    ];
    const filterTypes = buildFilterTypes(elements, [{ ng: 11, min: 110000, title: "Deck" }], 10000);

    assert.deepEqual(
      filterTypes.map(({ id }) => id),
      ["group", "line"],
    );
    // A numeric dimension enumerates nothing; a range says what it means
    // without a list, and only the names the source actually gave survive.
    {
      const actualFields = filterTypes[0];
      assert.deepEqual(
        {
          numeric: actualFields.numeric,
          quickFilterCode: actualFields.quickFilterCode,
          kinds: actualFields.kinds,
          values: actualFields.values,
        },
        {
          numeric: true,
          quickFilterCode: "G",
          kinds: ["beam", "shell", "truss"],
          values: [{ id: 11, title: "Deck" }],
        },
      );
    }
    // The line dimension declares only the kinds that actually held one, and
    // no values at all - the axes alone would be hundreds of untitled entries.
    {
      const actualFields = filterTypes[1];
      assert.deepEqual(
        {
          numeric: actualFields.numeric,
          quickFilterCode: actualFields.quickFilterCode,
          kinds: actualFields.kinds,
        },
        { numeric: true, quickFilterCode: "L", kinds: ["beam", "truss"] },
      );
    }
    assert.equal("values" in filterTypes[1], false);

    assert.deepEqual(elements[0].filterValues, { group: 11, line: 7 });
    assert.deepEqual(elements[2].filterValues, { group: 13 });
    // An element with no number belongs to nothing and says nothing.
    assert.equal(elements[3].filterValues, undefined);
    // The axis a member came from is how SOFiSTiK says it; the filter type is
    // how the contract does, so the one it was read from does not survive.
    assert.equal("referenceAxis" in elements[0], false);
  });

  it("names no dimension a model has nothing for", () => {
    assert.deepEqual(buildFilterTypes([{ id: "quad-1", kind: "shell" }], [], 10000), []);
  });

  it("reads secondary groups as the many-valued names they are", () => {
    const elements = [
      { id: "beam-110001", kind: "beam", number: 110001 },
      { id: "beam-110002", kind: "beam", number: 110002 },
      { id: "quad-130001", kind: "shell", number: 130001 },
    ];
    const membership = new Map([
      ["beam:110001", ["PP", "DECK"]],
      ["shell:130001", ["DECK"]],
    ]);
    const filterTypes = buildFilterTypes(elements, [], 0, membership);
    const secondary = filterTypes.find(({ id }) => id === "secondaryGroup");
    // Named rather than numbered, and an element may be in several at once -
    // the CDB help is explicit - so the dimension is many-valued.
    {
      const actualFields = secondary;
      assert.deepEqual(
        {
          title: actualFields.title,
          quickFilterCode: actualFields.quickFilterCode,
          multiple: actualFields.multiple,
          kinds: actualFields.kinds,
          values: actualFields.values,
        },
        {
          title: "Secondary group",
          quickFilterCode: "SG",
          multiple: true,
          kinds: ["beam", "shell"],
          values: [{ id: "DECK" }, { id: "PP" }],
        },
      );
    }
    assert.deepEqual(elements[0].filterValues.secondaryGroup, ["PP", "DECK"]);
    assert.equal(elements[1].filterValues, undefined);
  });

  it("declares one quick-filter prefix per available source dimension, including one-kind dimensions", () => {
    const elements = [{ id: "beam-110001", kind: "beam", number: 110001, referenceAxis: 7 }];
    const types = buildFilterTypes(
      elements,
      [{ ng: 11, min: 110000, title: "Deck" }],
      10000,
      new Map([["beam:110001", ["DECK"]]]),
    );
    assert.deepEqual(
      types.map(({ id, quickFilterCode, kinds }) => ({ id, quickFilterCode, kinds })),
      [
        { id: "group", quickFilterCode: "G", kinds: ["beam"] },
        { id: "line", quickFilterCode: "L", kinds: ["beam"] },
        { id: "secondaryGroup", quickFilterCode: "SG", kinds: ["beam"] },
      ],
    );
    assert.deepEqual(elements[0].filterValues, { group: 11, line: 7, secondaryGroup: ["DECK"] });
  });
});

describe("calculated secondary-group lists", () => {
  const keyPP = 0x20205050;
  const keyAA = 0x20204141;

  function calculated(ids, numbers, width) {
    return {
      count: ids.length,
      fields: [
        { name: "id", count: 1 },
        { name: "nr", count: width },
      ],
      columns: { id: Int32Array.from(ids), nr: Int32Array.from(numbers) },
    };
  }

  function groupDatabase(testContext, records) {
    return {
      keys: async () => Int32Array.from(records.keys()),
      read: testContext.mock.fn(async (name, key) => {
        assert.equal(name, "secondaryGroups");
        return records.get(key);
      }),
    };
  }

  it("decodes a real-shaped PP calculated shell range without including beams sharing its numbers", async (testContext) => {
    const elements = [
      { kind: "beam", number: 210001 },
      { kind: "shell", number: 210001 },
      { kind: "shell", number: 213486 },
      { kind: "shell", number: 213487 },
    ];
    const membership = await readSecondaryGroups(
      groupDatabase(
        testContext,
        new Map([
          [
            keyPP,
            {
              count: 1,
              columns: { id0: Int32Array.of(0), typ: Int32Array.of(16) },
              list: calculated([200], [210001, -213486], 2),
            },
          ],
        ]),
      ),
      elements,
    );
    assert.deepEqual(
      [...membership],
      [
        ["shell:210001", ["PP"]],
        ["shell:213486", ["PP"]],
      ],
    );
    const types = buildFilterTypes(elements, [], 0, membership);
    {
      const actualFields = types[0];
      assert.deepEqual(
        {
          id: actualFields.id,
          quickFilterCode: actualFields.quickFilterCode,
          multiple: actualFields.multiple,
          kinds: actualFields.kinds,
          values: actualFields.values,
        },
        {
          id: "secondaryGroup",
          quickFilterCode: "SG",
          multiple: true,
          kinds: ["shell"],
          values: [{ id: "PP" }],
        },
      );
    }
    assert.equal(elements[0].filterValues, undefined);
    assert.deepEqual(elements[1].filterValues.secondaryGroup, ["PP"]);
  });

  it("uses each merged record's stride and keeps the finished set instead of replaying original add/subtract lists", async (testContext) => {
    const elements = [
      { kind: "beam", number: 1 },
      { kind: "beam", number: 2 },
      { kind: "beam", number: 3 },
      { kind: "shell", number: 1 },
      { kind: "shell", number: 2 },
      { kind: "shell", number: 3 },
    ];
    const membership = await readSecondaryGroups(
      groupDatabase(
        testContext,
        new Map([
          [
            keyPP,
            {
              list: calculated([100, 200], [1, -2, 0, 0, 2, -3, 0, 0], 4),
              selecting: calculated([1100, 1200], [1, -9, 0, 0, 1, -3, 0, 0], 4),
              excluding: calculated([2100, 2200], [3, -9, 0, 0, 1, 0, 0, 0], 4),
            },
          ],
        ]),
      ),
      elements,
    );
    assert.deepEqual([...membership.keys()], ["beam:1", "beam:2", "shell:2", "shell:3"]);
  });

  it("preserves overlapping names and recognizes only the supported SDK element-family identifiers", async (testContext) => {
    const kinds = ["beam", "truss", "cable", "spring", "shell", "coupling"];
    const elements = kinds.map((kind) => ({ kind, number: 1 }));
    const membership = await readSecondaryGroups(
      groupDatabase(
        testContext,
        new Map([
          [
            keyPP,
            {
              list: calculated(
                [100, 150, 160, 170, 200, 20, 120, 300, 999],
                new Array(9).fill(1),
                1,
              ),
            },
          ],
          [keyAA, { list: calculated([200, 200], [1, 1], 1) }],
        ]),
      ),
      elements,
    );
    assert.deepEqual(
      [...membership.keys()],
      ["beam:1", "truss:1", "cable:1", "spring:1", "shell:1"],
    );
    assert.deepEqual(membership.get("shell:1"), ["PP", "AA"]);
    assert.equal(membership.has("coupling:1"), false);
  });

  it("does not guess unresolved references or enumerate sparse number ranges", async (testContext) => {
    const elements = [
      { kind: "shell", number: 1 },
      { kind: "shell", number: 1_000_000_000 },
    ];
    const membership = await readSecondaryGroups(
      groupDatabase(
        testContext,
        new Map([
          [
            keyPP,
            {
              list: calculated([200, 200], [1, -1_000_000_000, 0, 0, -32, 1], 3),
            },
          ],
        ]),
      ),
      elements,
    );
    assert.deepEqual([...membership.keys()], ["shell:1", "shell:1000000000"]);
    assert.equal(
      await readSecondaryGroups(
        groupDatabase(
          testContext,
          new Map([
            [
              keyAA,
              {
                list: calculated([200], [0, -32, 1], 3),
              },
            ],
          ]),
        ),
        elements,
      ),
      null,
    );
  });
});

describe("geometry read failures", () => {
  for (const name of ["couplings", "groups", "secondaryGroups"]) {
    it(`propagates ${name} corruption and transport failures`, async () => {
      const empty = { count: 0, columns: {} };
      const database = {
        async read(kind) {
          if (kind === name) throw new Error("Native decoding failed");
          return empty;
        },
        async keys(kind) {
          if (kind === name) throw new Error("Native decoding failed");
          return [];
        },
      };
      await assert.rejects(
        buildGeometry(database),
        (error) => error instanceof Error && error.message === "Native decoding failed",
      );
    });
  }
});
