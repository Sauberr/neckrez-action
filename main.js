"use strict";
const { main } = require("./lib.js");

main().catch((e) => {
  process.stdout.write(`::error::${e.message}\n`);
  process.exitCode = 1;
});
