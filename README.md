# graviss-sofistik

Read finite element models from SOFiSTiK CDB databases.

> **NOTE**: This package is not an official SOFiSTiK product and is not affiliated with or endorsed by SOFiSTiK AG.

## Features

- **Database geometry**: reads nodes, beams, trusses, cables, shells, springs and the way they act, couplings, restraints, exact section contours, per-corner thicknesses, and element-local axes from `.cdb` databases.
- **Section detail**: preserves solid and thin-walled PROF contours, circular openings, placement and rotation, including profiles combined with polygons or plates, and marks the material excluded by NEFF rules.
- **Axial member orientation**: gives a truss or a cable the local frame a beam of the same axis would have stored, since the record stores none, so an asymmetric section stands the way up the model means it to.
- **Analysis results**: provides member force, torsion, warping, deformation, bedding, stiffness, stress, strain, thrust-line and hinge diagrams with source-defined quantities and units, preserving concentrated-load jumps, material identities and missing data.
- **Model divisions**: registers groups, secondary groups and structural lines as filter types the viewer can narrow a model by, with the numbers SOFiMSHC shows - group membership is the element number over the divisor the system record states, and a secondary group is the calculated element list stored under its four-character name. Quick filters use `G` for groups, `SG` for secondary groups and `L` for structural lines; `GB11` narrows group 11 to beams, and `SG:DECK` names a secondary group.
- **Eccentric shells**: reads a quad's eccentricity flags as the offset the element is drawn at, measured the way the viewer measures it.
- **Coordinate-system fidelity**: reads the CDB gravity axis so Graviss can orient navigation and reference graphics without changing model coordinates, and falls back to the convention the system type names where a database declares no gravity at all.
- **Source discovery**: resolves an explicit relative source or a same-basename `.cdb` database beside a `.grv` document.
- **Data only, through an isolated reader**: supplies model data to Graviss, which owns the canvas and every command, and delegates each session to `@lumine-code/sofistik-reader`, which owns its subprocess and reads every record layout from the installation that owns the interface.

![Inspect a truss model imported from SOFiSTiK CDB with its element filters.](.github/demo.png)

## Installation

To install `graviss-sofistik` search for it in the Install pane of the Lumine settings, or run the command `lumine --install lumine-code/graviss-sofistik`.

## Services

- `graviss.source`: provided to Graviss so it can discover and read SOFiSTiK CDB databases.
- `background-tips.provider`: provided to show the model-opening capability in the empty workspace.

Database sessions use `SofistikContextResolver` from `@lumine-code/sofistik-context` directly. Only the `sofistik.def` beside the owning `.grv` selects `SOF_VERSION`, `SOF_LANGUAGE` and `SOF_EDITION`, even when its referenced CDB is elsewhere. Workspace roots and parent directories are never searched. A session opened directly from a CDB uses the definition beside that database. Without an adjacent declared year, the newest installed release under `C:\Program Files\SOFiSTiK` applies; a native reader with no installed release refuses to open. File headers and environment-package settings are ignored. Professional is the default edition. The selected interface remains fixed until the session is reopened. Geometry and result reads use the reader's `variable-tail` policy: layouts come from installed release headers, and only documented optional tails are accepted. The adapter never requests an assumed prefix. Native transport and decoding failures propagate; only explicitly unavailable optional records are omitted. Unknown declared quantity codes fail SI conversion rather than being displayed with an unverified unit.

## Development

Geometry projection is separated into nodes, element topology, local frames, sections and filters; result projection separates load-case selection, nodal fields, beam deformations and member diagrams. The [SOFiSTiK result catalogue](docs/sofistik-results.md) records the implemented DATEN families, quantity mappings, units, missing-data rules and result domains that need separate interpretation. Positive forces and moments follow the local right-handed axes on the positive section face, as defined in the SOFiSTiK STAR2 manual, section 2.2. CDB layout decoding, native ownership, identifier encodings, bit fields, group arithmetic and quantity conversion belong to `@lumine-code/sofistik-reader` and are consumed through its public API.

`npm run test:unit` runs the projection and session suites on every supported platform. `npm run test:integration` exercises package activation and adjacent-file context in Lumine. `npm test` runs both suites. Set `SOFISTIK_TEST_CDB_DIR` to the directory containing the private CDB test models to enable the optional native checks on Windows. The tests use the educational SOFiSTiK 2026 interface by default. Set `SOFISTIK_TEST_VERSION=2027` to run them against the 2027 interface.

## Contributing

Got ideas to make this package better, found a bug, or want to help add new features? Just drop your thoughts on GitHub. Any feedback is welcome!
