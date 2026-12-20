import { createRequire } from 'node:module';
import { join } from 'node:path';
export const runtime = createRequire(join(process.env.LOCALAPPDATA, 'BratbotMCP', 'runtime-v2', 'package.json'));
