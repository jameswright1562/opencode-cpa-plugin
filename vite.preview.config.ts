import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"
import solid from "vite-plugin-solid"

const projectRoot = fileURLToPath(new URL(".", import.meta.url))

export default defineConfig({
  root: fileURLToPath(new URL("./preview", import.meta.url)),
  plugins: [solid()],
  // Solid compiles the JSX first; keep esbuild compatible with existing import-source pragmas.
  esbuild: { jsx: "automatic" },
  server: {
    host: "127.0.0.1",
    port: 5173,
    fs: { allow: [projectRoot] },
  },
  build: {
    outDir: fileURLToPath(new URL("./dist/preview", import.meta.url)),
    emptyOutDir: true,
  },
})
