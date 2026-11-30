// Copy buttons for the install commands.
const status = document.getElementById("copy-status");

async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  const ok = document.execCommand("copy");
  area.remove();
  if (!ok) throw new Error("Copy failed");
}

for (const button of document.querySelectorAll("button[data-copy]")) {
  const icon = button.querySelector("use");
  const label = button.getAttribute("aria-label");
  let timer;
  button.addEventListener("click", async () => {
    const source = document.querySelector(button.dataset.copy);
    try {
      await copyText(source.textContent.trim());
      button.classList.add("done");
      icon.setAttribute("href", "#icon-check");
      button.setAttribute("aria-label", "Copied");
      status.textContent = "Copied";
    } catch {
      status.textContent = "Copy failed. Select the text and copy it instead.";
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      button.classList.remove("done");
      icon.setAttribute("href", "#icon-copy");
      button.setAttribute("aria-label", label);
      status.textContent = "";
    }, 1600);
  });
}
