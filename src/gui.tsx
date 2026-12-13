import { Plugin } from "@opencode/plugin/gui"
import { definition } from "./gui/pluginDefinition"
import { main } from "./gui/setupMain"
import { setup } from "./gui/registerGui"

export default Plugin.define({ ...definition, setup, main })
