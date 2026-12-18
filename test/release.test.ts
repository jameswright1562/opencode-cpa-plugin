import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { releaseMetadata } from "../scripts/release-metadata"
import { checkPackage, readPackReport } from "../scripts/check-package"
import {
  compareStableVersions,
  nextPatchVersion,
  publicationState,
  prepareAutomaticRelease,
  reusableReleaseTag,
  verifyPublishedVersion,
} from "../scripts/release-automation"

test("automatic tags preserve main, retries resume, and delayed old pushes cannot roll back code", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cpa-release-test-"))
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], { cwd: directory, stderr: "pipe" })
    if (result.exitCode !== 0) throw new Error(result.stderr.toString())
    return result.stdout.toString().trim()
  }
  try {
    git("init", "-b", "main")
    git("config", "user.name", "Release test")
    git("config", "user.email", "release-test@example.test")
    writeFileSync(join(directory, "package.json"), JSON.stringify({ name: "release-test", version: "0.1.0" }))
    git("add", "package.json")
    git("commit", "-m", "Source change")
    const source = git("rev-parse", "HEAD")
    const prepared = await prepareAutomaticRelease(directory, source, async () => ({ versions: { "0.1.0": {} } }))
    expect(prepared).toEqual({ tag: "v0.1.1", version: "0.1.1", reused: false })
    expect(git("rev-parse", "main")).toBe(source)
    expect(git("rev-parse", "v0.1.1^")).toBe(source)
    expect(JSON.parse(readFileSync(join(directory, "package.json"), "utf8")).version).toBe("0.1.1")
    git("checkout", "--detach", source)
    const resumed = await prepareAutomaticRelease(directory, source, async () => {
      throw new Error("A retry must not select a different version from the registry")
    })
    expect(resumed).toEqual({ ...prepared, reused: true })
    expect(git("rev-parse", "main")).toBe(source)
    expect(git("rev-list", "--count", "HEAD")).toBe("2")
    git("checkout", "main")
    writeFileSync(join(directory, "README.md"), "Earlier push")
    git("add", "README.md")
    git("commit", "-m", "Earlier push")
    const delayed = git("rev-parse", "HEAD")
    writeFileSync(join(directory, "README.md"), "Latest push")
    git("add", "README.md")
    git("commit", "-m", "Latest push")
    const latest = git("rev-parse", "HEAD")
    expect(
      (await prepareAutomaticRelease(directory, latest, async () => ({ versions: { "0.1.1": {} } }))).version,
    ).toBe("0.1.2")
    git("checkout", "--detach", delayed)
    await expect(prepareAutomaticRelease(directory, delayed, async () => ({}))).rejects.toThrow("Obsolete or divergent")
    expect(git("rev-parse", "main")).toBe(latest)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("automatic releases bump above package, npm and Git tags without prerelease interference", () => {
  expect(nextPatchVersion("0.1.0", ["0.0.0-stage", "0.1.0"], ["v0.1.0"])).toBe("0.1.1")
  expect(nextPatchVersion("0.1.0", ["0.1.12"], ["v0.2.3", "v9.0.0-beta.1", "unrelated"])).toBe("0.2.4")
  expect(nextPatchVersion("1.0.0-beta.1", [], [])).toBe("1.0.1")
  expect(nextPatchVersion("0.9.9", ["0.10.0"], ["v0.9.100"])).toBe("0.10.1")
  expect(nextPatchVersion("1.2.9007199254740992", [], [])).toBe("1.2.9007199254740993")
  expect(() => nextPatchVersion("invalid", [], [])).toThrow()
  expect(compareStableVersions("1.0.0", "0.999.999")).toBe(1)
})

test("a rerun reuses only the automatic tag associated with its exact source SHA", () => {
  const sourceCommit = "a".repeat(40)
  const tags = [
    { tag: "v0.1.1", sourceCommit },
    { tag: "v0.1.2", sourceCommit: "b".repeat(40) },
    { tag: "v0.1.3-beta.1", sourceCommit },
  ]
  expect(reusableReleaseTag(sourceCommit, tags)).toBe("v0.1.1")
  expect(reusableReleaseTag("c".repeat(40), tags)).toBeUndefined()
  expect(() => reusableReleaseTag("not-a-sha", tags)).toThrow()
  expect(() => reusableReleaseTag(sourceCommit, [...tags, { tag: "v0.2.0", sourceCommit }])).toThrow("More than one")
})

test("npm verification polls until the version and distribution tag both propagate", async () => {
  let poll = 0
  await verifyPublishedVersion(
    "release-test",
    "0.1.1",
    "latest",
    async () => {
      poll++
      return poll < 3
        ? { versions: { "0.1.1": {} }, "dist-tags": { latest: "0.1.0" } }
        : { versions: { "0.1.1": {} }, "dist-tags": { latest: "0.1.1" } }
    },
    async () => {},
  )
  expect(poll).toBe(3)

  await expect(
    verifyPublishedVersion(
      "release-test",
      "0.1.1",
      "latest",
      async () => ({ versions: { "0.1.1": {} }, "dist-tags": { latest: "0.1.0" } }),
      async () => {},
      2,
    ),
  ).rejects.toThrow("npm latest is 0.1.0; expected 0.1.1")
})

test("retries skip immutable npm versions, repair missing latest and never downgrade it", () => {
  expect(publicationState("0.1.1", ["0.1.0"])).toEqual({
    already_published: false,
    dist_tag: "latest",
    repair_tag: false,
  })
  expect(publicationState("0.1.1", ["0.1.0", "0.1.1"], { latest: "0.1.1" })).toEqual({
    already_published: true,
    dist_tag: "latest",
    repair_tag: false,
  })
  expect(publicationState("0.1.1", ["0.1.0", "0.1.1"], { latest: "0.1.0" }).repair_tag).toBe(true)
  expect(() => publicationState("0.1.0", ["0.1.0", "0.2.0"])).toThrow("backwards")
  expect(publicationState("0.2.0-beta.1", ["0.1.0"], { latest: "0.1.0" }).dist_tag).toBe("next")
})

test("release versions match their tag and prereleases never use npm latest", () => {
  expect(releaseMetadata("0.1.0", "v0.1.0", false)).toEqual({ version: "0.1.0", dist_tag: "latest" })
  expect(releaseMetadata("0.2.0-beta.1", "v0.2.0-beta.1", true).dist_tag).toBe("next")
  expect(releaseMetadata("1.0.0-rc.0", "v1.0.0-rc.0").dist_tag).toBe("next")
  expect(() => releaseMetadata("0.1.0", "v0.2.0")).toThrow("must match")
  expect(() => releaseMetadata("0.1.0-beta.1", "v0.1.0-beta.1", false)).toThrow("prerelease flag")
  expect(() => releaseMetadata("0.1.0", "v0.1.0", true)).toThrow("prerelease flag")
  for (const invalid of ["01.1.0", "1.0", "1.0.0-beta.01", "1.0.0+build", "1.0.0\n", "1.0.0\nmalicious=value"])
    expect(() => releaseMetadata(invalid, `v${invalid}`)).toThrow()
})

const manifest = {
  name: "opencode-cpa-plugin",
  version: "0.1.0",
  exports: { ".": "./src/index.ts", "./gui-experimental": "./dist/gui/plugin.toml" },
}
const pack = {
  name: manifest.name,
  version: manifest.version,
  filename: "opencode-cpa-plugin-0.1.0.tgz",
  files: ["src/index.ts", "dist/gui/plugin.toml", "dist/gui/init.js", "package.json", "README.md", "LICENSE"].map(
    (path) => ({
      path,
    }),
  ),
}

test("package reports accept npm 11 arrays and npm 12 package-name maps without skipping validation", () => {
  for (const report of [[pack], { [pack.name]: pack }]) {
    const packed = readPackReport(JSON.stringify(report))
    expect(packed).toEqual(pack)
    expect(checkPackage(manifest, packed)).toBe(pack.filename)
    const missingEntry = { ...pack, files: pack.files.filter((file) => file.path !== "dist/gui/plugin.toml") }
    const invalid = Array.isArray(report) ? [missingEntry] : { [pack.name]: missingEntry }
    expect(() => checkPackage(manifest, readPackReport(JSON.stringify(invalid)))).toThrow("Missing published entry")
  }
})

test("package reports reject empty, multi-package, and malformed JSON structures", () => {
  for (const report of [[], {}, [pack, pack], { first: pack, second: pack }])
    expect(() => readPackReport(JSON.stringify(report))).toThrow("Expected exactly one packed package")
  for (const report of [null, 1, "text", { error: { message: "pack failed" } }, [null], [{ ...pack, files: [{}] }]])
    expect(() => readPackReport(JSON.stringify(report))).toThrow("Invalid")
  expect(() => readPackReport("not JSON")).toThrow()
})

test("release packaging requires every entry point and excludes preview, tests and unrelated data", () => {
  expect(checkPackage(manifest, pack)).toBe(pack.filename)
  expect(() =>
    checkPackage(manifest, { ...pack, files: pack.files.filter((file) => file.path !== "dist/gui/init.js") }),
  ).toThrow("Missing published entry")
  const legacy = { ...manifest, exports: { ...manifest.exports, "./gui-experimental": "./dist/gui.cjs" } }
  expect(() => checkPackage(legacy, pack)).toThrow("The desktop export must point to plugin.toml")
  for (const path of ["dist/preview/index.html", "test/accounts.test.ts", ".env", "accounts/auth.json"])
    expect(() => checkPackage(manifest, { ...pack, files: [...pack.files, { path }] })).toThrow(
      "Unexpected published file",
    )
  expect(() => checkPackage(manifest, { ...pack, version: "9.9.9" })).toThrow("identity mismatch")
  expect(() => checkPackage(manifest, { ...pack, filename: "../unexpected.tgz" })).toThrow("archive filename")
})
