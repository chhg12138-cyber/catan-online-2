'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const source = path.join(root, 'public');
const output = path.join(root, 'netlify-dist');

fs.rmSync(output, { recursive: true, force: true });
fs.cpSync(source, output, { recursive: true });
fs.writeFileSync(
  path.join(output, 'runtime-config.js'),
  'window.CATAN_API_MODE = true;\n',
);

console.log(`Netlify build output: ${output}`);
