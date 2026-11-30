const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const files = fs.readdirSync(__dirname)
  .filter((name) => name.endsWith(".test.js"))
  .sort()
  .map((name) => path.join("test", name));

const result = spawnSync(process.execPath, ["--require",path.resolve('test/node-isolation-entry.cjs'),"--test", ...files], { stdio: "inherit" });
process.exitCode = result.status ?? 1;
