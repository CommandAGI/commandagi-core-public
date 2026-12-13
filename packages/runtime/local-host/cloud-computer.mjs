/**
 * Where an ephemeral cloud terminal opens (docs/compute.md § an ephemeral cloud terminal): the unit `cloud-1` of the
 * shipped definition cloud://home/user-commandagi/global/devices/cloud-computer/definition.tsx, placed in the person's own world at the user
 * level, `<user level>/worlds/cloud/world.tsx` (a world names the person's real things; what ships is nobody's, so it is
 * not in global/). The user level is on every folder's search path, so the terminal menu finds it from any pane.
 *
 * The page's "ephemeral cloud instance" is the person's act that writes it, the first time only: a world that is there
 * already is the person's, edited or not, and is never written again. Each terminal opened on its shell is then a new
 * session of the host's (./device-sessions.mjs), and each session is its own computer (./drivers/cloud-shell.mjs).
 *
 *   POST /sessions/cloud   → { world, unit, name, channel, driver, created }   (./server.mjs, the page's token)
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
export const CLOUD_UNIT = 'cloud-1';
const DEFINITION = 'cloud://home/user-commandagi/global/devices/cloud-computer/definition.tsx';
const WORLD = `// cloud: a world in code. The world editor writes each edit to this file; edit it here as well.
export default () => (
  <world
    name="cloud"
    description="Your ephemeral cloud computers: each terminal opened on cloud-1 is a new computer the platform starts for your account, billed by the minute, and releases when the terminal ends."
  >
    <unit
      uid="${CLOUD_UNIT}"
      name="ephemeral cloud computer"
      device="${DEFINITION}"
      position={[0, 0, 0]}
      rotation={0}
    />
  </world>
);
`;
/** The place of the person's cloud computer; its world is written when it is not there. */
export async function cloudComputerPlace({ userDir, userAddress }) {
    const file = path.join(userDir, 'worlds', 'cloud', 'world.tsx');
    await mkdir(path.dirname(file), { recursive: true });
    const created = await writeFile(file, WORLD, { flag: 'wx' }).then(() => true, e => { if (e.code === 'EEXIST')
        return false; throw e; });
    return { world: `${userAddress}/worlds/cloud/world.tsx`, unit: CLOUD_UNIT, name: 'ephemeral cloud computer', channel: 'shell', driver: 'cloud-shell', created };
}
