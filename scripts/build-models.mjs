// Runs blender/build_models.py headless. Set BLENDER_PATH if Blender is not found.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function findBlender() {
  if (process.env.BLENDER_PATH) return process.env.BLENDER_PATH;
  if (process.platform === 'win32') {
    const base = 'C:\\Program Files\\Blender Foundation';
    if (existsSync(base)) {
      const versions = readdirSync(base).filter((d) => d.startsWith('Blender')).sort().reverse();
      for (const v of versions) {
        const exe = join(base, v, 'blender.exe');
        if (existsSync(exe)) return exe;
      }
    }
  } else if (process.platform === 'darwin') {
    const exe = '/Applications/Blender.app/Contents/MacOS/Blender';
    if (existsSync(exe)) return exe;
  }
  return 'blender';
}

const blender = findBlender();
console.log(`Using Blender: ${blender}`);
const res = spawnSync(blender, ['-b', '--factory-startup', '--python', join(root, 'blender', 'build_models.py')], {
  stdio: 'inherit',
});
if (res.error) {
  console.error('Could not start Blender. Set BLENDER_PATH to blender executable.', res.error.message);
  process.exit(1);
}
process.exit(res.status ?? 0);
