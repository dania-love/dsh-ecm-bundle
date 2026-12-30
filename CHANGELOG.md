# Changelog

All notable changes to `dsh-ecm-bundle` are documented here.
Format: [Keep a Changelog](https://keepachangelog.com/), versioning: SemVer.

## [0.2.0] - 2026-12-30

### Generalization (breaking for private forks, no-op for the default install)
- **One shared root resolver** (`shared/ecm-config.js` + `tools/ecm_paths.py`): all three plugins
  and all Python tools resolve the data root in the same order: `ECM_ROOT` env > plugin/config
  `root` > `$DSH_HOME/ecm` > `~/.dsh/ecm`. `DSH_HOME` defaults to `~/.dsh`. No machine path,
  user name, drive letter, or author-specific lane is hardcoded any more.
- **Project identity is configurable**: `project_id` (default `default`) and `project_name`
  (default `工程`) in `ecm.config.json`; `ECM_PROJECT` overrides the id. The old hardcoded
  `ENG-DECOUPLE` project directory is gone. Existing 0.1.x data can be renamed with
  `10-上下文矩阵/projects/ENG-DECOUPLE` → `projects/<your id>`.
- **Exclusion index is config-driven** (`ecm.config.json` → `exclude`): `cwdPrefixes`,
  `lanes`, `sessionIds`, `anchors`. Default only excludes the DSH-internal profile/session
  directories and `lane=deny`. The QQ/pet/whale-sense anchor scan was removed from the
  open-source tool.
- **Privacy scan is config-driven** (`ecm.config.json` → `privacy`): explicit `tokens` and
  `tokenSources` (`numbers` / `names` / `session-ids`). With no privacy config the scan is a
  structural pass with zero tokens instead of reaching into private QQ/pet files.
- **Isolation directory** is derived from the data root (`<parent>/ecm-isolation`, override
  with `ECM_ISOLATION`); the fixed `E:\...` path is gone. Evidence copies stay outside the
  ECM data surface.
- **Audit tolerates a trimmed open-source install**: missing optional tools
  (`ecm-coverage-audit.py`, `measure-lane-prompt.py`) and the not-yet-created isolation
  directory are WARN, not FAIL. A fresh `scaffold → log-cu → finish` run ends with 0 FAIL.
- **Cross-platform path handling** in `ecm-lane-heal.py`, `ecm-exclude-sync.py`,
  `ecm-leak-scan.py` (POSIX and Windows separators/case).
- **Neutral UI labels** in the matrix panel (no `解耦工程`, `QQ/桌宠` hardcoded text). Track
  names are generic defaults and unknown tracks still pass through.
- **Writer defaults**: `denyCwd` defaults to `$DSH_HOME/profiles` and `$DSH_HOME/sessions`;
  `excludePath` defaults to the `10-上下文矩阵/_exclude-sessions.json` under the configured
  data root (derived from `dataDir`).

### Packaging / updatability
- Version bumped to **0.2.0** for the bundle and all three plugins; `CHANGELOG.md` added.
- `engines.dsh` is now declared consistently as `^0.4.0-rc.2` (bundle + all plugins).
- **Client half fixed**: the bundle root now declares `dsh.client` and exports `./client`,
  and the client module registers under the bundle package name (`dsh-ecm-bundle`). Without
  this the panel client could not be attached to the bundle package.
- `files[]` lists now match real files only (removed dangling `test/self-test.mjs`,
  `cordis.patch.yml`, `locale`, `docs`, `README-验收.md` entries in sub-packages; added
  `shared/ecm-config.js`, `CHANGELOG.md`, `tools/check-bundle.py`).
- New `tools/check-bundle.py`: checks every `files[]` entry exists, engines/client manifest,
  client registration id, and absence of hardcoded user-home paths.

### Tests
- Portable writer test updated for the new defaults + root-resolution precedence.
- New selftests: `ecm-exclude-sync.py --selftest`, `ecm-leak-scan.py --selftest` extended.
- `guided-recall.py --selftest` no longer fails on an empty store (fresh install).
- Fresh-install smoke: `ecm-scaffold.py → log-cu.py → ecm-finish.py` on a temp root: 0 FAIL.
- Matrix panel portable test extended to 18 checks (actions list/token/405/415/unknown/disabled/missing-tool).
- `ecm-session-archive.py --selftest` (7 checks: threshold filter, dry-run, move, manifest, idempotent, guard).

### Token budget (injection)
- Default injection budget `budgetChars` 800 → **600**; `summaryChars` 300 → **180**;
  `compactionChars` 120 → **80**; `liveChars` 220 → **160**. Six-column contract and the
  command lines are unchanged; on a local real-data fixture the rendered section went from
649 to 460 chars with all six columns and all command hints intact.

### Panel operator actions (DIY)
- New `GET /api/matrix-ui/actions.json` + `POST /api/matrix-ui/action.json`.
- Whitelisted actions: `build` (ecm-build.py), `probe` (col-probe.py), `finish` (ecm-finish.py),
  `audit` (ecm-audit.py). Fixed argv only; no user input reaches the command line.
- Loopback-only POST + `Content-Type: application/json` + per-process random token; single-flight
  (409 busy); per-action timeout; stdout/stderr tail returned; audit/finish exit 2 counts as success
  (WARN-only). Config: `actions` (default true), `python` (or `ECM_PYTHON`), `toolsDir`.
- Client: action bar in the panel header with in-flight state and last result message.

### Session-log archive (optional OOM mitigation)
- New `tools/ecm-session-archive.py`: dry-run by default; picks session directories ≥ `minMb`
  and older than `olderDays`; `--apply` moves them into the archive root (never deletes),
  appends `archive-manifest.jsonl`; refuses archive root inside the sessions root.
- Also configurable via `ecm.config.json` → `sessionArchive` (`sessionsRoot`, `archiveRoot`, `minMb`, `olderDays`).

### Docs
- README: 3-minute intro, operator-actions section, session-archive section, updated tool count
  (17 Python files = 15 commands + 2 helper modules), four Node test suites + new selftests.

### Known limitations (not addressed in 0.2.0)
- Coverage audit and live prompt measurement scripts are not shipped in the open-source
  bundle; the audit reports those checks as WARN.
- The bundle was verified against DSH 0.4.0-rc.2 source and with host/unit/integration tests;
  a real profile install/visual check of the panel was not performed in the build environment.
- Session archiving is a manual/schedulable tool, not a daemon; it never runs automatically.

## [0.1.0] - 2026-12-04

- Initial open-source import of `dsh-ecm-bundle`: ledger, projection, probes, injection,
  read-only panel, core Python tools, scaffold, portable tests.
