import { appendFileSync } from "node:fs"
import { posix } from "node:path"

type Manifest = { name: string; version: string; exports: Record<string, string> }
type PackedPackage = { name: string; version: string; filename: string; files: { path: string }[] }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)

/** npm 11 emits an array; npm 12 emits an object keyed by package name. */
export function readPackReport(report: string): PackedPackage {
  const parsed: unknown = JSON.parse(report)
  if (!Array.isArray(parsed) && !isRecord(parsed)) throw new Error("Invalid npm pack report")
  const packages: unknown[] = Array.isArray(parsed) ? parsed : Object.values(parsed)
  if (packages.length !== 1) throw new Error("Expected exactly one packed package")
  const packed = packages[0]
  if (
    !isRecord(packed) ||
    typeof packed.name !== "string" ||
    typeof packed.version !== "string" ||
    typeof packed.filename !== "string" ||
    !Array.isArray(packed.files) ||
    !packed.files.every((file: unknown) => isRecord(file) && typeof file.path === "string")
  )
    throw new Error("Invalid packed package metadata")
  return packed as PackedPackage
}

export function checkPackage(manifest: Manifest, packed: PackedPackage) {
  if (packed.name !== manifest.name || packed.version !== manifest.version)
    throw new Error("Packed package identity mismatch")
  if (!/^[a-z0-9][a-z0-9._-]*\.tgz$/.test(packed.filename)) throw new Error("Unexpected archive filename")
  const files = new Set(packed.files.map((file) => file.path))
  const guiManifest = manifest.exports["./gui-experimental"]?.replace(/^\.\//, "")
  if (!guiManifest || posix.basename(guiManifest) !== "plugin.toml")
    throw new Error("The desktop export must point to plugin.toml")
  const guiEntry = posix.join(posix.dirname(guiManifest), "init.js")
  const required = new Set([
    ...Object.values(manifest.exports).map((target) => target.replace(/^\.\//, "")),
    guiEntry,
    "package.json",
    "README.md",
    "LICENSE",
  ])
  for (const file of required) if (!files.has(file)) throw new Error(`Missing published entry: ${file}`)
  for (const file of files)
    if (!file.startsWith("src/") && !required.has(file)) throw new Error(`Unexpected published file: ${file}`)
  return packed.filename
}

if (import.meta.main) {
  const manifest = await Bun.file(new URL("../package.json", import.meta.url)).json()
  const report = process.argv[2] ? await Bun.file(process.argv[2]).text() : await Bun.stdin.text()
  const packed = readPackReport(report)
  const filename = checkPackage(manifest, packed)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `filename=${filename}\n`)
  console.log(`Verified ${filename}: ${packed.files.length} files, all entry points present, no preview or test files`)
}
