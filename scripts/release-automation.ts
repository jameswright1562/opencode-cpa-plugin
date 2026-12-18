import { appendFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { releaseMetadata } from "./release-metadata"

const stablePattern = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/

export function compareStableVersions(a: string, b: string) {
  if (!stablePattern.test(a) || !stablePattern.test(b)) throw new Error("Expected stable semantic versions")
  const left = a.split(".").map(BigInt)
  const right = b.split(".").map(BigInt)
  for (let index = 0; index < 3; index++)
    if (left[index] !== right[index]) return (left[index] ?? 0n) > (right[index] ?? 0n) ? 1 : -1
  return 0
}

export function nextPatchVersion(manifestVersion: string, publishedVersions: string[], tags: string[]) {
  releaseMetadata(manifestVersion, `v${manifestVersion}`)
  const baseline = manifestVersion.split("-")[0] ?? manifestVersion
  const versions = [
    baseline,
    ...publishedVersions,
    ...tags.filter((tag) => tag.startsWith("v")).map((tag) => tag.slice(1)),
  ]
    .filter((version) => stablePattern.test(version))
    .toSorted(compareStableVersions)
  const [major = "0", minor = "0", patch = "0"] = (versions.at(-1) ?? baseline).split(".")
  return `${major}.${minor}.${BigInt(patch) + 1n}`
}

export function reusableReleaseTag(sourceCommit: string, tags: { tag: string; sourceCommit: string }[]) {
  if (!/^[0-9a-f]{40}$/.test(sourceCommit)) throw new Error("Expected a full source commit SHA")
  const matches = tags.filter(
    (entry) =>
      entry.sourceCommit === sourceCommit && entry.tag.startsWith("v") && stablePattern.test(entry.tag.slice(1)),
  )
  if (matches.length > 1) throw new Error("More than one automatic release is associated with this source commit")
  return matches[0]?.tag
}

export function publicationState(version: string, publishedVersions: string[], distTags: Record<string, string> = {}) {
  const { dist_tag } = releaseMetadata(version, `v${version}`)
  if (
    dist_tag === "latest" &&
    publishedVersions.some((other) => stablePattern.test(other) && compareStableVersions(other, version) > 0)
  )
    throw new Error("Refusing to move npm latest backwards: a newer stable version is already published")
  const already_published = publishedVersions.includes(version)
  return { already_published, dist_tag, repair_tag: already_published && distTags[dist_tag] !== version }
}

type RegistryPackage = { versions?: Record<string, unknown>; "dist-tags"?: Record<string, string> }

async function registryPackage(name: string): Promise<RegistryPackage> {
  const packageUrl = `https://registry.npmjs.org/${encodeURIComponent(name)}?cacheBust=${Date.now()}`
  const response = await fetch(packageUrl, {
    headers: { "Cache-Control": "no-cache", Accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  })
  if (response.status === 404) return {}
  if (!response.ok) throw new Error(`npm registry returned ${response.status}; no version will be guessed`)
  return response.json() as Promise<RegistryPackage>
}

export async function verifyPublishedVersion(
  name: string,
  version: string,
  distTag: string,
  loadRegistry: (name: string) => Promise<RegistryPackage> = registryPackage,
  sleep: (milliseconds: number) => Promise<void> = (milliseconds) => Bun.sleep(milliseconds),
  attempts = 60,
) {
  let actual: string | undefined
  // Poll sequentially because later registry responses depend on prior propagation attempts.
  /* oxlint-disable no-await-in-loop */
  for (let attempt = 0; attempt < attempts; attempt++) {
    const registry = await loadRegistry(name)
    actual = registry["dist-tags"]?.[distTag]
    if (registry.versions?.[version] && actual === version) {
      console.log(`Verified ${name}@${version} is npm ${distTag}`)
      return
    }
    if (attempt + 1 < attempts) await sleep(5_000)
  }
  /* oxlint-enable no-await-in-loop */
  throw new Error(`npm ${distTag} is ${actual ?? "missing"}; expected ${version}`)
}

function git(directory: string, ...args: string[]) {
  const result = Bun.spawnSync(["git", ...args], { cwd: directory, stderr: "pipe" })
  if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.toString().trim()}`)
  return result.stdout.toString().trim()
}

export async function prepareAutomaticRelease(
  directory: string,
  sourceCommit: string,
  loadRegistry: (name: string) => Promise<RegistryPackage> = registryPackage,
) {
  const runGit = (...args: string[]) => git(directory, ...args)
  if (runGit("rev-parse", "HEAD") !== sourceCommit) throw new Error("Checkout must match the push source commit")
  if (runGit("status", "--porcelain")) throw new Error("Automatic release preparation requires a clean checkout")
  const tags = runGit("tag", "--list").split("\n").filter(Boolean)
  const releaseTags = tags
    .filter((tag) => tag.startsWith("v") && stablePattern.test(tag.slice(1)))
    .map((tag) => {
      const message = runGit("for-each-ref", "--format=%(contents)", `refs/tags/${tag}`)
      return { tag, sourceCommit: message.match(/^CPA-Source-Commit: ([0-9a-f]{40})$/m)?.[1] ?? "" }
    })
  const existing = reusableReleaseTag(sourceCommit, releaseTags)
  if (existing) {
    if (runGit("rev-parse", `${existing}^`) !== sourceCommit)
      throw new Error("Automatic release tag does not point to a direct child of its source commit")
    runGit("checkout", "--detach", existing)
    console.log(`Resuming ${existing} for source ${sourceCommit}`)
    return { tag: existing, version: existing.slice(1), reused: true }
  }
  const latestAutomatic = releaseTags
    .filter((entry) => entry.sourceCommit)
    .toSorted((a, b) => compareStableVersions(a.tag.slice(1), b.tag.slice(1)))
    .at(-1)
  if (latestAutomatic) {
    const ancestry = Bun.spawnSync(["git", "merge-base", "--is-ancestor", latestAutomatic.sourceCommit, sourceCommit], {
      cwd: directory,
      stderr: "pipe",
    })
    if (ancestry.exitCode !== 0)
      throw new Error(
        "Obsolete or divergent source push: refusing to publish code older than the last automatic release",
      )
  }
  const manifestFile = Bun.file(join(directory, "package.json"))
  const manifest = await manifestFile.json()
  const registry = await loadRegistry(manifest.name)
  const version = nextPatchVersion(manifest.version, Object.keys(registry.versions ?? {}), tags)
  const tag = `v${version}`
  await Bun.write(manifestFile, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`)
  runGit("config", "user.name", "github-actions[bot]")
  runGit("config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com")
  runGit("checkout", "--detach", sourceCommit)
  runGit("add", "package.json")
  runGit("commit", "-m", `Release ${tag}`, "-m", `CPA-Source-Commit: ${sourceCommit}`)
  runGit("tag", "-a", tag, "-m", `Release ${tag}\n\nCPA-Source-Commit: ${sourceCommit}`)
  console.log(`Prepared ${tag} from source ${sourceCommit}; main is unchanged`)
  return { tag, version, reused: false }
}

function output(values: Record<string, string | boolean>) {
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(values)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
    )
}

if (import.meta.main) {
  const command = process.argv[2]
  const manifestFile = Bun.file(new URL("../package.json", import.meta.url))
  const manifest = await manifestFile.json()
  if (command === "prepare") {
    output(
      await prepareAutomaticRelease(fileURLToPath(new URL("../", import.meta.url)), process.env.SOURCE_COMMIT ?? ""),
    )
  } else if (command === "state") {
    const registry = await registryPackage(manifest.name)
    output(publicationState(manifest.version, Object.keys(registry.versions ?? {}), registry["dist-tags"]))
  } else if (command === "verify") {
    const { dist_tag } = releaseMetadata(manifest.version, `v${manifest.version}`)
    await verifyPublishedVersion(manifest.name, manifest.version, dist_tag)
  } else throw new Error("Expected prepare, state, or verify")
}
