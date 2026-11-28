// Native model-library interaction helper. Exercises the visible combobox/listbox UI.
export async function librarySelect(frame, label, value) {
  const control = frame.getByRole("combobox", { name: label, exact: true });
  await control.click();
  const choice =
    typeof value === "string"
      ? frame.locator(
          `[role="listbox"] [role="option"][data-value=${JSON.stringify(value)}]`,
        )
      : frame.getByRole("option", { name: value.label, exact: true });
  await choice.click();
}
export async function libraryCategory(frame, type) {
  const label =
    type === "coding"
      ? "Coding"
      : type === "image"
        ? "Image"
        : type === "video"
          ? "Video"
          : "All";
  await frame
    .getByRole("navigation", { name: "Model types", exact: true })
    .getByRole("button", { name: label, exact: true })
    .click();
}
