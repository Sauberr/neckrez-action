"use strict";
const { post } = require("./lib.js");

post().catch((e) => {
  // Do not fail silently: a server left running keeps costing money.
  process.stdout.write(`::error::could not delete the server (${e.message}). Delete it at https://neckrez.tech/dashboard/servers\n`);
  process.exitCode = 1;
});
