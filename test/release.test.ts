import { expect, test } from "bun:test"
import { releaseMetadata } from "../scripts/release-metadata"
import { checkPackage } from "../scripts/check-package"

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
  exports: { ".": "./src/index.ts", "./gui-experimental": "./dist/gui-experimental.cjs" },
}
const pack = {
  name: manifest.name,
  version: manifest.version,
  filename: "opencode-cpa-plugin-0.1.0.tgz",
  files: ["src/index.ts", "dist/gui-experimental.cjs", "package.json", "README.md", "LICENSE"].map((path) => ({
    path,
  })),
}

test("release packaging requires every entry point and excludes preview, tests and unrelated data", () => {
  expect(checkPackage(manifest, pack)).toBe(pack.filename)
  expect(() =>
    checkPackage(manifest, { ...pack, files: pack.files.filter((file) => file.path !== "dist/gui-experimental.cjs") }),
  ).toThrow("Missing published entry")
  for (const path of ["dist/preview/index.html", "test/accounts.test.ts", ".env", "accounts/auth.json"])
    expect(() => checkPackage(manifest, { ...pack, files: [...pack.files, { path }] })).toThrow(
      "Unexpected published file",
    )
  expect(() => checkPackage(manifest, { ...pack, version: "9.9.9" })).toThrow("identity mismatch")
  expect(() => checkPackage(manifest, { ...pack, filename: "../unexpected.tgz" })).toThrow("archive filename")
})
