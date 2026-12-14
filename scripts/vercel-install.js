'use strict';
// Vercel "Install Command" (vercel.json → installCommand): the same `npm install` Vercel runs by default, without the
// environment variable npm_config_cache_dir. Vercel's build machine sets it (cache-dir is a Yarn setting), and npm
// does not know it: every build logged `npm warn Unknown env config "cache-dir"`, which npm says will stop working in
// its next major version. npm's own cache setting (`cache`) is untouched.
const { execFileSync } = require('node:child_process');

/** env without npm_config_cache_dir (npm reads its env variables in any case, with - or _). */
function installEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !/^npm_config_cache[-_]dir$/i.test(key)));
}

module.exports = { installEnv };

if (require.main === module) {
  execFileSync('npm', ['install'], { stdio: 'inherit', env: installEnv(process.env) });
}
