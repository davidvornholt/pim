import { afterAll, beforeAll, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';

// Agents run pim inside repositories that other people wrote, so the compiled
// binary must not load their bunfig.toml or .env.
let folder: string;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'pim-compiled-'));
  await Promise.all([
    Bun.write(join(folder, 'bunfig.toml'), 'preload = ["./preload.ts"]\n'),
    Bun.write(join(folder, 'preload.ts'), 'console.log("preloaded");\n'),
    Bun.write(
      join(folder, '.env'),
      `PIM_CONFIG=${join(folder, 'accounts.toml')}\n`,
    ),
    Bun.write(
      join(folder, 'accounts.toml'),
      '[accounts."test@example.com"]\nname = "Test"\ngraph = {}\n',
    ),
  ]);
});

afterAll(() => rm(folder, { recursive: true }));

// Compiling the binary takes several seconds, more on CI runners.
const compileTimeoutMs = 60_000;

it(
  'runs no code and takes no settings from the folder it starts in',
  async () => {
    const binary = join(folder, platform() === 'win32' ? 'pim.exe' : 'pim');
    await Bun.$`bun run build --outfile ${binary}`
      .cwd(join(import.meta.dir, '../..'))
      .quiet();
    // Only the .env may point pim at a config. Windows finds the home
    // directory through USERPROFILE, not HOME.
    const env = Object.fromEntries(
      Object.entries(Bun.env).filter(
        ([name]) => name !== 'PIM_CONFIG' && name !== 'XDG_CONFIG_HOME',
      ),
    );
    env.HOME = folder;
    env.USERPROFILE = folder;
    const result = Bun.spawnSync([binary, 'accounts'], { cwd: folder, env });
    const output = `${result.stdout}${result.stderr}`;
    expect(output).not.toContain('preloaded');
    // Without the .env, pim finds no config and so no account.
    expect(result.exitCode).not.toBe(0);
    expect(output).toContain('No account config');
  },
  compileTimeoutMs,
);
