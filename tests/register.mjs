// Maps the Herdr runtime modules to test mocks. Run: npm test
import { register } from "node:module";
register("./loader.mjs", import.meta.url);
