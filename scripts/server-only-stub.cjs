// Lets scripts run under tsx import modules marked "server-only" (Next.js enforces it in the app).
const Module = require("module");
const orig = Module._resolveFilename;
Module._resolveFilename = function (req, ...rest) { return req === "server-only" ? __filename : orig.call(this, req, ...rest); };
