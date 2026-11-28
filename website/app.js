// Illustrative selector data, not a hardware compatibility claim.
const models = [
  {
    name: "Qwen3.8 27B",
    kind: "coding",
    format: "GGUF / MLX",
    symbol: "Q",
    source: "https://github.com/QwenLM/Qwen3.8",
  },
  {
    name: "Gemma 4 26B A4B",
    kind: "coding",
    format: "GGUF / MLX",
    symbol: "G",
    source: "https://deepmind.google/models/gemma/gemma-4/",
  },
  {
    name: "GLM-4.7 Flash",
    kind: "coding",
    format: "GGUF / MLX",
    symbol: "Z",
    source: "https://huggingface.co/zai-org/GLM-4.7-Flash",
  },
  {
    name: "Devstral Small 2",
    kind: "coding",
    format: "GGUF / MLX",
    symbol: "M",
    source: "https://docs.mistral.ai/vibe/code/cli/offline-models",
  },
  {
    name: "FLUX.2 Klein 4B",
    kind: "image",
    format: "Image pipeline",
    symbol: "F",
    source: "https://huggingface.co/black-forest-labs/FLUX.2-klein-4B",
  },
  {
    name: "LTX-2.3",
    kind: "video",
    format: "Video pipeline",
    symbol: "L",
    source: "https://huggingface.co/Lightricks/LTX-2.3",
  },
];
const track = document.querySelector("#model-track"),
  reel = document.querySelector(".reel"),
  motion = document.querySelector("#motion"),
  tabs = [...document.querySelectorAll("[role=tab]")],
  reduced = matchMedia("(prefers-reduced-motion: reduce)");
let kind = "all",
  items = models,
  index = 0,
  paused = reduced.matches,
  hover = false,
  timer,
  reset;
const label = { coding: "Coding", image: "Image", video: "Video" };
function draw() {
  clearTimeout(reset);
  track.classList.remove("moving");
  track.replaceChildren();
  // Four cycles keep the selected row centered while one row moves out above it.
  const rowCount = items.length === 1 ? 1 : items.length * 4;
  for (let j = 0; j < rowCount; j++) {
    const m = items[j % items.length],
      row = document.createElement("div");
    row.className = "model-row";
    row.dataset.index = String(j);
    const icon = document.createElement("span");
    icon.className = "model-symbol";
    icon.textContent = m.symbol;
    icon.setAttribute("aria-hidden", "true");
    const info = document.createElement("div");
    info.className = "model-info";
    const name = document.createElement("div");
    name.className = "model-name";
    name.textContent = m.name;
    const meta = document.createElement("div");
    meta.className = "model-meta";
    meta.textContent = `${label[m.kind]} · ${m.format}`;
    info.append(name, meta);
    const check = document.createElement("span");
    check.className = "model-check";
    check.textContent = "✓";
    check.setAttribute("aria-hidden", "true");
    row.append(icon, info, check);
    row.setAttribute("aria-hidden", "true");
    track.append(row);
  }
  index = items.length === 1 ? 0 : items.length;
  motion.disabled = items.length < 2;
  position(false);
}
function position(animate) {
  track.classList.toggle("moving", animate && !reduced.matches);
  track.style.transform = `translateY(${(1 - index) * 76}px)`;
  track
    .querySelectorAll(".model-row")
    .forEach((r, i) => r.classList.toggle("current", i === index));
  const m = items[index % items.length];
  document.querySelector("#selection-name").textContent = m.name;
  reel.setAttribute(
    "aria-label",
    `Model selector preview: ${m.name}, ${label[m.kind]}`,
  );
}
function step() {
  if (paused || hover || document.hidden || items.length < 2) return;
  index++;
  position(true);
  if (index >= items.length * 2) {
    reset = setTimeout(() => {
      index = items.length;
      position(false);
    }, 650);
  }
}
function updateMotion() {
  clearInterval(timer);
  motion.setAttribute("aria-pressed", String(paused));
  motion.setAttribute(
    "aria-label",
    paused ? "Play model animation" : "Pause model animation",
  );
  motion.firstElementChild.textContent = paused ? "▷" : "Ⅱ";
  if (!paused) timer = setInterval(step, 2600);
}
function select(tab) {
  kind = tab.dataset.kind;
  items = kind === "all" ? models : models.filter((m) => m.kind === kind);
  tabs.forEach((t) => {
    t.setAttribute("aria-selected", String(t === tab));
    t.tabIndex = t === tab ? 0 : -1;
  });
  draw();
}
tabs.forEach((tab, i) => {
  tab.addEventListener("click", () => select(tab));
  tab.addEventListener("keydown", (e) => {
    let next;
    if (e.key === "ArrowRight") next = (i + 1) % tabs.length;
    if (e.key === "ArrowLeft") next = (i + tabs.length - 1) % tabs.length;
    if (e.key === "Home") next = 0;
    if (e.key === "End") next = tabs.length - 1;
    if (next !== undefined) {
      e.preventDefault();
      select(tabs[next]);
      tabs[next].focus();
    }
  });
});
motion.addEventListener("click", () => {
  paused = !paused;
  updateMotion();
});
reel.addEventListener("mouseenter", () => (hover = true));
reel.addEventListener("mouseleave", () => (hover = false));
reel.addEventListener("focus", () => (hover = true));
reel.addEventListener("blur", () => (hover = false));
reel.addEventListener("keydown", (e) => {
  if (["ArrowDown", "ArrowUp"].includes(e.key)) {
    e.preventDefault();
    index =
      items.length +
      (((index % items.length) +
        (e.key === "ArrowDown" ? 1 : items.length - 1)) %
        items.length);
    position(true);
  }
});
reduced.addEventListener("change", () => {
  paused = reduced.matches;
  updateMotion();
});
select(tabs[0]);
updateMotion();
// Public CTA is fail-closed: only a release manifest produced by the packaging gate can enable it.
try {
  const response = await fetch("release.json", { cache: "no-store" });
  if (!response.ok) throw Error("release unavailable");
  const release = await response.json();
  document.querySelector("#release-version").textContent =
    `${release.version} preview · macOS · Apple silicon`;
  if (
    release.status === "released" &&
    release.distributionAllowed === true &&
    release.signing === "Developer ID" &&
    release.notarized === true &&
    release.freshInstallPassed === true &&
    /^[a-f0-9]{64}$/.test(release.sha256) &&
    release.platform === "darwin" &&
    release.arch === "arm64"
  ) {
    const urls = [release.artifact, release.checksum, release.manifest].map(
      (v) => new URL(v, location.href),
    );
    if (urls.some((u) => u.protocol !== "https:"))
      throw Error("public downloads require HTTPS");
    const link = document.querySelector("#download-link");
    link.href = urls[0].href;
    link.hidden = false;
    const hero = document.querySelector("#hero-download");
    if (hero) hero.href = urls[0].href;
    const sum = document.querySelector("#checksum-link");
    sum.href = urls[1].href;
    sum.hidden = false;
    document.querySelector("#download-pending").hidden = true;
    document.querySelector("#release-status").textContent =
      `Preview ${release.version} is available.`;
    document.querySelector("#release-note").textContent =
      "Download the ZIP, move crackedcode to Applications, and open it. macOS verification can take a few minutes on first open. Models download separately in the app.";
  }
} catch {
  /* A missing manifest must never expose an unqualified download. */
}
