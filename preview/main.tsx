import { render } from "solid-js/web"
import { Playground } from "./Playground"

const root = document.getElementById("root")
if (!root) throw new Error("Preview mount element is missing")
render(() => <Playground />, root)
