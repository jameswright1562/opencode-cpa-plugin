import { appendFileSync } from "node:fs"

const number = "(?:0|[1-9][0-9]*)"
const identifier = "(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)"
const versionPattern = new RegExp(`^${number}\\.${number}\\.${number}(?:-${identifier}(?:\\.${identifier})*)?$`)

export function releaseMetadata(version: string, tag: string, prerelease?: boolean) {
  if (!versionPattern.test(version) || version.trim() !== version)
    throw new Error("Use a valid release version without build metadata")
  if (tag !== `v${version}`) throw new Error(`Release tag must match package.json: v${version}`)
  const isPrerelease = version.includes("-")
  if (prerelease !== undefined && prerelease !== isPrerelease)
    throw new Error("The GitHub prerelease flag must match the package prerelease version")
  return { version, dist_tag: isPrerelease ? "next" : "latest" }
}

if (import.meta.main) {
  const manifest = await Bun.file(new URL("../package.json", import.meta.url)).json()
  const tag = process.env.RELEASE_TAG ?? ""
  const flag = process.env.RELEASE_PRERELEASE
  const metadata = releaseMetadata(manifest.version, tag, flag === "true" ? true : flag === "false" ? false : undefined)
  const tagCommit = Bun.spawnSync(["git", "rev-parse", "--verify", `refs/tags/${tag}^{commit}`])
  const head = Bun.spawnSync(["git", "rev-parse", "HEAD"])
  if (
    tagCommit.exitCode !== 0 ||
    head.exitCode !== 0 ||
    tagCommit.stdout.toString().trim() !== head.stdout.toString().trim()
  )
    throw new Error("The checked-out commit must be the requested existing version tag")
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(metadata)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
    )
  console.log(`Validated ${tag} for npm channel ${metadata.dist_tag}`)
}
