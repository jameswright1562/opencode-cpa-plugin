import { appendFileSync } from "node:fs"

type Manifest = { name: string; version: string; exports: Record<string, string> }
type PackedPackage = { name: string; version: string; filename: string; files: { path: string }[] }

export function checkPackage(manifest: Manifest, packed: PackedPackage) {
  if (packed.name !== manifest.name || packed.version !== manifest.version)
    throw new Error("Packed package identity mismatch")
  if (!/^[a-z0-9][a-z0-9._-]*\.tgz$/.test(packed.filename)) throw new Error("Unexpected archive filename")
  const files = new Set(packed.files.map((file) => file.path))
  for (const target of [...Object.values(manifest.exports), "./package.json", "./README.md", "./LICENSE"])
    if (!files.has(target.replace(/^\.\//, ""))) throw new Error(`Missing published entry: ${target}`)
  for (const file of files)
    if (
      !file.startsWith("src/") &&
      !["dist/gui-experimental.cjs", "package.json", "README.md", "LICENSE"].includes(file)
    )
      throw new Error(`Unexpected published file: ${file}`)
  return packed.filename
}

if (import.meta.main) {
  const manifest = await Bun.file(new URL("../package.json", import.meta.url)).json()
  const report = process.argv[2] ? await Bun.file(process.argv[2]).text() : await Bun.stdin.text()
  const packages = JSON.parse(report) as PackedPackage[]
  if (packages.length !== 1) throw new Error("Expected exactly one packed package")
  const filename = checkPackage(manifest, packages[0])
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `filename=${filename}\n`)
  console.log(
    `Verified ${filename}: ${packages[0].files.length} files, all entry points present, no preview or test files`,
  )
}
