import { cp, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const dist = resolve(root, 'dist');

await mkdir(dist, { recursive: true });
await cp(resolve(root, 'backend/templates/map.html'), resolve(dist, 'map.html'));
await cp(resolve(root, 'backend/static'), resolve(dist, 'static'), { recursive: true });
