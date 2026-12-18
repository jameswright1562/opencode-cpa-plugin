import { jsonObject } from "../src/json"

const result = await Bun.build({
  entrypoints: ["src/desktop/init.ts"],
  outdir: "dist/gui",
  target: "browser",
  format: "cjs",
  external: ["@opencode/plugin", "@opencode/ui"],
  minify: false,
})
if (!result.success) throw new Error("Could not build the desktop plugin")

const version = jsonObject(await Bun.file("package.json").json())?.version
if (typeof version !== "string") throw new Error("package.json is missing its version")
const manifest = await Bun.file("src/desktop/plugin.toml").text()
await Bun.write("dist/gui/plugin.toml", `${manifest}version = ${JSON.stringify(version)}\n`)
