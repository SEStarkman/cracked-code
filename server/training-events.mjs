// The trainer writes machine events to stdout and tqdm progress to stderr.
// Never merge the two streams before reconstructing JSON lines.
export function trainingEventReader(onEvent) {
  let pending = "";
  return (stream, chunk) => {
    if (stream !== "stdout") return;
    pending += chunk.toString();
    let end;
    while ((end = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      if (!line.startsWith("CRACKEDCODE_EVENT ")) continue;
      let event;
      try {
        event = JSON.parse(line.slice(18));
      } catch {
        continue;
      }
      if (event && typeof event === "object" && !Array.isArray(event))
        onEvent(event);
    }
    if (pending.length > 65536) pending = "";
  };
}
