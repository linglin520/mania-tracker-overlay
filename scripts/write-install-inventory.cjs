'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Record the paths supplied by this release so a later update can detect extra
// files without treating an obsolete runtime file as personal data.
function writeInstallInventory(bundle) {
  const inventory = 'resources/app/installed-files.json';
  const paths = [inventory];
  function visit(relative) {
    for (const item of fs.readdirSync(path.join(bundle, relative), { withFileTypes: true })) {
      const child = path.posix.join(relative, item.name);
      if (child === inventory) continue;
      paths.push(child);
      if (item.isDirectory()) visit(child);
    }
  }
  visit('');
  fs.writeFileSync(path.join(bundle, inventory), JSON.stringify({ schema: 1, paths: paths.sort() }) + '\n');
}

module.exports = { writeInstallInventory };
