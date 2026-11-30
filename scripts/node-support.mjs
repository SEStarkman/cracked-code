// Node.js versions crackedcode builds with. Any release line from 24 up is
// accepted except odd lines that have reached end of life. Each listed line
// must be at or above its latest security release; raise these floors when
// Node.js publishes a security release. scripts/install.sh and install.ps1
// repeat this rule so they can explain it before cloning.
export const NODE_FLOORS = { 24: "24.22.3", 26: "26.13.1" };
const END_OF_LIFE = [25];

const parse = (v) => v.replace(/^v/, "").split(".").map(Number);

export function newerOrEqual(version, floor) {
  const a = parse(version),
    b = parse(floor);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

// Returns why this Node.js cannot build crackedcode, or null when it can.
export function nodeProblem(version = process.versions.node) {
  const [major] = parse(version);
  const needed =
    "crackedcode needs Node.js " +
    NODE_FLOORS[26] +
    " or later, or " +
    NODE_FLOORS[24] +
    " or later on the 24.x line.";
  if (major < 24 || END_OF_LIFE.includes(major))
    return "Found Node.js " + version + ". " + needed;
  const floor = NODE_FLOORS[major];
  if (floor && !newerOrEqual(version, floor))
    return (
      "Found Node.js " +
      version +
      ", which is missing security fixes. " +
      needed
    );
  return null;
}
