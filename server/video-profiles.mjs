// Render budgets are conservative estimates, separate from model download compatibility.
export const videoProfiles = [
  {
    id: "preview",
    width: 512,
    height: 320,
    minimumMemoryGB: 64,
    workingMemoryGB: 32,
    decodeBudgetGB: 12,
  },
  {
    id: "balanced",
    width: 768,
    height: 512,
    minimumMemoryGB: 64,
    workingMemoryGB: 40,
    decodeBudgetGB: 16,
  },
  {
    id: "detailed",
    width: 1024,
    height: 576,
    minimumMemoryGB: 96,
    workingMemoryGB: 56,
    decodeBudgetGB: 24,
  },
  {
    id: "hd",
    width: 1280,
    height: 704,
    minimumMemoryGB: 128,
    workingMemoryGB: 80,
    decodeBudgetGB: 32,
  },
];
export function videoProfile(
  { quality = "auto", width, height, portrait = false },
  { memoryGB, codingMemoryGB = 0 },
) {
  if (!["auto", "preview", "high"].includes(quality))
    throw Error("Choose Auto, Preview or High video quality");
  const fits = (p) =>
    memoryGB >= p.minimumMemoryGB &&
    memoryGB - codingMemoryGB - 8 >= p.workingMemoryGB;
  const choices = videoProfiles.filter(fits);
  let p =
    quality === "preview"
      ? videoProfiles[0]
      : quality === "high"
        ? choices.at(-1)
        : choices.filter((p) => p.id !== "hd").at(-1);
  if (!p || !fits(p))
    throw Error(
      "Not enough memory for video alongside the loaded coding model. Choose a smaller coding model or close other models",
    );
  let w = portrait ? p.height : p.width,
    h = portrait ? p.width : p.height;
  if (width !== undefined) w = width;
  if (height !== undefined) h = height;
  const explicit = videoProfiles.find(
    (p) =>
      (p.width === w && p.height === h) || (p.height === w && p.width === h),
  );
  if (!explicit)
    throw Error(
      "Choose a supported video resolution: 512×320, 768×512, 1024×576 or 1280×704 (or portrait). Reset Advanced to Auto",
    );
  if (!fits(explicit))
    throw Error(
      `This video resolution requires approximately ${explicit.minimumMemoryGB} GB memory and room for the loaded coding model`,
    );
  return { ...explicit, width: w, height: h, quality, codingMemoryGB };
}
export function videoDuration(prompt) {
  const words = {
    a: 1,
    an: 1,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    eleven: 11,
    twelve: 12,
    thirteen: 13,
    fourteen: 14,
    fifteen: 15,
    sixteen: 16,
    seventeen: 17,
    eighteen: 18,
    nineteen: 19,
    twenty: 20,
    thirty: 30,
    forty: 40,
    fifty: 50,
    sixty: 60,
  };
  const match = prompt.match(
    new RegExp(
      `\\b(-?\\d+(?:\\.\\d+)?|${Object.keys(words).join("|")})\\s*(seconds?|secs?|s|minutes?|mins?|hours?)\\b`,
      "i",
    ),
  );
  const seconds = match
    ? Number(words[match[1].toLowerCase()] ?? match[1]) *
      (/^min/i.test(match[2]) ? 60 : /^hour/i.test(match[2]) ? 3600 : 1)
    : 8;
  if (
    !Number.isInteger(seconds) ||
    seconds < 1 ||
    seconds > 60 ||
    /\-\d+(?:\.\d+)?\s*(?:seconds?|secs?|s|minutes?|mins?)\b/i.test(prompt)
  )
    throw Error("Choose a video from 1 to 60 whole seconds");
  return seconds;
}
export function videoContinuity(frames) {
  return {
    mode: "latent-carry",
    version: 1,
    windowFrames: 97,
    carryFrames: 25,
    windows: Math.ceil((frames - 1) / 96),
    lookStrength: 0.45,
  };
}
// LTX distilled renders 24 fps clips of 8n+1 frames; longer clips continue motion in latent windows.
export const videoLengths = [2, 4, 6, 8, 10, 12, 15, 20, 30, 45, 60];
export const defaultVideoLength = 8;
/** Lengths and resolutions the LTX pipeline accepts and this machine's memory fits. */
export function videoOptions(hardware) {
  const fits = (p) =>
    hardware.memoryGB >= p.minimumMemoryGB &&
    hardware.memoryGB - (hardware.codingMemoryGB || 0) - 8 >= p.workingMemoryGB;
  const sizes = videoProfiles.filter(fits);
  if (!sizes.length) return null;
  const auto = sizes.filter((p) => p.id !== "hd").at(-1) || sizes[0];
  return {
    fps: 24,
    lengths: videoLengths,
    defaultLength: defaultVideoLength,
    resolutions: [
      ...sizes.map((p) => ({ width: p.width, height: p.height })),
      ...sizes.map((p) => ({ width: p.height, height: p.width })),
    ],
    defaultResolution: { width: auto.width, height: auto.height },
  };
}
/** Explicit length and resolution from the Create controls; undefined fields fall back to the prompt and Auto. */
export function videoChoice(video) {
  if (video === undefined) return {};
  if (!video || typeof video !== "object" || Array.isArray(video))
    throw Error("Invalid video settings");
  const out = {};
  if (video.seconds !== undefined) {
    if (
      !Number.isInteger(video.seconds) ||
      video.seconds < 1 ||
      video.seconds > 60
    )
      throw Error("Choose a video from 1 to 60 whole seconds");
    out.seconds = video.seconds;
  }
  if (video.width !== undefined || video.height !== undefined) {
    if (!Number.isInteger(video.width) || !Number.isInteger(video.height))
      throw Error("Choose a supported video resolution");
    if (
      !videoProfiles.some(
        (p) =>
          (p.width === video.width && p.height === video.height) ||
          (p.height === video.width && p.width === video.height),
      )
    )
      throw Error("Choose a supported video resolution");
    out.width = video.width;
    out.height = video.height;
  }
  return out;
}
